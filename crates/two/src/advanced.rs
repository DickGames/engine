//! Optional advanced 2D sprite frame v1. Sixteen floats per instance; batched by
//! page/filter/clip. Matches `web/2d/frame.mjs`. No GPU deps.

/// Floats per instance: `x y w h u v uw vh opacity pivotX pivotY rotation r g b pad`.
pub const FLOATS: usize = 16;

/// Protocol version (same as JS `createFrame`).
pub const VERSION: u32 = 1;

/// Texture filter for a batch.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Filter {
    Nearest,
    Linear,
}

/// Contiguous run of instances sharing page, filter, and clip.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Batch {
    pub start: usize,
    pub count: usize,
    pub page: u32,
    pub filter: Filter,
    pub clip: Option<[i32; 4]>,
}

/// Optional sprite fields; defaults match JS `createFrame` sprite options.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SpriteOptions {
    pub u: f32,
    pub v: f32,
    pub uw: f32,
    pub vh: f32,
    pub opacity: f32,
    pub pivot_x: f32,
    pub pivot_y: f32,
    pub rotation: f32,
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub flip_x: bool,
    pub flip_y: bool,
    pub page: u32,
    pub filter: Filter,
    pub clip: Option<[i32; 4]>,
}

impl Default for SpriteOptions {
    fn default() -> Self {
        Self {
            u: 0.,
            v: 0.,
            uw: 1.,
            vh: 1.,
            opacity: 1.,
            pivot_x: 0.,
            pivot_y: 0.,
            rotation: 0.,
            r: 1.,
            g: 1.,
            b: 1.,
            flip_x: false,
            flip_y: false,
            page: 0,
            filter: Filter::Nearest,
            clip: None,
        }
    }
}

/// Errors when packing into an [`AdvancedFrame`]. Validation fails leave the frame unchanged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AdvancedError {
    Full,
    NonFinite,
}

/// Advanced sprite command buffer (sixteen `f32` per instance) with page/filter/clip batches.
pub struct AdvancedFrame {
    data: Vec<f32>,
    capacity: usize,
    count: usize,
    batches: Vec<Batch>,
}

impl AdvancedFrame {
    /// Allocate storage for up to `capacity` sprites. Panics if `capacity == 0`.
    pub fn new(capacity: usize) -> Self {
        assert!(capacity > 0, "capacity must be positive");
        Self {
            data: vec![0.; capacity * FLOATS],
            capacity,
            count: 0,
            batches: Vec::new(),
        }
    }

    pub fn version(&self) -> u32 {
        VERSION
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn count(&self) -> usize {
        self.count
    }

    pub fn batches(&self) -> &[Batch] {
        &self.batches
    }

    /// Used floats only (`count * 16`).
    pub fn data(&self) -> &[f32] {
        &self.data[..self.count * FLOATS]
    }

    pub fn reset(&mut self) {
        self.count = 0;
        self.batches.clear();
    }

    /// Pack one sprite. Pixel `x,y` is top-left before rotation around normalized pivot.
    /// Flips rewrite UV origin and write negative `uw`/`vh`.
    pub fn sprite(
        &mut self,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        opts: SpriteOptions,
    ) -> Result<(), AdvancedError> {
        if self.count >= self.capacity {
            return Err(AdvancedError::Full);
        }
        for n in [
            x,
            y,
            w,
            h,
            opts.u,
            opts.v,
            opts.uw,
            opts.vh,
            opts.opacity,
            opts.pivot_x,
            opts.pivot_y,
            opts.rotation,
            opts.r,
            opts.g,
            opts.b,
        ] {
            if !n.is_finite() {
                return Err(AdvancedError::NonFinite);
            }
        }

        let mut uu = opts.u;
        let mut vv = opts.v;
        let mut uuw = opts.uw;
        let mut vvh = opts.vh;
        if opts.flip_x {
            uu = opts.u + opts.uw;
            uuw = -opts.uw;
        }
        if opts.flip_y {
            vv = opts.v + opts.vh;
            vvh = -opts.vh;
        }

        let clip = opts.clip;
        let coalesce = self.batches.last().is_some_and(|last| {
            last.page == opts.page && last.filter == opts.filter && last.clip == clip
        });
        if coalesce {
            self.batches.last_mut().unwrap().count += 1;
        } else {
            self.batches.push(Batch {
                start: self.count,
                count: 1,
                page: opts.page,
                filter: opts.filter,
                clip,
            });
        }

        let o = self.count * FLOATS;
        self.data[o] = x;
        self.data[o + 1] = y;
        self.data[o + 2] = w;
        self.data[o + 3] = h;
        self.data[o + 4] = uu;
        self.data[o + 5] = vv;
        self.data[o + 6] = uuw;
        self.data[o + 7] = vvh;
        self.data[o + 8] = opts.opacity;
        self.data[o + 9] = opts.pivot_x;
        self.data[o + 10] = opts.pivot_y;
        self.data[o + 11] = opts.rotation;
        self.data[o + 12] = opts.r;
        self.data[o + 13] = opts.g;
        self.data[o + 14] = opts.b;
        self.data[o + 15] = 0.;
        self.count += 1;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packs_sixteen_floats_pivot_rotation_opacity_tint() {
        let mut frame = AdvancedFrame::new(2);
        assert_eq!(frame.version(), 1);
        assert_eq!(frame.count(), 0);
        assert!(frame.batches().is_empty());
        frame
            .sprite(
                1.,
                2.,
                3.,
                4.,
                SpriteOptions {
                    u: 0.1,
                    v: 0.2,
                    uw: 0.3,
                    vh: 0.4,
                    opacity: 0.5,
                    pivot_x: 0.25,
                    pivot_y: 0.75,
                    rotation: 1.5,
                    r: 0.2,
                    g: 0.4,
                    b: 0.6,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(frame.count(), 1);
        assert_eq!(
            frame.data(),
            &[1., 2., 3., 4., 0.1, 0.2, 0.3, 0.4, 0.5, 0.25, 0.75, 1.5, 0.2, 0.4, 0.6, 0.]
        );
        frame
            .sprite(10., 20., 30., 40., SpriteOptions::default())
            .unwrap();
        assert_eq!(frame.count(), 2);
        assert_eq!(
            &frame.data()[16..],
            &[10., 20., 30., 40., 0., 0., 1., 1., 1., 0., 0., 0., 1., 1., 1., 0.]
        );
        assert_eq!(
            frame.sprite(0., 0., 1., 1., SpriteOptions::default()),
            Err(AdvancedError::Full)
        );
        frame.reset();
        assert_eq!(frame.count(), 0);
        assert!(frame.batches().is_empty());
        frame
            .sprite(0., 0., 1., 1., SpriteOptions::default())
            .unwrap();
        assert_eq!(frame.count(), 1);
        assert_eq!(
            frame.sprite(0., f32::NAN, 1., 1., SpriteOptions::default()),
            Err(AdvancedError::NonFinite)
        );
        assert_eq!(frame.count(), 1);
    }

    #[test]
    fn flips_adjust_uv_origin_and_write_negative_size() {
        let mut frame = AdvancedFrame::new(4);
        frame
            .sprite(
                0.,
                0.,
                8.,
                8.,
                SpriteOptions {
                    u: 0.1,
                    v: 0.2,
                    uw: 0.3,
                    vh: 0.4,
                    flip_x: true,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(&frame.data()[4..8], &[0.1 + 0.3, 0.2, -0.3, 0.4]);
        frame
            .sprite(
                0.,
                0.,
                8.,
                8.,
                SpriteOptions {
                    u: 0.1,
                    v: 0.2,
                    uw: 0.3,
                    vh: 0.4,
                    flip_y: true,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(&frame.data()[20..24], &[0.1, 0.2 + 0.4, 0.3, -0.4]);
        frame
            .sprite(
                0.,
                0.,
                8.,
                8.,
                SpriteOptions {
                    u: 0.1,
                    v: 0.2,
                    uw: 0.3,
                    vh: 0.4,
                    flip_x: true,
                    flip_y: true,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(&frame.data()[36..40], &[0.1 + 0.3, 0.2 + 0.4, -0.3, -0.4]);
    }

    #[test]
    fn merges_compatible_batches_and_splits_on_page_filter_clip() {
        let mut frame = AdvancedFrame::new(8);
        let clip_a = [1, 2, 3, 4];
        frame
            .sprite(
                0.,
                0.,
                1.,
                1.,
                SpriteOptions {
                    page: 0,
                    filter: Filter::Nearest,
                    clip: Some(clip_a),
                    ..Default::default()
                },
            )
            .unwrap();
        frame
            .sprite(
                1.,
                0.,
                1.,
                1.,
                SpriteOptions {
                    page: 0,
                    filter: Filter::Nearest,
                    clip: Some([1, 2, 3, 4]),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(frame.batches().len(), 1);
        assert_eq!(
            frame.batches()[0],
            Batch {
                start: 0,
                count: 2,
                page: 0,
                filter: Filter::Nearest,
                clip: Some([1, 2, 3, 4]),
            }
        );

        frame
            .sprite(
                2.,
                0.,
                1.,
                1.,
                SpriteOptions {
                    page: 1,
                    filter: Filter::Nearest,
                    ..Default::default()
                },
            )
            .unwrap();
        frame
            .sprite(
                3.,
                0.,
                1.,
                1.,
                SpriteOptions {
                    page: 1,
                    filter: Filter::Linear,
                    ..Default::default()
                },
            )
            .unwrap();
        frame
            .sprite(
                4.,
                0.,
                1.,
                1.,
                SpriteOptions {
                    page: 1,
                    filter: Filter::Linear,
                    clip: Some([0, 0, 10, 10]),
                    ..Default::default()
                },
            )
            .unwrap();
        frame
            .sprite(
                5.,
                0.,
                1.,
                1.,
                SpriteOptions {
                    page: 1,
                    filter: Filter::Linear,
                    clip: Some([0, 0, 10, 10]),
                    ..Default::default()
                },
            )
            .unwrap();

        let expected = [
            Batch {
                start: 0,
                count: 2,
                page: 0,
                filter: Filter::Nearest,
                clip: Some([1, 2, 3, 4]),
            },
            Batch {
                start: 2,
                count: 1,
                page: 1,
                filter: Filter::Nearest,
                clip: None,
            },
            Batch {
                start: 3,
                count: 1,
                page: 1,
                filter: Filter::Linear,
                clip: None,
            },
            Batch {
                start: 4,
                count: 2,
                page: 1,
                filter: Filter::Linear,
                clip: Some([0, 0, 10, 10]),
            },
        ];
        assert_eq!(frame.batches(), &expected);
        let covered: usize = frame.batches().iter().map(|b| b.count).sum();
        assert_eq!(covered, frame.count());
        assert_eq!(frame.batches()[0].start, 0);
        for i in 1..frame.batches().len() {
            let prev = &frame.batches()[i - 1];
            assert_eq!(frame.batches()[i].start, prev.start + prev.count);
        }
    }

    #[test]
    fn capacity_rejects_zero_and_overflow_is_deterministic() {
        let result = std::panic::catch_unwind(|| AdvancedFrame::new(0));
        assert!(result.is_err());
        let mut frame = AdvancedFrame::new(1);
        frame
            .sprite(0., 0., 1., 1., SpriteOptions::default())
            .unwrap();
        assert_eq!(
            frame.sprite(0., 0., 1., 1., SpriteOptions::default()),
            Err(AdvancedError::Full)
        );
        assert_eq!(frame.count(), 1);
        assert_eq!(frame.batches().len(), 1);
        assert_eq!(
            frame.sprite(
                0.,
                0.,
                1.,
                1.,
                SpriteOptions {
                    opacity: f32::INFINITY,
                    ..Default::default()
                }
            ),
            Err(AdvancedError::Full)
        );
        assert_eq!(frame.count(), 1);
        assert_eq!(frame.batches().len(), 1);
    }
}
