use glam::Vec2;

/// Reversible normalized clock. Repeated target snapshots never restart motion.
#[derive(Clone, Copy, Default, Debug)]
pub struct Transition(f32);
impl Transition {
    pub fn settled(on: bool) -> Self {
        Self(if on { 1. } else { 0. })
    }
    pub fn advance(&mut self, on: bool, dt: f32, duration: f32) -> bool {
        let old = self.0;
        let step = if duration > 0. {
            dt.max(0.) / duration
        } else {
            1.
        };
        self.0 = (old + if on { step } else { -step }).clamp(0., 1.);
        self.0 != old
    }
    pub fn weight(self) -> f32 {
        smooth(self.0)
    }
    /// Align with the seat before fully lowering the hips. Reverse to stand.
    pub fn seat(self) -> SeatBlend {
        SeatBlend {
            align: smooth(self.0 / 0.48),
            bend: smooth((self.0 - 0.48) / 0.52),
        }
    }
}
fn smooth(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}
#[derive(Clone, Copy, Default, Debug)]
pub struct SeatBlend {
    pub align: f32,
    pub bend: f32,
}
impl SeatBlend {
    pub fn yaw(self, from: f32, to: f32) -> f32 {
        let d = to - from;
        from + self.align * d.sin().atan2(d.cos())
    }
    /// Sample steps by distance along the approach. The same phase runs
    /// backwards on departure. Settle both feet before flexing the knees.
    pub fn approach(self, travel: Vec2, yaw: f32, walking: super::Gait) -> super::Gait {
        let distance = travel.length();
        if self.align <= 0. {
            return walking;
        }
        let fade = smooth(self.align / 0.16);
        let steps = fade * smooth((1. - self.align) / 0.16) * smooth(distance / 0.55);
        let mut gait = walking;
        gait.weight = walking.weight * (1. - fade) + steps;
        gait.run = walking.run * (1. - fade);
        if steps > 0. {
            gait.phase = self.align * distance * std::f32::consts::TAU / super::Gait::stride(0.);
            gait.stride_yaw = travel.x.atan2(travel.y) - yaw;
        }
        gait
    }
    /// Vertical travel of a rotating thigh, also suitable for a camera pivot.
    pub fn drop_weight(self) -> f32 {
        1. - (self.bend * std::f32::consts::FRAC_PI_2).cos()
    }
}

/// Rotate a horizontal fixture and its local axis about a fixed world hinge.
pub fn hinged(pivot: Vec2, center: Vec2, axis: Vec2, radians: f32) -> (Vec2, Vec2) {
    let r = Vec2::from_angle(radians);
    (pivot + r.rotate(center - pivot), r.rotate(axis))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reverse_without_restart() {
        let mut t = Transition::default();
        t.advance(true, 0.5, 1.);
        let mid = t.seat();
        assert!(mid.align > mid.bend && mid.bend > 0.);
        assert!(mid.yaw(3., -3.) > 3.);
        t.advance(false, 0.1, 1.);
        assert!(t.weight() < 0.5);
        t.advance(true, 0.1, 1.);
        assert_eq!(t.weight(), 0.5);
        t.advance(true, 2., 1.);
        assert!(!t.advance(true, 1., 1.));
        assert_eq!(t.seat().bend, 1.);
    }
    #[test]
    fn step_settles_before_bending() {
        let gait = super::super::Gait::default();
        let sample = |t| Transition(t).seat().approach(Vec2::X, 0., gait);
        assert_eq!(sample(0.).weight, 0.);
        assert!(sample(0.24).weight > 0.9);
        assert_eq!(sample(0.48).weight, 0.);
        assert_eq!(sample(1.).weight, 0.);
    }
    #[test]
    fn hinge_keeps_jamb_fixed() {
        let p = Vec2::new(3., 4.);
        for a in [0., 0.7, std::f32::consts::FRAC_PI_2] {
            let (c, u) = hinged(p, p + Vec2::X * 0.7, Vec2::X, a);
            assert!((c - u * 0.7).distance(p) < 1e-6);
        }
    }
}

impl Transition {
    /// Smooth subinterval on the same reversible clock.
    pub fn interval(self, start: f32, end: f32) -> f32 {
        smooth((self.0 - start) / (end - start))
    }
    /// Offset along the pull axis. Run the same reversible sweep in the
    /// renderer and the authoritative collision scene.
    pub fn chair_offset(self, pull: f32) -> f32 {
        pull * (self.interval(0.20, 0.39) - self.interval(0.84, 1.))
    }

    /// Do not advance a chair into a newly occupied section of the path.
    pub fn advance_chair(
        &mut self,
        seated: bool,
        dt: f32,
        duration: f32,
        pull: f32,
        clear: impl FnOnce(f32, f32) -> bool,
    ) -> bool {
        let mut next = *self;
        if !next.advance(seated, dt, duration) {
            return false;
        }
        let a = self.chair_offset(pull);
        let b = next.chair_offset(pull);
        if a != b && !clear(a, b) {
            return false;
        }
        *self = next;
        true
    }

    /// The chair moves first, then the actor enters from the free side,
    /// backs onto the cushion and slides in with it. Use zero pull for a clear seat.
    pub fn chair(
        self,
        start: Vec2,
        seat: Vec2,
        forward: Vec2,
        side: Vec2,
        pull: f32,
    ) -> ChairSample {
        let approach = self.interval(0., 0.20);
        let pull_phase = self.interval(0.20, 0.39);
        let bend = self.interval(0.64, 0.84);
        let chair = seat - forward * self.chair_offset(pull);
        let stand = seat + forward * (0.37 - pull);
        let rear = (-(start - seat).dot(forward)).max(0.);
        let beside = seat + side * 0.53 - forward * 0.10;
        let corner = seat + side * 0.53 - forward * rear;
        let path = if rear > 0.42 {
            start
                .lerp(corner, self.interval(0., 0.10))
                .lerp(beside, self.interval(0.10, 0.20))
        } else {
            start.lerp(beside, approach)
        };
        let body = if pull <= 0. {
            start.lerp(stand, self.interval(0., 0.64))
        } else {
            (path - forward * pull * pull_phase)
                .lerp(stand + side * 0.53, self.interval(0.39, 0.50))
                .lerp(stand, self.interval(0.50, 0.64))
        }
        .lerp(chair, bend);
        let grip = if pull > 0. {
            self.interval(0.12, 0.20) * (1. - self.interval(0.39, 0.46))
        } else {
            0.
        };
        ChairSample {
            chair,
            body,
            grip,
            blend: SeatBlend {
                align: self.interval(0., 0.64),
                bend,
            },
        }
    }
}
#[derive(Clone, Copy, Debug)]
pub struct ChairSample {
    pub grip: f32,
    pub chair: Vec2,
    pub body: Vec2,
    pub blend: SeatBlend,
}

#[test]
fn chair_clears_actor_before_lowering() {
    let mut t = Transition::default();
    for _ in 0..101 {
        let s = t.chair(Vec2::X, Vec2::ZERO, Vec2::Y, Vec2::X, 0.6);
        if s.blend.bend == 0. {
            assert!(s.body.distance(s.chair) > 0.35);
        }
        if s.blend.bend == 1. {
            assert!(s.body.distance(s.chair) < 1e-5);
        }
        t.advance(true, 0.01, 1.);
    }
    let s = t.chair(Vec2::Y, Vec2::ZERO, Vec2::Y, Vec2::X, 0.);
    assert_eq!(s.body, Vec2::ZERO);
    assert_eq!(s.chair, Vec2::ZERO);
}

#[test]
fn chair_return_waits_until_the_sweep_is_clear() {
    let mut clock = Transition::default();
    clock.advance_chair(true, 0.5, 1., 0.57, |_, _| true);
    assert_eq!(clock.chair_offset(0.57), 0.57);
    assert!(!clock.advance_chair(false, 0.3, 1., 0.57, |_, _| false));
    assert_eq!(clock.chair_offset(0.57), 0.57);
    assert!(clock.advance_chair(false, 0.5, 1., 0.57, |_, _| true));
    assert_eq!(clock.chair_offset(0.57), 0.);
}
