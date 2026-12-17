//! Native wgpu lighting material pass ([`web/2d/lit-pass.mjs`](../../../web/2d/lit-pass.mjs)).

use bytemuck;

pub const MAX_LIGHTS: usize = 32;
pub const FLOATS_PER_VEC4: usize = 4;
pub const PACKED_FLOAT_COUNT: usize = (1 + MAX_LIGHTS) * FLOATS_PER_VEC4;
pub const PACKED_BYTE_LENGTH: usize = PACKED_FLOAT_COUNT * std::mem::size_of::<f32>();

const LIT_WGSL: &str = include_str!("lit.wgsl");

/// Normalized top-left UV point light (`xy`), falloff `radius`, and `power`.
#[derive(Debug, Clone, Copy)]
pub struct LightSpec {
    pub x: f32,
    pub y: f32,
    pub radius: f32,
    pub power: f32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PackLightsError {
    NonFinite,
    AmbientNegative(usize),
    TooManyLights,
    RadiusNonPositive,
    PowerNegative,
}

/// Pack ambient RGB and up to [`MAX_LIGHTS`] lights into the 132-float GPU layout.
pub fn pack_lights(
    ambient: [f32; 3],
    lights: &[LightSpec],
) -> Result<[f32; PACKED_FLOAT_COUNT], PackLightsError> {
    for (i, &c) in ambient.iter().enumerate() {
        if !c.is_finite() {
            return Err(PackLightsError::NonFinite);
        }
        if c < 0. {
            return Err(PackLightsError::AmbientNegative(i));
        }
    }
    if lights.len() > MAX_LIGHTS {
        return Err(PackLightsError::TooManyLights);
    }
    let mut out = [0f32; PACKED_FLOAT_COUNT];
    out[0] = ambient[0];
    out[1] = ambient[1];
    out[2] = ambient[2];
    out[3] = lights.len() as f32;
    for (i, light) in lights.iter().enumerate() {
        for n in [light.x, light.y, light.radius, light.power] {
            if !n.is_finite() {
                return Err(PackLightsError::NonFinite);
            }
        }
        if light.radius <= 0. {
            return Err(PackLightsError::RadiusNonPositive);
        }
        if light.power < 0. {
            return Err(PackLightsError::PowerNegative);
        }
        let base = FLOATS_PER_VEC4 + i * FLOATS_PER_VEC4;
        out[base] = light.x;
        out[base + 1] = light.y;
        out[base + 2] = light.radius;
        out[base + 3] = light.power;
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LitPassError {
    InvalidPacked,
}

/// Reusable full-screen lit pass (input texture → lit output).
pub struct LitPass {
    device: wgpu::Device,
    queue: wgpu::Queue,
    uniform_buffer: wgpu::Buffer,
    sampler: wgpu::Sampler,
    pipeline: wgpu::RenderPipeline,
    bind_layout: wgpu::BindGroupLayout,
}

impl LitPass {
    pub fn new(
        device: wgpu::Device,
        queue: wgpu::Queue,
        target_format: wgpu::TextureFormat,
    ) -> Result<Self, LitPassError> {
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("lit pass"),
            source: wgpu::ShaderSource::Wgsl(LIT_WGSL.into()),
        });

        let bind_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("lit pass bind layout"),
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
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Buffer {
                        ty: wgpu::BufferBindingType::Uniform,
                        has_dynamic_offset: false,
                        min_binding_size: std::num::NonZeroU64::new(PACKED_BYTE_LENGTH as u64),
                    },
                    count: None,
                },
            ],
        });

        let uniform_buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("lit pass uniforms"),
            size: PACKED_BYTE_LENGTH as wgpu::BufferAddress,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });

        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            label: Some("lit pass"),
            mag_filter: wgpu::FilterMode::Nearest,
            min_filter: wgpu::FilterMode::Nearest,
            address_mode_u: wgpu::AddressMode::ClampToEdge,
            address_mode_v: wgpu::AddressMode::ClampToEdge,
            ..Default::default()
        });

        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("lit pass layout"),
            bind_group_layouts: &[&bind_layout],
            push_constant_ranges: &[],
        });

        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("lit pass"),
            layout: Some(&pipeline_layout),
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("fs"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: target_format,
                    blend: None,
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

        Ok(Self {
            device,
            queue,
            uniform_buffer,
            sampler,
            pipeline,
            bind_layout,
        })
    }

    pub fn draw(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        input: &wgpu::TextureView,
        output: &wgpu::TextureView,
        packed: &[f32; PACKED_FLOAT_COUNT],
    ) -> Result<(), LitPassError> {
        self.queue
            .write_buffer(&self.uniform_buffer, 0, bytemuck::cast_slice(packed));

        let bind_group = self.device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("lit pass"),
            layout: &self.bind_layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(input),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&self.sampler),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: self.uniform_buffer.as_entire_binding(),
                },
            ],
        });

        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("lit pass"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: output,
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
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, &bind_group, &[]);
        pass.draw(0..3, 0..1);
        Ok(())
    }
}
