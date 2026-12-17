//! Compact reusable 2D helpers: packed sprite frames, fixed-step clock,
//! camera conversion, atlas animation, and an id-based byte-budgeted resource table.
//! The default profile uses only `std`.

use std::collections::BTreeMap;

/// Floats packed per sprite: `x y w h u v uw vh opacity`.
pub const FLOATS_PER_SPRITE: usize = 9;

/// Fixed simulation step (60 Hz).
pub const FIXED_SECONDS: f64 = 1. / 60.;

/// [`FIXED_SECONDS`] as `f32`.
pub const DT: f32 = FIXED_SECONDS as f32;

/// Maximum catch-up steps per presentation frame.
pub const MAX_CATCHUP: u32 = 8;

/// Errors when packing sprites into a [`Frame`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameError {
    Full,
    NonFinite,
}

/// Compact reusable sprite command buffer (nine `f32` per instance).
pub struct Frame {
    data: Vec<f32>,
    capacity: usize,
    count: usize,
}

impl Frame {
    /// Allocate storage for up to `capacity` sprites. Panics if `capacity == 0`.
    pub fn new(capacity: usize) -> Self {
        assert!(capacity > 0, "capacity must be positive");
        Self {
            data: vec![0.; capacity * FLOATS_PER_SPRITE],
            capacity,
            count: 0,
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn count(&self) -> usize {
        self.count
    }

    pub fn reset(&mut self) {
        self.count = 0;
    }

    /// Pack one top-left sprite. Atlas UVs are normalized; opacity is `0..=1`.
    pub fn sprite(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        u: f32,
        v: f32,
        uw: f32,
        vh: f32,
        opacity: f32,
    ) -> Result<(), FrameError> {
        if self.count >= self.capacity {
            return Err(FrameError::Full);
        }
        for n in [x, y, w, h, u, v, uw, vh, opacity] {
            if !n.is_finite() {
                return Err(FrameError::NonFinite);
            }
        }
        let o = self.count * FLOATS_PER_SPRITE;
        self.data[o] = x;
        self.data[o + 1] = y;
        self.data[o + 2] = w;
        self.data[o + 3] = h;
        self.data[o + 4] = u;
        self.data[o + 5] = v;
        self.data[o + 6] = uw;
        self.data[o + 7] = vh;
        self.data[o + 8] = opacity;
        self.count += 1;
        Ok(())
    }

    /// Used floats only (`count * 9`).
    pub fn data(&self) -> &[f32] {
        &self.data[..self.count * FLOATS_PER_SPRITE]
    }
}

/// Presentation clock that emits fixed 1/60 s steps with bounded catch-up.
#[derive(Debug, Default, Clone)]
pub struct FixedClock {
    remainder: f64,
}

impl FixedClock {
    pub fn new() -> Self {
        Self::default()
    }

    /// Accumulate presentation time in seconds; return how many fixed steps to run.
    pub fn advance(&mut self, seconds: f64) -> u32 {
        if !seconds.is_finite() {
            return 0;
        }
        self.remainder += seconds.clamp(0., f64::from(MAX_CATCHUP) * FIXED_SECONDS);
        let steps = ((self.remainder + 1.0e-12) / FIXED_SECONDS).floor() as u32;
        self.remainder = (self.remainder - f64::from(steps) * FIXED_SECONDS).max(0.);
        steps
    }

    /// Interpolation alpha in `[0, 1)` between the last two poses.
    pub fn alpha(&self) -> f32 {
        (self.remainder / FIXED_SECONDS) as f32
    }

    pub fn reset(&mut self) {
        self.remainder = 0.;
    }
}

/// Orthographic camera: world ↔ virtual screen (top-left origin for screen).
#[derive(Debug, Clone)]
pub struct Camera {
    pub x: f32,
    pub y: f32,
    pub zoom: f32,
    pub width: f32,
    pub height: f32,
}

impl Camera {
    /// Camera centered at origin looking at a `width×height` virtual screen.
    pub fn new(width: f32, height: f32) -> Self {
        assert!(width > 0. && height > 0. && width.is_finite() && height.is_finite());
        Self {
            x: 0.,
            y: 0.,
            zoom: 1.,
            width,
            height,
        }
    }

    fn translation(&self) -> (f32, f32) {
        (
            self.width * 0.5 - self.x * self.zoom,
            self.height * 0.5 - self.y * self.zoom,
        )
    }

    pub fn world_to_screen(&self, wx: f32, wy: f32) -> (f32, f32) {
        let (tx, ty) = self.translation();
        (wx * self.zoom + tx, wy * self.zoom + ty)
    }

    pub fn screen_to_world(&self, sx: f32, sy: f32) -> (f32, f32) {
        let (tx, ty) = self.translation();
        let z = self.zoom;
        ((sx - tx) / z, (sy - ty) / z)
    }

    /// Convert a world-space top-left sprite rect into screen space for [`Frame::sprite`].
    pub fn sprite_screen(&self, x: f32, y: f32, w: f32, h: f32) -> (f32, f32, f32, f32) {
        let (sx, sy) = self.world_to_screen(x, y);
        (sx, sy, w * self.zoom, h * self.zoom)
    }
}

/// Normalized atlas rectangle (`u v uw vh`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AtlasRect {
    pub u: f32,
    pub v: f32,
    pub uw: f32,
    pub vh: f32,
}

impl AtlasRect {
    pub const fn new(u: f32, v: f32, uw: f32, vh: f32) -> Self {
        Self { u, v, uw, vh }
    }

    /// One cell in a horizontal strip of `count` equal frames (e.g. 16×1 palette atlas).
    pub fn strip_cell(index: usize, count: usize) -> Self {
        assert!(count > 0 && index < count);
        let uw = 1. / count as f32;
        Self::new(index as f32 * uw, 0., uw, 1.)
    }
}

/// Frame-by-frame atlas clip driven by seconds.
#[derive(Debug, Clone)]
pub struct AtlasClip {
    frames: Vec<AtlasRect>,
    durations: Vec<f32>,
    total: f32,
}

impl AtlasClip {
    /// Uniform per-frame duration in seconds.
    pub fn uniform(frames: &[AtlasRect], frame_seconds: f32) -> Self {
        assert!(!frames.is_empty(), "clip needs frames");
        assert!(frame_seconds >= 0. && frame_seconds.is_finite());
        let durations = vec![frame_seconds; frames.len()];
        let total = frame_seconds * frames.len() as f32;
        Self {
            frames: frames.to_vec(),
            durations,
            total,
        }
    }

    /// Per-frame durations in seconds; lengths must match.
    pub fn with_durations(frames: &[AtlasRect], durations: &[f32]) -> Self {
        assert!(!frames.is_empty(), "clip needs frames");
        assert_eq!(frames.len(), durations.len());
        let mut total = 0f32;
        for &d in durations {
            assert!(d >= 0. && d.is_finite());
            total += d;
        }
        Self {
            frames: frames.to_vec(),
            durations: durations.to_vec(),
            total,
        }
    }

    pub fn duration(&self) -> f32 {
        self.total
    }

    pub fn len(&self) -> usize {
        self.frames.len()
    }

    pub fn is_empty(&self) -> bool {
        self.frames.is_empty()
    }

    /// Sample at `time` seconds, looping when `total > 0`.
    pub fn sample(&self, time: f32) -> (usize, AtlasRect) {
        if self.frames.len() == 1 || self.total <= 0. {
            return (0, self.frames[0]);
        }
        let mut t = time % self.total;
        if t < 0. {
            t += self.total;
        }
        let mut acc = 0f32;
        for (i, &d) in self.durations.iter().enumerate() {
            acc += d;
            if t < acc || i + 1 == self.frames.len() {
                return (i, self.frames[i]);
            }
        }
        let last = self.frames.len() - 1;
        (last, self.frames[last])
    }

    /// Sample clamped to the final frame after `total`.
    pub fn sample_clamped(&self, time: f32) -> (usize, AtlasRect) {
        if time <= 0. || self.total <= 0. {
            return (0, self.frames[0]);
        }
        if time >= self.total {
            let last = self.frames.len() - 1;
            return (last, self.frames[last]);
        }
        self.sample(time)
    }
}

/// Errors for [`ResourceTable`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResourceError {
    Budget,
    Duplicate,
}

/// Id-based table of opaque byte blobs with a hard resident byte budget.
#[derive(Debug, Default)]
pub struct ResourceTable {
    byte_limit: usize,
    used: usize,
    entries: BTreeMap<u32, Vec<u8>>,
}

impl ResourceTable {
    pub fn new(byte_limit: usize) -> Self {
        Self {
            byte_limit,
            used: 0,
            entries: BTreeMap::new(),
        }
    }

    pub fn byte_limit(&self) -> usize {
        self.byte_limit
    }

    pub fn used_bytes(&self) -> usize {
        self.used
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn contains(&self, id: u32) -> bool {
        self.entries.contains_key(&id)
    }

    pub fn get(&self, id: u32) -> Option<&[u8]> {
        self.entries.get(&id).map(|v| v.as_slice())
    }

    /// Insert a new id. Fails on duplicate or if `used + len > byte_limit`.
    pub fn insert(&mut self, id: u32, data: Vec<u8>) -> Result<(), ResourceError> {
        if self.entries.contains_key(&id) {
            return Err(ResourceError::Duplicate);
        }
        let size = data.len();
        if self.used.saturating_add(size) > self.byte_limit {
            return Err(ResourceError::Budget);
        }
        self.entries.insert(id, data);
        self.used += size;
        Ok(())
    }

    /// Replace existing or insert. Restores the previous blob if the new size exceeds budget.
    pub fn replace(&mut self, id: u32, data: Vec<u8>) -> Result<(), ResourceError> {
        let size = data.len();
        let old = self.entries.remove(&id);
        let old_len = old.as_ref().map(|v| v.len()).unwrap_or(0);
        self.used -= old_len;
        if self.used.saturating_add(size) > self.byte_limit {
            self.used += old_len;
            if let Some(prev) = old {
                self.entries.insert(id, prev);
            }
            return Err(ResourceError::Budget);
        }
        self.entries.insert(id, data);
        self.used += size;
        Ok(())
    }

    pub fn remove(&mut self, id: u32) -> Option<Vec<u8>> {
        let data = self.entries.remove(&id)?;
        self.used -= data.len();
        Some(data)
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.used = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_packs_nine_floats_and_rejects_overflow() {
        let mut frame = Frame::new(2);
        assert_eq!(frame.data().len(), 0);
        frame
            .sprite(1., 2., 3., 4., 0.1, 0.2, 0.3, 0.4, 0.5)
            .unwrap();
        assert_eq!(frame.count(), 1);
        assert_eq!(frame.data(), &[1., 2., 3., 4., 0.1, 0.2, 0.3, 0.4, 0.5]);
        frame
            .sprite(10., 20., 30., 40., 0., 0., 1., 1., 1.)
            .unwrap();
        assert_eq!(frame.count(), 2);
        assert_eq!(
            frame.sprite(0., 0., 1., 1., 0., 0., 1., 1., 1.),
            Err(FrameError::Full)
        );
        frame.reset();
        assert_eq!(frame.count(), 0);
        frame.sprite(0., 0., 1., 1., 0., 0., 1., 1., 1.).unwrap();
        assert_eq!(frame.count(), 1);
        assert_eq!(
            frame.sprite(0., f32::NAN, 1., 1., 0., 0., 1., 1., 1.),
            Err(FrameError::NonFinite)
        );
    }

    #[test]
    fn fixed_clock_caps_stalls_and_tracks_alpha() {
        for fps in [30u32, 60, 90, 120] {
            let mut clock = FixedClock::new();
            let steps: u32 = (0..fps).map(|_| clock.advance(1. / f64::from(fps))).sum();
            assert_eq!(steps, 60);
            assert_eq!(clock.advance(f64::NAN), 0);
            assert_eq!(clock.advance(15.), MAX_CATCHUP);
            clock.reset();
            assert_eq!(clock.alpha(), 0.);
        }
    }

    #[test]
    fn camera_round_trips_and_scales_sprites() {
        let mut cam = Camera::new(320., 240.);
        cam.x = 16.;
        cam.y = 8.;
        cam.zoom = 2.;
        let (sx, sy) = cam.world_to_screen(16., 8.);
        assert!((sx - 160.).abs() < 1e-5);
        assert!((sy - 120.).abs() < 1e-5);
        let (wx, wy) = cam.screen_to_world(sx, sy);
        assert!((wx - 16.).abs() < 1e-5);
        assert!((wy - 8.).abs() < 1e-5);
        let (x, y, w, h) = cam.sprite_screen(0., 0., 10., 5.);
        assert!((w - 20.).abs() < 1e-5);
        assert!((h - 10.).abs() < 1e-5);
        let _ = (x, y);
    }

    #[test]
    fn atlas_clip_walks_frames_by_duration() {
        let frames = [
            AtlasRect::strip_cell(0, 16),
            AtlasRect::strip_cell(1, 16),
            AtlasRect::strip_cell(2, 16),
        ];
        let clip = AtlasClip::with_durations(&frames, &[0.03, 0.02, 0.05]);
        assert!((clip.duration() - 0.1).abs() < 1e-6);
        assert_eq!(clip.sample(0.).0, 0);
        assert_eq!(clip.sample(0.035).0, 1);
        assert_eq!(clip.sample_clamped(0.1).0, 2);
        assert_eq!(clip.sample(0.1).0, 0); // loops
        let (i, rect) = clip.sample(0.04);
        assert_eq!(i, 1);
        assert!((rect.u - 1. / 16.).abs() < 1e-6);
    }

    #[test]
    fn resource_table_enforces_byte_budget() {
        let mut table = ResourceTable::new(8);
        table.insert(1, vec![1, 2, 3, 4]).unwrap();
        assert_eq!(table.used_bytes(), 4);
        assert_eq!(table.insert(1, vec![9]), Err(ResourceError::Duplicate));
        assert_eq!(
            table.insert(2, vec![5, 6, 7, 8, 9]),
            Err(ResourceError::Budget)
        );
        table.insert(2, vec![5, 6, 7, 8]).unwrap();
        assert_eq!(table.used_bytes(), 8);
        assert_eq!(table.get(1), Some(&[1, 2, 3, 4][..]));
        table.remove(1);
        assert_eq!(table.used_bytes(), 4);
        table.replace(2, vec![0, 0, 0, 0, 0]).unwrap();
        assert_eq!(table.used_bytes(), 5);
        assert_eq!(table.replace(2, vec![0; 9]), Err(ResourceError::Budget));
        assert_eq!(table.get(2).unwrap().len(), 5);
        table.clear();
        assert!(table.is_empty());
        assert_eq!(table.used_bytes(), 0);
    }
}

#[cfg(all(feature = "native", not(target_arch = "wasm32")))]
pub mod gpu;

#[cfg(feature = "physics")]
pub mod physics;

pub mod advanced;
pub mod rig;
pub mod scene;
pub mod terrain;
pub mod worldgen;

#[cfg(all(feature = "native", not(target_arch = "wasm32")))]
pub mod advanced_gpu;

#[cfg(not(target_arch = "wasm32"))]
pub mod plugin;

#[cfg(all(feature = "native", not(target_arch = "wasm32")))]
pub mod lit;
