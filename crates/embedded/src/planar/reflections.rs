//! Reusable reflection targets and per-plane visibility caches.
use super::{footprint, Footprint, Refresh, Targets};
use crate::quality::ReflectionQuality;
use glam::{Mat4, Vec3};

#[derive(Clone, Copy, PartialEq)]
struct Key {
    view: Mat4,
    eye: Vec3,
    bounds: (Vec3, Vec3),
    margin: f32,
}

#[derive(Default)]
struct Plane {
    refresh: Refresh,
    pending: bool,
    cached: Option<(Key, Option<Footprint>)>,
}

impl Plane {
    fn due(&mut self, view: Mat4, now: f64, interval: f64, tracked: bool) -> bool {
        if (tracked && !self.pending) || !self.refresh.due(view, now, interval) {
            return false;
        }
        self.pending = false;
        true
    }
}

/// One stable layout for the lifetime of the pipelines. Disabled reflections
/// retain 1×1 bindings so materials can fall back to sky shading without
/// recompilation. Call [Self::invalidate] when occluders or scene content change.
pub struct Reflections<const N: usize> {
    pub layout: wgpu::BindGroupLayout,
    pub samples: u32,
    pub target: Targets,
    quality: Option<ReflectionQuality>,
    planes: [Plane; N],
    content: Option<Vec<u8>>,
}

impl<const N: usize> Reflections<N> {
    pub fn new(
        device: &wgpu::Device,
        width: u32,
        height: u32,
        samples: u32,
        quality: Option<ReflectionQuality>,
    ) -> Self {
        let layout = Targets::layout(device, N);
        let size = Self::size(width, height, quality);
        let target = Targets::new(device, &layout, N, size, samples);
        Self {
            layout,
            samples,
            target,
            quality,
            content: None,
            planes: std::array::from_fn(|_| Plane::default()),
        }
    }

    fn size(width: u32, height: u32, quality: Option<ReflectionQuality>) -> (u32, u32) {
        Targets::size(width, height, quality.map_or(1, |q| q.max_side))
    }

    pub fn invalidate(&mut self) {
        self.planes = std::array::from_fn(|_| Plane::default());
    }

    /// Opt into content-aware reuse. Supply the material/lighting inputs
    /// that affect reflected pixels, including an animation tick if needed.
    /// A dirty plane stays pending until its refresh interval permits drawing.
    pub fn observe(&mut self, inputs: &[u8], changed: bool) {
        if changed || self.content.as_deref() != Some(inputs) {
            let previous = self.content.get_or_insert_with(Vec::new);
            previous.clear();
            previous.extend_from_slice(inputs);
            for plane in &mut self.planes {
                plane.pending = true;
            }
        }
    }

    pub fn configure(
        &mut self,
        device: &wgpu::Device,
        width: u32,
        height: u32,
        quality: Option<ReflectionQuality>,
    ) {
        let size = Self::size(width, height, quality);
        if size != self.target.size {
            self.target = Targets::new(device, &self.layout, N, size, self.samples);
        } else if self.quality == quality {
            return;
        }
        self.quality = quality;
        self.invalidate();
    }

    pub fn resize(&mut self, device: &wgpu::Device, width: u32, height: u32) {
        self.configure(device, width, height, self.quality);
    }

    /// Return plane height and visible footprint only when a pass is needed.
    pub fn update(
        &mut self,
        index: usize,
        view: Mat4,
        eye: Vec3,
        now: f64,
        receiver: ((Vec3, Vec3), f32),
        hidden: impl FnMut(Vec3, Vec3) -> bool,
    ) -> Option<(f32, Footprint)> {
        let quality = self.quality?;
        let (bounds, margin) = receiver;
        let height = (bounds.0.y + bounds.1.y) * 0.5;
        if eye.y <= height {
            return None;
        }
        let plane = self.planes.get_mut(index)?;
        let key = Key {
            view,
            eye,
            bounds,
            margin,
        };
        if !plane.cached.is_some_and(|(old, _)| old == key) {
            plane.cached = Some((
                key,
                footprint(view, bounds, self.target.size, margin, hidden),
            ));
            plane.refresh.invalidate();
            plane.pending = true;
        }
        if !plane.due(view, now, quality.idle_interval, self.content.is_some()) {
            return None;
        }
        Some((height, plane.cached?.1?))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_content_survives_throttle_and_idle_views_reuse_the_target() {
        let mut plane = Plane::default();
        let view = Mat4::IDENTITY;
        plane.pending = true;
        assert!(plane.due(view, 1., 0.1, true));
        plane.pending = true;
        assert!(!plane.due(view, 1.02, 0.1, true));
        assert!(plane.due(view, 1.2, 0.1, true));
        assert!(!plane.due(view, 2., 0.1, true));
        assert!(plane.due(view, 2., 0.1, false));
    }
    #[test]
    fn reflection_size_follows_tier_and_rotation() {
        let size = |w, h, t| {
            Reflections::<2>::size(w, h, crate::quality::RenderProfile::for_tier(t).reflections)
        };
        assert_eq!(size(1920, 1080, 2), (1, 1));
        assert_eq!(size(1920, 1080, 3), (640, 360));
        assert_eq!(size(1080, 1920, 4), (576, 1024));
    }
}
