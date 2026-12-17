//! Standalone opt-in depth SSAO pass producing an `R8Unorm` ambient factor target.
//!
//! Pipelines match [`SHADER`] (`ambient_occlusion.wgsl`). Callers supply a
//! single-sampled depth texture (`texture_depth_2d`) with wgpu `0..1` depth and
//! an `R8Unorm` output view; this module does not own the forward pass.

use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Vec4};
use std::fmt;
use wgpu::*;

/// Source matched by [`AmbientOcclusion`] pipelines and layout tests.
pub const SHADER: &str = include_str!("ambient_occlusion.wgsl");

/// Output texture format for the scalar ambient occlusion factor (`0..=1`).
pub const OUTPUT_FORMAT: TextureFormat = TextureFormat::R8Unorm;

/// Byte size of the `Params` uniform (`mat4x4<f32> + 2 × vec4<f32>`).
pub const PARAMS_BYTES: u64 = 96;

/// Bind group 0 entry count (`params`, `depth_tex`, `depth_samp`).
pub const BIND_GROUP_ENTRY_COUNT: usize = 3;

/// Depth values at or beyond this threshold are treated as empty far depth.
pub const FAR_DEPTH_THRESHOLD: f32 = 0.99999;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Params {
    /// Inverse camera projection matrix (clip space 0..1 depth -> view space).
    inv_proj: [[f32; 4]; 4],
    /// enabled, radius, bias, strength
    ssao: [f32; 4],
    /// 1/width, 1/height, width, height
    texel: [f32; 4],
}

/// Opt-in depth SSAO settings. Default is disabled (outputs `1.0` ambient factor).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Settings {
    pub enabled: bool,
    /// Inverse camera projection matrix (perspective or orthographic, wgpu 0..1 depth).
    pub inv_proj: Mat4,
    /// View-space sampling radius (`> 0`).
    pub radius: f32,
    /// View-space tangent-plane bias (`>= 0`) suppressing flat-surface self-occlusion.
    pub bias: f32,
    /// Occlusion strength multiplier (`>= 0`).
    pub strength: f32,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: false,
            inv_proj: Mat4::IDENTITY,
            radius: 0.5,
            bias: 0.025,
            strength: 1.0,
        }
    }
}

impl Settings {
    /// Enable SSAO using the inverse of `projection` (perspective or orthographic).
    pub fn from_projection(projection: Mat4) -> Result<Self, Error> {
        if !projection.is_finite() {
            return Err(Error::NonFiniteSettings);
        }
        let det = projection.determinant();
        if !det.is_finite() || det.abs() <= 1e-20 {
            return Err(Error::InvalidProjection);
        }
        let inv_proj = projection.inverse();
        let settings = Self {
            enabled: true,
            inv_proj,
            ..Self::default()
        };
        settings.validate()?;
        Ok(settings)
    }

    /// Reject non-finite values, singular projections, and out-of-range parameters.
    pub fn validate(&self) -> Result<(), Error> {
        let finite = self.inv_proj.is_finite()
            && self.radius.is_finite()
            && self.bias.is_finite()
            && self.strength.is_finite();
        if !finite {
            return Err(Error::NonFiniteSettings);
        }
        let det = self.inv_proj.determinant();
        if !det.is_finite()
            || det.abs() <= 1e-20
            || self.inv_proj.x_axis.truncate().length_squared() <= 0.0
            || self.inv_proj.y_axis.truncate().length_squared() <= 0.0
        {
            return Err(Error::InvalidProjection);
        }
        if self.radius <= 0.0 {
            return Err(Error::InvalidRadius);
        }
        if self.bias < 0.0 {
            return Err(Error::InvalidBias);
        }
        if self.strength < 0.0 {
            return Err(Error::InvalidStrength);
        }
        Ok(())
    }

    fn pack(self, width: u32, height: u32) -> Params {
        Params {
            inv_proj: self.inv_proj.to_cols_array_2d(),
            ssao: [
                if self.enabled { 1.0 } else { 0.0 },
                self.radius,
                self.bias,
                self.strength,
            ],
            texel: [
                1.0 / width as f32,
                1.0 / height as f32,
                width as f32,
                height as f32,
            ],
        }
    }
}

/// Failures from validation before GPU encodes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    InvalidSize,
    NonFiniteSettings,
    InvalidProjection,
    InvalidRadius,
    InvalidBias,
    InvalidStrength,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidSize => "ambient occlusion size must be at least 1x1 within GPU limits",
            Self::NonFiniteSettings => "ambient occlusion settings must be finite",
            Self::InvalidProjection => "ambient occlusion projection inverse must be invertible",
            Self::InvalidRadius => "ambient occlusion radius must be positive",
            Self::InvalidBias => "ambient occlusion bias must be non-negative",
            Self::InvalidStrength => "ambient occlusion strength must be non-negative",
        })
    }
}

impl std::error::Error for Error {}

/// Unproject a screen UV (`0..=1`, top-left origin) and wgpu depth (`0..1`) into view space.
///
/// Returns `None` for out-of-bounds UVs, empty far depth (`>= FAR_DEPTH_THRESHOLD`),
/// negative depth, or non-finite/degenerate unprojection.
pub fn unproject_view(inv_proj: Mat4, uv: [f32; 2], depth: f32) -> Option<[f32; 3]> {
    if !inv_proj.is_finite() || !uv[0].is_finite() || !uv[1].is_finite() || !depth.is_finite() {
        return None;
    }
    if !(0.0..=1.0).contains(&uv[0]) || !(0.0..=1.0).contains(&uv[1]) {
        return None;
    }
    if depth < 0.0 || depth >= FAR_DEPTH_THRESHOLD {
        return None;
    }
    let clip = Vec4::new(uv[0] * 2.0 - 1.0, 1.0 - uv[1] * 2.0, depth, 1.0);
    let view_h = inv_proj * clip;
    if !view_h.is_finite() || view_h.w.abs() < 1e-6 {
        return None;
    }
    Some((view_h.truncate() / view_h.w).to_array())
}

/// Bind group 0 layout entries matching `ambient_occlusion.wgsl`.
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
                sample_type: TextureSampleType::Depth,
                view_dimension: TextureViewDimension::D2,
                multisampled: false,
            },
            count: None,
        },
        BindGroupLayoutEntry {
            binding: 2,
            visibility: ShaderStages::FRAGMENT,
            ty: BindingType::Sampler(SamplerBindingType::NonFiltering),
            count: None,
        },
    ]
}

fn validate_size(width: u32, height: u32, max_dim: u32) -> Result<(), Error> {
    if width == 0 || height == 0 || width > max_dim || height > max_dim {
        return Err(Error::InvalidSize);
    }
    Ok(())
}

/// Reusable wgpu 26 fullscreen depth SSAO pipeline outputting an `R8Unorm` ambient factor.
pub struct AmbientOcclusion {
    device: Device,
    layout: BindGroupLayout,
    params: Buffer,
    sampler: Sampler,
    pipeline: RenderPipeline,
}

impl AmbientOcclusion {
    /// Build the fullscreen SSAO pipeline targeting [`OUTPUT_FORMAT`] (`R8Unorm`).
    pub fn new(device: &Device) -> Self {
        let layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("ambient occlusion"),
            entries: &bind_group_layout_entries(),
        });
        let pipeline_layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("ambient occlusion"),
            bind_group_layouts: &[&layout],
            push_constant_ranges: &[],
        });
        let module = device.create_shader_module(include_wgsl!("ambient_occlusion.wgsl"));
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("ambient occlusion"),
            layout: Some(&pipeline_layout),
            vertex: VertexState {
                module: &module,
                entry_point: Some("vs_fullscreen"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(FragmentState {
                module: &module,
                entry_point: Some("fs_ssao"),
                compilation_options: Default::default(),
                targets: &[Some(ColorTargetState {
                    format: OUTPUT_FORMAT,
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
            label: Some("ambient occlusion params"),
            size: PARAMS_BYTES,
            usage: BufferUsages::UNIFORM | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let sampler = device.create_sampler(&SamplerDescriptor {
            label: Some("ambient occlusion depth"),
            address_mode_u: AddressMode::ClampToEdge,
            address_mode_v: AddressMode::ClampToEdge,
            address_mode_w: AddressMode::ClampToEdge,
            mag_filter: FilterMode::Nearest,
            min_filter: FilterMode::Nearest,
            mipmap_filter: FilterMode::Nearest,
            compare: None,
            ..Default::default()
        });

        Self {
            device: device.clone(),
            layout,
            params,
            sampler,
            pipeline,
        }
    }

    pub const fn output_format(&self) -> TextureFormat {
        OUTPUT_FORMAT
    }

    /// Allocate an `R8Unorm` ambient factor target (`RENDER_ATTACHMENT | TEXTURE_BINDING | COPY_SRC`).
    pub fn create_output_target(
        device: &Device,
        width: u32,
        height: u32,
    ) -> Result<(Texture, TextureView), Error> {
        validate_size(width, height, device.limits().max_texture_dimension_2d)?;
        let texture = device.create_texture(&TextureDescriptor {
            label: Some("ambient occlusion target"),
            size: Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format: OUTPUT_FORMAT,
            usage: TextureUsages::RENDER_ATTACHMENT
                | TextureUsages::TEXTURE_BINDING
                | TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let view = texture.create_view(&TextureViewDescriptor::default());
        Ok((texture, view))
    }

    /// Encode the depth SSAO pass into `encoder`. Validates dimensions and settings first.
    pub fn draw(
        &self,
        queue: &Queue,
        encoder: &mut CommandEncoder,
        depth: &TextureView,
        output: &TextureView,
        size: (u32, u32),
        settings: &Settings,
    ) -> Result<(), Error> {
        let (width, height) = size;
        validate_size(width, height, self.device.limits().max_texture_dimension_2d)?;
        settings.validate()?;

        let params = settings.pack(width, height);
        queue.write_buffer(&self.params, 0, bytemuck::bytes_of(&params));

        let bind = self.device.create_bind_group(&BindGroupDescriptor {
            label: Some("ambient occlusion"),
            layout: &self.layout,
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: self.params.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: BindingResource::TextureView(depth),
                },
                BindGroupEntry {
                    binding: 2,
                    resource: BindingResource::Sampler(&self.sampler),
                },
            ],
        });

        let mut pass = encoder.begin_render_pass(&RenderPassDescriptor {
            label: Some("ambient occlusion"),
            color_attachments: &[Some(RenderPassColorAttachment {
                view: output,
                depth_slice: None,
                resolve_target: None,
                ops: Operations {
                    load: LoadOp::Clear(Color::WHITE),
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
}

#[cfg(test)]
mod tests {
    use super::*;
    use glam::Vec3;

    #[test]
    fn params_layout_matches_shader() {
        assert_eq!(std::mem::size_of::<Params>(), PARAMS_BYTES as usize);
        assert_eq!(std::mem::align_of::<Params>(), 4);
        assert_eq!(OUTPUT_FORMAT, TextureFormat::R8Unorm);

        let entries = bind_group_layout_entries();
        assert_eq!(entries.len(), BIND_GROUP_ENTRY_COUNT);
        assert_eq!(entries[0].binding, 0);
        assert_eq!(entries[1].binding, 1);
        assert_eq!(entries[2].binding, 2);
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
                sample_type: TextureSampleType::Depth,
                view_dimension: TextureViewDimension::D2,
                multisampled: false,
            }
        ));
        assert!(matches!(
            entries[2].ty,
            BindingType::Sampler(SamplerBindingType::NonFiltering)
        ));
    }

    #[test]
    fn shader_declares_bindings_and_entry_points() {
        assert!(SHADER.contains("@group(0) @binding(0) var<uniform> params: Params;"));
        assert!(SHADER.contains("@group(0) @binding(1) var depth_tex: texture_depth_2d;"));
        assert!(SHADER.contains("@group(0) @binding(2) var depth_samp: sampler;"));
        assert!(SHADER.contains("textureSampleLevel(depth_tex, depth_samp"));
        assert!(SHADER.contains("fn vs_fullscreen"));
        assert!(SHADER.contains("fn fs_ssao"));
        assert!(SHADER.contains("inv_proj: mat4x4<f32>"));
        assert!(SHADER.contains("ssao: vec4<f32>"));
        assert!(SHADER.contains("texel: vec4<f32>"));
    }

    #[test]
    fn pack_matches_uniform_lanes() {
        let proj = Mat4::perspective_rh(60_f32.to_radians(), 16.0 / 9.0, 0.1, 100.0);
        let inv = proj.inverse();
        let s = Settings {
            enabled: true,
            inv_proj: inv,
            radius: 0.75,
            bias: 0.03,
            strength: 1.5,
        };
        s.validate().unwrap();
        let p = s.pack(320, 180);
        assert_eq!(p.inv_proj, inv.to_cols_array_2d());
        assert_eq!(p.ssao, [1.0, 0.75, 0.03, 1.5]);
        assert_eq!(p.texel, [1.0 / 320.0, 1.0 / 180.0, 320.0, 180.0]);
    }

    #[test]
    fn unproject_roundtrips_perspective_and_orthographic() {
        let persp = Mat4::perspective_rh(50_f32.to_radians(), 1.5, 0.03, 1000.0);
        let ortho = Mat4::orthographic_rh(-6.0, 6.0, -4.0, 4.0, 0.03, 1000.0);
        let points = [
            Vec3::new(0.0, 0.0, -0.1),
            Vec3::new(1.2, -0.8, -4.5),
            Vec3::new(-2.0, 1.5, -25.0),
        ];

        for proj in [persp, ortho] {
            let inv = proj.inverse();
            let near_pt = unproject_view(inv, [0.5, 0.5], 0.0).expect("near plane");
            assert!((near_pt[2] - (-0.03)).abs() < 1e-4);
            for p in points {
                let clip = proj * p.extend(1.0);
                let ndc = clip.truncate() / clip.w;
                let uv = [ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5];
                let recovered = unproject_view(inv, uv, ndc.z).expect("valid depth");
                let err = (Vec3::from(recovered) - p).length();
                // Inverting perspective depth amplifies f32 roundoff with distance.
                let tolerance = 1e-5 + 1e-4 * p.z.abs();
                assert!(err < tolerance, "roundtrip error {err} for {p:?}");
                let projected = proj * Vec3::from(recovered).extend(1.0);
                assert!((projected.truncate() / projected.w).abs_diff_eq(ndc, 1e-5));
            }
            assert_eq!(unproject_view(inv, [0.5, 0.5], 1.0), None);
            assert_eq!(unproject_view(inv, [0.5, 0.5], FAR_DEPTH_THRESHOLD), None);
            assert_eq!(unproject_view(inv, [-0.01, 0.5], 0.5), None);
            assert_eq!(unproject_view(inv, [0.5, 1.01], 0.5), None);
            assert_eq!(unproject_view(inv, [0.5, 0.5], -0.1), None);
        }
    }

    #[test]
    fn validates_settings_projection_and_dimensions() {
        assert!(!Settings::default().enabled);
        Settings::default().validate().unwrap();

        let persp = Mat4::perspective_rh(60_f32.to_radians(), 1.0, 0.1, 100.0);
        let from_p = Settings::from_projection(persp).unwrap();
        assert!(from_p.enabled);

        assert_eq!(
            Settings::from_projection(Mat4::ZERO),
            Err(Error::InvalidProjection)
        );

        let mut s = from_p;
        s.radius = 0.0;
        assert_eq!(s.validate(), Err(Error::InvalidRadius));
        s.radius = -0.2;
        assert_eq!(s.validate(), Err(Error::InvalidRadius));
        s.radius = f32::NAN;
        assert_eq!(s.validate(), Err(Error::NonFiniteSettings));

        s.radius = 0.5;
        s.bias = -0.01;
        assert_eq!(s.validate(), Err(Error::InvalidBias));
        s.bias = 0.0;
        s.validate().unwrap();

        s.strength = -1.0;
        assert_eq!(s.validate(), Err(Error::InvalidStrength));
        s.strength = f32::INFINITY;
        assert_eq!(s.validate(), Err(Error::NonFiniteSettings));

        s.strength = 1.0;
        s.inv_proj = Mat4::ZERO;
        assert_eq!(s.validate(), Err(Error::InvalidProjection));

        assert_eq!(validate_size(0, 64, 4096), Err(Error::InvalidSize));
        assert_eq!(validate_size(64, 0, 4096), Err(Error::InvalidSize));
        assert_eq!(validate_size(4097, 64, 4096), Err(Error::InvalidSize));
        assert_eq!(validate_size(64, 64, 4096), Ok(()));

        assert!(!Error::InvalidSize.to_string().is_empty());
        assert!(!Error::NonFiniteSettings.to_string().is_empty());
        assert!(!Error::InvalidProjection.to_string().is_empty());
        assert!(!Error::InvalidRadius.to_string().is_empty());
        assert!(!Error::InvalidBias.to_string().is_empty());
        assert!(!Error::InvalidStrength.to_string().is_empty());
    }
}
