//! Opt-in fullscreen post-process: exposure, tone map, bloom, and FXAA.
//!
//! Pipelines match [`SHADER`] (`post_process.wgsl`). The viewer (or other host)
//! supplies scene color and an output target; this module does not own the
//! forward pass.

use bytemuck::{Pod, Zeroable};
use std::fmt;
use wgpu::*;

/// Source matched by [`PostProcess`] pipelines and layout tests.
pub const SHADER: &str = include_str!("post_process.wgsl");

/// Byte size of the `Params` uniform (`4 × vec4<f32>`).
pub const PARAMS_BYTES: u64 = 64;

/// Bind group 0 entry count (`params`, `src_tex`, `samp`, `bloom_tex`).
pub const BIND_GROUP_ENTRY_COUNT: usize = 4;

const BLOOM_FORMAT: TextureFormat = TextureFormat::Rgba16Float;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Params {
    /// enabled, exposure_scale, tone_map, encode_srgb
    general: [f32; 4],
    /// bloom_enabled, threshold, soft_knee, intensity
    bloom: [f32; 4],
    /// fxaa_enabled, edge_threshold, edge_threshold_min, subpixel_quality
    fxaa: [f32; 4],
    /// 1/width, 1/height, radius/bloom_w, radius/bloom_h
    texel: [f32; 4],
}

/// Tone operators packed into `params.general.z` (0..=3).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum ToneMap {
    None = 0,
    Reinhard = 1,
    Aces = 2,
    Neutral = 3,
}

impl ToneMap {
    pub const fn as_u32(self) -> u32 {
        self as u32
    }
}

/// Soft-threshold bloom controls (`params.bloom` + blur radius for `texel.zw`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bloom {
    pub enabled: bool,
    pub threshold: f32,
    pub soft_knee: f32,
    pub intensity: f32,
    /// Multiplier on bloom-texel step (`texel.zw = radius / bloom_extent`).
    pub radius: f32,
}

impl Default for Bloom {
    fn default() -> Self {
        Self {
            enabled: false,
            threshold: 1.0,
            soft_knee: 0.5,
            intensity: 0.0,
            radius: 1.0,
        }
    }
}

/// FXAA quality knobs (`params.fxaa`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fxaa {
    pub enabled: bool,
    pub edge_threshold: f32,
    pub edge_threshold_min: f32,
    pub subpixel_quality: f32,
}

impl Default for Fxaa {
    fn default() -> Self {
        Self {
            enabled: false,
            edge_threshold: 0.166,
            edge_threshold_min: 0.0833,
            subpixel_quality: 0.75,
        }
    }
}

/// Opt-in post-process settings. Default is disabled (passthrough composite).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub enabled: bool,
    pub exposure_scale: f32,
    pub tone_map: ToneMap,
    pub encode_srgb: bool,
    pub bloom: Bloom,
    pub fxaa: Fxaa,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            exposure_scale: 1.0,
            tone_map: ToneMap::None,
            encode_srgb: false,
            bloom: Bloom::default(),
            fxaa: Fxaa::default(),
        }
    }
}

impl Settings {
    /// Daylight exterior: ACES, brighter bloom, standard FXAA.
    pub fn outside() -> Self {
        Self {
            enabled: true,
            exposure_scale: 1.0,
            tone_map: ToneMap::Aces,
            encode_srgb: false,
            bloom: Bloom {
                enabled: true,
                threshold: 1.0,
                soft_knee: 0.5,
                intensity: 0.35,
                radius: 1.0,
            },
            fxaa: Fxaa {
                enabled: true,
                edge_threshold: 0.166,
                edge_threshold_min: 0.0833,
                subpixel_quality: 0.75,
            },
        }
    }

    /// Enclosed spaces: neutral tone map, softer bloom, gentler FXAA.
    pub fn interior() -> Self {
        Self {
            enabled: true,
            exposure_scale: 1.05,
            tone_map: ToneMap::Neutral,
            encode_srgb: false,
            bloom: Bloom {
                enabled: true,
                threshold: 0.85,
                soft_knee: 0.6,
                intensity: 0.18,
                radius: 0.85,
            },
            fxaa: Fxaa {
                enabled: true,
                edge_threshold: 0.125,
                edge_threshold_min: 0.0625,
                subpixel_quality: 0.5,
            },
        }
    }

    /// Reject non-finite floats before any GPU work.
    pub fn validate(&self) -> Result<(), Error> {
        let finite = self.exposure_scale.is_finite()
            && self.bloom.threshold.is_finite()
            && self.bloom.soft_knee.is_finite()
            && self.bloom.intensity.is_finite()
            && self.bloom.radius.is_finite()
            && self.fxaa.edge_threshold.is_finite()
            && self.fxaa.edge_threshold_min.is_finite()
            && self.fxaa.subpixel_quality.is_finite();
        if !finite {
            return Err(Error::NonFiniteSettings);
        }
        Ok(())
    }

    fn pack(self, width: u32, height: u32, bloom_w: u32, bloom_h: u32) -> Params {
        let inv_w = 1.0 / width as f32;
        let inv_h = 1.0 / height as f32;
        let radius = self.bloom.radius;
        Params {
            general: [
                if self.enabled { 1.0 } else { 0.0 },
                self.exposure_scale,
                self.tone_map.as_u32() as f32,
                if self.encode_srgb { 1.0 } else { 0.0 },
            ],
            bloom: [
                if self.bloom.enabled { 1.0 } else { 0.0 },
                self.bloom.threshold,
                self.bloom.soft_knee,
                self.bloom.intensity,
            ],
            fxaa: [
                if self.fxaa.enabled { 1.0 } else { 0.0 },
                self.fxaa.edge_threshold,
                self.fxaa.edge_threshold_min,
                self.fxaa.subpixel_quality,
            ],
            texel: [
                inv_w,
                inv_h,
                radius / bloom_w as f32,
                radius / bloom_h as f32,
            ],
        }
    }
}

/// Failures from validation before GPU encodes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    InvalidSize,
    NonFiniteSettings,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidSize => "post-process size must be at least 1x1",
            Self::NonFiniteSettings => "post-process settings must be finite",
        })
    }
}

/// Bind group 0 layout entries matching `post_process.wgsl`.
pub fn bind_group_layout_entries() -> [BindGroupLayoutEntry; BIND_GROUP_ENTRY_COUNT] {
    [
        BindGroupLayoutEntry {
            binding: 0,
            visibility: ShaderStages::FRAGMENT,
            ty: BindingType::Buffer {
                ty: BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: BufferSize::new(PARAMS_BYTES),
            },
            count: None,
        },
        BindGroupLayoutEntry {
            binding: 1,
            visibility: ShaderStages::FRAGMENT,
            ty: BindingType::Texture {
                sample_type: TextureSampleType::Float { filterable: true },
                view_dimension: TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        },
        BindGroupLayoutEntry {
            binding: 2,
            visibility: ShaderStages::FRAGMENT,
            ty: BindingType::Sampler(SamplerBindingType::Filtering),
            count: None,
        },
        BindGroupLayoutEntry {
            binding: 3,
            visibility: ShaderStages::FRAGMENT,
            ty: BindingType::Texture {
                sample_type: TextureSampleType::Float { filterable: true },
                view_dimension: TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        },
    ]
}

struct BloomTarget {
    _texture: Texture,
    view: TextureView,
    width: u32,
    height: u32,
}

/// Reusable wgpu 26 post-process pipelines and bloom scratch targets.
pub struct PostProcess {
    device: Device,
    format: TextureFormat,
    layout: BindGroupLayout,
    params: Buffer,
    sampler: Sampler,
    bright: RenderPipeline,
    blur_h: RenderPipeline,
    blur_v: RenderPipeline,
    composite: RenderPipeline,
    bloom_a: Option<BloomTarget>,
    bloom_b: Option<BloomTarget>,
    dummy_bloom: TextureView,
    _dummy_texture: Texture,
}

impl PostProcess {
    /// Build fullscreen pipelines for `format` (composite / output target).
    pub fn new(device: &Device, format: TextureFormat) -> Self {
        let layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("post process"),
            entries: &bind_group_layout_entries(),
        });
        let pipeline_layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("post process"),
            bind_group_layouts: &[&layout],
            push_constant_ranges: &[],
        });
        let module = device.create_shader_module(include_wgsl!("post_process.wgsl"));
        let fullscreen = |label, entry, target_format| {
            device.create_render_pipeline(&RenderPipelineDescriptor {
                label: Some(label),
                layout: Some(&pipeline_layout),
                vertex: VertexState {
                    module: &module,
                    entry_point: Some("vs_fullscreen"),
                    compilation_options: Default::default(),
                    buffers: &[],
                },
                fragment: Some(FragmentState {
                    module: &module,
                    entry_point: Some(entry),
                    compilation_options: Default::default(),
                    targets: &[Some(ColorTargetState {
                        format: target_format,
                        blend: None,
                        write_mask: ColorWrites::ALL,
                    })],
                }),
                primitive: PrimitiveState {
                    topology: PrimitiveTopology::TriangleList,
                    ..Default::default()
                },
                depth_stencil: None,
                multisample: MultisampleState::default(),
                multiview: None,
                cache: None,
            })
        };

        let params = device.create_buffer(&BufferDescriptor {
            label: Some("post process params"),
            size: PARAMS_BYTES,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let sampler = device.create_sampler(&SamplerDescriptor {
            label: Some("post process"),
            address_mode_u: AddressMode::ClampToEdge,
            address_mode_v: AddressMode::ClampToEdge,
            address_mode_w: AddressMode::ClampToEdge,
            mag_filter: FilterMode::Linear,
            min_filter: FilterMode::Linear,
            mipmap_filter: FilterMode::Nearest,
            ..Default::default()
        });

        let dummy = device.create_texture(&TextureDescriptor {
            label: Some("post process dummy bloom"),
            size: Extent3d {
                width: 1,
                height: 1,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: BLOOM_FORMAT,
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let dummy_bloom = dummy.create_view(&TextureViewDescriptor::default());

        Self {
            device: device.clone(),
            format,
            layout,
            params,
            sampler,
            bright: fullscreen("post bloom bright", "fs_bloom_bright", BLOOM_FORMAT),
            blur_h: fullscreen("post bloom blur h", "fs_bloom_blur_h", BLOOM_FORMAT),
            blur_v: fullscreen("post bloom blur v", "fs_bloom_blur_v", BLOOM_FORMAT),
            composite: fullscreen("post composite", "fs_composite", format),
            bloom_a: None,
            bloom_b: None,
            dummy_bloom,
            _dummy_texture: dummy,
        }
    }

    pub fn format(&self) -> TextureFormat {
        self.format
    }

    /// Encode post passes into `encoder`. Validates size and settings first.
    pub fn draw(
        &mut self,
        queue: &Queue,
        encoder: &mut CommandEncoder,
        input: &TextureView,
        output: &TextureView,
        size: (u32, u32),
        settings: &Settings,
    ) -> Result<(), Error> {
        let (width, height) = size;
        if width == 0 || height == 0 {
            return Err(Error::InvalidSize);
        }
        settings.validate()?;

        let bloom_on = settings.enabled && settings.bloom.enabled;
        let (bloom_w, bloom_h) = if bloom_on {
            ((width / 2).max(1), (height / 2).max(1))
        } else {
            (1, 1)
        };
        if bloom_on {
            self.ensure_bloom(bloom_w, bloom_h);
        }

        let params = settings.pack(width, height, bloom_w, bloom_h);
        queue.write_buffer(&self.params, 0, bytemuck::bytes_of(&params));

        if bloom_on {
            let a = self.bloom_a.as_ref().expect("bloom a").view.clone();
            let b = self.bloom_b.as_ref().expect("bloom b").view.clone();
            let dummy = self.dummy_bloom.clone();

            let bright_bg = self.bind(input, &dummy);
            Self::pass(encoder, &a, &self.bright, &bright_bg);

            let blur_h_bg = self.bind(&a, &dummy);
            Self::pass(encoder, &b, &self.blur_h, &blur_h_bg);

            let blur_v_bg = self.bind(&b, &dummy);
            Self::pass(encoder, &a, &self.blur_v, &blur_v_bg);

            let composite_bg = self.bind(input, &a);
            Self::pass(encoder, output, &self.composite, &composite_bg);
        } else {
            let dummy = self.dummy_bloom.clone();
            let composite_bg = self.bind(input, &dummy);
            Self::pass(encoder, output, &self.composite, &composite_bg);
        }
        Ok(())
    }

    fn ensure_bloom(&mut self, width: u32, height: u32) {
        let needs = self
            .bloom_a
            .as_ref()
            .map(|t| t.width != width || t.height != height)
            .unwrap_or(true);
        if needs {
            self.bloom_a = Some(Self::bloom_target(
                &self.device,
                width,
                height,
                "post bloom a",
            ));
            self.bloom_b = Some(Self::bloom_target(
                &self.device,
                width,
                height,
                "post bloom b",
            ));
        }
    }

    fn bloom_target(device: &Device, width: u32, height: u32, label: &str) -> BloomTarget {
        let texture = device.create_texture(&TextureDescriptor {
            label: Some(label),
            size: Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: BLOOM_FORMAT,
            usage: TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        });
        let view = texture.create_view(&TextureViewDescriptor::default());
        BloomTarget {
            _texture: texture,
            view,
            width,
            height,
        }
    }

    fn bind(&self, src: &TextureView, bloom: &TextureView) -> BindGroup {
        self.device.create_bind_group(&BindGroupDescriptor {
            label: Some("post process"),
            layout: &self.layout,
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: self.params.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: BindingResource::TextureView(src),
                },
                BindGroupEntry {
                    binding: 2,
                    resource: BindingResource::Sampler(&self.sampler),
                },
                BindGroupEntry {
                    binding: 3,
                    resource: BindingResource::TextureView(bloom),
                },
            ],
        })
    }

    fn pass(
        encoder: &mut CommandEncoder,
        target: &TextureView,
        pipeline: &RenderPipeline,
        bind: &BindGroup,
    ) {
        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("post process"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: target,
                depth_slice: None,
                resolve_target: None,
                ops: Operations {
                    load: LoadOp::Clear(Color::TRANSPARENT),
                    store: StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, bind, &[]);
        pass.draw(0..3, 0..1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn params_layout_matches_shader() {
        assert_eq!(std::mem::size_of::<Params>(), PARAMS_BYTES as usize);
        assert_eq!(std::mem::align_of::<Params>(), 4);
        assert_eq!(bind_group_layout_entries().len(), BIND_GROUP_ENTRY_COUNT);
        let entries = bind_group_layout_entries();
        assert_eq!(entries[0].binding, 0);
        assert_eq!(entries[1].binding, 1);
        assert_eq!(entries[2].binding, 2);
        assert_eq!(entries[3].binding, 3);
        assert!(matches!(
            entries[0].ty,
            BindingType::Buffer {
                ty: BufferBindingType::Uniform,
                ..
            }
        ));
        assert!(matches!(
            entries[1].ty,
            BindingType::Texture {
                sample_type: TextureSampleType::Float { filterable: true },
                ..
            }
        ));
        assert!(matches!(
            entries[2].ty,
            BindingType::Sampler(SamplerBindingType::Filtering)
        ));
        assert!(matches!(
            entries[3].ty,
            BindingType::Texture {
                sample_type: TextureSampleType::Float { filterable: true },
                ..
            }
        ));
    }

    #[test]
    fn shader_declares_bindings_and_entry_points() {
        assert!(SHADER.contains("@group(0) @binding(0) var<uniform> params: Params;"));
        assert!(SHADER.contains("@group(0) @binding(1) var src_tex: texture_2d<f32>;"));
        assert!(SHADER.contains("@group(0) @binding(2) var samp: sampler;"));
        assert!(SHADER.contains("@group(0) @binding(3) var bloom_tex: texture_2d<f32>;"));
        for name in [
            "vs_fullscreen",
            "fs_bloom_bright",
            "fs_bloom_blur_h",
            "fs_bloom_blur_v",
            "fs_composite",
        ] {
            assert!(
                SHADER.contains(&format!("fn {name}")),
                "missing entry point {name}"
            );
        }
        assert!(SHADER.contains("general: vec4<f32>"));
        assert!(SHADER.contains("bloom: vec4<f32>"));
        assert!(SHADER.contains("fxaa: vec4<f32>"));
        assert!(SHADER.contains("texel: vec4<f32>"));
    }

    #[test]
    fn pack_matches_uniform_lanes() {
        let s = Settings {
            enabled: true,
            exposure_scale: 1.25,
            tone_map: ToneMap::Aces,
            encode_srgb: true,
            bloom: Bloom {
                enabled: true,
                threshold: 0.9,
                soft_knee: 0.4,
                intensity: 0.2,
                radius: 2.0,
            },
            fxaa: Fxaa {
                enabled: true,
                edge_threshold: 0.2,
                edge_threshold_min: 0.1,
                subpixel_quality: 0.5,
            },
        };
        let p = s.pack(200, 100, 100, 50);
        assert_eq!(p.general, [1.0, 1.25, 2.0, 1.0]);
        assert_eq!(p.bloom, [1.0, 0.9, 0.4, 0.2]);
        assert_eq!(p.fxaa, [1.0, 0.2, 0.1, 0.5]);
        assert_eq!(p.texel, [1.0 / 200.0, 1.0 / 100.0, 2.0 / 100.0, 2.0 / 50.0]);
    }

    #[test]
    fn profiles_enable_expected_ops() {
        let outside = Settings::outside();
        assert!(outside.enabled);
        assert!(outside.bloom.enabled);
        assert!(outside.fxaa.enabled);
        assert_eq!(outside.tone_map, ToneMap::Aces);
        outside.validate().unwrap();

        let interior = Settings::interior();
        assert!(interior.enabled);
        assert!(interior.bloom.enabled);
        assert!(interior.fxaa.enabled);
        assert_eq!(interior.tone_map, ToneMap::Neutral);
        assert!(interior.bloom.intensity < outside.bloom.intensity);
        interior.validate().unwrap();

        assert!(!Settings::default().enabled);
    }

    #[test]
    fn invalid_size_and_nonfinite_settings() {
        assert_eq!(
            Error::InvalidSize.to_string(),
            "post-process size must be at least 1x1"
        );
        assert_eq!(
            Error::NonFiniteSettings.to_string(),
            "post-process settings must be finite"
        );

        let mut s = Settings::outside();
        s.exposure_scale = f32::NAN;
        assert_eq!(s.validate(), Err(Error::NonFiniteSettings));
        s.exposure_scale = 1.0;
        s.bloom.radius = f32::INFINITY;
        assert_eq!(s.validate(), Err(Error::NonFiniteSettings));
        s.bloom.radius = 1.0;
        s.fxaa.subpixel_quality = f32::NEG_INFINITY;
        assert_eq!(s.validate(), Err(Error::NonFiniteSettings));

        // Mirror draw()'s size gate without a device.
        let size_err = |w, h| {
            if w == 0 || h == 0 {
                Err(Error::InvalidSize)
            } else {
                Ok(())
            }
        };
        assert_eq!(size_err(0, 8), Err(Error::InvalidSize));
        assert_eq!(size_err(8, 0), Err(Error::InvalidSize));
        assert!(size_err(8, 8).is_ok());
    }

    #[test]
    fn tone_map_discriminants_match_shader_modes() {
        assert_eq!(ToneMap::None.as_u32(), 0);
        assert_eq!(ToneMap::Reinhard.as_u32(), 1);
        assert_eq!(ToneMap::Aces.as_u32(), 2);
        assert_eq!(ToneMap::Neutral.as_u32(), 3);
    }
}
