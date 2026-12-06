//! SDK services for applications with an existing window and game-specific GPU passes.
#[cfg(feature = "baking")]
pub mod baking;
#[cfg(feature = "physics")]
pub mod camera;
#[cfg(feature = "physics")]
pub mod collision;
#[cfg(feature = "gpu")]
pub mod frame;
#[cfg(feature = "gpu")]
pub mod gpu;
#[cfg(feature = "walk")]
pub mod walk;

#[cfg(feature = "animation")]
pub mod animation;
#[cfg(feature = "animation")]
pub mod crowd;

#[cfg(feature = "environment")]
pub mod environment;
pub mod quality;
pub mod pose_quality;
pub mod texture;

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

#[cfg(feature = "streaming")]
pub mod streaming;

#[cfg(feature = "gpu")]
pub mod bands;
#[cfg(feature = "gpu")]
pub mod packed;
#[cfg(feature = "gpu")]
pub mod planar;
#[cfg(feature = "gpu")]
pub mod scenery;
#[cfg(feature = "gpu")]
pub mod sunlight;

#[cfg(feature = "gpu")]
pub mod coverage;
#[cfg(feature = "gpu")]
pub mod hiz;

#[cfg(all(feature = "animation", feature = "physics"))]
pub mod interaction;

#[cfg(any(feature = "gpu", feature = "physics"))]
pub mod orbit;
