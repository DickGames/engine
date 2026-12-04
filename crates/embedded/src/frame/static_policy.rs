//! Estimate what a full-screen color/depth restore can actually replace.
//! Counts come from the selected LOD and instance batches, before GPU rejection.
//! No extra scene traversal, capture allocation, or synchronous GPU readback.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StaticWork {
    pub static_triangles: u32,
    pub dynamic_triangles: u32,
    /// Only entirely static batches disappear on restore. Mixed batches still draw.
    pub static_draws: u32,
    pub dynamic_draws: u32,
}

impl StaticWork {
    /// Conservative estimate, not GPU timing. The restore costs at least one draw
    /// plus a full color/depth read per sample. Give credit only for commands
    /// actually removed. Raise the bar for views dominated by animated content.
    pub fn worth_caching(self, width: u32, height: u32, samples: u32) -> bool {
        let pixels = u64::from(width) * u64::from(height);
        let samples = pixels.saturating_mul(u64::from(samples));
        let threshold = 8_000 + samples / 200;
        // A moderate mesh split over several removable batches can still
        // benefit at 4x MSAA. Count only net savings after the restore draw.
        const TRIANGLES_PER_DRAW: u64 = 1_024;
        let saved = u64::from(self.static_triangles)
            + TRIANGLES_PER_DRAW * u64::from(self.static_draws.saturating_sub(1));
        let mostly_dynamic = self.static_triangles.saturating_mul(3) < self.dynamic_triangles;
        self.static_triangles != 0 && saved >= threshold * if mostly_dynamic { 2 } else { 1 }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn several_eliminated_batches_can_justify_a_multisampled_restore() {
        let mut work = StaticWork {
            static_triangles: 25_800,
            dynamic_triangles: 10_400,
            static_draws: 8,
            dynamic_draws: 9,
        };
        assert!(work.worth_caching(1360, 840, 4));
        work.static_draws = 1;
        assert!(!work.worth_caching(1360, 840, 4));
    }

    #[test]
    fn work_depends_on_what_can_be_skipped_and_restore_size() {
        let mut w = StaticWork {
            static_triangles: 3_000,
            dynamic_triangles: 26_000,
            static_draws: 0,
            dynamic_draws: 14,
        };
        assert!(!w.worth_caching(233, 412, 1));
        assert!(!w.worth_caching(1360, 840, 4));
        w.static_triangles = 120_000;
        assert!(w.worth_caching(1360, 840, 4));
        w.static_triangles = 20_000;
        assert!(w.worth_caching(1360, 840, 1));
        assert!(!w.worth_caching(1360, 840, 4));
        w.dynamic_draws = 1_000;
        assert!(!w.worth_caching(1360, 840, 4));
        w.static_draws = 30;
        assert!(w.worth_caching(1360, 840, 4));
        w.dynamic_triangles = 200_000;
        assert!(!w.worth_caching(1360, 840, 4));
    }
}
