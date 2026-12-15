//! Continuous, interruptible ascent on a sampled height field.
use super::{ObstacleProbe, TraversalClass, TraversalPlanner};
use crate::walk::{MotorState, MotorStep};

#[derive(Debug, Clone, Copy)]
pub struct Ledge {
    pub direction: [f32; 2],
    pub top: f32,
    pub(super) distance: f32,
    /// Center of the free standing patch, for dynamic occupancy checks.
    pub landing: [f32; 3],
}

impl TraversalPlanner {
    /// Probe from the feet across a single abrupt rise. A sample returns the
    /// walkable height and headroom, or None for gaps and solid obstacles.
    /// The landing must support the whole width and depth of the stance.
    pub fn ledge(
        &self,
        feet: [f32; 3],
        half_width: f32,
        mut sample: impl FnMut([f32; 2]) -> Option<(f32, f32)>,
    ) -> Option<Ledge> {
        let [x, y, z] = feet;
        let reach = self.limits.max_reach;
        if !super::finite3(feet)
            || !super::finite_ordered_limits(self.limits)
            || !half_width.is_finite()
            || half_width <= 0.
            || reach <= 0.
        {
            return None;
        }
        let mut best = None;
        let mut nearest = f32::INFINITY;
        for [dx, dz] in [[1., 0.], [-1., 0.], [0., 1.], [0., -1.]] {
            let mut probe = |d: f32, w: f32| {
                let (h, room) = sample([x + dx * d + dz * w, z + dz * d - dx * w])?;
                (h.is_finite() && room.is_finite() && room >= self.limits.min_headroom)
                    .then_some((h, room))
            };
            for i in 1..=10 {
                let distance = reach * i as f32 / 10.;
                if distance >= nearest {
                    break;
                }
                let Some((top, room)) = probe(distance, 0.) else {
                    break;
                };
                if (top - y).abs() <= 0.04 {
                    continue;
                }
                let obstacle = ObstacleProbe {
                    height: top - y,
                    depth: half_width * 2.,
                    headroom: room,
                    reach: distance,
                    landing: true,
                };
                if matches!(
                    self.classify(obstacle),
                    TraversalClass::Mantle | TraversalClass::Vault
                ) && (0..=8).all(|j| {
                    let d = distance + half_width * j as f32 / 4.;
                    [-half_width, 0., half_width]
                        .into_iter()
                        .all(|w| probe(d, w).is_some_and(|(h, _)| (h - top).abs() <= 0.04))
                }) {
                    nearest = distance;
                    best = Some(Ledge {
                        direction: [dx, dz],
                        top,
                        distance,
                        landing: [
                            x + dx * (distance + half_width),
                            top,
                            z + dz * (distance + half_width),
                        ],
                    });
                }
                break;
            }
        }
        best
    }
}
impl Ledge {
    /// Re-probe before each fixed tick. Keep the lower floor during lift so
    /// ordinary gravity resumes on interruption. Only cross at lip height.
    pub fn advance(
        &self,
        state: &mut MotorState,
        lift: f32,
        stride: f32,
        mut support: impl FnMut([f32; 2]) -> Option<f32>,
    ) -> Option<MotorStep> {
        if !(lift > 0. && lift.is_finite() && stride > 0. && stride.is_finite())
            || state.flight.speed != 0.
            || self.top <= state.floor
        {
            return None;
        }
        let rise = self.top - state.floor;
        if state.flight.offset > rise + 0.04 {
            return None;
        }
        let mut travel = [0.; 2];
        if state.flight.offset < rise {
            state.flight.offset = (state.flight.offset + lift).min(rise);
        } else {
            travel = self.direction.map(|v| v * stride.min(self.distance));
            let p = std::array::from_fn(|i| state.position[i] + travel[i]);
            let y = support(p)?;
            if (y - self.top).abs() <= 0.04 {
                *state = MotorState::grounded(p, y);
            } else if (y - state.floor).abs() <= 0.04 {
                state.position = p;
            } else {
                return None;
            }
        }
        state.velocity = [0.; 2];
        Some(MotorStep {
            travel,
            requested: travel,
            launched: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::traversal::TraversalLimits;
    fn planner() -> TraversalPlanner {
        TraversalPlanner::new(TraversalLimits {
            max_reach: 0.3,
            max_step: 0.22,
            max_vault: 0.5,
            max_mantle: 1.2,
            min_headroom: 1.8,
            max_depth: 0.6,
        })
    }
    #[test]
    fn lift_before_crossing_and_no_rise_through_voids() {
        let surface = |[x, _]: [f32; 2]| Some((if x >= 0.2 { 0.75 } else { 0. }, 2.));
        let mut m = MotorState::grounded([0., 0.], 0.);
        for _ in 0..40 {
            let Some(ledge) = planner().ledge([m.position[0], m.floor, 0.], 0.16, surface) else {
                break;
            };
            ledge
                .advance(&mut m, 0.04, 0.03, |p| Some(surface(p)?.0))
                .unwrap();
            if m.position[0] > 0. {
                assert!(m.floor + m.flight.offset >= 0.75)
            }
        }
        assert_eq!(m.floor, 0.75);
        assert_eq!(m.flight.offset, 0.);
        for (height, room, edge) in [
            (0.15, 2., 1.),
            (1.5, 2., 1.),
            (0.75, 1.6, 1.),
            (0.75, 2., 0.12),
        ] {
            assert!(planner()
                .ledge([0.; 3], 0.16, |[x, z]| (z < edge)
                    .then_some((if x >= 0.2 { height } else { 0. }, room)))
                .is_none())
        }
    }
}
