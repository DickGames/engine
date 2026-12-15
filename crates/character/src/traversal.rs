//! Generic traversal planner: classify obstacle probes, then validate a fixed-tick path.

mod assist;
pub use assist::VaultAssist;
mod crossing;
pub use crossing::Crossing;
mod descent;
mod ledge;
pub use ledge::Ledge;

/// Hard cap on planned segments (samples = ticks + 1).
pub const MAX_TICKS: usize = 240;

/// Host-supplied sample of an obstacle ahead of the character (metres).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ObstacleProbe {
    /// Height of the near face above the standing plane.
    pub height: f32,
    /// Horizontal thickness along the approach.
    pub depth: f32,
    /// Clearance above the intended landing.
    pub headroom: f32,
    /// Horizontal distance from character to the near face.
    pub reach: f32,
    /// True when a solid landing exists at the class-specific target.
    pub landing: bool,
}

/// Caps used to turn a probe into a traversal class.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TraversalLimits {
    pub max_step: f32,
    pub max_vault: f32,
    pub max_mantle: f32,
    pub max_depth: f32,
    pub min_headroom: f32,
    pub max_reach: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TraversalClass {
    Step,
    Vault,
    Mantle,
    Reject,
}

/// Planned motion samples in world space (metres).
#[derive(Clone, Debug, PartialEq)]
pub struct TraversalPlan {
    pub class: TraversalClass,
    pub samples: Vec<[f32; 3]>,
}

/// Stateless planner parameterized only by limits.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TraversalPlanner {
    pub limits: TraversalLimits,
}

impl TraversalPlanner {
    pub fn new(limits: TraversalLimits) -> Self {
        Self { limits }
    }

    /// Classify a probe: step → vault → mantle, else reject. All checks are required.
    pub fn classify(&self, probe: ObstacleProbe) -> TraversalClass {
        let l = self.limits;
        if !finite_ordered_limits(l)
            || !finite_probe(probe)
            || !nonnegative_distances(probe)
            || !probe.landing
            || probe.headroom < l.min_headroom
            || probe.reach > l.max_reach
            || probe.depth > l.max_depth
            || probe.height < 0.
        {
            return TraversalClass::Reject;
        }
        if probe.height <= l.max_step {
            TraversalClass::Step
        } else if probe.height <= l.max_vault {
            TraversalClass::Vault
        } else if probe.height <= l.max_mantle {
            TraversalClass::Mantle
        } else {
            TraversalClass::Reject
        }
    }

    /// Build class-shaped samples from `start` to `end` over `ticks` segments (1..=240).
    pub fn plan(
        &self,
        probe: ObstacleProbe,
        start: [f32; 3],
        end: [f32; 3],
        ticks: usize,
    ) -> Option<TraversalPlan> {
        let class = self.classify(probe);
        if class == TraversalClass::Reject
            || ticks == 0
            || ticks > MAX_TICKS
            || !finite3(start)
            || !finite3(end)
        {
            return None;
        }
        let mut samples = Vec::with_capacity(ticks + 1);
        samples.push(start);
        for i in 1..=ticks {
            let t = i as f32 / ticks as f32;
            samples.push(sample_at(class, probe, start, end, t));
        }
        if !validate_path(class, probe, start, end, &samples) {
            return None;
        }
        Some(TraversalPlan { class, samples })
    }

    /// Advance sample-to-sample. `swept(from, to)` returns true when the segment is clear.
    /// Returns `Some(final)` on success, `None` if any segment is obstructed.
    pub fn evaluate_trajectory(
        plan: &TraversalPlan,
        mut swept: impl FnMut([f32; 3], [f32; 3]) -> bool,
    ) -> Option<[f32; 3]> {
        if plan.class == TraversalClass::Reject || plan.samples.len() < 2 {
            return None;
        }
        for w in plan.samples.windows(2) {
            let (a, b) = (w[0], w[1]);
            if !finite3(a) || !finite3(b) || !swept(a, b) {
                return None;
            }
        }
        plan.samples.last().copied()
    }
}

fn finite_ordered_limits(l: TraversalLimits) -> bool {
    let vals = [
        l.max_step,
        l.max_vault,
        l.max_mantle,
        l.max_depth,
        l.min_headroom,
        l.max_reach,
    ];
    vals.iter().all(|v| v.is_finite() && *v >= 0.)
        && l.max_step <= l.max_vault
        && l.max_vault <= l.max_mantle
}

fn nonnegative_distances(p: ObstacleProbe) -> bool {
    p.depth >= 0. && p.headroom >= 0. && p.reach >= 0.
}

fn finite3(p: [f32; 3]) -> bool {
    p.iter().all(|v| v.is_finite())
}

fn finite_probe(p: ObstacleProbe) -> bool {
    [p.height, p.depth, p.headroom, p.reach]
        .iter()
        .all(|v| v.is_finite())
}

fn lerp3(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

/// Class-shaped pose at normalized time `t` in `[0, 1]`.
fn sample_at(
    class: TraversalClass,
    probe: ObstacleProbe,
    start: [f32; 3],
    end: [f32; 3],
    t: f32,
) -> [f32; 3] {
    match class {
        TraversalClass::Step | TraversalClass::Reject => lerp3(start, end, t),
        TraversalClass::Vault => {
            // Horizontal lerp with a vertical clearance arc peaking at mid-span.
            let mut p = lerp3(start, end, t);
            p[1] += probe.height.max(0.) * (4. * t * (1. - t));
            p
        }
        TraversalClass::Mantle => {
            // Raise to landing height first, then move horizontally.
            let raise_y = end[1].max(start[1] + probe.height.max(0.));
            if t <= 0.5 {
                let u = t * 2.;
                [start[0], start[1] + (raise_y - start[1]) * u, start[2]]
            } else {
                let u = (t - 0.5) * 2.;
                [
                    start[0] + (end[0] - start[0]) * u,
                    raise_y + (end[1] - raise_y) * u,
                    start[2] + (end[2] - start[2]) * u,
                ]
            }
        }
    }
}

fn validate_path(
    class: TraversalClass,
    probe: ObstacleProbe,
    start: [f32; 3],
    end: [f32; 3],
    samples: &[[f32; 3]],
) -> bool {
    if samples.len() < 2 || !samples.iter().copied().all(finite3) {
        return false;
    }
    if samples[0] != start || samples[samples.len() - 1] != end {
        return false;
    }
    match class {
        TraversalClass::Reject => false,
        TraversalClass::Step => true,
        TraversalClass::Vault => {
            // Mid sample must clear the obstacle height above the linear chord.
            let mid = &samples[samples.len() / 2];
            let t = (samples.len() / 2) as f32 / (samples.len() - 1) as f32;
            let chord_y = start[1] + (end[1] - start[1]) * t;
            mid[1] + 1e-4 >= chord_y + probe.height.max(0.) * (4. * t * (1. - t)) * 0.5
        }
        TraversalClass::Mantle => {
            // Through the raise half, horizontal drift stays near start.
            let raise_end = (samples.len() - 1) / 2;
            samples[..=raise_end]
                .iter()
                .all(|p| (p[0] - start[0]).abs() <= 1e-3 && (p[2] - start[2]).abs() <= 1e-3)
                && samples[raise_end][1] + 1e-3 >= start[1].min(end[1]) + probe.height.max(0.) * 0.5
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits() -> TraversalLimits {
        TraversalLimits {
            max_step: 0.4,
            max_vault: 1.0,
            max_mantle: 1.8,
            max_depth: 0.6,
            min_headroom: 1.6,
            max_reach: 0.75,
        }
    }

    fn probe(h: f32, depth: f32, headroom: f32, reach: f32, landing: bool) -> ObstacleProbe {
        ObstacleProbe {
            height: h,
            depth,
            headroom,
            reach,
            landing,
        }
    }

    fn approx_eq(a: f32, b: f32) -> bool {
        (a - b).abs() <= 1e-4
    }

    #[test]
    fn classifies_step_vault_mantle_and_reject() {
        let p = TraversalPlanner::new(limits());
        assert_eq!(
            p.classify(probe(0.3, 0.2, 2., 0.4, true)),
            TraversalClass::Step
        );
        assert_eq!(
            p.classify(probe(0.8, 0.4, 2., 0.4, true)),
            TraversalClass::Vault
        );
        assert_eq!(
            p.classify(probe(1.5, 0.5, 2., 0.5, true)),
            TraversalClass::Mantle
        );
        assert_eq!(
            p.classify(probe(2.0, 0.2, 2., 0.4, true)),
            TraversalClass::Reject
        );
        assert_eq!(
            p.classify(probe(0.3, 0.2, 1., 0.4, true)),
            TraversalClass::Reject
        );
        assert_eq!(
            p.classify(probe(0.3, 0.2, 2., 0.4, false)),
            TraversalClass::Reject
        );
        assert_eq!(
            p.classify(probe(0.3, 0.2, 2., 1.0, true)),
            TraversalClass::Reject
        );
    }

    #[test]
    fn rejects_bad_limits_and_negative_distances() {
        let mut bad = limits();
        bad.max_step = 2.0; // unordered vs vault
        let p = TraversalPlanner::new(bad);
        assert_eq!(
            p.classify(probe(0.3, 0.2, 2., 0.4, true)),
            TraversalClass::Reject
        );
        let mut nan = limits();
        nan.max_reach = f32::NAN;
        assert_eq!(
            TraversalPlanner::new(nan).classify(probe(0.3, 0.2, 2., 0.4, true)),
            TraversalClass::Reject
        );
        let ok = TraversalPlanner::new(limits());
        assert_eq!(
            ok.classify(probe(0.3, -0.1, 2., 0.4, true)),
            TraversalClass::Reject
        );
        assert_eq!(
            ok.classify(probe(0.3, 0.2, 2., -0.1, true)),
            TraversalClass::Reject
        );
    }

    #[test]
    fn caps_ticks_and_shapes_vault_mantle() {
        let planner = TraversalPlanner::new(limits());
        let step = probe(0.3, 0.2, 2., 0.4, true);
        assert!(planner
            .plan(step, [0., 0., 0.], [1., 0., 0.], MAX_TICKS + 1)
            .is_none());
        assert!(planner.plan(step, [0., 0., 0.], [1., 0., 0.], 0).is_none());

        let vault = planner
            .plan(
                probe(0.8, 0.4, 2., 0.4, true),
                [0., 0., 0.],
                [1., 0., 0.],
                8,
            )
            .unwrap();
        assert_eq!(vault.class, TraversalClass::Vault);
        let mid = vault.samples[vault.samples.len() / 2];
        assert!(mid[1] > 0.5, "vault mid must clear via arc, got {}", mid[1]);
        assert!(approx_eq(vault.samples[0][1], 0.));
        assert!(approx_eq(vault.samples.last().unwrap()[1], 0.));

        let mantle = planner
            .plan(
                probe(1.5, 0.5, 2., 0.5, true),
                [0., 0., 0.],
                [1., 1.5, 0.],
                8,
            )
            .unwrap();
        assert_eq!(mantle.class, TraversalClass::Mantle);
        let raise_end = (mantle.samples.len() - 1) / 2;
        assert!(
            mantle.samples[raise_end][0].abs() < 1e-3,
            "mantle must raise before horizontal travel"
        );
        assert!(mantle.samples[raise_end][1] > 1.0);
        assert!(approx_eq(mantle.samples.last().unwrap()[0], 1.));
    }

    #[test]
    fn evaluate_cancels_when_swept_segment_obstructed() {
        let planner = TraversalPlanner::new(limits());
        let plan = planner
            .plan(
                probe(0.3, 0.2, 2., 0.4, true),
                [0., 0., 0.],
                [1., 0., 0.],
                4,
            )
            .unwrap();
        assert_eq!(plan.class, TraversalClass::Step);
        assert_eq!(plan.samples.len(), 5);
        let ok = TraversalPlanner::evaluate_trajectory(&plan, |_, _| true);
        assert_eq!(ok, Some([1., 0., 0.]));
        let mut n = 0;
        let blocked = TraversalPlanner::evaluate_trajectory(&plan, |_, _| {
            n += 1;
            n < 3
        });
        assert!(blocked.is_none());
        assert!(TraversalPlanner::evaluate_trajectory(
            &TraversalPlan {
                class: TraversalClass::Reject,
                samples: plan.samples.clone(),
            },
            |_, _| true
        )
        .is_none());
    }
}
