//! Native wgpu instanced renderer for [`crate::advanced::AdvancedFrame`].
//!
//! Draws premultiplied-alpha sprites into a caller-owned [`wgpu::TextureView`] (no window or
//! surface). Semantics match [`web/2d/gl-frame.mjs`](../../../../web/2d/gl-frame.mjs): sixteen
//! floats per instance, triangle-strip quads, per-batch atlas page, texture filter, and scissor
//! (clip rects use top-left origin; scissor uses bottom-left Y flip).

use crate::advanced::{AdvancedFrame, Filter, FLOATS, VERSION};
use bytemuck::{Pod, Zeroable};

const BYTES_PER_INSTANCE: usize = FLOATS * std::mem::size_of::<f32>();
const INSTANCE_STRIDE: wgpu::BufferAddress = BYTES_PER_INSTANCE as wgpu::BufferAddress;
const INITIAL_CAPACITY: usize = 64;

const INSTANCE_ATTRS: [wgpu::VertexAttribute; 4] = wgpu::vertex_attr_array![
    0 => Float32x4,
    1 => Float32x4,
    2 => Float32x4,
    3 => Float32x3,
];

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct ViewportUniform {
    width: f32,
    height: f32,
}

const SHADER: &str = r#"
struct Viewport {
    size: vec2<f32>,
};

@group(0) @binding(0) var atlas_tex: texture_2d<f32>;
@group(0) @binding(1) var atlas_samp: sampler;
@group(0) @binding(2) var<uniform> u_viewport: Viewport;

struct VsIn {
    @builtin(vertex_index) vid: u32,
    @location(0) a_rect: vec4<f32>,
    @location(1) a_uv: vec4<f32>,
    @location(2) a_transform: vec4<f32>,
    @location(3) a_color: vec3<f32>,
};

struct VsOut {
    @builtin(position) pos: vec4<f32>,
    @location(0) uv: vec2<f32>,
    @location(1) opacity: f32,
    @location(2) color: vec3<f32>,
};

@vertex
fn vs_main(in: VsIn) -> VsOut {
    let corner = vec2<f32>(f32(in.vid & 1u), f32((in.vid >> 1u) & 1u));
    let pivot = in.a_transform.yz;
    let rotation = in.a_transform.w;
    let local = (corner - pivot) * in.a_rect.zw;
    let c = cos(rotation);
    let s = sin(rotation);
    let rotated = vec2<f32>(
        local.x * c - local.y * s,
        local.x * s + local.y * c,
    );
    let pos = in.a_rect.xy + pivot * in.a_rect.zw + rotated;
    let ndc = vec2<f32>(
        (pos.x / u_viewport.size.x) * 2.0 - 1.0,
        1.0 - (pos.y / u_viewport.size.y) * 2.0,
    );
    var out: VsOut;
    out.pos = vec4<f32>(ndc, 0.0, 1.0);
    out.uv = in.a_uv.xy + corner * in.a_uv.zw;
    out.opacity = clamp(in.a_transform.x, 0.0, 1.0);
    out.color = clamp(in.a_color, vec3<f32>(0.0), vec3<f32>(1.0));
    return out;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
    let texel = textureSample(atlas_tex, atlas_samp, in.uv);
    return vec4<f32>(texel.rgb * in.color, texel.a) * in.opacity;
}
"#;

const PREMULTIPLIED_BLEND: wgpu::BlendState = wgpu::BlendState {
    color: wgpu::BlendComponent {
        src_factor: wgpu::BlendFactor::One,
        dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
        operation: wgpu::BlendOperation::Add,
    },
    alpha: wgpu::BlendComponent {
        src_factor: wgpu::BlendFactor::One,
        dst_factor: wgpu::BlendFactor::OneMinusSrcAlpha,
        operation: wgpu::BlendOperation::Add,
    },
};

/// Per-page nearest and linear bind groups (`[Nearest, Linear]`).
type PageBindGroups = [wgpu::BindGroup; 2];

/// Reusable wgpu renderer for advanced sprite frames into an arbitrary color target.
pub struct AdvancedRenderer {
    device: wgpu::Device,
    queue: wgpu::Queue,
    target_format: wgpu::TextureFormat,
    pipeline: wgpu::RenderPipeline,
    bind_layout: wgpu::BindGroupLayout,
    viewport_buffer: wgpu::Buffer,
    sampler_nearest: wgpu::Sampler,
    sampler_linear: wgpu::Sampler,
    page_bind_groups: Vec<PageBindGroups>,
    instances: wgpu::Buffer,
    instance_cap: usize,
    viewport_width: u32,
    viewport_height: u32,
}

impl AdvancedRenderer {
    /// Build a renderer for `pages.len()` atlas pages. Each entry is one page texture view.
    ///
    /// `target_format` must match the format of views passed to [`Self::draw`].
    pub fn new(
        device: wgpu::Device,
        queue: wgpu::Queue,
        target_format: wgpu::TextureFormat,
        pages: &[&wgpu::TextureView],
    ) -> Result<Self, String> {
        if pages.is_empty() {
            return Err("pages must be non-empty".to_string());
        }

        let bind_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("advanced frame bind layout"),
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
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::VERTEX,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size:
                            Some(
                                std::num::NonZeroU64::new(
                                    std::mem::size_of::<ViewportUniform>() as u64
                                )
                                .unwrap(),
                            ),
                    },
                    count: None,
                },
            ],
        });

        let viewport_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("advanced frame viewport"),
            size: std::mem::size_of::<ViewportUniform>() as wgpu::BufferAddress,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let sampler_nearest = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("advanced frame nearest"),
            mag_filter: wgpu::FilterMode::Nearest,
            min_filter: wgpu::FilterMode::Nearest,
            ..Default::default()
        });
        let sampler_linear = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("advanced frame linear"),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });

        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("advanced frame shader"),
            source: wgpu::ShaderSource::Wgsl(SHADER.into()),
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("advanced frame pipeline layout"),
            bind_group_layouts: &[&bind_layout],
            push_constant_ranges: &[],
        });

        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("advanced frame pipeline"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs_main"),
                compilation_options: Default::default(),
                buffers: &[wgpu::VertexBufferLayout {
                    array_stride: INSTANCE_STRIDE,
                    step_mode: wgpu::VertexStepMode::Instance,
                    attributes: &INSTANCE_ATTRS,
                }],
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs_main"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: target_format,
                    blend: Some(PREMULTIPLIED_BLEND),
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState {
                topology: wgpu::PrimitiveTopology::TriangleStrip,
                strip_index_format: None,
                cull_mode: None,
                ..Default::default()
            },
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview: None,
            cache: None,
        });

        let viewport_uniform = ViewportUniform {
            width: 1.,
            height: 1.,
        };
        queue.write_buffer(&viewport_buffer, 0, bytemuck::bytes_of(&viewport_uniform));

        let page_bind_groups = pages
            .iter()
            .map(|view| {
                Ok([
                    make_page_bind_group(
                        &device,
                        &bind_layout,
                        view,
                        &sampler_nearest,
                        &viewport_buffer,
                    )?,
                    make_page_bind_group(
                        &device,
                        &bind_layout,
                        view,
                        &sampler_linear,
                        &viewport_buffer,
                    )?,
                ])
            })
            .collect::<Result<Vec<_>, String>>()?;

        let instances = create_instance_buffer(&device, INITIAL_CAPACITY);

        Ok(Self {
            device,
            queue,
            target_format,
            pipeline,
            bind_layout,
            viewport_buffer,
            sampler_nearest,
            sampler_linear,
            page_bind_groups,
            instances,
            instance_cap: INITIAL_CAPACITY,
            viewport_width: 0,
            viewport_height: 0,
        })
    }

    /// Number of atlas pages configured at construction.
    pub fn page_count(&self) -> usize {
        self.page_bind_groups.len()
    }

    /// Replace the texture view for `page` (used when atlas pixels change).
    pub fn replace_page(&mut self, page: u32, view: &wgpu::TextureView) -> Result<(), String> {
        let idx = page as usize;
        if idx >= self.page_bind_groups.len() {
            return Err(format!(
                "page ({page}) out of bounds [0, {})",
                self.page_bind_groups.len()
            ));
        }
        self.page_bind_groups[idx] = [
            make_page_bind_group(
                &self.device,
                &self.bind_layout,
                view,
                &self.sampler_nearest,
                &self.viewport_buffer,
            )?,
            make_page_bind_group(
                &self.device,
                &self.bind_layout,
                view,
                &self.sampler_linear,
                &self.viewport_buffer,
            )?,
        ];
        Ok(())
    }

    /// Record draws for `frame` into `target`. `width` and `height` are the target size in
    /// pixels (viewport and clip math; same role as canvas width/height in `gl-frame.mjs`).
    ///
    /// Clears the target to transparent black, then draws batches in order. The caller must
    /// submit the encoder's finished command buffer.
    pub fn draw(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        target: &wgpu::TextureView,
        width: u32,
        height: u32,
        frame: &AdvancedFrame,
    ) -> Result<(), String> {
        validate_frame(frame, self.page_bind_groups.len())?;

        if width == 0 || height == 0 {
            return Ok(());
        }

        let count = frame.count();
        if count > self.instance_cap {
            let mut next = self.instance_cap.max(INITIAL_CAPACITY);
            while next < count {
                next *= 2;
            }
            self.instances = create_instance_buffer(&self.device, next);
            self.instance_cap = next;
        }

        if count > 0 {
            let bytes = frame.data();
            self.queue
                .write_buffer(&self.instances, 0, bytemuck::cast_slice(bytes));
        }

        self.set_viewport_uniform(width, height);

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("advanced frame pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: target,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });

        pass.set_viewport(0., 0., width as f32, height as f32, 0., 1.);
        pass.set_pipeline(&self.pipeline);

        if count == 0 {
            return Ok(());
        }

        let mut bound_batch: Option<(u32, Filter)> = None;
        let mut scissor_on = false;
        let mut clip_rect = (0u32, 0u32, 0u32, 0u32);

        for batch in frame.batches() {
            let key = (batch.page, batch.filter);
            if bound_batch != Some(key) {
                let filter_idx = filter_slot(batch.filter);
                pass.set_bind_group(
                    0,
                    &self.page_bind_groups[batch.page as usize][filter_idx],
                    &[],
                );
                bound_batch = Some(key);
            }

            match batch.clip {
                None => {
                    if scissor_on {
                        pass.set_scissor_rect(0, 0, width, height);
                        scissor_on = false;
                    }
                }
                Some([x, y, w, h]) => {
                    if w < 0 || h < 0 {
                        return Err("batch.clip width and height must be non-negative".to_string());
                    }
                    // wgpu (like frame v1) uses a top-left origin. Clip to attachment bounds.
                    let sx = (x.max(0) as u32).min(width);
                    let sy = (y.max(0) as u32).min(height);
                    let right = (x.saturating_add(w).max(0) as u32).min(width);
                    let bottom = (y.saturating_add(h).max(0) as u32).min(height);
                    if right <= sx || bottom <= sy {
                        continue;
                    }
                    let rect = (sx, sy, right - sx, bottom - sy);
                    if !scissor_on {
                        pass.set_scissor_rect(rect.0, rect.1, rect.2, rect.3);
                        scissor_on = true;
                        clip_rect = rect;
                    } else if rect != clip_rect {
                        pass.set_scissor_rect(rect.0, rect.1, rect.2, rect.3);
                        clip_rect = rect;
                    }
                }
            }

            let start = batch.start as u32;
            let end = start + batch.count as u32;
            pass.set_vertex_buffer(0, self.instances.slice(0..(count as u64) * INSTANCE_STRIDE));
            pass.draw(0..4, start..end);
        }

        if scissor_on {
            pass.set_scissor_rect(0, 0, width, height);
        }

        Ok(())
    }

    /// Target color format this pipeline was built for.
    pub fn target_format(&self) -> wgpu::TextureFormat {
        self.target_format
    }

    fn set_viewport_uniform(&mut self, width: u32, height: u32) {
        if self.viewport_width == width && self.viewport_height == height {
            return;
        }
        self.viewport_width = width;
        self.viewport_height = height;
        let uniform = ViewportUniform {
            width: width as f32,
            height: height as f32,
        };
        self.queue
            .write_buffer(&self.viewport_buffer, 0, bytemuck::bytes_of(&uniform));
    }
}

fn filter_slot(filter: Filter) -> usize {
    match filter {
        Filter::Nearest => 0,
        Filter::Linear => 1,
    }
}

fn make_page_bind_group(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    view: &wgpu::TextureView,
    sampler: &wgpu::Sampler,
    viewport_buffer: &wgpu::Buffer,
) -> Result<wgpu::BindGroup, String> {
    Ok(device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("advanced frame page"),
        layout,
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: wgpu::BindingResource::TextureView(view),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::Sampler(sampler),
            },
            wgpu::BindGroupEntry {
                binding: 2,
                resource: viewport_buffer.as_entire_binding(),
            },
        ],
    }))
}

fn create_instance_buffer(device: &wgpu::Device, capacity: usize) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("advanced frame instances"),
        size: (capacity as wgpu::BufferAddress) * INSTANCE_STRIDE,
        usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    })
}

fn validate_frame(frame: &AdvancedFrame, page_count: usize) -> Result<(), String> {
    if frame.version() != VERSION {
        return Err(format!(
            "Unsupported frame version: {} (expected {VERSION})",
            frame.version()
        ));
    }
    let count = frame.count();
    if frame.data().len() < count * FLOATS {
        return Err(format!("frame.data shorter than count * {FLOATS}"));
    }
    let mut cursor = 0usize;
    for (i, batch) in frame.batches().iter().enumerate() {
        if batch.start != cursor {
            return Err(format!(
                "frame.batches[{i}].start ({}) must equal contiguous offset {cursor}",
                batch.start
            ));
        }
        if batch.count == 0 {
            return Err(format!("frame.batches[{i}].count must be positive"));
        }
        if cursor + batch.count > count {
            return Err(format!("frame.batches[{i}] exceeds frame.count ({count})"));
        }
        if batch.page as usize >= page_count {
            return Err(format!(
                "frame.batches[{i}].page ({}) out of bounds [0, {page_count})",
                batch.page
            ));
        }
        if let Some(clip) = batch.clip {
            if clip[2] < 0 || clip[3] < 0 {
                return Err(format!(
                    "frame.batches[{i}].clip width and height must be non-negative"
                ));
            }
        }
        cursor += batch.count;
    }
    if cursor != count {
        return Err(format!(
            "frame.batches cover {cursor} instances, expected {count}"
        ));
    }
    Ok(())
}
