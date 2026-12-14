pub const FIXED_SECONDS: f64 = 1. / 60.;

#[derive(Default)]
pub struct FixedClock {
    remainder: f64,
}

impl FixedClock {
    /// Accumulate one presentation frame. Eight simulation steps bound catch-up work.
    pub fn advance(&mut self, seconds: f64) -> u32 {
        if !seconds.is_finite() {
            return 0;
        }
        self.remainder += seconds.clamp(0., 8. * FIXED_SECONDS);
        let steps = ((self.remainder + 1.0e-12) / FIXED_SECONDS).floor() as u32;
        self.remainder = (self.remainder - f64::from(steps) * FIXED_SECONDS).max(0.);
        steps
    }
    pub fn alpha(&self) -> f32 {
        (self.remainder / FIXED_SECONDS) as f32
    }
    pub fn reset(&mut self) {
        self.remainder = 0.;
    }
}

pub const DT: f32 = FIXED_SECONDS as f32;

#[test]
fn fixed_rate_survives_frame_changes_and_caps_stalls() {
    for fps in [30, 60, 90, 120] {
        let mut clock = FixedClock::default();
        assert_eq!(
            (0..fps)
                .map(|_| clock.advance(1. / fps as f64))
                .sum::<u32>(),
            60
        );
        assert_eq!(clock.advance(f64::NAN), 0);
        assert_eq!(clock.advance(15.), 8);
        clock.reset();
        assert_eq!(clock.alpha(), 0.);
    }
}
