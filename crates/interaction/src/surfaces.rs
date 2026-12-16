//! Static support polygons with optional walking gradients. Index once per loaded space.
//! Queries never depend on a render mesh, camera, or visual LOD.
mod platform;
use crate::seating::EdgeSeat;
use glam::Vec2;
pub use platform::Footing;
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
    grade: Vec2,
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
    fn walk_top(&self, p: Vec2) -> f32 {
        let tilt = self.grade.dot(p - (self.lo + self.hi) * 0.5);
        (self.top - self.material.sink()).max(self.bottom) + tilt
    }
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

    /// Supply the visual walking plane at the centre of the polygon bounds,
    /// with height derivatives along world X and Z. Other queries retain
    /// the navigation slab (e.g. a discretized ramp in a height map).
    pub fn insert_graded_surface(
        &mut self,
        rings: Vec<Vec<[f32; 2]>>,
        bottom: f32,
        top: f32,
        usable: bool,
        material: Material,
        grade: Vec2,
    ) {
        if !grade.is_finite() {
            return;
        }
        let id = self.faces.len();
        self.insert_surface(rings, bottom, top, usable, material);
        if let Some(f) = self.faces.get_mut(id) {
            f.grade = grade;
        }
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
            grade: Vec2::ZERO,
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
                        if !(0.20..=0.72).contains(&dist) || (p - lip).dot(n) < dist * 0.50 {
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

    /// Project feet onto nearby polygon edges, including holes and non-walkable tops.
    /// Emits inward XZ normal, reach and contact height, nearest first. Duplicate
    /// cells are collapsed before the caller performs expensive stance tests.
    pub fn nearby_lips(
        &self,
        [x, y, z]: [f32; 3],
        reach: f32,
        step: f32,
        rise: f32,
    ) -> Vec<([f32; 2], f32, f32)> {
        const INSET: f32 = 0.22;
        let mut lips = Vec::new();
        let p = Vec2::new(x, z);
        self.visit_faces(
            [x - reach, y + step, z - reach],
            [x + reach, y + rise, z + reach],
            |face| {
                if face.top > y + rise || face.grade.length_squared() > 0.04 {
                    return;
                }
                for ring in &face.rings {
                    for edge in ring.windows(2) {
                        let tangent = edge[1] - edge[0];
                        let len_sq = tangent.length_squared();
                        if len_sq < 1e-10 {
                            continue;
                        }
                        let t = (p - edge[0]).dot(tangent) / len_sq;
                        if (0.0..=1.).contains(&t) {
                            let q = edge[0] + t * tangent;
                            let d = q.distance(p);
                            if (0.025..=reach).contains(&d) {
                                let n = (q - p) / d;
                                let h = face.walk_top(q);
                                if h > y + step
                                    && h <= y + rise
                                    && face.contains(q + n * 0.012)
                                    && !face.contains(q - n * 0.012)
                                {
                                    lips.push((n.to_array(), d, h));
                                }
                            }
                        }
                        if !face.usable {
                            continue;
                        }
                        let len = len_sq.sqrt();
                        if len < INSET * 2. {
                            continue;
                        }
                        let dir = tangent / len;
                        let s = (p - edge[0]).dot(dir);
                        if (INSET..=len - INSET).contains(&s) {
                            continue;
                        }
                        let q = edge[0] + dir * s.clamp(INSET, len - INSET);
                        let d = q.distance(p);
                        if !(0.025..=reach + INSET).contains(&d) {
                            continue;
                        }
                        let n = (q - p) / d;
                        let h = face.walk_top(q);
                        if !(h > y + step && h <= y + rise) {
                            continue;
                        }
                        let mut inward = dir.perp();
                        if !face.contains(q + inward * 0.012) || face.contains(q - inward * 0.012) {
                            inward = -inward;
                            if !face.contains(q + inward * 0.012)
                                || face.contains(q - inward * 0.012)
                            {
                                continue;
                            }
                        }
                        if n.dot(inward) < 0.20
                            || !face.contains(q + n * 0.012)
                            || face.contains(q - n * 0.012)
                            || face.contains(p.lerp(q, 0.5))
                        {
                            continue;
                        }
                        let fits = [-0.21, 0., 0.21].into_iter().all(|w| {
                            let sample = q + dir * w;
                            face.contains(sample + inward * 0.035)
                                && face.contains(sample + inward * 0.25)
                                && self.open(
                                    (sample + inward * 0.18).to_array(),
                                    h + 0.035,
                                    h + 1.1,
                                )
                        });
                        if fits {
                            // The closest edge point can send a diagonal step across
                            // the far edge of a shallow tread. Also aim nearer the
                            // corner, then let the planner test both bootprints.
                            for inset in [INSET, 0.15, 0.085, 0.035] {
                                let target = edge[0] + dir * s.clamp(inset, len - inset);
                                let d = target.distance(p);
                                if !(0.025..=reach).contains(&d) {
                                    continue;
                                }
                                let n = (target - p) / d;
                                if n.dot(inward) >= 0.20
                                    && face.contains(target + n * 0.012)
                                    && !face.contains(target - n * 0.012)
                                {
                                    lips.push((n.to_array(), d, face.walk_top(target)));
                                }
                            }
                        }
                    }
                }
            },
        );
        lips.sort_by(|a, b| a.1.total_cmp(&b.1).then(b.2.total_cmp(&a.2)));
        lips.dedup();
        lips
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
        self.outside(p).length()
    }

    /// Smallest horizontal correction for a disk already clipping a face or corner.
    /// A center inside the solid has no unambiguous outward normal.
    pub fn separation(self, p: [f32; 2], radius: f32) -> [f32; 2] {
        let d = self.outside(p);
        let (s, c) = self.yaw.sin_cos();
        let push = d.normalize_or_zero() * (radius - d.length()).max(0.);
        [c * push.x + s * push.y, -s * push.x + c * push.y]
    }

    fn outside(self, p: [f32; 2]) -> Vec2 {
        let (s, c) = self.yaw.sin_cos();
        let d = Vec2::new(p[0] - self.center[0], p[1] - self.center[2]);
        let local = Vec2::new(c * d.x - s * d.y, s * d.x + c * d.y);
        (local.abs() - 0.5 * Vec2::new(self.size[0], self.size[2])).max(Vec2::ZERO) * local.signum()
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
                if f.grade != Vec2::ZERO || f.top > floor + step || top <= y + lift {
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
        if !self.has_relief(center, half.length() + 0.006, floor, step) {
            return Vec3::ZERO;
        }
        self.plant([x, y, z], yaw, half, floor, step, swing).0
    }
    fn plant(
        &self,
        [x, y, z]: [f32; 3],
        yaw: f32,
        half: Vec2,
        floor: f32,
        step: f32,
        swing: f32,
    ) -> (glam::Vec3, Vec2) {
        use glam::Vec3;
        let center = Vec2::new(x, z);
        let (s, c) = yaw.sin_cos();
        let world = |d: Vec2| Vec2::new(c * d.x + s * d.y, c * d.y - s * d.x);
        let local = |d: Vec2| Vec2::new(c * d.x - s * d.y, c * d.y + s * d.x);
        let radius = half.length() + 0.006;
        let high = floor + step;
        // A pad bridges hairline gaps between pieces of the same support.
        let height = |p: Vec2| {
            let (h, grade) = self.walk_surface(p, floor, step);
            if grade != Vec2::ZERO {
                return h;
            }
            h + self.step_lift([p.x, h, p.y], yaw, Vec2::splat(0.014), h, 0.04, 0.001)
        };
        let base = height(center);
        let grade = self.walk_surface(center, floor, step).1;
        let drop = |v: Vec2| {
            let d = world(v);
            base + grade.dot(d) - height(center + d)
        };
        let mut shift = Vec2::ZERO;
        // Probe heel and ball inside the bevel, leaving space for a toe
        // overhang when the tread is shorter than the shoe.
        for pad in [
            Vec2::Y * half.y * 0.77,
            -Vec2::Y * half.y * 0.77,
            Vec2::X * half.x * 0.58,
            -Vec2::X * half.x * 0.58,
        ] {
            if drop(pad + shift) <= 0.025 {
                continue;
            }
            let mut range = [0., 1.];
            for _ in 0..5 {
                let t = (range[0] + range[1]) * 0.5;
                if drop(shift + pad * t) > 0.025 {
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
                [p.x - radius, base + 0.025, p.y - radius],
                [p.x + radius, high + step, p.y + radius],
                |f| {
                    if f.grade != Vec2::ZERO
                        || f.top > high + step
                        || f.bottom > base + step
                        || f.contains(p)
                    {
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
        let grade = if p == center {
            grade
        } else {
            self.walk_surface(p, floor, step).1
        };
        let ground = height(p);
        let stance = ground - y;
        let mut dy = stance + swing * 0.085;
        let clearance = self.step_lift(
            [p.x, y + dy, p.y],
            yaw,
            half,
            ground,
            step,
            0.001 + swing * 0.085,
        );
        dy += clearance;
        (Vec3::new(shift.x, dy, shift.y), local(grade))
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

/// Ground sampled along the travel axis, independent of the number,
/// shape and orientation of the faces forming the path.
#[cfg(feature = "queries")]
struct GroundProfile {
    heights: [f32; 17],
    axis: Vec2,
}
#[cfg(feature = "queries")]
impl GroundProfile {
    const PITCH: f32 = 0.055;
    fn floor_at(&self, offset: Vec2) -> f32 {
        let i = (offset.dot(self.axis) / Self::PITCH).round().clamp(-8., 8.) as i32;
        self.heights[(8 + i) as usize]
    }
    fn lead(&self) -> Vec2 {
        // Bias the step uphill. A boot projecting in front of the ankle
        // needs more room on descent than on ascent.
        let grade = (3..=5)
            .map(|i| self.heights[8 + i] - self.heights[8 - i])
            .sum::<f32>()
            / (24. * Self::PITCH);
        self.axis * (grade * 0.24).clamp(-0.14, 0.04)
    }
    fn body_height(&self) -> f32 {
        // Keep the pelvis below the smoothed path on steep ground.
        // Compare windows, not endpoints that can jump across a ledge.
        let mid = &self.heights[3..14];
        let mean = mid.iter().sum::<f32>() / mid.len() as f32;
        mean - ((mid[0] + mid[1] + mid[2]) - (mid[8] + mid[9] + mid[10])).abs() * 0.155
    }
}
impl Supports {
    fn has_relief(&self, center: Vec2, r: f32, floor: f32, step: f32) -> bool {
        let [x, z] = center.to_array();
        let mut relief = false;
        self.visit_faces(
            [x - r, floor - step, z - r],
            [x + r, floor + step, z + r],
            |f| {
                if f.top <= floor + step && (f.grade != Vec2::ZERO || (f.top - floor).abs() > 0.035)
                {
                    relief = true;
                }
            },
        );
        relief
    }
    fn walk_surface(&self, p: Vec2, floor: f32, step: f32) -> (f32, Vec2) {
        self.at(p)
            .filter_map(|f| {
                let h = f.walk_top(p);
                (h >= floor - step && h <= floor + step && f.contains(p)).then_some((h, f.grade))
            })
            .max_by(|a, b| a.0.total_cmp(&b.0))
            .unwrap_or((floor, Vec2::ZERO))
    }

    #[cfg(feature = "queries")]
    fn ground_profile(
        &self,
        [x, floor, z]: [f32; 3],
        yaw: f32,
        heading: f32,
        step: f32,
    ) -> Option<GroundProfile> {
        let origin = Vec2::new(x, z);
        let (s, c) = (yaw + heading).sin_cos();
        let axis = Vec2::new(s, c);
        if !self.has_relief(origin, 0.58, floor, step) {
            return None;
        }
        let sample = |p, previous| self.walk_surface(p, previous, step).0;
        // March outwards so a boot may reach across multiple height changes,
        // while any individual discontinuity must still be traversable.
        let mut heights = [sample(origin, floor); 17];
        for sign in [-1, 1] {
            for i in 1..=8 {
                let k = 8 + sign * i;
                heights[k as usize] = sample(
                    origin + axis * (sign * i) as f32 * GroundProfile::PITCH,
                    heights[(k - sign) as usize],
                );
            }
        }
        Some(GroundProfile {
            heights,
            axis: Vec2::new(heading.sin(), heading.cos()),
        })
    }
}

#[cfg(feature = "queries")]
impl Supports {
    /// Adapt both feet to the same collision index, without changing the
    /// walk clock. Supply the motor position and the visual origin Y
    /// (including gait lowering, minus the desired sole clearance).
    pub fn fit_walk<const N: usize>(
        &self,
        rig: &crate::animation::Rig<N>,
        pose: &mut crate::animation::Pose,
        [x, floor, z]: [f32; 3],
        yaw: f32,
        origin_y: f32,
        step: f32,
    ) {
        use glam::Vec3;
        let (s, c) = yaw.sin_cos();
        let moving = pose.follows_ground();
        let run = pose.run;
        let profile = moving
            .then(|| self.ground_profile([x, floor, z], yaw, pose.stride_yaw, step))
            .flatten();
        let rise = profile
            .as_ref()
            .map(|g| (g.body_height() - floor) * pose.weight);
        let lead = profile
            .as_ref()
            .map_or(Vec2::ZERO, |g| g.lead() * pose.weight);
        let lead = Vec3::new(lead.x, 0., lead.y);
        rig.fit_steps(pose, rise, |p, half, swing| {
            let p = p + lead;
            let sole = [x + c * p.x + s * p.z, p.y + origin_y, z - s * p.x + c * p.z];
            if profile.is_none()
                && !self.has_relief(
                    Vec2::new(sole[0], sole[2]),
                    half.length() + 0.006,
                    floor,
                    step,
                )
            {
                return (Vec3::ZERO, Vec2::ZERO);
            }
            let local_floor = profile
                .as_ref()
                .map_or(floor, |g| g.floor_at(Vec2::new(p.x, p.z)));
            let (offset, grade) = self.plant(sole, yaw, half, local_floor, step, swing);
            (lead + offset + Vec3::Y * (0.16 * run * swing), grade)
        });
    }
}

#[test]
fn a_cross_slope_matches_the_plane_in_shoe_space() {
    let mut map = Supports::default();
    map.insert_graded_surface(
        vec![vec![[-2., -2.], [2., -2.], [2., 2.], [-2., 2.]]],
        -1.,
        0.,
        true,
        Material::Rigid,
        Vec2::new(0.2, -0.1),
    );
    let (offset, gradient) = map.plant(
        [0.4, 0., 0.1],
        std::f32::consts::FRAC_PI_2,
        Vec2::new(0.09, 0.16),
        0.,
        0.22,
        0.,
    );
    assert!(offset.distance(glam::Vec3::Y * 0.07) < 1e-5);
    assert!(gradient.distance(Vec2::new(0.1, 0.2)) < 1e-5);
    assert_eq!(map.top([0.4, 0.1], 0.22), Some(0.));
}

#[test]
#[cfg(feature = "queries")]
fn uneven_contours_preserve_support_in_both_directions() {
    let mut map = Supports::default();
    // Overlapping polygons, unequal rises and nonparallel lips.
    for (z, h, bend) in [
        (-2., 0., 0.),
        (-0.35, 0.13, 0.04),
        (0.01, 0.32, -0.06),
        (0.48, 0.41, 0.08),
    ] {
        map.insert(
            vec![vec![
                [-1., z - bend],
                [0., z],
                [1., z - bend],
                [1., 2.],
                [-1., 2.],
            ]],
            -1.,
            h,
            true,
        );
    }
    for yaw in [0., std::f32::consts::PI] {
        let profile = map
            .ground_profile([0., 0.13, -0.08], yaw, 0., 0.22)
            .unwrap();
        let sign = yaw.cos();
        assert_eq!(profile.floor_at(Vec2::Y * sign * 0.3), 0.32);
        assert_eq!(profile.floor_at(-Vec2::Y * sign * 0.4), 0.);
        for (z, h) in [(-0.44, 0.), (-0.1, 0.13), (0.09, 0.32), (0.5, 0.41)] {
            let half = Vec2::new(0.08, 0.14);
            let d = map.foot_plant([0.12, 0., z], yaw, half, h, 0.22, 0.);
            assert!((d.y - h).abs() < 0.002, "{d:?}");
            for pad in [-0.1, 0.1] {
                assert_eq!(
                    map.top([0.12 + d.x * sign, z + d.z * sign + pad], 0.6),
                    Some(h)
                );
            }
        }
    }
}

#[test]
fn nearby_lip_uses_rotated_solid_even_without_a_standing_surface() {
    let mut map = Supports::default();
    let yaw = 0.61_f32;
    let (s, c) = yaw.sin_cos();
    map.insert_block(
        Block {
            center: [0., 0.4, 0.],
            size: [0.2, 0.8, 4.],
            yaw,
        },
        Material::Rigid,
        false,
        false,
    );
    let lips = map.nearby_lips([0.5 * c, 0., -0.5 * s], 0.55, 0.22, 1.25);
    assert_eq!(lips.len(), 1);
    let ([x, z], d, h) = lips[0];
    assert!((d - 0.4).abs() < 0.001 && (h - 0.8).abs() < 0.001);
    assert!((x + c).hypot(z - s) < 0.001);
    assert!(map.nearby_lips([c, 0., -s], 0.55, 0.22, 1.25).is_empty());
}

#[test]
fn nearby_lips_offers_oblique_inset_near_corner_and_respects_bounds() {
    let bench = Block {
        center: [0., 0.26, 0.],
        size: [2.0, 0.52, 0.60],
        yaw: 0.,
    };
    let mut map = Supports::default();
    map.insert_block(bench, Material::Rigid, true, true);

    // Near end within edge projection: keeps straight-in and adds oblique inset.
    let near_end = [0.95, 0., -0.55];
    let lips = map.nearby_lips(near_end, 0.55, 0.22, 1.25);
    assert_eq!(lips.len(), 4);
    let ([sx, sz], sd, sh) = lips[0];
    assert!((sd - 0.25).abs() < 1e-4 && (sh - 0.52).abs() < 1e-4);
    assert!(sx.abs() < 1e-4 && sz > 0.99);
    let ([ox, oz], od, oh) = *lips.last().unwrap();
    assert!((od - 0.17_f32.hypot(0.25)).abs() < 1e-3 && (oh - 0.52).abs() < 1e-4);
    let inset_x = near_end[0] + ox * od;
    let inset_z = near_end[2] + oz * od;
    assert!((inset_x - 0.78).abs() < 1e-3 && (inset_z + 0.30).abs() < 1e-3);

    // Oblique corner approach outside both face projections.
    let corner = [1.18, 0., -0.52];
    let oblique = map.nearby_lips(corner, 0.55, 0.22, 1.25);
    assert_eq!(oblique.len(), 8);
    let ([nx, nz], nd, nh) = *oblique
        .iter()
        .find(|(n, d, _)| (corner[0] + n[0] * d - 0.78).abs() < 1e-3)
        .unwrap();
    assert!((nd - 0.40_f32.hypot(0.22)).abs() < 1e-3 && (nh - 0.52).abs() < 1e-4);
    assert!((corner[0] + nx * nd - 0.78).abs() < 1e-3);
    assert!((corner[2] + nz * nd + 0.30).abs() < 1e-3);

    // Respects reach and height bounds.
    assert!(map
        .nearby_lips([1.45, 0., -0.70], 0.55, 0.22, 1.25)
        .is_empty());
    assert!(map.nearby_lips(corner, 0.55, 0.22, 0.40).is_empty());
    assert!(map.nearby_lips(corner, 0.55, 0.60, 1.25).is_empty());

    // Unusable block does not emit oblique corner candidates.
    let mut unusable = Supports::default();
    unusable.insert_block(bench, Material::Rigid, false, true);
    assert!(unusable.nearby_lips(corner, 0.55, 0.22, 1.25).is_empty());

    // Headroom obstruction blocks oblique corner candidates.
    map.insert_block(
        Block {
            center: [0., 1.1, 0.],
            size: [2.5, 0.2, 1.0],
            yaw: 0.,
        },
        Material::Rigid,
        false,
        true,
    );
    assert!(map.nearby_lips(corner, 0.55, 0.22, 0.80).is_empty());
}

#[test]
fn raised_allows_oblique_corner_approach_while_preserving_clearance() {
    let mut bench = Supports::default();
    bench.insert_block(
        Block {
            center: [0., 0.26, 0.],
            size: [2.0, 0.52, 0.60],
            yaw: 0.,
        },
        Material::Rigid,
        true,
        true,
    );
    let corner = [1.15, 0., -0.55];
    let seat = bench.raised(corner, 0., |_, _, _| true).unwrap();
    assert!((seat.center[0] - 0.78).abs() < 1e-3);
    assert!((seat.center[1] - 0.52).abs() < 1e-4);
    assert!(seat.yaw.cos() < -0.99);
    assert!(bench.raised(corner, 0., |_, _, _| false).is_none());

    bench.insert_block(
        Block {
            center: [0., 1.1, 0.],
            size: [2.5, 0.2, 1.0],
            yaw: 0.,
        },
        Material::Rigid,
        false,
        true,
    );
    assert!(bench.raised(corner, 0., |_, _, _| true).is_none());

    let mut chair = Supports::default();
    chair.insert_block(
        Block {
            center: [0., 0.24, 0.],
            size: [0.50, 0.48, 0.50],
            yaw: 0.,
        },
        Material::Rigid,
        true,
        true,
    );
    let near_end = [0.28, 0., -0.50];
    let seat = chair.raised(near_end, 0., |_, _, _| true).unwrap();
    assert!((seat.center[0] - 0.03).abs() < 1e-3);
    assert!((seat.center[1] - 0.48).abs() < 1e-4);
    assert!(chair.raised(near_end, 0., |_, _, _| false).is_none());
}

#[test]
fn corner_separation_follows_rotated_face() {
    let block = Block {
        center: [0.; 3],
        size: [1., 1., 2.],
        yaw: std::f32::consts::FRAC_PI_2,
    };
    let [x, z] = block.separation([1.1, 0.6], 0.4);
    assert!(x > 0. && z > 0.);
    assert!((block.clearance([1.1 + x, 0.6 + z]) - 0.4).abs() < 0.0001);
}
