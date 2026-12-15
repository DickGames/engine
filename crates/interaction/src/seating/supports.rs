//! Horizontal faces from static collision geometry. Index once per loaded space.
//! Queries never depend on a render mesh, camera, or visual LOD.
use super::EdgeSeat;
use glam::Vec2;
use std::collections::HashMap;
type Key = (i32, i32);
fn key(p: Vec2) -> Key {
    ((p.x / 2.).floor() as i32, (p.y / 2.).floor() as i32)
}
struct Face {
    rings: Vec<Vec<Vec2>>,
    bottom: f32,
    top: f32,
    usable: bool,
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
    /// Highest solid below a ceiling. The caller distinguishes open air from missing data.
    pub fn top(&self, xz: [f32; 2], ceiling: f32) -> Option<f32> {
        let p = Vec2::from(xz);
        self.at(p)
            .filter(|f| f.top <= ceiling && f.contains(p))
            .map(|f| f.top)
            .max_by(f32::total_cmp)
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
        if !super::finite3(feet) || !yaw.is_finite() {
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
    if !super::finite3(feet) || !yaw.is_finite() {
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
