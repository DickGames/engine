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
            align: smooth(self.0 / 0.68),
            bend: smooth((self.0 - 0.28) / 0.72),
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
    fn hinge_keeps_jamb_fixed() {
        let p = Vec2::new(3., 4.);
        for a in [0., 0.7, std::f32::consts::FRAC_PI_2] {
            let (c, u) = hinged(p, p + Vec2::X * 0.7, Vec2::X, a);
            assert!((c - u * 0.7).distance(p) < 1e-6);
        }
    }
}
