//! Native wgpu instanced 2D sprite renderer with a letterboxed logical viewport.

use crate::FLOATS_PER_SPRITE;
use std::sync::Arc;
use winit::window::Window;

const INITIAL_CAPACITY: usize = 4096;
const INSTANCE_STRIDE: wgpu::BufferAddress =
    (FLOATS_PER_SPRITE * std::mem::size_of::<f32>()) as wgpu::BufferAddress;
const INSTANCE_ATTRS: [wgpu::VertexAttribute; 3] = wgpu::vertex_attr_array![
    0 => Float32x4,
    1 => Float32x4,
    2 => Float32,
];

const SHADER: &str = r#"
struct VsIn {
    @builtin(vertex_index) vid: u32,
    @location(0) rect: vec4<f32>,
    @location(1) uv_rect: vec4<f32>,
    @location(2) opacity: f32,
};

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) opacity: f32,
};

@vertex
fn vs(in: VsIn) -> VsOut {
    var corners = array<vec2<f32>, 6>(
        vec2<f32>(0.0, 0.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(0.0, 1.0),
        vec2<f32>(1.0, 0.0),
        vec2<f32>(1.0, 1.0),
        vec2<f32>(0.0, 1.0),
    );
    let c = corners[in.vid];
    let px = in.rect.xy + c * in.rect.zw;
    let ndc = vec2<f32>(
        (px.x / LOGICAL_W) * 2.0 - 1.0,
        1.0 - (px.y / LOGICAL_H) * 2.0,
    );
    var out: VsOut;
    out.pos = vec4<f32>(ndc, 0.0, 1.0);
    out.uv = in.uv_rect.xy + c * in.uv_rect.zw;
    out.opacity = in.opacity;
    return out;
}

@group(0) @binding(0) var atlas_tex: texture_2d<f32>;
@group(0) @binding(1) var atlas_samp: sampler;

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
    let tex = textureSample(atlas_tex, atlas_samp, in.uv);
    return vec4<f32>(tex.rgb, tex.a * in.opacity);
}
"#;

pub struct Renderer {
    logical: [u32; 2],
    surface: wgpu::Surface<'static>,
    device: wgpu::Device,
    queue: wgpu::Queue,
    config: wgpu::SurfaceConfiguration,
    configured: bool,
    pipeline: wgpu::RenderPipeline,
    bind_group: wgpu::BindGroup,
    instances: wgpu::Buffer,
    instance_cap: usize,
}

impl Renderer {
    pub async fn new(
        window: Arc<Window>,
        logical: [u32; 2],
        atlas: [u32; 2],
        rgba: &[u8],
    ) -> Result<Self, String> {
        if logical.contains(&0)
            || atlas.contains(&0)
            || (atlas[0] as usize)
                .checked_mul(atlas[1] as usize)
                .and_then(|n| n.checked_mul(4))
                != Some(rgba.len())
        {
            return Err("Invalid logical size or RGBA atlas".to_string());
        }
        let size = window.inner_size();
        let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor::default());
        let surface = instance.create_surface(window).map_err(|e| e.to_string())?;
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: Some(&surface),
                force_fallback_adapter: false,
            })
            .await
            .map_err(|e| e.to_string())?;
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("2d renderer"),
                required_features: wgpu::Features::empty(),
                required_limits: wgpu::Limits::downlevel_webgl2_defaults()
                    .using_resolution(adapter.limits()),
                ..Default::default()
            })
            .await
            .map_err(|e| e.to_string())?;

        let caps = surface.get_capabilities(&adapter);
        let format = caps
            .formats
            .iter()
            .copied()
            .find(wgpu::TextureFormat::is_srgb)
            .or_else(|| caps.formats.first().copied())
            .ok_or_else(|| "no supported surface format".to_string())?;
        let present_mode = caps
            .present_modes
            .iter()
            .copied()
            .find(|&m| m == wgpu::PresentMode::Fifo)
            .or_else(|| caps.present_modes.first().copied())
            .unwrap_or(wgpu::PresentMode::Fifo);
        let alpha_mode = caps
            .alpha_modes
            .first()
            .copied()
            .unwrap_or(wgpu::CompositeAlphaMode::Auto);

        let max_dim = device.limits().max_texture_dimension_2d.max(1);
        let configured = size.width > 0 && size.height > 0;
        let config = wgpu::SurfaceConfiguration {
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT,
            format,
            width: size.width.clamp(1, max_dim),
            height: size.height.clamp(1, max_dim),
            present_mode,
            desired_maximum_frame_latency: 2,
            alpha_mode,
            view_formats: vec![],
        };
        if configured {
            surface.configure(&device, &config);
        }

        if atlas[0].max(atlas[1]) > max_dim {
            return Err("Atlas exceeds device limit".to_string());
        }
        let atlas_size = wgpu::Extent3d {
            width: atlas[0],
            height: atlas[1],
            depth_or_array_layers: 1,
        };
        let atlas_format = if format.is_srgb() {
            wgpu::TextureFormat::Rgba8UnormSrgb
        } else {
            wgpu::TextureFormat::Rgba8Unorm
        };
        let atlas_tex = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("2d palette atlas"),
            size: atlas_size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: atlas_format,
            usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
            view_formats: &[],
        });
        queue.write_texture(
            wgpu::TexelCopyTextureInfo {
                texture: &atlas_tex,
                mip_level: 0,
                origin: wgpu::Origin3d::ZERO,
                aspect: wgpu::TextureAspect::All,
            },
            rgba,
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(atlas[0] * 4),
                rows_per_image: Some(atlas[1]),
            },
            atlas_size,
        );
        let atlas_view = atlas_tex.create_view(&wgpu::TextureViewDescriptor::default());
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("2d palette sampler"),
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            address_mode_w: wgpu::AddressMode::ClampToEdge,
            mag_filter: wgpu::FilterMode::Nearest,
            min_filter: wgpu::FilterMode::Nearest,
            mipmap_filter: wgpu::FilterMode::Nearest,
            ..Default::default()
        });

        let bind_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("2d atlas layout"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let bind_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("2d atlas bind group"),
            layout: &bind_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&atlas_view),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&sampler),
                },
            ],
        });

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("2d sprite shader"),
            source: wgpu::ShaderSource::Wgsl(
                SHADER
                    .replace("LOGICAL_W", &format!("{}.0", logical[0]))
                    .replace("LOGICAL_H", &format!("{}.0", logical[1]))
                    .into(),
            ),
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("2d sprite pipeline layout"),
            bind_group_layouts: &[&bind_layout],
            push_constant_ranges: &[],
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("2d sprite pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[wgpu::VertexBufferLayout {
                    array_stride: INSTANCE_STRIDE,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &INSTANCE_ATTRS,
                }],
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format,
                    blend: Some(wgpu::BlendState::ALPHA_BLENDING),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleList,
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        let instances = create_instance_buffer(&device, INITIAL_CAPACITY);

        Ok(Self {
            logical,
            surface,
            device,
            queue,
            config,
            configured,
            pipeline,
            bind_group,
            instances,
            instance_cap: INITIAL_CAPACITY,
        })
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        if width == 0 || height == 0 {
            self.configured = false;
            return;
        }
        let max_dim = self.device.limits().max_texture_dimension_2d.max(1);
        let w = width.min(max_dim);
        let h = height.min(max_dim);
        if self.configured && self.config.width == w && self.config.height == h {
            return;
        }
        self.config.width = w;
        self.config.height = h;
        self.surface.configure(&self.device, &self.config);
        self.configured = true;
    }

    pub fn draw(&mut self, data: &[f32]) -> Result<(), String> {
        if data.len() % FLOATS_PER_SPRITE != 0 {
            return Err("Truncated sprite".into());
        }
        if !self.configured || self.config.width == 0 || self.config.height == 0 {
            return Err("No active surface".into());
        }

        let count = data.len() / FLOATS_PER_SPRITE;
        if count > self.instance_cap {
            let next_cap = count.next_power_of_two().max(INITIAL_CAPACITY);
            self.instances = create_instance_buffer(&self.device, next_cap);
            self.instance_cap = next_cap;
        }
        if count > 0 {
            let valid = &data[..count * FLOATS_PER_SPRITE];
            self.queue
                .write_buffer(&self.instances, 0, bytemuck::cast_slice(valid));
        }

        let frame = match self.surface.get_current_texture() {
            Ok(frame) => frame,
            Err(wgpu::SurfaceError::Lost | wgpu::SurfaceError::Outdated) => {
                self.surface.configure(&self.device, &self.config);
                match self.surface.get_current_texture() {
                    Ok(frame) => frame,
                    Err(e) => return Err(e.to_string()),
                }
            }
            Err(e) => return Err(e.to_string()),
        };

        let view = frame
            .texture
            .create_view(&wgpu::TextureViewDescriptor::default());
        let mut encoder = self
            .device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor {
                label: Some("2d frame encoder"),
            });

        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("2d sprites"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &view,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                depth_stencil_attachment: None,
                timestamp_writes: None,
                occlusion_query_set: None,
            });

            if count > 0 {
                let fw = self.config.width as f32;
                let fh = self.config.height as f32;
                let [width, height] = self.logical.map(|v| v as f32);
                let scale = (fw / width).min(fh / height);
                let vw = (width * scale).min(fw);
                let vh = (height * scale).min(fh);
                let ox = ((fw - vw) * 0.5).clamp(0.0, fw - vw);
                let oy = ((fh - vh) * 0.5).clamp(0.0, fh - vh);
                let vw = vw.min(fw - ox);
                let vh = vh.min(fh - oy);
                if vw > 0.0 && vh > 0.0 {
                    pass.set_viewport(ox, oy, vw, vh, 0.0, 1.0);
                    pass.set_pipeline(&self.pipeline);
                    pass.set_bind_group(0, &self.bind_group, &[]);
                    let bytes = (count as wgpu::BufferAddress) * INSTANCE_STRIDE;
                    pass.set_vertex_buffer(0, self.instances.slice(0..bytes));
                    pass.draw(0..6, 0..count as u32);
                }
            }
        }

        self.queue.submit(std::iter::once(encoder.finish()));
        frame.present();
        Ok(())
    }
}

fn create_instance_buffer(device: &wgpu::Device, capacity: usize) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("2d sprite instances"),
        size: (capacity as wgpu::BufferAddress) * INSTANCE_STRIDE,
        usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    })
}
