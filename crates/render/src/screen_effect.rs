//! Opt-in full-screen WGSL pass: sample a source texture, run an author `effect` hook, write out.
//!
//! Authors supply WGSL defining:
//!
//! ```wgsl
//! fn effect(color: vec4<f32>, uv: vec2<f32>, time: f32) -> vec4<f32> { ... }
//! ```
//!
//! Custom `Parameters::custom` lanes are available as `params.custom0`..`custom3` in author code.
//! The host passes a [`ViewTarget`] color view (or any `TextureView`) as input and an output target
//! matching the format given at [`ScreenEffect::compile`].

use bytemuck::{Pod, Zeroable};
use std::fmt;
use std::num::NonZeroU64;
use wgpu::*;

/// WGSL hook authors must implement (see module docs).
pub const AUTHOR_EFFECT: &str =
    "fn effect(color: vec4<f32>, uv: vec2<f32>, time: f32) -> vec4<f32>";

/// Bind group 0: uniform params, source texture, sampler.
pub const BIND_GROUP_ENTRY_COUNT: usize = 3;

/// Byte size of the `Params` uniform block.
pub const PARAMS_BYTES: u64 = 80;

const SHELL_HEAD: &str = r#"struct Params {
    @size(16) time: f32,
    custom0: vec4<f32>,
    custom1: vec4<f32>,
    custom2: vec4<f32>,
    custom3: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var src_tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
};

@vertex
fn vs_fullscreen(@builtin(vertex_index) idx: u32) -> VsOut {
    let x = f32((idx << 1u) & 2u) * 2.0 - 1.0;
    let y = 1.0 - f32(idx & 2u) * 2.0;
    var out: VsOut;
    out.pos = vec4<f32>(x, y, 0.0, 1.0);
    out.uv = vec2<f32>(x * 0.5 + 0.5, 0.5 - y * 0.5);
    return out;
}

"#;

const SHELL_TAIL: &str = r#"
@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
    let color = textureSample(src_tex, samp, in.uv);
    return effect(color, in.uv, params.time);
}
"#;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct GpuParams {
    time: [f32; 4],
    custom: [[f32; 4]; 4],
}

/// Per-frame inputs written immediately before each draw (safe within one encoder).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Parameters {
    pub time: f32,
    pub custom: [[f32; 4]; 4],
}

impl Default for Parameters {
    fn default() -> Self {
        Self {
            time: 0.0,
            custom: [[0.0; 4]; 4],
        }
    }
}

impl Parameters {
    /// Reject non-finite values before GPU encodes.
    pub fn validate(&self) -> Result<(), Error> {
        if !self.time.is_finite() {
            return Err(Error::InvalidParameters);
        }
        for lane in &self.custom {
            for value in lane {
                if !value.is_finite() {
                    return Err(Error::InvalidParameters);
                }
            }
        }
        Ok(())
    }

    fn pack(self) -> GpuParams {
        GpuParams {
            time: [self.time, 0.0, 0.0, 0.0],
            custom: self.custom,
        }
    }
}

/// Failures from shader compilation, validation, or draw setup.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    InvalidSize,
    InvalidParameters,
    Shader(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidSize => f.write_str("screen effect size must be at least 1x1"),
            Self::InvalidParameters => f.write_str("screen effect parameters must be finite"),
            Self::Shader(msg) => write!(f, "screen effect shader: {msg}"),
        }
    }
}

/// Bind group layout entries matching the built-in shell WGSL.
pub fn bind_group_layout_entries() -> [BindGroupLayoutEntry; BIND_GROUP_ENTRY_COUNT] {
    [
        BindGroupLayoutEntry {
            binding: 0,
            visibility: ShaderStages::FRAGMENT,
            ty: BindingType::Buffer {
                ty: BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: NonZeroU64::new(PARAMS_BYTES),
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
    ]
}

/// Merge author WGSL with the fixed full-screen shell.
pub fn assemble_wgsl(author_wgsl: &str) -> String {
    format!("{SHELL_HEAD}{author_wgsl}\n{SHELL_TAIL}")
}

fn compilation_error_text(info: &CompilationInfo) -> Option<String> {
    let errors: Vec<&str> = info
        .messages
        .iter()
        .filter(|m| m.message_type == CompilationMessageType::Error)
        .map(|m| m.message.as_str())
        .collect();
    if errors.is_empty() {
        None
    } else {
        Some(errors.join("\n"))
    }
}

/// Compiled full-screen effect pipeline (output `format` fixed at compile time).
pub struct ScreenEffect {
    device: Device,
    _module: ShaderModule,
    format: TextureFormat,
    layout: BindGroupLayout,
    params: Buffer,
    sampler: Sampler,
    pipeline: RenderPipeline,
}

impl ScreenEffect {
    /// Async compile with validation scopes and shader compilation messages for authors.
    pub async fn compile(
        device: &Device,
        format: TextureFormat,
        author_wgsl: &str,
    ) -> Result<Self, Error> {
        device.push_error_scope(ErrorFilter::Validation);
        let source = assemble_wgsl(author_wgsl);
        let module = device.create_shader_module(ShaderModuleDescriptor {
            label: Some("screen effect author"),
            source: ShaderSource::Wgsl(source.into()),
        });
        if let Some(text) = compilation_error_text(&module.get_compilation_info().await) {
            let _ = device.pop_error_scope().await;
            return Err(Error::Shader(text));
        }

        let layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("screen effect"),
            entries: &bind_group_layout_entries(),
        });
        let pipeline_layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("screen effect"),
            bind_group_layouts: &[&layout],
            push_constant_ranges: &[],
        });
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("screen effect"),
            layout: Some(&pipeline_layout),
            vertex: VertexState {
                module: &module,
                entry_point: Some("vs_fullscreen"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(FragmentState {
                module: &module,
                entry_point: Some("fs_main"),
                compilation_options: Default::default(),
                targets: &[Some(ColorTargetState {
                    format,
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
        });

        let params = device.create_buffer(&BufferDescriptor {
            label: Some("screen effect params"),
            size: PARAMS_BYTES,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let sampler = device.create_sampler(&SamplerDescriptor {
            label: Some("screen effect"),
            address_mode_u: AddressMode::ClampToEdge,
            address_mode_v: AddressMode::ClampToEdge,
            address_mode_w: AddressMode::ClampToEdge,
            mag_filter: FilterMode::Linear,
            min_filter: FilterMode::Linear,
            mipmap_filter: FilterMode::Nearest,
            ..Default::default()
        });

        let _ = device.poll(PollType::Poll);
        if let Some(err) = device.pop_error_scope().await {
            return Err(Error::Shader(err.to_string()));
        }

        Ok(Self {
            device: device.clone(),
            _module: module,
            format,
            layout,
            params,
            sampler,
            pipeline,
        })
    }

    pub fn format(&self) -> TextureFormat {
        self.format
    }

    /// Sample `input` and write into `output` (`output` format must match compile-time `format`).
    pub fn draw(
        &self,
        queue: &Queue,
        encoder: &mut CommandEncoder,
        input: &TextureView,
        output: &TextureView,
        size: (u32, u32),
        params: &Parameters,
    ) -> Result<(), Error> {
        let (width, height) = size;
        if width == 0 || height == 0 {
            return Err(Error::InvalidSize);
        }
        params.validate()?;
        let packed = params.pack();
        queue.write_buffer(&self.params, 0, bytemuck::bytes_of(&packed));

        let bind = self.device.create_bind_group(&BindGroupDescriptor {
            label: Some("screen effect"),
            layout: &self.layout,
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: self.params.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: BindingResource::TextureView(input),
                },
                BindGroupEntry {
                    binding: 2,
                    resource: BindingResource::Sampler(&self.sampler),
                },
            ],
        });

        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("screen effect"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: output,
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
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &bind, &[]);
        pass.draw(0..3, 0..1);
        Ok(())
    }

    /// Like [`Self::draw`] with color taken from a [`crate::view_target::ViewTarget`].
    pub fn draw_from_view_target(
        &self,
        queue: &Queue,
        encoder: &mut CommandEncoder,
        input: &crate::view_target::ViewTarget,
        output: &TextureView,
        params: &Parameters,
    ) -> Result<(), Error> {
        self.draw(queue, encoder, input.view(), output, input.size(), params)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    const INVERT_WGSL: &str = r#"fn effect(color: vec4<f32>, uv: vec2<f32>, time: f32) -> vec4<f32> {
    return vec4<f32>(1.0 - color.rgb, color.a);
}
"#;

    #[test]
    fn params_layout_matches_binding() {
        assert_eq!(std::mem::size_of::<GpuParams>(), PARAMS_BYTES as usize);
        assert_eq!(bind_group_layout_entries().len(), BIND_GROUP_ENTRY_COUNT);
        let assembled = assemble_wgsl(INVERT_WGSL);
        assert!(assembled.contains("fn effect(color: vec4<f32>"));
        assert!(assembled.contains("fn vs_fullscreen"));
        assert!(assembled.contains("fn fs_main"));
        assert!(assembled.contains("custom0: vec4<f32>"));
    }

    #[test]
    fn parameters_reject_non_finite() {
        let mut p = Parameters::default();
        p.time = f32::NAN;
        assert_eq!(p.validate(), Err(Error::InvalidParameters));
        p.time = 0.0;
        p.custom[0][1] = f32::INFINITY;
        assert_eq!(p.validate(), Err(Error::InvalidParameters));
    }

    #[test]
    fn error_display_strings() {
        assert_eq!(
            Error::InvalidSize.to_string(),
            "screen effect size must be at least 1x1"
        );
        assert_eq!(
            Error::InvalidParameters.to_string(),
            "screen effect parameters must be finite"
        );
        assert!(!Error::Shader("bad hook".into()).to_string().is_empty());
    }

    #[cfg(not(target_arch = "wasm32"))]
    async fn gpu_device() -> Option<(Device, Queue)> {
        let instance = Instance::default();
        let adapter = instance
            .request_adapter(&RequestAdapterOptions {
                power_preference: PowerPreference::default(),
                compatible_surface: None,
                force_fallback_adapter: false,
            })
            .await
            .ok()?;
        if adapter.get_info().device_type == DeviceType::Cpu {
            return None;
        }
        let (device, queue) = adapter
            .request_device(&DeviceDescriptor {
                label: Some("screen_effect test"),
                required_features: Features::empty(),
                required_limits: Limits::downlevel_webgl2_defaults()
                    .using_resolution(adapter.limits()),
                ..Default::default()
            })
            .await
            .ok()?;
        Some((device, queue))
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn readback_rgba8(
        device: &Device,
        queue: &Queue,
        texture: &Texture,
        width: u32,
        height: u32,
    ) -> Result<Vec<u8>, String> {
        let row_bytes = width * 4;
        let align = COPY_BYTES_PER_ROW_ALIGNMENT;
        let pitch = row_bytes.div_ceil(align) * align;
        let buffer = device.create_buffer(&BufferDescriptor {
            label: Some("screen effect readback"),
            size: u64::from(pitch) * u64::from(height),
            usage: BufferUsages::MAP_READ | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let mut encoder = device.create_command_encoder(&CommandEncoderDescriptor {
            label: Some("screen effect readback"),
        });
        encoder.copy_texture_to_buffer(
            texture.as_image_copy(),
            TexelCopyBufferInfo {
                buffer: &buffer,
                layout: TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(pitch),
                    rows_per_image: None,
                },
            },
            Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
        queue.submit(Some(encoder.finish()));
        let (tx, rx) = mpsc::channel();
        buffer.slice(..).map_async(MapMode::Read, move |res| {
            let _ = tx.send(res);
        });
        device.poll(PollType::Wait).map_err(|e| e.to_string())?;
        rx.recv()
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        let mapped = buffer.slice(..).get_mapped_range();
        let mut out = Vec::with_capacity((row_bytes * height) as usize);
        for row in mapped.chunks_exact(pitch as usize) {
            out.extend_from_slice(&row[..row_bytes as usize]);
        }
        drop(mapped);
        buffer.unmap();
        Ok(out)
    }

    #[test]
    #[cfg(not(target_arch = "wasm32"))]
    #[ignore = "requires GPU"]
    fn gpu_author_invert_readback() {
        pollster::block_on(async {
            let Some((device, queue)) = gpu_device().await else {
                return;
            };
            const W: u32 = 4;
            const H: u32 = 4;
            let format = TextureFormat::Rgba8Unorm;
            let effect = ScreenEffect::compile(&device, format, INVERT_WGSL)
                .await
                .expect("invert compiles");

            let size = Extent3d {
                width: W,
                height: H,
                depth_or_array_layers: 1,
            };
            let input = device.create_texture(&TextureDescriptor {
                label: Some("screen effect input"),
                size,
                mip_level_count: 1,
                sample_count: 1,
                dimension: TextureDimension::D2,
                format,
                usage: TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
                view_formats: &[],
            });
            let solid = vec![255u8, 0, 0, 255];
            let mut pixels = Vec::with_capacity((W * H * 4) as usize);
            for _ in 0..(W * H) {
                pixels.extend_from_slice(&solid);
            }
            queue.write_texture(
                TexelCopyTextureInfo {
                    texture: &input,
                    mip_level: 0,
                    origin: Origin3d::ZERO,
                    aspect: TextureAspect::All,
                },
                &pixels,
                TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(W * 4),
                    rows_per_image: Some(H),
                },
                size,
            );
            let input_view = input.create_view(&TextureViewDescriptor::default());

            let output = device.create_texture(&TextureDescriptor {
                label: Some("screen effect output"),
                size,
                mip_level_count: 1,
                sample_count: 1,
                dimension: TextureDimension::D2,
                format,
                usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            let output_view = output.create_view(&TextureViewDescriptor::default());

            let mut encoder = device.create_command_encoder(&CommandEncoderDescriptor {
                label: Some("screen effect pass"),
            });
            effect
                .draw(
                    &queue,
                    &mut encoder,
                    &input_view,
                    &output_view,
                    (W, H),
                    &Parameters::default(),
                )
                .expect("draw");
            queue.submit(Some(encoder.finish()));

            let read = readback_rgba8(&device, &queue, &output, W, H).expect("readback");
            assert_eq!(read.len(), (W * H * 4) as usize);
            for chunk in read.chunks_exact(4) {
                assert!(chunk[0] < 20, "red inverted");
                assert!(chunk[1] > 235, "green from invert");
                assert!(chunk[2] > 235, "red inverts to cyan");
                assert_eq!(chunk[3], 255);
            }
        });
    }

    #[test]
    #[cfg(not(target_arch = "wasm32"))]
    #[ignore = "requires GPU"]
    fn gpu_invalid_shader_rejected() {
        pollster::block_on(async {
            let Some((device, _queue)) = gpu_device().await else {
                return;
            };
            let bad = "fn effect( BREAK";
            let err = ScreenEffect::compile(&device, TextureFormat::Rgba8Unorm, bad).await;
            match err {
                Err(Error::Shader(_)) => {}
                Err(other) => panic!("unexpected error {other:?}"),
                Ok(_) => panic!("invalid WGSL accepted"),
            }
        });
    }

    #[test]
    #[cfg(not(target_arch = "wasm32"))]
    #[ignore = "requires GPU"]
    fn gpu_invalid_parameters_rejected() {
        pollster::block_on(async {
            let Some((device, queue)) = gpu_device().await else {
                return;
            };
            let effect = ScreenEffect::compile(&device, TextureFormat::Rgba8Unorm, INVERT_WGSL)
                .await
                .expect("compile");
            let size = Extent3d {
                width: 2,
                height: 2,
                depth_or_array_layers: 1,
            };
            let tex = device.create_texture(&TextureDescriptor {
                label: Some("dummy"),
                size,
                mip_level_count: 1,
                sample_count: 1,
                dimension: TextureDimension::D2,
                format: TextureFormat::Rgba8Unorm,
                usage: TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            });
            let view = tex.create_view(&TextureViewDescriptor::default());
            let mut encoder =
                device.create_command_encoder(&CommandEncoderDescriptor { label: None });
            let mut bad = Parameters::default();
            bad.time = f32::NAN;
            let result = effect.draw(&queue, &mut encoder, &view, &view, (2, 2), &bad);
            assert_eq!(result, Err(Error::InvalidParameters));
        });
    }
}
