//! Marker-free lookahead for a hands-free down-step.
use super::{Crossing, TraversalPlanner};

impl TraversalPlanner {
    /// Probe a forward ledge within a short horizon and build a descending route.
    /// `surface` is the unpadded geometry height; `floor` is motor-permitted support;
    /// `open` is a clear vertical interval at a point.
    pub fn step_down(
        &self,
        start: [f32; 3],
        direction: [f32; 2],
        running: bool,
        max_drop: f32,
        mut surface: impl FnMut([f32; 2]) -> Option<f32>,
        mut floor: impl FnMut([f32; 2]) -> Option<f32>,
        mut open: impl FnMut([f32; 2], f32, f32) -> bool,
    ) -> Option<Crossing> {
        let l = self.limits;
        let [x, y, z] = start;
        let [dx, dz] = direction;
        let cap = max_drop.min(0.60);
        if !super::finite_ordered_limits(l)
            || !super::finite3(start)
            || !max_drop.is_finite()
            || max_drop <= 0.
            || !(0.999..=1.001).contains(&dx.hypot(dz))
        {
            return None;
        }
        let at = |d: f32, w: f32| [x + d * dx + w * dz, z + d * dz - w * dx];
        let near = |h: f32, ref_y: f32| (h - ref_y).abs() <= 0.08;
        let lanes = [-0.19, 0., 0.19];

        // Flat ground is the hot path. The first off-top sample must be dry
        // support within the step budget; don't steer across a gap.
        const AHEAD: f32 = 0.185;
        let low = |h: f32| y - h > l.max_step && y - h <= cap + 0.08;
        if !low(surface(at(AHEAD, 0.))?) {
            return None;
        }

        // Find each foot's lip independently. At an oblique approach the two
        // feet leave the edge at different distances along the walking axis.
        let mut edges = [0.; 3];
        for (edge, &w) in edges.iter_mut().zip(&lanes) {
            let mut lo = 0.;
            let mut hi = if w == 0. { AHEAD } else { AHEAD + 0.15 };
            if !near(surface(at(lo, w))?, y) || !low(surface(at(hi, w))?) {
                return None;
            }
            for _ in 0..8 {
                let mid = 0.5 * (lo + hi);
                if near(surface(at(mid, w))?, y) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            if !low(surface(at(hi, w))?) {
                return None;
            }
            *edge = lo;
        }
        let reach = edges[1];
        if edges.iter().any(|e| (e - reach).abs() > 0.15) {
            return None;
        }
        let inset = if running { 0.47 } else { 0.37 };
        let land_d = reach + inset;
        let [lx, lz] = at(land_d, 0.);
        let Some(h) = floor([lx, lz]) else {
            return None;
        };
        if !h.is_finite() {
            return None;
        }
        let drop = y - h;
        if drop <= l.max_step || drop > cap {
            return None;
        }

        // Use unpadded support under each boot. The motor's clearance
        // margin applies to the landing centre only.
        for (&w, edge) in lanes.iter().zip(edges) {
            for u in [-0.12, 0., 0.12] {
                if !near(surface(at(land_d + u, w))?, h) {
                    return None;
                }
            }
            let steps = (land_d / 0.045).ceil() as usize;
            for i in 0..=steps {
                let u = land_d * i as f32 / steps as f32;
                let p = at(u, w);
                // At the bisection tolerance, either adjacent plane is valid.
                let level = if (u - edge).abs() < 0.002 {
                    let height = surface(p)?;
                    if !near(height, y) && !near(height, h) {
                        return None;
                    }
                    height
                } else if u < edge {
                    y
                } else {
                    h
                };
                if !near(surface(p)?, level) || !open(p, level + 0.09, y + l.min_headroom) {
                    return None;
                }
            }
        }
        Crossing::descending(start, direction, reach, [lx, h, lz], running)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::traversal::TraversalLimits;

    fn planner() -> TraversalPlanner {
        TraversalPlanner::new(TraversalLimits {
            max_step: 0.22,
            max_vault: 1.0,
            max_mantle: 1.25,
            max_depth: 0.49,
            min_headroom: 1.8,
            max_reach: 0.6,
        })
    }

    /// Upper deck ends at `edge` along +X; lower deck height `low`.
    fn field(
        edge: f32,
        high: f32,
        low: f32,
    ) -> (
        impl FnMut([f32; 2]) -> Option<f32>,
        impl FnMut([f32; 2]) -> Option<f32>,
        impl FnMut([f32; 2], f32, f32) -> bool,
    ) {
        let surface = move |[px, _]: [f32; 2]| Some(if px < edge { high } else { low });
        let floor = move |[px, _]: [f32; 2]| Some(if px < edge { high } else { low });
        let open = move |_: [f32; 2], _: f32, _: f32| true;
        (surface, floor, open)
    }

    #[test]
    fn flat_fast_path() {
        let p = planner();
        let mut ahead_hits = 0;
        assert!(p
            .step_down(
                [0., 1., 0.],
                [1., 0.],
                false,
                0.5,
                |q| {
                    if (q[0] - 0.185).abs() < 1e-4 && q[1].abs() < 1e-4 {
                        ahead_hits += 1;
                    }
                    Some(1.)
                },
                |_| Some(1.),
                |_, _, _| true,
            )
            .is_none());
        assert_eq!(ahead_hits, 1);
    }

    #[test]
    fn accepts_cardinal_rotations() {
        let p = planner();
        let edge = 0.12;
        let high = 1.;
        let low = 0.55;
        for (dir, map) in [
            ([1., 0.], 0usize),
            ([-1., 0.], 1),
            ([0., 1.], 2),
            ([0., -1.], 3),
        ] {
            let along = |q: [f32; 2]| match map {
                0 => q[0],
                1 => -q[0],
                2 => q[1],
                _ => -q[1],
            };
            let route = p.step_down(
                [0., high, 0.],
                dir,
                false,
                0.6,
                |q| Some(if along(q) < edge { high } else { low }),
                |q| Some(if along(q) < edge { high } else { low }),
                |_, _, _| true,
            );
            let c = route.expect("forward ledge");
            assert!((c.landing[1] - low).abs() < 1e-4);
            assert!(c.reach <= 0.185);
        }
    }

    #[test]
    fn valid_drop_and_running_inset() {
        let p = planner();
        let (mut s, mut f, mut o) = field(0.10, 1., 0.55);
        let walk = p
            .step_down([0., 1., 0.], [1., 0.], false, 0.6, &mut s, &mut f, &mut o)
            .unwrap();
        assert!((walk.landing[0] - (walk.reach + 0.37)).abs() < 0.02);
        let (mut s, mut f, mut o) = field(0.10, 1., 0.55);
        let run = p
            .step_down([0., 1., 0.], [1., 0.], true, 0.6, &mut s, &mut f, &mut o)
            .unwrap();
        assert!((run.landing[0] - (run.reach + 0.47)).abs() < 0.02);
        assert!(run.landing[0] > walk.landing[0]);
    }

    #[test]
    fn rejects_shallow_deep_blocked_and_missing_floor() {
        let p = planner();
        // Too shallow for a planned descent (motor step range).
        let (mut s, mut f, mut o) = field(0.10, 1., 0.85);
        assert!(p
            .step_down([0., 1., 0.], [1., 0.], false, 0.6, &mut s, &mut f, &mut o)
            .is_none());
        // Deeper than cap / max_drop.
        let (mut s, mut f, mut o) = field(0.10, 1., 0.2);
        assert!(p
            .step_down([0., 1., 0.], [1., 0.], false, 0.5, &mut s, &mut f, &mut o)
            .is_none());
        // Corridor obstruction.
        assert!(p
            .step_down(
                [0., 1., 0.],
                [1., 0.],
                false,
                0.6,
                |[px, _]| Some(if px < 0.10 { 1. } else { 0.55 }),
                |[px, _]| Some(if px < 0.10 { 1. } else { 0.55 }),
                |[px, _], _, _| px < 0.25,
            )
            .is_none());
        // Missing motor floor on the lower deck.
        assert!(p
            .step_down(
                [0., 1., 0.],
                [1., 0.],
                false,
                0.6,
                |[px, _]| Some(if px < 0.10 { 1. } else { 0.55 }),
                |[px, _]| (px < 0.10).then_some(1.),
                |_, _, _| true,
            )
            .is_none());
    }

    #[test]
    fn accepts_diagonal_approach_but_not_a_void() {
        let p = planner();
        for gap in [false, true] {
            let height = |[x, z]: [f32; 2]| {
                let d = x + 0.48 * z - 0.16;
                if gap && (0.05..0.16).contains(&d) {
                    return None;
                }
                Some(if d <= 0. { 1. } else { 0.52 })
            };
            let route = p.step_down(
                [0., 1., 0.],
                [1., 0.],
                false,
                0.6,
                height,
                height,
                |_, _, _| true,
            );
            assert_eq!(route.is_some(), !gap);
        }
    }

    #[test]
    fn rejects_tangential_side_edge() {
        let p = planner();
        // Only a narrow center strip drops — laterals stay high past the lip.
        let height = |[px, pz]: [f32; 2]| {
            Some(if px > 0.10 && pz.abs() < 0.05 {
                0.55
            } else {
                1.
            })
        };
        assert!(p
            .step_down(
                [0., 1., 0.],
                [1., 0.],
                false,
                0.6,
                height,
                |q| height(q),
                |_, _, _| true,
            )
            .is_none());
    }
}
