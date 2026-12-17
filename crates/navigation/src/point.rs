//! Continuous [x, z] metre routing with a caller-owned clearance predicate.
//! Parity with `web/point-route.mjs`; independent of [`crate::NavSurface`].

use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};

const STEP_POINT: f64 = 0.32;
const STEP_APPROACH: f64 = 0.16;
const APPROACH_INNER_RADIUS: f64 = 0.12;
const APPROACH_LIMIT: usize = 1800;
const DEPARTURE_DISTANCE: f64 = 0.52;
const SAMPLE_DEFAULT: f64 = 0.1;
const SAMPLE_FINE: f64 = 0.05;
const MAX_SAMPLES: usize = 4096;
const MAX_EXPAND: usize = 65_536;
const SCRATCH_KEEP: usize = 4_096;

const DIRS: [(i32, i32, f64); 8] = [
    (1, 0, 1.),
    (-1, 0, 1.),
    (0, 1, 1.),
    (0, -1, 1.),
    (1, 1, std::f64::consts::SQRT_2),
    (1, -1, std::f64::consts::SQRT_2),
    (-1, 1, std::f64::consts::SQRT_2),
    (-1, -1, std::f64::consts::SQRT_2),
];

/// Reusable A* scratch for continuous clearance queries.
#[derive(Default)]
pub struct Planner {
    costs: HashMap<(i32, i32), f64>,
    parents: HashMap<(i32, i32), (i32, i32)>,
    open: BinaryHeap<Open>,
    cells: Vec<[f64; 2]>,
}

#[derive(Clone, Copy)]
struct Open {
    f: f64,
    g: f64,
    ix: i32,
    iz: i32,
}

impl Ord for Open {
    fn cmp(&self, rhs: &Self) -> Ordering {
        // Min-f heap via inverted Ordering; equal f prefers lower g, then cell.
        rhs.f
            .total_cmp(&self.f)
            .then_with(|| rhs.g.total_cmp(&self.g))
            .then_with(|| self.ix.cmp(&rhs.ix))
            .then_with(|| self.iz.cmp(&rhs.iz))
    }
}
impl PartialOrd for Open {
    fn partial_cmp(&self, rhs: &Self) -> Option<Ordering> {
        Some(self.cmp(rhs))
    }
}
impl PartialEq for Open {
    fn eq(&self, rhs: &Self) -> bool {
        self.cmp(rhs) == Ordering::Equal
    }
}
impl Eq for Open {}

fn finite2(p: [f64; 2]) -> bool {
    p[0].is_finite() && p[1].is_finite()
}

fn hypot(dx: f64, dz: f64) -> f64 {
    dx.hypot(dz)
}

fn cell_of(v: f64, step: f64) -> Option<i32> {
    // Match JS Math.round: exact halves tie toward +infinity (unlike f64::round).
    let q = (v / step + 0.5).floor();
    if !q.is_finite() || q < i32::MIN as f64 || q > i32::MAX as f64 {
        return None;
    }
    Some(q as i32)
}

fn world(ix: i32, iz: i32, step: f64) -> [f64; 2] {
    [ix as f64 * step, iz as f64 * step]
}

fn clear(a: [f64; 2], b: [f64; 2], sample: f64, passable: &mut impl FnMut(f64, f64) -> bool) -> bool {
    let dx = b[0] - a[0];
    let dz = b[1] - a[1];
    let len = hypot(dx, dz);
    if len == 0. {
        return passable(a[0], a[1]);
    }
    if !sample.is_finite() || sample <= 0. {
        return false;
    }
    let n = ((len / sample).ceil() as usize).max(1);
    if n > MAX_SAMPLES {
        return false;
    }
    for i in 1..=n {
        let t = i as f64 / n as f64;
        if !passable(a[0] + dx * t, a[1] + dz * t) {
            return false;
        }
    }
    true
}

/// Waypoints after `path[0]`. Empty when `path` has fewer than two points.
fn smooth(path: &[[f64; 2]], passable: &mut impl FnMut(f64, f64) -> bool) -> Vec<[f64; 2]> {
    if path.len() < 3 {
        return path.get(1..).map(|rest| rest.to_vec()).unwrap_or_default();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i < path.len() - 1 {
        let mut j = path.len() - 1;
        while j > i + 1 && !clear(path[i], path[j], SAMPLE_DEFAULT, passable) {
            j -= 1;
        }
        out.push(path[j]);
        i = j;
    }
    out
}

impl Planner {
    fn release_peak(&mut self) {
        self.costs.clear();
        self.parents.clear();
        self.open.clear();
        self.cells.clear();
        if self.costs.capacity() > SCRATCH_KEEP {
            self.costs.shrink_to(SCRATCH_KEEP);
        }
        if self.parents.capacity() > SCRATCH_KEEP {
            self.parents.shrink_to(SCRATCH_KEEP);
        }
        if self.open.capacity() > SCRATCH_KEEP {
            self.open.shrink_to(SCRATCH_KEEP);
        }
        if self.cells.capacity() > SCRATCH_KEEP {
            self.cells.shrink_to(SCRATCH_KEEP);
        }
    }

    /// Waypoints after `from`. Empty if already within `radius`. `None` if unreachable.
    pub fn point(
        &mut self,
        from: [f64; 2],
        to: [f64; 2],
        radius: f64,
        limit: usize,
        passable: impl FnMut(f64, f64) -> bool,
    ) -> Option<Vec<[f64; 2]>> {
        self.route(from, to, STEP_POINT, radius, limit, passable)
    }

    /// Seat approach: fine step toward `to`, then optional final alignment within `radius`.
    pub fn approach(
        &mut self,
        from: [f64; 2],
        to: [f64; 2],
        radius: f64,
        mut passable: impl FnMut(f64, f64) -> bool,
    ) -> Option<Vec<[f64; 2]>> {
        if !finite2(from) || !finite2(to) || !radius.is_finite() || radius < 0. {
            return None;
        }
        if !passable(to[0], to[1]) {
            return None;
        }
        let mut path = self.route(
            from,
            to,
            STEP_APPROACH,
            APPROACH_INNER_RADIUS,
            APPROACH_LIMIT,
            &mut passable,
        )?;
        let end = path.last().copied().unwrap_or(from);
        if !clear(end, to, SAMPLE_FINE, &mut passable) {
            return None;
        }
        if hypot(end[0] - to[0], end[1] - to[1]) > radius {
            path.push(to);
        }
        Some(path)
    }

    /// First stand-up step along `dir`, or the nearest clear flank. Distance `.52`.
    pub fn departure(
        &mut self,
        from: [f64; 2],
        dir: [f64; 2],
        mut passable: impl FnMut(f64, f64) -> bool,
    ) -> Option<[f64; 2]> {
        let _ = self;
        if !finite2(from) || !finite2(dir) {
            return None;
        }
        let len = hypot(dir[0], dir[1]);
        let distance = DEPARTURE_DISTANCE;
        if !len.is_finite() || len < 0.04 || !distance.is_finite() || distance <= 0. {
            return None;
        }
        let yaw = dir[0].atan2(dir[1]);
        for i in 0..=6 {
            let sides: &[f64] = if i == 0 { &[1.] } else { &[1., -1.] };
            for &side in sides {
                let a = yaw + i as f64 * side * std::f64::consts::PI / 12.;
                let end = [from[0] + distance * a.sin(), from[1] + distance * a.cos()];
                if clear(from, end, SAMPLE_FINE, &mut passable) {
                    return Some(end);
                }
            }
        }
        None
    }

    fn route(
        &mut self,
        from: [f64; 2],
        to: [f64; 2],
        step: f64,
        radius: f64,
        limit: usize,
        mut passable: impl FnMut(f64, f64) -> bool,
    ) -> Option<Vec<[f64; 2]>> {
        self.release_peak();
        if !finite2(from)
            || !finite2(to)
            || !step.is_finite()
            || !radius.is_finite()
            || step <= 0.
            || radius < 0.
            || limit < 1
        {
            return None;
        }
        let limit = limit.min(MAX_EXPAND);
        let (fx, fz) = (from[0], from[1]);
        let (tx, tz) = (to[0], to[1]);
        let goal_dist = |x: f64, z: f64| hypot(tx - x, tz - z);
        let heur = |x: f64, z: f64| (goal_dist(x, z) - radius).max(0.);

        if goal_dist(fx, fz) <= radius {
            return Some(vec![]);
        }

        if radius <= step && passable(tx, tz) && clear(from, to, SAMPLE_DEFAULT, &mut passable) {
            return Some(vec![to]);
        }

        let d0 = goal_dist(fx, fz);
        if d0 > radius {
            let t = (d0 - radius) / d0;
            let approach = [fx + (tx - fx) * t, fz + (tz - fz) * t];
            if passable(approach[0], approach[1])
                && clear(from, approach, SAMPLE_DEFAULT, &mut passable)
            {
                return Some(vec![approach]);
            }
        }

        let ix0 = cell_of(fx, step)?;
        let iz0 = cell_of(fz, step)?;
        let map_cap = limit.saturating_mul(9).max(9);

        self.costs.insert((ix0, iz0), 0.);
        self.open.push(Open {
            ix: ix0,
            iz: iz0,
            g: 0.,
            f: heur(ix0 as f64 * step, iz0 as f64 * step),
        });

        let mut expanded = 0usize;
        let mut best: Option<(i32, i32)> = None;

        while let Some(cur) = self.open.pop() {
            let ck = (cur.ix, cur.iz);
            if cur.g > *self.costs.get(&ck).unwrap_or(&f64::INFINITY) {
                continue;
            }
            expanded += 1;
            if expanded > limit {
                self.release_peak();
                return None;
            }

            let [cx, cz] = world(cur.ix, cur.iz, step);
            if goal_dist(cx, cz) <= radius {
                best = Some(ck);
                break;
            }

            for &(dx, dz, w) in &DIRS {
                let Some(nix) = cur.ix.checked_add(dx) else { continue };
                let Some(niz) = cur.iz.checked_add(dz) else { continue };
                let [nx, nz] = world(nix, niz, step);
                if !passable(nx, nz) {
                    continue;
                }
                if dx != 0 && dz != 0 {
                    let side_a = world(nix, cur.iz, step);
                    let side_b = world(cur.ix, niz, step);
                    if !passable(side_a[0], side_a[1]) || !passable(side_b[0], side_b[1]) {
                        continue;
                    }
                }
                let origin = if cur.g == 0. {
                    from
                } else {
                    [cx, cz]
                };
                if !clear(origin, [nx, nz], SAMPLE_DEFAULT, &mut passable) {
                    continue;
                }
                let nk = (nix, niz);
                let ng = cur.g + w * step;
                if ng >= *self.costs.get(&nk).unwrap_or(&f64::INFINITY) {
                    continue;
                }
                if self.costs.len() >= map_cap {
                    self.release_peak();
                    return None;
                }
                self.costs.insert(nk, ng);
                self.parents.insert(nk, ck);
                self.open.push(Open {
                    ix: nix,
                    iz: niz,
                    g: ng,
                    f: ng + heur(nx, nz),
                });
            }
        }

        let Some(best) = best else {
            self.release_peak();
            return None;
        };

        self.cells.clear();
        let mut k = best;
        loop {
            self.cells.push(world(k.0, k.1, step));
            if k == (ix0, iz0) {
                break;
            }
            k = match self.parents.get(&k).copied() {
                Some(p) => p,
                None => {
                    self.release_peak();
                    return None;
                }
            };
            if self.cells.len() > map_cap {
                self.release_peak();
                return None;
            }
        }
        self.cells.reverse();

        let result = if self.cells.len() == 1 {
            let mut end = self.cells[0];
            if radius <= step && passable(tx, tz) && clear(from, to, SAMPLE_DEFAULT, &mut passable)
            {
                end = to;
            }
            if end[0] == fx && end[1] == fz {
                self.release_peak();
                return Some(vec![]);
            }
            if clear(from, end, SAMPLE_DEFAULT, &mut passable) {
                Some(vec![end])
            } else {
                None
            }
        } else {
            self.cells[0] = from;
            let last = *self.cells.last().unwrap();
            if radius <= step
                && passable(tx, tz)
                && clear(last, to, SAMPLE_DEFAULT, &mut passable)
                && (last[0] != tx || last[1] != tz)
            {
                self.cells.push(to);
            }
            Some(smooth(&self.cells, &mut passable))
        };

        self.release_peak();
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn free(_: f64, _: f64) -> bool {
        true
    }

    #[test]
    fn cell_of_js_math_round_negative_half_ties() {
        // JS Math.round(-1.5) === -1; Rust (-1.5_f64).round() === -2.
        assert_eq!(cell_of(-0.5, 1.), Some(0));
        assert_eq!(cell_of(-1.5, 1.), Some(-1));
        assert_eq!(cell_of(0.5, 1.), Some(1));
        assert_eq!(cell_of(1.5, 1.), Some(2));
        assert_eq!(cell_of(-0.5 * STEP_POINT, STEP_POINT), Some(0));
        assert_eq!(cell_of(-1.5 * STEP_POINT, STEP_POINT), Some(-1));
    }

    #[test]
    fn start_within_radius_is_empty() {
        let mut p = Planner::default();
        assert_eq!(p.point([0., 0.], [1., 0.], 1.3, 3000, free), Some(vec![]));
    }

    #[test]
    fn direct_line_when_clear() {
        let mut p = Planner::default();
        assert_eq!(
            p.point([0., 0.], [1., 0.], 0.2, 3000, free),
            Some(vec![[1., 0.]])
        );
    }

    #[test]
    fn unreachable_when_blocked_or_limited() {
        let mut p = Planner::default();
        assert_eq!(p.point([0., 0.], [4., 0.], 0.2, 3000, |_, _| false), None);
        assert_eq!(
            p.point([0., 0.], [4., 0.], 0.2, 150, |x, _| x < 1.),
            None
        );
    }

    #[test]
    fn detour_around_partition() {
        let mut p = Planner::default();
        let path = p
            .point([0., 0.], [4., 0.], 0.2, 3000, |x, z| {
                (x - 2.).abs() > 0.34 || z.abs() > 1.
            })
            .expect("detour");
        assert!(path.len() > 1);
        assert!(path.iter().any(|[_, z]| z.abs() > 1.));
    }

    #[test]
    fn approach_and_departure() {
        let mut p = Planner::default();
        let free_seat = |x: f64, z: f64| z.abs() > 0.5 || x.abs() > 1.3;
        let start = [-0.4, -0.9];
        let front = [-0.8, 0.75];
        let path = p.approach(start, front, 0.18, free_seat).expect("approach");
        assert!(path.iter().any(|[x, _]| *x < -1.3));
        let last = *path.last().unwrap();
        assert!(hypot(last[0] - front[0], last[1] - front[1]) < 0.18);
        assert_eq!(p.approach(front, front, 0.18, free_seat), Some(vec![]));
        assert_eq!(p.approach(start, front, 0.18, |_, _| false), None);

        assert_eq!(p.departure([0., 0.], [0., 1.], free), Some([0., 0.52]));
        let flank = p
            .departure([0., 0.], [0., -1.], |x, z| z > -0.12 && x < 0.05)
            .expect("flank");
        assert!(flank[0] < -0.45 && flank[1] > -0.12);
        assert_eq!(p.departure([0., 0.], [1., 0.], |_, _| false), None);
    }

    #[test]
    fn invalid_and_degenerate() {
        let mut p = Planner::default();
        assert_eq!(
            p.point([f64::NAN, 0.], [1., 0.], 0.2, 3000, free),
            None
        );
        assert_eq!(p.point([0., 0.], [1., 0.], -1., 3000, free), None);
        assert_eq!(p.point([0., 0.], [1., 0.], 0.2, 0, free), None);
        assert_eq!(p.departure([0., 0.], [0., 0.], free), None);
        assert_eq!(p.departure([0., 0.], [f64::INFINITY, 0.], free), None);
        assert_eq!(p.approach([0., 0.], [f64::NAN, 0.], 0.18, free), None);
    }
}
