//! Fixed-step controllers. A host can switch implementations at a safe spawn.
pub mod walk;
use engine_time::DT;
use walk::{MotorSettings, MotorState};

#[derive(Clone, Copy, Debug, Default)]
pub struct MotorInput {
    /// Horizontal velocity in metres per second, after game validation.
    pub velocity: [f32; 2],
    pub jump_held: bool,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Motion {
    pub translation: [f32; 3],
    pub support_translation: [f32; 3],
    pub vertical_speed: f32,
    pub grounded: bool,
    pub launched: bool,
    pub hits: usize,
}
pub trait Motor {
    fn tick(&mut self, input: MotorInput) -> Option<Motion>;
}

/// The support callback may combine authored ramps, dynamic obstacles and decks.
pub struct SurfaceMotor<F> {
    pub state: MotorState,
    pub settings: MotorSettings,
    pub jump_held: bool,
    pub support: F,
}
impl<F: FnMut([f32; 2], [f32; 2], f32, f32) -> Option<f32>> Motor for SurfaceMotor<F> {
    fn tick(&mut self, input: MotorInput) -> Option<Motion> {
        if !self.valid(input) {
            return None;
        }
        let old_y = self.state.floor + self.state.flight.offset;
        if input.jump_held && !self.jump_held {
            self.state.flight.request()
        }
        self.jump_held = input.jump_held;
        let mut hits = 0;
        let step = self
            .state
            .advance(self.settings, input.velocity, |from, to, floor, offset| {
                let height = (self.support)(from, to, floor, offset).filter(|v| v.is_finite());
                if height.is_none() && from != to {
                    hits += 1
                }
                height
            });
        let flight = self.state.flight;
        Some(Motion {
            translation: [
                step.travel[0],
                self.state.floor + flight.offset - old_y,
                step.travel[1],
            ],
            support_translation: [0.; 3],
            vertical_speed: flight.speed,
            grounded: flight.offset == 0. && flight.speed == 0.,
            launched: step.launched,
            hits,
        })
    }
}

impl<F: FnMut([f32; 2], [f32; 2], f32, f32) -> Option<f32>> SurfaceMotor<F> {
    fn valid(&self, input: MotorInput) -> bool {
        let [xmin, zmin, xmax, zmax] = self.settings.bounds;
        if !input
            .velocity
            .iter()
            .chain(&self.settings.bounds)
            .all(|v| v.is_finite())
            || self.settings.dt != DT
            || xmin > xmax
            || zmin > zmax
            || !(0.0..=1.).contains(&self.settings.air_control)
            || ![
                self.settings.gravity,
                self.settings.impulse,
                self.settings.snap,
            ]
            .iter()
            .all(|v| v.is_finite() && *v >= 0.)
        {
            return false;
        }
        true
    }
    /// Carry a grounded rider by the displacement of its contact point.
    /// The host sweeps the rider against other obstacles first. Reject blocked
    /// or unsupported transfers atomically. Airborne players do not ride.
    pub fn tick_on_support(
        &mut self,
        input: MotorInput,
        delta: [f32; 3],
        clear: impl FnOnce([f32; 3], [f32; 3]) -> bool,
    ) -> Option<Motion> {
        if !self.valid(input) {
            return None;
        }
        if self.state.flight.offset != 0. || self.state.flight.speed != 0. || delta == [0.; 3] {
            return self.tick(input);
        }
        let old = self.state;
        let [x, z] = old.position;
        let to = [x + delta[0], z + delta[2]];
        let height = old.floor + delta[1];
        let [x0, z0, x1, z1] = self.settings.bounds;
        if !height.is_finite()
            || !(x0..=x1).contains(&to[0])
            || !(z0..=z1).contains(&to[1])
            || !clear([x, old.floor, z], delta)
        {
            return None;
        }
        let floor = (self.support)(to, to, height, 0.)?;
        if !floor.is_finite() || (floor - height).abs() > self.settings.snap {
            return None;
        }
        self.state.position = to;
        self.state.floor = floor;
        let Some(mut motion) = self.tick(input) else {
            self.state = old;
            return None;
        };
        motion.support_translation = [delta[0], floor - old.floor, delta[2]];
        for (x, d) in motion
            .translation
            .iter_mut()
            .zip(motion.support_translation)
        {
            *x += d
        }
        Some(motion)
    }
}

/// The host supplies a filtered physics query and commits the accepted pose.
pub trait Kinematics {
    fn on_floor(&mut self) -> Option<bool>;
    fn sweep(
        &mut self,
        delta: [f32; 3],
        mass: f32,
    ) -> Option<(engine_physics::CharacterMotion, bool)>;
}
pub struct PhysicsMotor<T> {
    pub queries: T,
    pub vertical_speed: f32,
    pub jump_held: bool,
    pub jump_speed: f32,
    pub gravity: f32,
    pub push_mass: f32,
}
impl<T: Kinematics> Motor for PhysicsMotor<T> {
    fn tick(&mut self, input: MotorInput) -> Option<Motion> {
        let [vx, vz] = input.velocity;
        if ![vx, vz, self.vertical_speed].iter().all(|v| v.is_finite())
            || ![self.gravity, self.jump_speed, self.push_mass]
                .iter()
                .all(|v| v.is_finite() && *v >= 0.)
        {
            return None;
        }
        let launched = input.jump_held
            && !self.jump_held
            && self.vertical_speed <= 0.
            && self.queries.on_floor()?;
        let speed = if launched {
            self.jump_speed
        } else {
            self.vertical_speed
        };
        let next = speed - self.gravity * DT;
        let dy = (speed * 0.5 + next * 0.5) * DT;
        let (hit, ceiling) = self.queries.sweep([vx * DT, dy, vz * DT], self.push_mass)?;
        let grounded = dy <= 0. && hit.grounded;
        self.vertical_speed = if ceiling || (grounded && next < 0.) {
            0.
        } else {
            next
        };
        self.jump_held = input.jump_held;
        Some(Motion {
            translation: hit.translation,
            support_translation: hit.support_translation,
            grounded,
            hits: hit.hits,
            vertical_speed: self.vertical_speed,
            launched,
        })
    }
}

#[test]
fn surface_replays_legacy_walk_jump_and_obstacles() {
    let settings = MotorSettings {
        bounds: [-10., -10., 10., 10.],
        dt: DT,
        air_control: 0.2,
        impulse: 5.,
        gravity: 10.,
        snap: 0.1,
    };
    let mut state = MotorState::grounded([0.; 2], 0.);
    let query = |_: [f32; 2], to: [f32; 2], _: f32, _: f32| (to[0] < 2.).then_some(0.);
    let mut motor = SurfaceMotor {
        state,
        settings,
        jump_held: false,
        support: query,
    };
    let mut jumps = 0;
    for tick in 0..360 {
        let velocity = if tick < 180 { [2., 1.] } else { [-2., -1.] };
        if tick % 120 == 0 {
            state.flight.request()
        }
        let expected = state.advance(settings, velocity, query);
        let result = motor
            .tick(MotorInput {
                velocity,
                jump_held: tick % 120 < 8,
            })
            .unwrap();
        assert_eq!(motor.state, state);
        assert_eq!(result.launched, expected.launched);
        jumps += usize::from(result.launched);
    }
    assert_eq!(jumps, 3);
}

#[test]
fn moving_deck_checks_clearance_without_adding_walk_velocity() {
    let state = MotorState::grounded([0.; 2], 0.);
    let settings = MotorSettings {
        bounds: [-5., -5., 5., 5.],
        dt: DT,
        air_control: 0.2,
        impulse: 5.,
        gravity: 10.,
        snap: 0.1,
    };
    let mut motor = SurfaceMotor {
        state,
        settings,
        jump_held: false,
        support: |_, _, y, _| Some(y),
    };
    let delta = [0.1, 0.2, 0.];
    let bad = MotorInput {
        velocity: [f32::NAN, 0.],
        jump_held: false,
    };
    assert!(motor.tick_on_support(bad, delta, |_, _| panic!()).is_none());
    assert!(motor
        .tick_on_support(Default::default(), delta, |_, _| false)
        .is_none());
    assert_eq!(state, motor.state);
    let step = motor
        .tick_on_support(Default::default(), delta, |_, _| true)
        .unwrap();
    assert_eq!(delta, step.support_translation);
    assert_eq!(delta, step.translation);
    assert_eq!(motor.state.velocity, [0.; 2]);
    let jump = MotorInput {
        jump_held: true,
        ..Default::default()
    };
    assert!(motor.tick(jump).unwrap().launched);
    assert_eq!(
        motor
            .tick_on_support(jump, delta, |_, _| panic!())
            .unwrap()
            .support_translation,
        [0.; 3]
    );
}
pub mod traversal;
pub mod water;
