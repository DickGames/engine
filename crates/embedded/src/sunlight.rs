//! Directional depth targets. Cache the static layer until resident geometry
//! or its projection changes. Track animated casters separately.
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

    /// Reallocate only when dimensions change. Replacing either depth target
    /// invalidates both the static layer and the moving caster cache.
    pub fn set_resolution(
        &mut self,
        device: &wgpu::Device,
        static_side: Option<u32>,
        dynamic_side: u32,
        cache: &mut CasterCache,
    ) {
        if self.view.texture().width() == static_side.unwrap_or(1).max(1)
            && self.actors.texture().width() == dynamic_side.max(1)
        {
            return;
        }
        *self = Self::new(device, static_side, dynamic_side);
        cache.invalidate();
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

/// Exact change tracking for a dynamic depth target with repeated skinned meshes.
/// Store only active pose/palette prefixes. A stationary camera is unnecessary:
/// camera transforms do not affect a directional light's depth pass.
#[derive(Default)]
pub struct CasterCache {
    view: Option<Mat4>,
    poses: Vec<Vec<u8>>,
    palettes: Vec<Vec<u8>>,
    dirty: bool,
}

fn replace_bytes(slots: &mut Vec<Vec<u8>>, slot: usize, bytes: &[u8]) -> bool {
    if slots.len() <= slot {
        slots.resize_with(slot + 1, Vec::new);
    }
    let last = &mut slots[slot];
    if last == bytes {
        return false;
    }
    last.clear();
    last.extend_from_slice(bytes);
    true
}

impl CasterCache {
    /// Call after replacing meshes or the depth target. If GPU palette buffers
    /// themselves are recreated, replace the whole cache with Default::default().
    pub fn invalidate(&mut self) {
        self.dirty = true;
    }

    /// Return true when the caller must upload this palette to its persistent
    /// buffer. The pending depth update survives skipped surface frames.
    pub fn palette_changed(&mut self, slot: usize, bytes: &[u8]) -> bool {
        let changed = replace_bytes(&mut self.palettes, slot, bytes);
        self.dirty |= changed;
        changed
    }

    /// Call immediately before recording the pass, after acquiring the frame.
    /// Supply one pose slice per draw slot, including empty slots so removed
    /// actors clear their old shadows. A true result commits the cache state.
    pub fn needs_pass<'a>(
        &mut self,
        view: Mat4,
        poses: impl IntoIterator<Item = &'a [u8]>,
    ) -> bool {
        let mut changed = std::mem::take(&mut self.dirty) || self.view != Some(view);
        self.view = Some(view);
        let mut count = 0;
        for bytes in poses {
            changed |= replace_bytes(&mut self.poses, count, bytes);
            count += 1;
        }
        changed |= self.poses.len() != count;
        self.poses.truncate(count);
        changed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn actor_cache_survives_skipped_frames_and_clears_removed_casters() {
        let mut c = CasterCache::default();
        let v = Mat4::IDENTITY;
        let pose = &[1u8, 2][..];
        assert!(c.needs_pass(v, [pose]));
        assert!(!c.needs_pass(v, [pose]));
        assert!(c.palette_changed(0, &[3]));
        assert!(!c.palette_changed(0, &[3]));
        assert!(c.needs_pass(v, [pose]));
        assert!(!c.needs_pass(v, [pose]));
        assert!(c.needs_pass(v, [&pose[..1]]));
        assert!(c.needs_pass(v, [&pose[..0]]));
        assert!(!c.needs_pass(v, [&pose[..0]]));
        assert!(c.needs_pass(Mat4::from_rotation_x(0.1), [&pose[..0]]));
        assert!(c.needs_pass(v, [pose]));
        c.invalidate();
        assert!(c.needs_pass(v, [pose]));
        assert!(c.needs_pass(v, []));
        assert!(!c.needs_pass(v, []));
    }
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
