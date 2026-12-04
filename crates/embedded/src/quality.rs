//! Shared render settings for the five zero-based browser quality tiers.
//!
//! Choose a [DeviceProfile] once, before creating pipelines. Compact devices
//! use single sampling and skip compute occlusion. During play, pass each new
//! tier to [RenderProfile::for_tier]. Apply its geometry factor to the scene,
//! its shadow resolution through `sunlight::ShadowMaps::set_resolution`, and
//! its optional reflection settings through `planar::Reflections::configure`.
//! Custom games can also supply their own settings. Distances, camera framing,
//! map boundaries and material responses remain application decisions.

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ReflectionQuality {
    /// Longest texture dimension in pixels.
    pub max_side: u32,
    /// Moving views always refresh. Zero refreshes every frame even at rest.
    pub idle_interval: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RenderProfile {
    pub geometry: f32,
    pub shadow_side: u32,
    pub reflections: Option<ReflectionQuality>,
}

impl RenderProfile {
    pub const fn for_tier(tier: u8) -> Self {
        let (geometry, shadow_side, reflections) = match tier {
            0 => (0.4, 384, None),
            1 => (0.5, 512, None),
            2 => (0.75, 768, None),
            3 => (
                1.,
                1024,
                Some(ReflectionQuality {
                    max_side: 640,
                    idle_interval: 1. / 20.,
                }),
            ),
            _ => (
                1.35,
                1536,
                Some(ReflectionQuality {
                    max_side: 1024,
                    idle_interval: 1. / 30.,
                }),
            ),
        };
        Self {
            geometry,
            shadow_side,
            reflections,
        }
    }

    #[cfg(feature = "gpu")]
    pub fn shadow_maps(
        self,
        device: &wgpu::Device,
        static_layer: bool,
    ) -> crate::sunlight::ShadowMaps {
        crate::sunlight::ShadowMaps::new(
            device,
            static_layer.then_some(self.shadow_side),
            self.shadow_side,
        )
    }
}

/// Suggested soft budget for streamed geometry, including CPU cluster data.
/// Base geometry, render targets and textures need separate budgets. Games
/// may pass a different limit to `Paging::set_budget` for their asset scale.
pub fn geometry_budget(quality: f32) -> u64 {
    let mib = if quality < 1. {
        16
    } else if quality > 1. {
        48
    } else {
        28
    };
    mib * 1024 * 1024
}

/// Startup choices affecting pipeline compatibility. The initial tier may
/// come from a saved measurement independently of the hardware class.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DeviceProfile {
    pub compact: bool,
    pub initial: RenderProfile,
}

impl DeviceProfile {
    pub const fn new(compact: bool) -> Self {
        Self {
            compact,
            initial: RenderProfile::for_tier(if compact { 1 } else { 3 }),
        }
    }

    pub fn with_tier(self, tier: u8) -> Self {
        Self {
            initial: RenderProfile::for_tier(tier),
            ..self
        }
    }

    #[cfg(feature = "gpu")]
    pub fn samples(self, adapter: &wgpu::Adapter, color: wgpu::TextureFormat) -> u32 {
        if self.compact {
            return 1;
        }
        let color = adapter.get_texture_format_features(color).flags;
        let depth = adapter
            .get_texture_format_features(wgpu::TextureFormat::Depth24Plus)
            .flags;
        if color.sample_count_supported(4)
            && color.contains(wgpu::TextureFormatFeatureFlags::MULTISAMPLE_RESOLVE)
            && depth.sample_count_supported(4)
        {
            4
        } else {
            1
        }
    }

    #[cfg(feature = "gpu")]
    pub fn hiz(self, adapter: &wgpu::Adapter, device: &wgpu::Device) -> Option<crate::hiz::HiZ> {
        if self.compact {
            None
        } else {
            crate::hiz::HiZ::new(adapter, device)
        }
    }
}

/// Counts changed camera frames between quality samples. Games can also
/// supply a moving-object or input signal instead of comparing camera views.
#[derive(Default)]
pub struct MotionFrames(u32);
impl MotionFrames {
    pub fn observe(&mut self, moving: bool) {
        self.0 = self.0.saturating_add(u32::from(moving));
    }

    pub fn take(&mut self) -> u32 {
        std::mem::take(&mut self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_match_the_five_browser_tiers() {
        let levels = [0, 1, 2, 3, 4].map(RenderProfile::for_tier);
        assert_eq!(levels.map(|p| p.geometry), [0.4, 0.5, 0.75, 1., 1.35]);
        assert_eq!(levels.map(|p| p.shadow_side), [384, 512, 768, 1024, 1536]);
        assert_eq!(
            levels.map(|p| p.reflections.map(|r| r.max_side)),
            [None, None, None, Some(640), Some(1024)]
        );
        assert_eq!(RenderProfile::for_tier(255), levels[4]);
        assert_eq!(DeviceProfile::new(true).initial, levels[1]);
        assert_eq!(DeviceProfile::new(false).initial, levels[3]);
        assert_eq!(DeviceProfile::new(true).with_tier(4).initial, levels[4]);
    }

    #[test]
    fn streaming_cost_tracks_geometry_even_with_manual_overrides() {
        assert_eq!(
            [0.4, 0.5, 0.75, 1., 1.35].map(|q| geometry_budget(q) >> 20),
            [16, 16, 16, 28, 48]
        );
    }

    #[cfg(feature = "gpu")]
    #[test]
    #[ignore = "requires a graphics adapter"]
    fn gpu_tier_changes_resize_targets_and_reset_caches() {
        use crate::{gpu::GraphicsDevice, planar::Reflections, sunlight::CasterCache};
        use glam::{Mat4, Vec3};
        let GraphicsDevice { device, .. } = pollster::block_on(GraphicsDevice::open(
            &wgpu::Instance::default(),
            None,
            wgpu::PowerPreference::LowPower,
        ))
        .unwrap();
        let low = RenderProfile::for_tier(1);
        let high = RenderProfile::for_tier(4);
        let mut sun = low.shadow_maps(&device, true);
        let mut cache = CasterCache::default();
        let needs_pass =
            |cache: &mut CasterCache| cache.needs_pass(Mat4::IDENTITY, std::iter::empty());
        assert!(needs_pass(&mut cache));
        sun.dirty = false;
        sun.set_resolution(&device, Some(low.shadow_side), low.shadow_side, &mut cache);
        assert!(!sun.dirty && !needs_pass(&mut cache));
        sun.set_resolution(
            &device,
            Some(high.shadow_side),
            high.shadow_side,
            &mut cache,
        );
        assert!(sun.dirty && needs_pass(&mut cache));
        assert_eq!(sun.view.texture().width(), 1536);
        let mut mirrors = Reflections::<1>::new(&device, 800, 600, 1, low.reflections);
        let eye = Vec3::new(0., 2., 4.);
        let view =
            Mat4::perspective_rh(1., 1., 0.1, 100.) * Mat4::look_at_rh(eye, Vec3::ZERO, Vec3::Y);
        let update = |m: &mut Reflections<1>| {
            m.update(
                0,
                view,
                eye,
                1.,
                ((Vec3::new(-2., 0., -2.), Vec3::new(2., 0., 2.)), 0.),
                |_, _| false,
            )
        };
        assert_eq!(mirrors.target.size, (1, 1));
        assert!(update(&mut mirrors).is_none());
        mirrors.configure(&device, 800, 600, high.reflections);
        assert_eq!(mirrors.target.size, (800, 600));
        assert!(update(&mut mirrors).is_some());
        assert!(update(&mut mirrors).is_none());
        mirrors.resize(&device, 600, 800);
        assert!(update(&mut mirrors).is_some());
        mirrors.configure(&device, 600, 800, low.reflections);
        assert_eq!(mirrors.target.size, (1, 1));
        assert!(update(&mut mirrors).is_none());
    }

    #[test]
    fn motion_counts_reset_between_samples() {
        let mut frames = MotionFrames::default();
        for moving in [true, false, true] {
            frames.observe(moving);
        }
        assert_eq!(frames.take(), 2);
        assert_eq!(frames.take(), 0);
    }
}
