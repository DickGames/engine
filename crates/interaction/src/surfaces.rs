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
