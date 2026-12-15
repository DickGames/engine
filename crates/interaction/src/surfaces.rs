//! Horizontal faces from static collision geometry. Index once per loaded space.
//! Queries never depend on a render mesh, camera, or visual LOD.
use crate::seating::EdgeSeat;
use glam::Vec2;
use std::collections::HashMap;
type Key = (i32, i32);
fn key(p: Vec2) -> Key {
    ((p.x / 2.).floor() as i32, (p.y / 2.).floor() as i32)
}

/// Surface feel for seating visuals. Collision heights stay unchanged.
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Material {
    Rigid,
    Grass,
    Soft,
}

impl Material {
    /// Bounded visual compression sink; does not alter collision heights.
    pub fn sink(self) -> f32 {
        match self {
            Self::Rigid => 0.,
            Self::Grass => 0.025,
            Self::Soft => 0.012,
        }
    }

    fn tie_rank(self) -> u8 {
        match self {
            Self::Rigid => 2,
            Self::Soft => 1,
            Self::Grass => 0,
        }
    }
}

struct Face {
    rings: Vec<Vec<Vec2>>,
    bottom: f32,
    top: f32,
    usable: bool,
    material: Material,
    obstacle: Option<Block>,
    lo: Vec2,
    hi: Vec2,
}
impl Face {
    fn contains(&self, p: Vec2) -> bool {
        if p.cmplt(self.lo).any() || p.cmpgt(self.hi).any() {
            return false;
        }
        let mut inside = false;
        for ring in &self.rings {
            for pair in ring.windows(2) {
                let (a, b) = (pair[0], pair[1]);
                if (a.y > p.y) != (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y)
                {
                    inside = !inside
                }
            }
        }
        inside
    }
}
#[derive(Default)]
pub struct Supports {
    faces: Vec<Face>,
    cells: HashMap<Key, Vec<usize>>,
    large: Vec<usize>,
}
impl Supports {
    /// Outer contour followed by optional holes, in the XZ plane. Solid sides block
    /// other poses even when this top is unsuitable (e.g. railings).
    pub fn insert(&mut self, rings: Vec<Vec<[f32; 2]>>, bottom: f32, top: f32, usable: bool) {
        self.insert_surface(rings, bottom, top, usable, Material::Rigid);
    }

    /// Like [`insert`], with an explicit seating material for visual sink.
    pub fn insert_surface(
        &mut self,
        rings: Vec<Vec<[f32; 2]>>,
        bottom: f32,
        top: f32,
        usable: bool,
        material: Material,
    ) {
        if !bottom.is_finite() || !top.is_finite() || top < bottom || rings.is_empty() {
            return;
        }
        let (mut lo, mut hi) = (Vec2::splat(f32::INFINITY), Vec2::splat(f32::NEG_INFINITY));
        let mut paths = Vec::new();
        for ring in rings {
            if ring.len() < 3 {
                return;
            }
            let mut path = Vec::new();
            for v in ring {
                let v = Vec2::from(v);
                if !v.is_finite() {
                    return;
                }
                lo = lo.min(v);
                hi = hi.max(v);
                path.push(v);
            }
            if path.first() != path.last() {
                path.push(path[0])
            }
            paths.push(path)
        }
        let id = self.faces.len();
        self.faces.push(Face {
            rings: paths,
            bottom,
            top,
            usable,
            material,
            obstacle: None,
            lo,
            hi,
        });
        let (x, z) = key(lo);
        let (u, v) = key(hi);
        if u.saturating_sub(x) > 40 || v.saturating_sub(z) > 40 {
            self.large.push(id);
            return;
        }
        for a in x..=u {
            for b in z..=v {
                self.cells.entry((a, b)).or_default().push(id)
            }
        }
    }
    fn at(&self, p: Vec2) -> impl Iterator<Item = &Face> {
        self.cells
            .get(&key(p))
            .into_iter()
            .flatten()
            .chain(self.large.iter())
            .map(|&i| &self.faces[i])
    }
    /// Highest solid below a ceiling, with material. Rigid wins height ties, then Soft, then Grass.
    pub fn surface(&self, xz: [f32; 2], ceiling: f32) -> Option<(f32, Material)> {
        let p = Vec2::from(xz);
        self.at(p)
            .filter(|f| f.top <= ceiling && f.contains(p))
            .map(|f| (f.top, f.material))
            .max_by(|(ah, am), (bh, bm)| {
                ah.total_cmp(bh)
                    .then_with(|| am.tie_rank().cmp(&bm.tie_rank()))
            })
    }
    /// Highest solid below a ceiling. The caller distinguishes open air from missing data.
    pub fn top(&self, xz: [f32; 2], ceiling: f32) -> Option<f32> {
        self.surface(xz, ceiling).map(|(h, _)| h)
    }
    pub fn open(&self, xz: [f32; 2], bottom: f32, top: f32) -> bool {
        let p = Vec2::from(xz);
        p.is_finite()
            && top >= bottom
            && !self
                .at(p)
                .any(|f| f.top > bottom && f.bottom < top && f.contains(p))
    }
    /// Sit from below on an exposed edge. Project onto the continuous edge,
    /// not numbered slots. The motor stays at a known valid standing point.
    pub fn raised(
        &self,
        feet: [f32; 3],
        yaw: f32,
        mut clear: impl FnMut([f32; 3], f32, f32) -> bool,
    ) -> Option<EdgeSeat> {
        let [x, y, z] = feet;
        if !feet.iter().all(|v| v.is_finite()) || !yaw.is_finite() {
            return None;
        }
        let p = Vec2::new(x, z);
        let (a, b) = key(p);
        let mut best = None;
        let mut score = 2.;
        for i in a.saturating_sub(1)..=a.saturating_add(1) {
            for j in b.saturating_sub(1)..=b.saturating_add(1) {
                for &id in self.cells.get(&(i, j)).into_iter().flatten() {
                    let f = &self.faces[id];
                    if !f.usable
                        || !(0.28..=0.69).contains(&(f.top - y))
                        || p.distance(p.clamp(f.lo, f.hi)) > 0.72
                    {
                        continue;
                    }
                    for pair in f.rings[0].windows(2) {
                        let side = pair[1] - pair[0];
                        let len = side.length();
                        if len < 0.45 {
                            continue;
                        }
                        let t = side / len;
                        let lip = pair[0] + t * (p - pair[0]).dot(t).clamp(0.22, len - 0.22);
                        let mut n = t.perp();
                        if (p - lip).dot(n) < 0. {
                            n = -n
                        }
                        let dist = p.distance(lip);
                        if !(0.20..=0.72).contains(&dist) || (p - lip).dot(n) < dist * 0.77 {
                            continue;
                        }
                        let cost = dist + 0.1 * n.dot(Vec2::new(yaw.sin(), yaw.cos()));
                        if cost >= score {
                            continue;
                        }
                        let center = lip - n * 0.20;
                        if ![-0.21, 0., 0.21].into_iter().all(|w| {
                            let q = lip + t * w;
                            f.contains(q - n * 0.035)
                                && f.contains(q - n * 0.37)
                                && self.open((q - n * 0.18).to_array(), f.top + 0.035, f.top + 1.1)
                                && self.open((q + n * 0.13).to_array(), y + 0.09, f.top + 1.)
                        }) {
                            continue;
                        }
                        let c = [center.x, f.top, center.y];
                        if clear(c, 0.20, 1.12)
                            && clear([lip.x + n.x * 0.19, y, lip.y + n.y * 0.19], 0.13, 1.45)
                        {
                            best = Some(EdgeSeat {
                                center: c,
                                yaw: n.x.atan2(n.y),
                                approach: feet,
                            });
                            score = cost;
                        }
                    }
                }
            }
        }
        best
    }
}

/// All poses in a ground-rest cycle must fit the selected footprint.
pub fn ground(
    feet: [f32; 3],
    yaw: f32,
    mut sample: impl FnMut([f32; 2]) -> Option<f32>,
    mut clear: impl FnMut([f32; 3], f32, f32) -> bool,
) -> Option<EdgeSeat> {
    if !feet.iter().all(|v| v.is_finite()) || !yaw.is_finite() {
        return None;
    }
    let [x, y, z] = feet;
    let f = Vec2::new(yaw.sin(), yaw.cos());
    for d in [-0.23, 0., 0.23, 0.46, 0.70, 0.86] {
        let p = Vec2::new(x, z) + d * f;
        for w in [-0.25, 0., 0.25] {
            let h = sample((p + w * f.perp()).to_array())?;
            if !h.is_finite() || (h - y).abs() > 0.075 {
                return None;
            }
        }
        if !clear([p.x, y, p.y], 0.22, if d < 0.4 { 1.35 } else { 0.50 }) {
            return None;
        }
    }
    Some(EdgeSeat {
        center: feet,
        yaw,
        approach: feet,
    })
}
#[test]
fn support_and_leg_clearance() {
    let mut s = Supports::default();
    s.insert(
        vec![vec![[-1., 0.], [1., 0.], [1., 0.6], [-1., 0.6]]],
        0.,
        0.48,
        true,
    );
    let p = [0.3, 0., -0.36];
    let q = s.raised(p, 0., |_, _, _| true).unwrap();
    assert!((q.center[0] - 0.3).abs() < 0.001 && q.yaw.cos() < -0.99);
    assert!(s.raised(p, 0., |_, _, _| false).is_none());
    assert!(ground(p, 0., |_| Some(0.), |_, _, _| true).is_some());
    assert!(ground(p, 0., |q| (q[1] < 0.).then_some(0.), |_, _, _| true).is_none());
}

#[test]
fn material_sink_and_surface_ties() {
    assert_eq!(Material::Rigid.sink(), 0.);
    assert_eq!(Material::Grass.sink(), 0.025);
    assert_eq!(Material::Soft.sink(), 0.012);

    let ring = vec![vec![[-1., -1.], [1., -1.], [1., 1.], [-1., 1.]]];
    let xz = [0., 0.];

    let mut s = Supports::default();
    s.insert_surface(ring.clone(), 0., 0.5, true, Material::Grass);
    s.insert_surface(ring.clone(), 0., 0.5, true, Material::Soft);
    assert_eq!(s.surface(xz, 1.), Some((0.5, Material::Soft)));
    assert_eq!(s.top(xz, 1.), Some(0.5));

    s.insert_surface(ring.clone(), 0., 0.5, true, Material::Rigid);
    assert_eq!(s.surface(xz, 1.), Some((0.5, Material::Rigid)));

    // Higher face wins regardless of softer material.
    s.insert_surface(ring, 0., 0.7, true, Material::Grass);
    assert_eq!(s.surface(xz, 1.), Some((0.7, Material::Grass)));
    assert_eq!(s.top(xz, 1.), Some(0.7));
}

#[test]
fn insert_defaults_to_rigid() {
    let mut s = Supports::default();
    s.insert(
        vec![vec![[0., 0.], [1., 0.], [1., 1.], [0., 1.]]],
        0.,
        0.4,
        false,
    );
    assert_eq!(s.surface([0.5, 0.5], 1.), Some((0.4, Material::Rigid)));
}

/// Local support heights in metres relative to the authoritative seat plane.
/// Left / right are in negative / positive rig X order. A negative offset is
/// allowed on a soft layer only down to the highest underlying hard surface.
#[derive(Clone, Copy, Debug, Default)]
pub struct ContactPatch {
    pub hips: f32,
    pub palms: [f32; 2],
    pub feet: Option<f32>,
}

impl Supports {
    /// A horizontal box swept along a segment, including the seam overlap used
    /// by the mesh builder. Caps need not be walkable to support a seated body.
    pub fn insert_span(
        &mut self,
        a: [f32; 2],
        b: [f32; 2],
        width: f32,
        extension: f32,
        bottom: f32,
        top: f32,
    ) {
        let (a, b) = (Vec2::from(a), Vec2::from(b));
        let Some(t) = (b - a).try_normalize() else {
            return;
        };
        if width <= 0. || extension < 0. {
            return;
        }
        let (a, b) = (a - t * extension * 0.5, b + t * extension * 0.5);
        let n = t.perp() * width * 0.5;
        self.insert(
            vec![[a + n, b + n, b - n, a - n].map(|v| v.to_array()).to_vec()],
            bottom,
            top,
            false,
        )
    }

    pub fn contact_height(&self, xz: [f32; 2], ceiling: f32) -> Option<f32> {
        let p = Vec2::from(xz);
        self.at(p)
            .filter(|f| f.top <= ceiling && f.contains(p))
            .map(|f| (f.top - f.material.sink()).max(f.bottom))
            .max_by(f32::total_cmp)
    }

    /// Preserve shallow trim and paving that locomotion may legitimately step over.
    /// Reject discontinuities under the seated body, as well as obstructed wrists.
    pub fn fit(&self, mut seat: EdgeSeat, ground: bool) -> Option<EdgeSeat> {
        let [x, y, z] = seat.center;
        let f = Vec2::new(seat.yaw.sin(), seat.yaw.cos());
        let at = |w: f32, d: f32| (Vec2::new(x, z) - f.perp() * w + f * d).to_array();
        let mut top = f32::NEG_INFINITY;
        for w in [-0.16, 0., 0.16] {
            for d in [-0.055, 0., 0.085, 0.15] {
                let q = at(w, d);
                let h = self.top(q, y + 0.13)?;
                if (h - y).abs() > 0.21 || !self.open(q, h + 0.005, h + 0.92) {
                    return None;
                }
                top = top.max(h);
            }
        }
        for side in [-1., 1.] {
            for d in if ground {
                [-0.17, -0.06]
            } else {
                [-0.02, 0.08]
            } {
                let q = at(side * 0.255, d);
                if !self.open(q, top + 0.035, top + 0.44) {
                    return None;
                }
            }
        }
        seat.center[1] = top;
        Some(seat)
    }

    /// Evaluate once per accepted anchor, not per frame. The same static scene
    /// is available to observers, so no per-bone network messages are needed.
    pub fn patch(&self, [x, y, z, yaw]: [f32; 4], ground: bool) -> ContactPatch {
        let f = Vec2::new(yaw.sin(), yaw.cos());
        let sample = |w: f32, d: f32| {
            let p = (Vec2::new(x, z) - f.perp() * w + f * d).to_array();
            self.contact_height(p, y + 0.04).map(|h| h - y)
        };
        let hips = [-0.16, 0., 0.16]
            .into_iter()
            .flat_map(|w| [-0.04, 0., 0.11].map(|d| sample(w, d)))
            .flatten()
            .reduce(f32::max)
            .unwrap_or(0.)
            .clamp(-0.03, 0.04);
        let palms = [-1., 1.].map(|side| {
            let depth = if ground { -0.16 } else { 0. };
            [0.225, 0.265, 0.305]
                .into_iter()
                .flat_map(|w| [depth, depth + 0.06, depth + 0.12].map(|d| sample(w * side, d)))
                .flatten()
                .reduce(f32::max)
                .unwrap_or(hips)
                .clamp(-0.08, 0.04)
        });
        let feet = [-0.2, 0.2]
            .into_iter()
            .flat_map(|w| [0.32, 0.47, 0.65, 0.79].map(|d| sample(w, d)))
            .flatten()
            .reduce(f32::max);
        ContactPatch { hips, palms, feet }
    }
}

#[test]
fn cap_above_deck_and_grass_above_stone() {
    let mut s = Supports::default();
    let base = vec![vec![[-2., -2.], [2., -2.], [2., 0.], [-2., 0.]]];
    s.insert(base.clone(), -1., 0., true);
    s.insert_surface(base, 0., 0.015, true, Material::Grass);
    assert_eq!(s.contact_height([0., -1.], 1.), Some(0.));
    s.insert_span([-2., 0.], [2., 0.], 0.32, 0.01, 0.02, 0.11);
    let seat = EdgeSeat {
        center: [0., 0., -0.06],
        yaw: 0.,
        approach: [0., 0., -0.35],
    };
    assert_eq!(s.fit(seat, false).unwrap().center[1], 0.11);
    assert_eq!(s.patch([0., 0.11, -0.06, 0.], false).palms, [0.; 2]);
    s.insert_span([0.21, 0.], [0.32, 0.], 0.08, 0., 0.11, 0.3);
    assert!(s.fit(seat, false).is_none());
}

/// Oriented rigid detail shared by contact queries and the movement solver.
/// Architectural trim is solid even if its top cannot be used as a seat.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Block {
    pub center: [f32; 3],
    pub size: [f32; 3],
    pub yaw: f32,
}
impl Supports {
    pub fn insert_block(
        &mut self,
        body: Block,
        material: Material,
        usable: bool,
        blocks_motion: bool,
    ) {
        let [x, y, z] = body.center;
        let [w, h, d] = body.size;
        if !body.size.iter().all(|v| v.is_finite() && *v > 0.) {
            return;
        }
        let (s, c) = body.yaw.sin_cos();
        let rect = [(-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5)]
            .map(|(u, v)| [x + c * w * u + s * d * v, z - s * w * u + c * d * v]);
        let id = self.faces.len();
        self.insert_surface(
            vec![rect.to_vec()],
            y - h * 0.5,
            y + h * 0.5,
            usable,
            material,
        );
        if blocks_motion {
            if let Some(f) = self.faces.get_mut(id) {
                f.obstacle = Some(body)
            }
        }
    }

    /// Visit each solid detail once over a swept local box. No allocations.
    pub fn visit_blocks(&self, min: [f32; 3], max: [f32; 3], mut emit: impl FnMut(Block)) {
        self.visit_faces(min, max, |f| {
            if let Some(body) = f.obstacle {
                emit(body)
            }
        });
    }

    fn visit_faces(&self, min: [f32; 3], max: [f32; 3], mut emit: impl FnMut(&Face)) {
        if !(0..3).all(|i| min[i].is_finite() && max[i].is_finite() && min[i] <= max[i]) {
            return;
        }
        let lo = Vec2::new(min[0], min[2]);
        let hi = Vec2::new(max[0], max[2]);
        let (x, z) = key(lo);
        let (u, v) = key(hi);
        let mut visit = |f: &Face| {
            if f.top > min[1] && f.bottom < max[1] && f.hi.cmpge(lo).all() && f.lo.cmple(hi).all() {
                emit(f)
            }
        };
        if u.saturating_sub(x) > 40 || v.saturating_sub(z) > 40 {
            self.faces.iter().for_each(visit);
            return;
        }
        for i in x..=u {
            for j in z..=v {
                if let Some(cell) = self.cells.get(&(i, j)) {
                    for &id in cell {
                        let f = &self.faces[id];
                        if key(f.lo.max(lo)) == (i, j) {
                            visit(f)
                        }
                    }
                }
            }
        }
        for &id in &self.large {
            visit(&self.faces[id])
        }
    }
}
#[test]
fn a_ledge_can_block_a_body_but_not_a_shorter_one() {
    let mut s = Supports::default();
    let stone = Block {
        center: [0., 1.5, 0.],
        size: [3., 0.2, 0.6],
        yaw: 0.7,
    };
    s.insert_block(stone, Material::Rigid, false, true);
    assert!(!s.open([0., 0.], 0., 1.7));
    assert_eq!(s.top([0., 0.], 2.), Some(1.6));
    for (height, n) in [(1.2, 0), (1.7, 1)] {
        let mut count = 0;
        s.visit_blocks([-1., 0., -1.], [1., height, 1.], |b| {
            assert_eq!(b, stone);
            count += 1
        });
        assert_eq!(count, n)
    }
}

impl Block {
    /// Horizontal distance to the closest point on the oriented rectangle.
    pub fn clearance(self, p: [f32; 2]) -> f32 {
        let (s, c) = self.yaw.sin_cos();
        let d = Vec2::new(p[0] - self.center[0], p[1] - self.center[2]);
        let local = Vec2::new(c * d.x - s * d.y, s * d.x + c * d.y);
        (local.abs() - 0.5 * Vec2::new(self.size[0], self.size[2]))
            .max(Vec2::ZERO)
            .length()
    }
}

impl Supports {
    /// Additional lift under a rotated footprint above the navigation floor.
    /// Use the full sole, including its corners. Smooth before contact, never
    /// through the step. Ignore walls and ceilings above the allowed step.
    pub fn step_lift(
        &self,
        sole: [f32; 3],
        yaw: f32,
        half: Vec2,
        floor: f32,
        step: f32,
        margin: f32,
    ) -> f32 {
        let [x, y, z] = sole;
        let pad = margin.max(0.001);
        let (s, c) = yaw.sin_cos();
        let extent = Vec2::new(
            c.abs() * half.x + s.abs() * half.y,
            s.abs() * half.x + c.abs() * half.y,
        ) + Vec2::splat(pad);
        let center = Vec2::new(x, z);
        let project = |p: Vec2| {
            let v = p - center;
            Vec2::new(c * v.x - s * v.y, s * v.x + c * v.y)
        };
        let mut lift = 0f32;
        self.visit_faces(
            [x - extent.x, floor, z - extent.y],
            [x + extent.x, floor + step, z + extent.y],
            |f| {
                let top = (f.top - f.material.sink()).max(f.bottom);
                if f.top > floor + step || top <= y + lift {
                    return;
                }
                let mut gap = if f.contains(center) { 0. } else { pad };
                if gap > 0. {
                    // A segment intersects the sole iff its projections overlap
                    // on the two shoe axes and on the segment normal.
                    for ring in &f.rings {
                        for edge in ring.windows(2) {
                            let a = project(edge[0]);
                            let b = project(edge[1]);
                            let d =
                                ((a + b).abs() * 0.5 - (b - a).abs() * 0.5 - half).max_element();
                            if d >= gap {
                                continue;
                            }
                            let n = (b - a).perp().normalize_or_zero();
                            let separation = n.dot(a).abs() - n.abs().dot(half);
                            gap = gap.min(d.max(separation).max(0.));
                            if gap == 0. {
                                break;
                            }
                        }
                    }
                }
                let t = 1. - gap / pad;
                lift = lift.max((top - y) * t * t * (3. - 2. * t));
            },
        );
        lift
    }
}

#[test]
fn step_uses_the_whole_boot_and_respects_holes_and_height() {
    let mut m = Supports::default();
    m.insert_span([-1., 0.], [1., 0.], 0.1, 0., 0., 0.11);
    m.insert_span([-1., 0.], [1., 0.], 0.8, 0., 0.3, 1.);
    let lift = |z, y, r| m.step_lift([0., y, z], r, Vec2::new(0.08, 0.16), 0., 0.16, 0.08);
    assert!((lift(0.20, 0.02, 0.) - 0.09).abs() < 1e-5);
    assert!(lift(0.20, 0.02, std::f32::consts::FRAC_PI_2) < 0.01);
    assert_eq!(lift(0., 0.12, 0.), 0.);
    assert_eq!(lift(0.31, 0., 0.), 0.);
    let ring = |r: f32| vec![[-r, -r], [r, -r], [r, r], [-r, r]];
    m.insert(vec![ring(2.), ring(1.)], 0., 0.15, true);
    assert_eq!(
        m.step_lift([0., 0., 0.55], 0.4, Vec2::splat(0.10), 0., 0.17, 0.04),
        0.
    );
    let wall = Block {
        center: [1., 1., 1.],
        size: [0.2, 0.3, 0.8],
        yaw: std::f32::consts::FRAC_PI_2,
    };
    assert!((wall.clearance([1.8, 1.]) - 0.4).abs() < 1e-5);
}

impl Supports {
    /// A rigid boot needs a tread under both load-bearing pads. A narrow
    /// overlap at a riser is resolved sideways before lifting the ankle.
    /// Return a displacement in the actor's local axes, in metres.
    pub fn foot_plant(
        &self,
        sole: [f32; 3],
        yaw: f32,
        half: Vec2,
        floor: f32,
        step: f32,
        swing: f32,
    ) -> glam::Vec3 {
        use glam::Vec3;
        let [x, y, z] = sole;
        let center = Vec2::new(x, z);
        let (s, c) = yaw.sin_cos();
        let world = |d: Vec2| Vec2::new(c * d.x + s * d.y, c * d.y - s * d.x);
        let local = |d: Vec2| Vec2::new(c * d.x - s * d.y, c * d.y + s * d.x);
        let radius = half.length() + 0.006;
        let low = floor - step;
        let high = floor + step;
        // Most steps are on the ordinary navigation floor. Avoid point
        // queries against large terrain polygons unless a local edge exists.
        let mut relief = false;
        self.visit_faces(
            [x - radius, low, z - radius],
            [x + radius, high, z + radius],
            |face| {
                if face.top <= high && (face.top - floor).abs() > 0.035 {
                    relief = true;
                }
            },
        );
        if !relief {
            return Vec3::ZERO;
        }
        let height = |p: Vec2| {
            let mut best = low;
            for face in self.at(p) {
                let h = (face.top - face.material.sink()).max(face.bottom);
                if h > best && face.top <= high && face.contains(p) {
                    best = h;
                }
            }
            if best > low {
                best
            } else {
                floor
            }
        };
        let base = height(center);
        let mut shift = Vec2::ZERO;
        // Probe heel and ball inside the bevel, leaving space for a toe
        // overhang when the tread is shorter than the shoe.
        for pad in [
            Vec2::Y * half.y * 0.77,
            -Vec2::Y * half.y * 0.77,
            Vec2::X * half.x * 0.58,
            -Vec2::X * half.x * 0.58,
        ] {
            if height(center + world(pad + shift)) >= base - 0.04 {
                continue;
            }
            let mut range = [0., 1.];
            for _ in 0..5 {
                let t = (range[0] + range[1]) * 0.5;
                if height(center + world(shift + pad * t)) < base - 0.04 {
                    range[1] = t;
                } else {
                    range[0] = t;
                }
            }
            shift -= pad * (1. - range[0]);
        }
        // At a riser, move the entire toe box clear. The normal comes from
        // the closest boundary, including rotated steps and holes. Recheck
        // the adjacent segment at corners and curved joints.
        for _ in 0..3 {
            let p = center + world(shift);
            let mut best = Vec2::ZERO;
            self.visit_faces(
                [p.x - radius, base + 0.035, p.y - radius],
                [p.x + radius, high + step, p.y + radius],
                |f| {
                    if f.top > high + step || f.bottom > base + step || f.contains(p) {
                        return;
                    }
                    let mut nearest = Vec2::splat(radius);
                    for ring in &f.rings {
                        for edge in ring.windows(2) {
                            let v = edge[1] - edge[0];
                            let t = ((p - edge[0]).dot(v) / v.length_squared().max(1e-12))
                                .clamp(0., 1.);
                            let d = p - (edge[0] + v * t);
                            if d.length_squared() < nearest.length_squared() {
                                nearest = d;
                            }
                        }
                    }
                    let n = local(nearest).normalize_or_zero();
                    let overlap = half.dot(n.abs()) + 0.004 - nearest.length();
                    if overlap > best.length() {
                        best = n * overlap;
                    }
                },
            );
            if best.length_squared() < 1e-8 {
                break;
            }
            shift = (shift + best).clamp_length_max(radius);
        }
        let swing = swing.clamp(0., 1.);
        let blend = ((swing - 0.25) / 0.65).clamp(0., 1.);
        shift *= 1. - blend * blend * (3. - 2. * blend);
        let p = center + world(shift);
        // A swing must clear the entire sole. Only anticipate an upcoming
        // nosing during recovery, never while standing next to the edge.
        let ground = height(p);
        let stance = ground - y;
        let mut dy = stance * (1. - swing) + swing * (ground - floor);
        let clearance = self.step_lift(
            [p.x, y + dy, p.y],
            yaw,
            half,
            ground,
            step,
            0.001 + swing * 0.085,
        );
        dy += clearance;
        Vec3::new(shift.x, dy, shift.y)
    }
}

#[test]
fn toe_only_contact_replants_below_the_lip() {
    let mut m = Supports::default();
    m.insert_span([-1., 0.], [1., 0.], 2., 0., -0.4, 0.);
    m.insert_span([-1., 0.25], [1., 0.25], 0.32, 0., 0., 0.11);
    let boot = Vec2::new(0.09, 0.15);
    for yaw in [0., 0.25, std::f32::consts::PI] {
        let d = m.foot_plant([0., 0.017, 0.], yaw, boot, 0., 0.22, 0.);
        assert!((d.y + 0.017).abs() < 0.001, "{d:?}");
        let (s, c) = yaw.sin_cos();
        assert!(c * d.z - s * d.x + c.abs() * boot.y + s.abs() * boot.x <= 0.09);
    }
    let d = m.foot_plant([0., 0.017, 0.14], 0., boot, 0., 0.22, 0.);
    assert!(d.z > 0.05 && (d.y - 0.093).abs() < 0.001, "{d:?}");
}

#[test]
fn contacts_reach_lower_treads_and_keep_clear_of_the_next_riser() {
    let mut m = Supports::default();
    for i in -2..=2 {
        let z = i as f32 * 0.28;
        m.insert_span([-1., z], [1., z], 0.28, 0., -1., i as f32 * 0.18);
    }
    for z in [-0.26, -0.17, 0.03, 0.11, 0.21] {
        let d = m.foot_plant([0., 0.017, z], 0., Vec2::new(0.09, 0.15), 0., 0.22, 0.);
        let k = (z / 0.28).round();
        assert!((0.017 + d.y - 0.18 * k).abs() < 0.002, "{z} {d:?}");
        assert!((z + d.z - 0.28 * k).abs() < 0.033, "{z} {d:?}");
    }
}

#[cfg(feature = "queries")]
impl Supports {
    /// Recognize successive rectangular treads in the existing geometry,
    /// independent of world axes or any authored stair identifier.
    pub fn stair_stride(
        &self,
        [x, floor, z]: [f32; 3],
        yaw: f32,
        step: f32,
        sole_base: f32,
    ) -> Option<engine_animation::animation::StairStride> {
        let center = Vec2::new(x, z);
        let (s, c) = yaw.sin_cos();
        let mut result = None;
        let mut nearest = step;
        for f in self.at(center) {
            if (f.top - floor).abs() >= nearest
                || f.obstacle.is_some()
                || f.rings.len() != 1
                || f.rings[0].len() != 5
            {
                continue;
            }
            let q = &f.rings[0];
            let (a, b) = (q[1] - q[0], q[3] - q[0]);
            let (short, long) = if a.length_squared() < b.length_squared() {
                (a, b)
            } else {
                (b, a)
            };
            let depth = short.length();
            if !(0.24..=0.53).contains(&depth)
                || long.length() < 0.65
                || short.dot(long).abs() > 0.001
                || !f.contains(center)
            {
                continue;
            }
            let axis = short / depth;
            if axis.dot(Vec2::new(s, c)).abs() < 0.90 {
                continue;
            }
            let middle = (q[0] + q[2]) * 0.5;
            let sample = |sign: f32| {
                let p = middle + sign * short;
                self.contact_height(p.to_array(), f.top + step)
                    .map(|h| h - f.top)
                    .filter(|h| h.abs() <= step)
                    .unwrap_or(0.)
            };
            let (a, b) = (sample(-1.), sample(1.));
            if a * b > 0.001 || a.abs().max(b.abs()) < 0.08 {
                continue;
            }
            let (uphill, down, up) = if a < b { (axis, -a, b) } else { (-axis, -b, a) };
            let run = (center - middle).dot(uphill);
            // Only one neighbour needs to be a matching tread. The other
            // can be the landing, at a slightly different height or depth.
            let peer = |sign: f32, rise: f32| {
                if rise < 0.08 {
                    return None;
                }
                let other = middle + uphill * depth * sign;
                self.at(other).find_map(|g| {
                    if g.rings.len() != 1
                        || g.rings[0].len() != 5
                        || ((g.top - f.top) * sign - rise).abs() > 0.006
                    {
                        return None;
                    }
                    let r = &g.rings[0];
                    let span = (r[1] - r[0]).dot(axis).abs() + (r[3] - r[0]).dot(axis).abs();
                    let pitch = ((r[0] + r[2]) * 0.5 - middle).dot(uphill).abs();
                    ((span - depth).abs() < 0.01
                        && (pitch - depth).abs() < 0.01
                        && g.contains(other))
                    .then_some((pitch, rise))
                })
            };
            let Some((depth, rise)) = peer(-1., down).or_else(|| peer(1., up)) else {
                continue;
            };
            nearest = (f.top - floor).abs();
            result = Some(engine_animation::animation::StairStride {
                uphill: Vec2::new(c * uphill.x - s * uphill.y, s * uphill.x + c * uphill.y),
                depth,
                progress: (run / depth + 0.5).clamp(0., 1.),
                height: f.top - floor,
                down: down.max(0.),
                up: up.max(0.),
                right_support: (f.top / rise + 0.5001).floor() as i32 % 2 == 0,
                sole_base,
            });
        }
        result
    }
}

#[test]
#[cfg(feature = "queries")]
fn repeated_treads_share_a_phase_in_both_directions() {
    let mut m = Supports::default();
    m.insert_span([-1., 0.], [1., 0.], 0.302, 0., -1., 0.);
    assert!(m.stair_stride([0., 0., 0.], 0., 0.22, 0.).is_none());
    for i in 1..=4 {
        let z = i as f32 * 0.3;
        m.insert_span([-1., z], [1., z], 0.302, 0., -1., 0.18 * i as f32);
    }
    for angle in [0., std::f32::consts::PI] {
        let sample = |z, y| m.stair_stride([0., y, z], angle, 0.22, 0.).unwrap();
        let a = sample(0.30, 0.18);
        let b = sample(0.60, 0.36);
        assert!((a.depth - 0.30).abs() < 1e-4 && (a.progress - 0.5).abs() < 1e-4);
        assert_ne!(a.right_support, b.right_support);
        assert!((a.uphill.y - angle.cos()).abs() < 1e-4);
    }
    assert!(m
        .stair_stride([0., 0.18, 0.3], std::f32::consts::FRAC_PI_2, 0.22, 0.)
        .is_none());
}
