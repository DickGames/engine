//! Horizontal planar reflections. Render only the part of each mirror sampled by
//! visible receivers. The GPU uses the original view for shading and a scissor
//! for pixels. CPU culling uses a narrower projection covering the same pixels.
use glam::{Mat4, Vec2, Vec3, Vec4};

pub const MIRROR_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8UnormSrgb;

/// One filtered color texture per plane. Depth and optional MSAA storage are
/// transient and shared because the passes execute sequentially.
pub struct Targets {
    pub bind: wgpu::BindGroup,
    pub size: (u32, u32),
    colors: Vec<wgpu::TextureView>,
    multisampled: Option<wgpu::TextureView>,
    depth: wgpu::TextureView,
}
impl Targets {
    pub fn size(w: u32, h: u32, cap: u32) -> (u32, u32) {
        let ratio = (cap as f32 / w.max(h).max(1) as f32).min(1.);
        (
            ((w as f32 * ratio).round() as u32).max(1),
            ((h as f32 * ratio).round() as u32).max(1),
        )
    }
    pub fn samples(adapter: &wgpu::Adapter) -> u32 {
        let color = adapter.get_texture_format_features(MIRROR_FORMAT).flags;
        let depth = adapter
            .get_texture_format_features(wgpu::TextureFormat::Depth24Plus)
            .flags;
        if color.sample_count_supported(4)
            && color.contains(wgpu::TextureFormatFeatureFlags::MULTISAMPLE_RESOLVE)
            && depth.sample_count_supported(4)
        {
            4
        } else {
            1
        }
    }
    /// Bind the first texture at 0, linear sampler at 1, further textures at 2 onwards.
    pub fn layout(device: &wgpu::Device, count: usize) -> wgpu::BindGroupLayout {
        assert!(count > 0);
        let entries = (0..=count)
            .map(|i| wgpu::BindGroupLayoutEntry {
                binding: i as u32,
                visibility: wgpu::ShaderStages::FRAGMENT,
                count: None,
                ty: if i == 1 {
                    wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering)
                } else {
                    wgpu::BindingType::Texture {
                        sample_type: wgpu::TextureSampleType::Float { filterable: true },
                        view_dimension: wgpu::TextureViewDimension::D2,
                        multisampled: false,
                    }
                },
            })
            .collect::<Vec<_>>();
        device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Planar reflection sampling"),
            entries: &entries,
        })
    }
    pub fn new(
        device: &wgpu::Device,
        layout: &wgpu::BindGroupLayout,
        count: usize,
        size: (u32, u32),
        samples: u32,
    ) -> Self {
        let texture = |format, usage, sample_count| {
            device
                .create_texture(&wgpu::TextureDescriptor {
                    label: Some("Planar reflection"),
                    size: wgpu::Extent3d {
                        width: size.0,
                        height: size.1,
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count,
                    dimension: wgpu::TextureDimension::D2,
                    format,
                    usage,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        };
        let attachment = wgpu::TextureUsages::RENDER_ATTACHMENT;
        let colors = (0..count)
            .map(|_| {
                texture(
                    MIRROR_FORMAT,
                    attachment | wgpu::TextureUsages::TEXTURE_BINDING,
                    1,
                )
            })
            .collect::<Vec<_>>();
        let multisampled = (samples > 1).then(|| texture(MIRROR_FORMAT, attachment, samples));
        let depth = texture(wgpu::TextureFormat::Depth24Plus, attachment, samples);
        let sampler = device.create_sampler(&wgpu::SamplerDescriptor {
            min_filter: wgpu::FilterMode::Linear,
            mag_filter: wgpu::FilterMode::Linear,
            ..Default::default()
        });
        let mut entries = vec![wgpu::BindGroupEntry {
            binding: 1,
            resource: wgpu::BindingResource::Sampler(&sampler),
        }];
        entries.extend(
            colors
                .iter()
                .enumerate()
                .map(|(i, color)| wgpu::BindGroupEntry {
                    binding: if i == 0 { 0 } else { i as u32 + 1 },
                    resource: wgpu::BindingResource::TextureView(color),
                }),
        );
        let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Filtered reflections"),
            layout,
            entries: &entries,
        });
        Self {
            bind,
            size,
            colors,
            multisampled,
            depth,
        }
    }
    pub fn begin<'a>(
        &self,
        encoder: &'a mut wgpu::CommandEncoder,
        index: usize,
        clear: wgpu::Color,
    ) -> wgpu::RenderPass<'a> {
        let color = &self.colors[index];
        encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Planar reflection"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: self.multisampled.as_ref().unwrap_or(color),
                depth_slice: None,
                resolve_target: self.multisampled.as_ref().map(|_| color),
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(clear),
                    store: if self.multisampled.is_some() {
                        wgpu::StoreOp::Discard
                    } else {
                        wgpu::StoreOp::Store
                    },
                },
            })],
            depth_stencil_attachment: Some(wgpu::RenderPassDepthStencilAttachment {
                view: &self.depth,
                depth_ops: Some(wgpu::Operations {
                    load: wgpu::LoadOp::Clear(1.),
                    store: wgpu::StoreOp::Discard,
                }),
                stencil_ops: None,
            }),
            timestamp_writes: None,
            occlusion_query_set: None,
        })
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Footprint {
    pub scissor: [u32; 4],
    pub culling_view: Mat4,
}

/// Clip before dividing by w. Corners alone miss a large ocean spanning the
/// entire frustum. A clipped quad has at most ten vertices after six planes.
fn project(view: Mat4, lo: Vec3, hi: Vec3) -> Option<(Vec2, Vec2)> {
    let mut poly = [Vec4::ZERO; 12];
    let mut scratch = poly;
    for (i, p) in [
        lo,
        Vec3::new(hi.x, lo.y, lo.z),
        hi,
        Vec3::new(lo.x, lo.y, hi.z),
    ]
    .into_iter()
    .enumerate()
    {
        poly[i] = view * p.extend(1.);
    }
    let mut n = 4;
    for plane in [
        Vec4::Z,
        Vec4::W - Vec4::Z,
        Vec4::W + Vec4::X,
        Vec4::W - Vec4::X,
        Vec4::W + Vec4::Y,
        Vec4::W - Vec4::Y,
    ] {
        let mut a = poly[n - 1];
        let mut da = plane.dot(a);
        let mut m = 0;
        for &b in &poly[..n] {
            let db = plane.dot(b);
            if (da < 0.) != (db < 0.) {
                scratch[m] = a.lerp(b, da / (da - db));
                m += 1;
            }
            if db >= 0. {
                scratch[m] = b;
                m += 1;
            }
            a = b;
            da = db;
        }
        if m == 0 {
            return None;
        }
        std::mem::swap(&mut poly, &mut scratch);
        n = m;
    }
    let mut min = Vec2::ONE;
    let mut max = Vec2::ZERO;
    for p in &poly[..n] {
        if p.w <= 0. {
            return Some((Vec2::ZERO, Vec2::ONE));
        }
        let uv = Vec2::new(p.x, -p.y) * (0.5 / p.w) + Vec2::splat(0.5);
        min = min.min(uv);
        max = max.max(uv);
    }
    Some((min, max))
}

/// Receiver bounds in world space. The midpoint of the Y interval is the
/// reflection plane. Margin is the maximum shader displacement in normalized
/// texture coordinates. Occlusion must prove the entire patch is hidden.
pub fn footprint(
    view: Mat4,
    bounds: (Vec3, Vec3),
    size: (u32, u32),
    margin: f32,
    mut hidden: impl FnMut(Vec3, Vec3) -> bool,
) -> Option<Footprint> {
    let (mut lo, mut hi) = bounds;
    let y = (lo.y + hi.y) * 0.5;
    lo.y = y;
    hi.y = y;
    if size.0 == 0 || size.1 == 0 {
        return None;
    }
    // Visit only projected patches which can enlarge the scissor. The fixed
    // stack bounds subdivision cost even when the plane spans the whole map.
    let mut min = Vec2::ONE;
    let mut max = Vec2::ZERO;
    let mut pending = [(lo, hi, 0u8); 19];
    let mut splits = 0;
    let mut count = 1;
    while count > 0 {
        count -= 1;
        let (a, b, depth) = pending[count];
        let Some((l, h)) = project(view, a, b) else {
            continue;
        };
        if l.cmpge(min).all() && h.cmple(max).all() {
            continue;
        }
        // Test broad patches first. Near shorelines refine only where the
        // projected rectangle matters. On budget exhaustion include the
        // entire remaining patch, never discard potentially visible water.
        if hidden(a, b) {
            continue;
        }
        let span = b - a;
        if splits < 384 && depth < 18 && span.max_element() > 2. && (h - l).max_element() > 0.055 {
            splits += 1;
            let axis = if span.x >= span.z { 0 } else { 2 };
            let mid = (a[axis] + b[axis]) * 0.5;
            let mut left = b;
            let mut right = a;
            left[axis] = mid;
            right[axis] = mid;
            pending[count] = (a, left, depth + 1);
            pending[count + 1] = (right, b, depth + 1);
            count += 2;
        } else {
            min = min.min(l);
            max = max.max(h);
        }
    }
    if min.x > max.x || min.y > max.y {
        return None;
    }
    let dims = Vec2::new(size.0 as f32, size.1 as f32);
    let pad = Vec2::splat(margin.max(0.)) + 2. / dims;
    let a = ((min - pad).max(Vec2::ZERO) * dims).floor();
    let b = ((max + pad).min(Vec2::ONE) * dims).ceil();
    let extent = b - a;
    if extent.min_element() <= 0. {
        return None;
    }
    let scale = dims / extent;
    let shift = (dims - a - b) / extent;
    let crop = Mat4::from_cols(
        Vec4::X * scale.x,
        Vec4::Y * scale.y,
        Vec4::Z,
        Vec4::new(shift.x, -shift.y, 0., 1.),
    );
    let reflect =
        Mat4::from_translation(Vec3::Y * 2. * y) * Mat4::from_scale(Vec3::new(1., -1., 1.));
    Some(Footprint {
        scissor: [a.x as u32, a.y as u32, extent.x as u32, extent.y as u32],
        culling_view: crop * view * reflect,
    })
}

/// Limit updates while the camera is stationary. A camera change must never
/// sample stale screen coordinates. Invalidate when replacing the target.
#[derive(Default)]
pub struct Refresh {
    last: Option<(Mat4, f64)>,
}
impl Refresh {
    pub fn invalidate(&mut self) {
        self.last = None;
    }
    pub fn due(&mut self, view: Mat4, now: f64, interval: f64) -> bool {
        if let Some((old, time)) = self.last {
            if old == view && now >= time && now - time < interval {
                return false;
            }
        }
        self.last = Some((view, now));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn camera() -> Mat4 {
        Mat4::perspective_rh(1., 1., 0.1, 100.)
            * Mat4::look_at_rh(Vec3::new(0., 2., 4.), Vec3::ZERO, Vec3::Y)
    }
    #[test]
    fn ocean_crossing_near_plane_and_full_occlusion() {
        let ocean = (Vec3::new(-425., 0., -425.), Vec3::new(425., 0., 425.));
        let f = footprint(camera(), ocean, (1024, 1024), 0.05, |_, _| false).unwrap();
        assert_eq!(f.scissor[2], 1024);
        assert!(footprint(camera(), ocean, (1024, 1024), 0., |_, _| true).is_none());
        let behind = (Vec3::new(-1., 0., 10.), Vec3::new(1., 0., 11.));
        assert!(footprint(camera(), behind, (256, 256), 0., |_, _| false).is_none());
    }
    #[test]
    fn small_offset_surface_has_tight_scissor_and_matching_frustum() {
        let lo = Vec3::new(0.8, 0., 0.5);
        let hi = Vec3::new(1.2, 0., 1.);
        let f = footprint(camera(), (lo, hi), (512, 512), 0.02, |_, _| false).unwrap();
        assert!(f.scissor[0] > 256 && f.scissor[2] < 180 && f.scissor[3] < 180);
        for p in [lo, hi] {
            let q = f.culling_view.project_point3(p);
            assert!(q.x.abs() < 1. && q.y.abs() < 1.);
        }
    }
    #[test]
    fn partial_occlusion_shrinks_the_region() {
        let view = Mat4::orthographic_rh(-32., 32., -32., 32., 0.1, 100.)
            * Mat4::look_at_rh(Vec3::Y * 10., Vec3::ZERO, -Vec3::Z);
        let bounds = (Vec3::new(-32., 0., -32.), Vec3::new(32., 0., 32.));
        let f = footprint(view, bounds, (512, 512), 0., |_, hi| hi.x <= 0.).unwrap();
        assert_eq!(f.scissor, [254, 0, 258, 512]);
        assert!(footprint(view, bounds, (0, 0), 0., |_, _| false).is_none());
    }
    #[test]
    fn reuse_only_with_stable_projection_and_valid_time() {
        let mut r = Refresh::default();
        let v = camera();
        assert!(r.due(v, 1., 0.1));
        assert!(!r.due(v, 1.01, 0.1));
        assert!(r.due(v, 1.2, 0.1));
        assert!(r.due(Mat4::IDENTITY, 1.21, 0.1));
        assert!(r.due(Mat4::IDENTITY, 0., 0.1));
        r.invalidate();
        assert!(r.due(Mat4::IDENTITY, 0., 0.1));
        assert_eq!(Targets::size(1920, 1080, 512), (512, 288));
    }
}
