//! Readback changes only which conservative path runs. Even during cooldown
//! the scene draws against the current view, with ordinary CPU visibility.
use super::*;

#[derive(Default)]
pub(super) struct Gate {
    anchor: Option<(Vec3, Vec3, u64)>,
    pub epoch: u64,
    seen: u64,
    misses: u8,
    wait: u8,
    pub stats: [u32; 2],
}
impl Gate {
    pub fn allow(&mut self, eye: Vec3, forward: Vec3, revision: u64, sample: &Sample) -> bool {
        if self.anchor.is_none_or(|(e, f, r)| {
            r != revision || e.distance_squared(eye) > 64. || f.dot(forward) < 0.94
        }) {
            self.anchor = Some((eye, forward, revision));
            self.epoch = self.epoch.wrapping_add(1);
            self.misses = 0;
            self.wait = 0;
        }
        if self.seen != sample.serial && self.epoch == sample.epoch {
            self.seen = sample.serial;
            // Preserve Hi-Z when it saves substantial absolute work even if
            // the fraction is small. Require two distinct weak readbacks.
            let rejected = sample.stats[1];
            if rejected >= 50_000 || rejected.saturating_mul(20) >= sample.triangles.max(1) {
                self.misses = 0;
                self.wait = 0;
            } else {
                self.misses = self.misses.saturating_add(1);
                if self.misses >= 2 {
                    self.wait = 90;
                }
            }
        }
        if self.wait > 0 {
            self.wait -= 1;
            self.stats[0] = self.stats[0].wrapping_add(1);
            return false;
        }
        if self.misses >= 2 {
            self.stats[1] = self.stats[1].wrapping_add(1);
            // Retry even if mapping fails or the callback is delayed.
            self.wait = 90;
        }
        true
    }
    pub fn probing(&self) -> bool {
        self.misses >= 2
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn distinct_samples_sleep_probe_and_resume() {
        let mut g = Gate::default();
        let run = |g: &mut Gate, s: &Sample| g.allow(Vec3::ZERO, Vec3::Z, 1, s);
        let mut s = Sample::default();
        assert!(run(&mut g, &s));
        s.epoch = g.epoch;
        s.serial = 1;
        s.triangles = 100_000;
        for _ in 0..100 {
            assert!(run(&mut g, &s));
        }
        s.serial += 1;
        for _ in 0..90 {
            assert!(!run(&mut g, &s));
        }
        assert!(run(&mut g, &s));
        assert_eq!(g.stats, [90, 1]);
        s.serial += 1;
        s.stats[1] = 10_000;
        assert!(run(&mut g, &s));
        assert!(!g.probing());
    }
    #[test]
    fn turn_wakes_and_ignores_late_sample() {
        let mut g = Gate::default();
        let mut s = Sample::default();
        g.allow(Vec3::ZERO, Vec3::Z, 1, &s);
        s.epoch = g.epoch;
        for n in 1..=2 {
            s.serial = n;
            g.allow(Vec3::ZERO, Vec3::Z, 1, &s);
        }
        assert!(g.probing());
        assert!(g.allow(Vec3::ZERO, Vec3::X, 1, &s));
        s.serial += 1;
        assert!(g.allow(Vec3::ZERO, Vec3::X, 1, &s));
        assert_eq!(g.misses, 0);
    }
}
