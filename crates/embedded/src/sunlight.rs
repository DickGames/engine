//! Directional depth targets. Cache the static layer until resident geometry
//! or its projection changes. Render animated casters separately each frame.
use glam::{Mat4, Vec2, Vec3};
pub struct ShadowMaps {
    pub view: wgpu::TextureView,
    pub actors: wgpu::TextureView,
    pub layout: wgpu::BindGroupLayout,
    pub bind: wgpu::BindGroup,
    pub dirty: bool,
    pub center: Option<Vec3>,
}

impl ShadowMaps {
    pub fn new(device: &wgpu::Device, static_side: Option<u32>, dynamic_side: u32) -> Self {
        let side = static_side.unwrap_or(1).max(1);
        let depth = |label, side| {
            device.create_texture(&wgpu::TextureDescriptor {
                label: Some(label),
                size: wgpu::Extent3d {
                    width: side,
                    height: side,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Depth24Plus,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                    | wgpu::TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
        };
        let view = depth("Scenery sunlight", side).create_view(&Default::default());
        let actors = depth("Moving figure silhouettes", dynamic_side.max(1))
            .create_view(&Default::default());
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            compare: Some(wgpu::CompareFunction::LessEqual),
            mag_filter: wgpu::FilterMode::Linear,
            min_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Sunlight sampling"),
            entries: &[
                wgpu::BindGroupLayoutEntry {
                    binding: 0,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 2,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Depth,
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                wgpu::BindGroupLayoutEntry {
                    binding: 1,
                    visibility: wgpu::ShaderStages::FRAGMENT,
                    ty: wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Comparison),
                    count: None,
                },
            ],
        });
        let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Sunlight map"),
            layout: &layout,
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&view),
                },
                wgpu::BindGroupEntry {
                    binding: 2,
                    resource: wgpu::BindingResource::TextureView(&actors),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::Sampler(&sampler),
                },
            ],
        });
        Self {
            view,
            actors,
            layout,
            bind,
            dirty: true,
            center: None,
        }
    }

    pub fn track(&mut self, center: Vec3) {
        self.dirty |= self.center != Some(center);
        self.center = Some(center);
    }
}

/// Snap a following light to a grid, or stop drawing a fixed light outside its range.
pub fn anchor(origin: Vec3, player: Vec2, follow_step: Option<f32>, range: f32) -> Option<Vec3> {
    let offset = player - Vec2::new(origin.x, origin.z);
    if let Some(step) = follow_step.filter(|s| s.is_finite() && *s > 0.) {
        let snapped = (offset / step).round() * step;
        Some(origin + Vec3::new(snapped.x, 0., snapped.y))
    } else {
        (offset.length_squared() < range * range).then_some(origin)
    }
}

/// Direction points from the scene towards the light.
pub fn projection(center: Vec3, radius: f32, direction: Vec3) -> Mat4 {
    let sun = direction.try_normalize().unwrap_or(Vec3::Y);
    let up = if sun.y.abs() > 0.999 {
        Vec3::Z
    } else {
        Vec3::Y
    };
    let r = radius.max(1.);
    Mat4::orthographic_rh(-r, r, -r, r, 0.1, 4. * r)
        * Mat4::look_at_rh(center + sun * (2. * r), center, up)
}

/// Depth-only pipeline for static geometry or skinned geometry with a second bind group.
pub fn pipeline(
    device: &wgpu::Device,
    scene: &wgpu::BindGroupLayout,
    palette: Option<&wgpu::BindGroupLayout>,
    shader: &wgpu::ShaderModule,
    entry: &str,
    buffers: &[wgpu::VertexBufferLayout<'_>],
) -> wgpu::RenderPipeline {
    let groups = [Some(scene), palette]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>();
    let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("Sun depth layout"),
        bind_group_layouts: &groups,
        push_constant_ranges: &[],
    });
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("Static sun depth"),
        layout: Some(&layout),
        vertex: wgpu::VertexState {
            module: shader,
            entry_point: Some(entry),
            compilation_options: Default::default(),
            buffers,
        },
        fragment: None,
        primitive: Default::default(),
        depth_stencil: Some(wgpu::DepthStencilState {
            format: wgpu::TextureFormat::Depth24Plus,
            depth_write_enabled: true,
            depth_compare: wgpu::CompareFunction::LessEqual,
            stencil: Default::default(),
            bias: wgpu::DepthBiasState {
                constant: 2,
                slope_scale: 2.,
                clamp: 0.,
            },
        }),
        multisample: Default::default(),
        multiview: None,
        cache: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_grid_and_fixed_range() {
        let center = Vec3::new(1., 3., 2.);
        assert_eq!(
            anchor(center, Vec2::new(-5., 3.), Some(5.), 1.),
            Some(Vec3::new(-4., 3., 2.))
        );
        assert_eq!(anchor(center, Vec2::new(-5., 3.), None, 1.), None);
        assert_eq!(
            anchor(center, Vec2::new(1., 2.), Some(0.), 1.),
            Some(center)
        );
        for d in [Vec3::Y, Vec3::ZERO, Vec3::X] {
            let p = projection(center, 10., d).transform_point3(center);
            assert!(p.is_finite() && p.z > 0. && p.z < 1.);
        }
    }
}
