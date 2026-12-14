//! Fixed-step swim controller. Host supplies water planes, walkable exits and clearance.
use engine_time::DT;

/// Water sample for one tick after game validation.
#[derive(Clone, Copy, Debug, Default)]
pub struct WaterInput {
    /// World-space water surface elevation.
    pub surface: f32,
    /// World-space bed elevation under the character.
    pub bed: f32,
    /// Desired horizontal velocity in metres per second.
    pub intent: [f32; 2],
    /// Walkable shore top used to leave the water.
    pub exit_height: Option<f32>,
    /// Headroom above the exit top required to stand.
    pub exit_clearance: Option<f32>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SwimState {
    pub position: [f32; 3],
    pub velocity: [f32; 3],
    /// Latched swim mode; enter/exit use submerged-fraction hysteresis.
    pub swimming: bool,
}

impl SwimState {
    pub fn new(position: [f32; 3]) -> Self {
        Self {
            position,
            velocity: [0.; 3],
            swimming: false,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct SwimSettings {
    /// Body height used for submersion, in metres.
    pub height: f32,
    pub gravity: f32,
    /// Upward acceleration at full submersion.
    pub buoyancy: f32,
    /// Swim damping rate: horizontal blend toward intent, vertical velocity decay.
    pub drag: f32,
    /// Submerged fraction that starts swimming.
    pub enter: f32,
    /// Submerged fraction that allows leaving when a walkable exit is valid.
    pub exit: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SwimMotion {
    pub translation: [f32; 3],
    pub swimming: bool,
    pub submerged: f32,
    pub hits: usize,
}

/// Portion of `[feet, feet + height]` below `surface`, in `[0, 1]`.
pub fn submerged_fraction(feet: f32, height: f32, surface: f32) -> f32 {
    if !(height > 0.) || ![feet, height, surface].iter().all(|v| v.is_finite()) {
        return 0.;
    }
    ((surface - feet) / height).clamp(0., 1.)
}

/// Vertical Δv from buoyancy for one fixed tick.
pub fn buoyant_impulse(fraction: f32, buoyancy: f32, dt: f32) -> f32 {
    if ![fraction, buoyancy, dt].iter().all(|v| v.is_finite()) {
        return 0.;
    }
    fraction.clamp(0., 1.) * buoyancy * dt
}

/// Obstacle probe receives the attempted start and end pose in world metres.
pub struct SwimController<F> {
    pub state: SwimState,
    pub settings: SwimSettings,
    pub clear: F,
}

impl<F: FnMut([f32; 3], [f32; 3]) -> bool> SwimController<F> {
    pub fn tick(&mut self, input: WaterInput) -> Option<SwimMotion> {
        if !self.valid(input) {
            return None;
        }
        let dt = DT;
        let SwimSettings {
            height,
            gravity,
            buoyancy,
            drag,
            enter,
            exit,
        } = self.settings;
        let start = self.state.position;
        let mut pos = start;
        let mut vel = self.state.velocity;
        let mut hits = 0;
        let blend = (drag * dt).clamp(0., 1.);

        for (axis, desired) in [(0, input.intent[0]), (2, input.intent[1])] {
            let speed = if self.state.swimming {
                vel[axis] + (desired - vel[axis]) * blend
            } else {
                desired
            };
            let mut target = pos;
            target[axis] += speed * dt;
            if (self.clear)(pos, target) {
                pos = target;
                vel[axis] = speed;
            } else {
                hits += 1;
                vel[axis] = 0.;
            }
        }

        let mut submerged = submerged_fraction(pos[1], height, input.surface);
        vel[1] += buoyant_impulse(submerged, buoyancy, dt) - gravity * dt;
        // Vertical drag while swimming damps bobbing around the float height.
        if self.state.swimming {
            vel[1] *= 1. - blend;
        }
        let next_y = pos[1] + vel[1] * dt;
        let mut target = pos;
        target[1] = next_y.max(input.bed);
        if (self.clear)(pos, target) {
            pos = target;
            if next_y <= input.bed {
                vel[1] = 0.;
            }
        } else {
            hits += 1;
            vel[1] = 0.;
            // Never snap onto the bed when that pose failed clearance.
        }
        submerged = submerged_fraction(pos[1], height, input.surface);

        if !self.state.swimming
            && input.exit_height == Some(start[1])
            && input.exit_clearance.is_some_and(|c| c >= height)
            && submerged <= exit
            && (self.clear)(pos, [pos[0], start[1], pos[2]])
        {
            pos[1] = start[1];
            vel[1] = 0.;
            submerged = submerged_fraction(pos[1], height, input.surface);
        }
        if self.state.swimming {
            if let (Some(exit_y), Some(clearance)) = (input.exit_height, input.exit_clearance) {
                if submerged <= exit && clearance >= height {
                    let rate = height * 4. * dt;
                    let next_y = pos[1] + (exit_y - pos[1]).clamp(-rate, rate);
                    let land = [pos[0], next_y, pos[2]];
                    if (self.clear)(pos, land) {
                        pos = land;
                        if (pos[1] - exit_y).abs() <= rate {
                            let final_land = [pos[0], exit_y, pos[2]];
                            // Final shore snap must clear; never bypass a blocked exit.
                            if (self.clear)(pos, final_land) {
                                pos = final_land;
                                vel[1] = 0.;
                                self.state.swimming = false;
                                submerged = submerged_fraction(pos[1], height, input.surface);
                            } else {
                                hits += 1;
                            }
                        }
                    } else {
                        hits += 1;
                    }
                }
            }
        } else if submerged >= enter {
            self.state.swimming = true;
        }

        self.state.position = pos;
        self.state.velocity = vel;
        Some(SwimMotion {
            translation: [pos[0] - start[0], pos[1] - start[1], pos[2] - start[2]],
            swimming: self.state.swimming,
            submerged,
            hits,
        })
    }

    fn valid(&self, input: WaterInput) -> bool {
        let s = self.settings;
        if ![
            input.surface,
            input.bed,
            input.intent[0],
            input.intent[1],
            s.height,
            s.gravity,
            s.buoyancy,
            s.drag,
            s.enter,
            s.exit,
        ]
        .iter()
        .chain(self.state.position.iter())
        .chain(self.state.velocity.iter())
        .all(|v| v.is_finite())
            || input.bed > input.surface
            || !(s.height > 0.)
            || s.gravity < 0.
            || s.buoyancy < 0.
            || s.drag < 0.
            || !(0. ..=1.).contains(&s.enter)
            || !(0. ..=1.).contains(&s.exit)
            || s.exit > s.enter
        {
            return false;
        }
        if let Some(h) = input.exit_height {
            if !h.is_finite() {
                return false;
            }
        }
        if let Some(c) = input.exit_clearance {
            if !c.is_finite() || c < 0. {
                return false;
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SETTINGS: SwimSettings = SwimSettings {
        height: 1.8,
        gravity: 9.81,
        buoyancy: 14.,
        drag: 8.,
        enter: 0.35,
        exit: 0.15,
    };

    fn controller(
        position: [f32; 3],
        clear: impl FnMut([f32; 3], [f32; 3]) -> bool,
    ) -> SwimController<impl FnMut([f32; 3], [f32; 3]) -> bool> {
        SwimController {
            state: SwimState::new(position),
            settings: SETTINGS,
            clear,
        }
    }

    #[test]
    fn helpers_and_finite_validation() {
        assert_eq!(submerged_fraction(0., 2., 1.), 0.5);
        assert_eq!(submerged_fraction(2., 2., 1.), 0.);
        assert_eq!(submerged_fraction(-2., 2., 1.), 1.);
        assert_eq!(buoyant_impulse(0.5, 10., DT), 5. * DT);
        assert_eq!(buoyant_impulse(f32::NAN, 10., DT), 0.);
        let mut m = controller([0., 0., 0.], |_, _| true);
        let bad = WaterInput {
            surface: f32::NAN,
            bed: 0.,
            ..Default::default()
        };
        assert!(m.tick(bad).is_none());
        assert!(m
            .tick(WaterInput {
                surface: 0.,
                bed: 1.,
                ..Default::default()
            })
            .is_none());
    }

    #[test]
    fn buoyancy_enters_with_hysteresis_and_blocks_teleport() {
        let mut m = controller([0., 1.6, 0.], |_, to| to[0] <= 1.);
        let deep = WaterInput {
            surface: 2.,
            bed: -4.,
            intent: [3., 0.],
            exit_height: None,
            exit_clearance: None,
        };
        let mut entered = false;
        for _ in 0..120 {
            let step = m.tick(deep).unwrap();
            entered |= step.swimming;
            assert!(m.state.position[0] <= 1. + 1e-5);
        }
        assert!(entered && m.state.swimming);
        assert!(m.state.position[0] <= 1. + 1e-5);
        // Still swimming in the enter/exit band until a walkable exit appears.
        let mid = WaterInput {
            surface: m.state.position[1] + SETTINGS.height * 0.25,
            bed: -4.,
            intent: [0., 0.],
            exit_height: None,
            exit_clearance: None,
        };
        assert!(m.tick(mid).unwrap().swimming);
    }

    #[test]
    fn smooth_shore_exit_needs_clearance_and_rejects_blocked_land() {
        let mut m = controller([0., 0.2, 0.], |_, to| to[1] <= 0.55);
        m.state.swimming = true;
        // Feet are in shallow water, inside the configured 15% exit threshold.
        let shore = WaterInput {
            surface: 0.45,
            bed: -2.,
            intent: [0., 0.],
            exit_height: Some(0.5),
            exit_clearance: Some(2.),
        };
        for _ in 0..90 {
            m.tick(shore).unwrap();
        }
        assert!(!m.state.swimming);
        assert!((m.state.position[1] - 0.5).abs() < 1e-4);

        m.state.swimming = true;
        m.state.position = [0., 0.2, 0.];
        let blocked = WaterInput {
            exit_height: Some(0.8),
            ..shore
        };
        for _ in 0..60 {
            let step = m.tick(blocked).unwrap();
            assert!(step.swimming);
            assert!(m.state.position[1] < 0.8);
        }
    }

    #[test]
    fn long_running_flotation_stays_stable() {
        // Equilibrium submerged ≈ gravity/buoyancy; feet settle near surface - height*frac.
        let frac = SETTINGS.gravity / SETTINGS.buoyancy;
        let surface = 2.;
        let expect_y = surface - SETTINGS.height * frac;
        let mut m = controller([0., expect_y - 0.35, 0.], |_, _| true);
        m.state.swimming = true;
        let calm = WaterInput {
            surface,
            bed: -6.,
            intent: [0., 0.],
            exit_height: None,
            exit_clearance: None,
        };
        let mut min_y = f32::MAX;
        let mut max_y = f32::MIN;
        for i in 0..900 {
            m.tick(calm).unwrap();
            if i >= 180 {
                min_y = min_y.min(m.state.position[1]);
                max_y = max_y.max(m.state.position[1]);
                assert!(m.state.velocity[1].abs() < 0.35);
            }
        }
        assert!(m.state.swimming);
        assert!((m.state.position[1] - expect_y).abs() < 0.08);
        assert!(max_y - min_y < 0.05);
    }

    #[test]
    fn wall_contact_holds_and_blocked_bed_or_exit_never_bypass() {
        let wall_x = 0.4;
        let mut m = controller([0., 0.5, 0.], |_, to| to[0] <= wall_x && to[1] > -0.5);
        m.state.swimming = true;
        let push = WaterInput {
            surface: 2.,
            bed: -1.,
            intent: [4., 0.],
            exit_height: None,
            exit_clearance: None,
        };
        let mut hit_wall = false;
        for _ in 0..240 {
            let step = m.tick(push).unwrap();
            hit_wall |= step.hits > 0;
            assert!(m.state.position[0] <= wall_x + 1e-5);
            assert!(m.state.position[1] > -0.5);
        }
        assert!(hit_wall && m.state.position[0] <= wall_x + 1e-5);

        // Bed pose itself blocked: must not snap under the clearance floor.
        m.state.position = [0., 0.2, 0.];
        m.state.velocity = [0., -3., 0.];
        let deep = WaterInput {
            intent: [0., 0.],
            bed: -1.,
            ..push
        };
        for _ in 0..30 {
            m.tick(deep).unwrap();
            assert!(m.state.position[1] > -0.5);
        }

        // Final exit snap blocked while intermediate climb is allowed.
        let mut shore = controller([0., 0.45, 0.], |_, to| to[1] < 0.5);
        shore.state.swimming = true;
        let almost = WaterInput {
            surface: 1.,
            bed: -2.,
            intent: [0., 0.],
            exit_height: Some(0.5),
            exit_clearance: Some(2.),
        };
        for _ in 0..90 {
            let step = shore.tick(almost).unwrap();
            assert!(step.swimming);
            assert!(shore.state.position[1] < 0.5);
        }
    }
}
