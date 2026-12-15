//! Fixed-tick motion shared by prediction and authoritative replay.
//! Supply world-space desired velocity after validating input against game rules.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct MotorState {
    pub position: [f32; 2],
    pub floor: f32,
    pub velocity: [f32; 2],
    pub flight: Flight,
    /// Included in authoritative checkpoints so replay resumes the same arc.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub crossing: Option<crate::traversal::Crossing>,
}

#[derive(Clone, Copy, Debug)]
pub struct MotorSettings {
    pub bounds: [f32; 4],
    pub dt: f32,
    /// Fraction of desired velocity applied per airborne tick, in [0,1].
    /// Compute once for the chosen tick rate on both peers.
    pub air_control: f32,
    pub impulse: f32,
    pub gravity: f32,
    pub snap: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MotorStep {
    pub requested: [f32; 2],
    pub travel: [f32; 2],
    pub launched: bool,
}

impl MotorState {
    pub fn grounded(position: [f32; 2], floor: f32) -> Self {
        Self {
            position,
            floor,
            velocity: [0.; 2],
            flight: Flight::default(),
            crossing: None,
        }
    }
    /// Resolve X before Z, carrying the first accepted support into the second
    /// query. A rejected axis does not prevent sliding along the other one.
    /// Call flight.request() before this tick on a jump press.
    pub fn advance(
        &mut self,
        settings: MotorSettings,
        desired: [f32; 2],
        mut support: impl FnMut([f32; 2], [f32; 2], f32, f32) -> Option<f32>,
    ) -> MotorStep {
        let MotorSettings {
            bounds,
            dt,
            air_control,
            impulse,
            gravity,
            snap,
        } = settings;
        assert!(dt.is_finite() && dt > 0. && (0.0..=1.0).contains(&air_control));
        let start = self.position;
        let floor = self.floor;
        let mut requested = [0.; 2];
        let mut travel = [0.; 2];
        for axis in 0..2 {
            let speed = if self.flight.offset > 0. {
                self.velocity[axis] + (desired[axis] - self.velocity[axis]) * air_control
            } else {
                desired[axis]
            };
            requested[axis] = speed * dt;
            let mut target = self.position;
            target[axis] = (target[axis] + requested[axis]).clamp(bounds[axis], bounds[axis + 2]);
            // Both axes see the same world-space feet during flight. A new
            // support under X must not add its height to the jump on Z.
            let offset = if self.flight.offset > 0. {
                (floor + self.flight.offset - self.floor).max(0.)
            } else {
                0.
            };
            if let Some(y) =
                support(self.position, target, self.floor, offset).filter(|v| v.is_finite())
            {
                self.position = target;
                self.floor = y;
            }
            travel[axis] = self.position[axis] - start[axis];
            self.velocity[axis] = travel[axis] / dt;
        }
        let previous = self.flight.speed;
        self.flight
            .advance(dt, self.floor - floor, impulse, gravity, snap);
        MotorStep {
            requested,
            travel,
            launched: previous <= 0. && self.flight.speed > 0.,
        }
    }
}

impl IndexedWalkSurface<'_> {
    /// Grounded stair limits still apply. Allow a drop or an already airborne
    /// character clearing a higher landing only inside the walkable footprint.
    /// The ledge exception applies to a single short step (at most 10 cm).
    pub fn airborne_step(
        &self,
        from: [f32; 2],
        to: [f32; 2],
        floor: f32,
        offset: f32,
        height: f32,
        width: f32,
        snap: f32,
    ) -> Option<f32> {
        self.character_step(from, to, floor, height, width, snap)
            .or_else(|| {
                if from == to
                    || (to[0] - from[0]).hypot(to[1] - from[1]) > 0.1
                    || !self.permits(from)
                    || !self.permits(to)
                {
                    return None;
                }
                let y = self.elevation_near(to, floor);
                let rise = y - floor;
                (rise < -snap || (offset > 0. && rise <= offset)).then_some(y)
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const SETTINGS: MotorSettings = MotorSettings {
        bounds: [-10., -10., 10., 10.],
        dt: 1. / 60.,
        air_control: 0.05,
        impulse: 5.65,
        gravity: 18.,
        snap: 0.24,
    };
    #[test]
    fn blocked_axis_slides_and_checkpoint_replays_landing() {
        let mut s = MotorState::grounded([0.; 2], 0.);
        s.flight.request();
        let wall = |_: [f32; 2], to: [f32; 2], _: f32, _: f32| (to[0] <= 0.).then_some(0.);
        let first = s.advance(SETTINGS, [3., 3.], wall);
        assert!(first.launched && first.travel[0] == 0. && first.travel[1] > 0.);
        let mut restored = s;
        for _ in 0..90 {
            assert_eq!(
                s.advance(SETTINGS, [0., 2.], wall),
                restored.advance(SETTINGS, [0., 2.], wall)
            );
            assert_eq!(s, restored);
        }
        assert_eq!(s.flight.offset, 0.);
    }
    #[test]
    fn raised_landing_needs_clearance_and_a_permitted_endpoint() {
        let ramps = IndexedRamps::from(vec![
            Ramp {
                bounds: [-1., -1., 0., 1.],
                start: [0.; 3],
                end: [0.; 3],
                treads: 0,
            },
            Ramp {
                bounds: [0., -1., 1., 1.],
                start: [0., 0., 0.5],
                end: [0., 0., 0.5],
                treads: 0,
            },
        ]);
        let s = IndexedWalkSurface {
            bounds: [-1., -1., 1., 1.],
            base_y: 0.,
            ramps: &ramps,
            obstacles: &[[0.05, -1., 1., 1.]],
        };
        let step = |x, h| s.airborne_step([-0.02, 0.], [x, 0.], 0., h, 0.22, 0.09, 0.24);
        assert_eq!(step(0.02, 0.4), None);
        assert_eq!(step(0.02, 0.5), Some(0.5));
        assert_eq!(step(0.06, 0.8), None);
    }
}

#[test]
fn second_axis_cannot_spend_jump_height_twice() {
    let mut m = MotorState::grounded([0.; 2], 0.);
    m.flight.offset = 0.6;
    let cfg = MotorSettings {
        bounds: [-5., -5., 5., 5.],
        dt: 1. / 60.,
        air_control: 1.,
        impulse: 5.,
        gravity: 18.,
        snap: 0.2,
    };
    m.advance(cfg, [2., 2.], |a, b, y, offset| {
        let h = if a[0] != b[0] { 0.5 } else { 0.9 };
        (y + offset >= h).then_some(h)
    });
    assert_eq!(m.position[1], 0.);
    assert_eq!(m.floor, 0.5);
}
