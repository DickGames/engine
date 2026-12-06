use super::{bind_block, uniform, vertex_layouts};
use glam::{Mat4, Vec3};
use serde::Deserialize;
use wgpu::*;

#[derive(Deserialize, Clone, Copy)]
pub struct PointLight {
    pub position: [f32; 3],
    pub color: [f32; 3],
    pub intensity: f32,
    pub range: f32,
}
#[derive(Deserialize)]
#[serde(default)]
pub struct Lighting {
    pub direction: [f32; 3],
    pub intensity: f32,
    pub ambient: f32,
    pub shadows: bool,
    /// Minimum world-space shadow coverage, [min, max]. Casters outside expand it.
    pub shadow_bounds: Option<[[f32; 3]; 2]>,
    pub environment: Option<engine_embedded::environment::Environment>,
    pub points: Vec<PointLight>,
}
impl Default for Lighting {
    fn default() -> Self {
        Self {
            direction: [0.35, 0.85, 0.5],
            intensity: 2.7,
            ambient: 0.31,
            shadows: false,
            shadow_bounds: None,
            environment: None,
            points: vec![],
        }
    }
}
impl Lighting {
    pub fn matrix(&self, min: Vec3, max: Vec3) -> Mat4 {
        if !min.is_finite() || !max.is_finite() {
            return Mat4::IDENTITY;
        }
        // Keep the light projection stable across mesh swaps inside the authored
        // envelope. Never clip a caster when it moves outside that envelope.
        let (min, max) = match self.shadow_bounds.map(|b| b.map(Vec3::from)) {
            Some([lo, hi]) if lo.is_finite() && hi.is_finite() && lo.cmple(hi).all() => {
                (min.min(lo), max.max(hi))
            }
            _ => (min, max),
        };
        let c = (min + max) * 0.5;
        let r = (max - min).length().max(0.1) * 0.52;
        let l = Vec3::from(self.direction)
            .try_normalize()
            .unwrap_or(Vec3::Y);
        let up = if l.y.abs() > 0.95 { Vec3::Z } else { Vec3::Y };
        Mat4::orthographic_rh(-r, r, -r, r, 0.01, 4. * r + 0.1)
            * Mat4::look_at_rh(c + l * (2. * r + 0.05), c, up)
    }
    pub fn globals(&self, clip: Mat4, eye: Vec3, manual_gamma: bool, light_clip: Mat4) -> Vec<f32> {
        let mut data = Vec::with_capacity(SCENE_BYTES as usize / 4);
        data.extend(clip.to_cols_array());
        data.extend(eye.extend(1.).to_array());
        data.extend(
            Vec3::from(self.direction)
                .try_normalize()
                .unwrap_or(Vec3::Y)
                .extend(self.intensity)
                .to_array(),
        );
        data.extend([
            manual_gamma as u8 as f32,
            self.ambient,
            self.shadows as u8 as f32,
            self.points.len().min(4) as f32,
        ]);
        data.extend(light_clip.to_cols_array());
        for i in 0..4 {
            match self.points.get(i) {
                Some(p) => {
                    data.extend(Vec3::from(p.position).extend(p.range).to_array());
                    data.extend(Vec3::from(p.color).extend(p.intensity).to_array());
                }
                None => data.extend([0.; 8]),
            }
        }
        data.extend(engine_embedded::environment::Environment::uniforms(
            self.environment.as_ref(),
            eye.to_array(),
        ));
        data
    }
}
use engine_embedded::environment::{PlanarLightmap, MAX_MAPS, MAX_TEXELS};
// One count, three vec4s per projection and a shared row-major RGB pool.
pub const LIGHTMAP_BYTES: u64 = 16 * (1 + 3 * MAX_MAPS + MAX_TEXELS) as u64;
pub fn lightmap_data(maps: &[PlanarLightmap]) -> Result<Vec<[f32; 4]>, String> {
    if maps.len() > MAX_MAPS || maps.iter().map(|m| m.pixels.len()).sum::<usize>() > MAX_TEXELS {
        return Err("Planar lightmap budget exceeded".into());
    }
    let mut data = vec![[0.; 4]; 1 + 3 * MAX_MAPS];
    data[0][0] = maps.len() as f32;
    for (i, m) in maps.iter().enumerate() {
        m.validate()?;
        let [x, y, z] = m.origin;
        let axis = match m.axis.as_str() {
            "" => 0.,
            "x" => 1.,
            "y" => 2.,
            "z" => 3.,
            "-x" => -1.,
            "-y" => -2.,
            _ => -3.,
        };
        data[1 + 3 * i] = [x, y, z, m.resolution as f32];
        data[2 + 3 * i] = [m.size[0], m.size[1], m.thickness, axis];
        data[3 + 3 * i][0] = (data.len() - 1 - 3 * MAX_MAPS) as f32;
        data.extend(m.pixels.iter().map(|&[r, g, b]| [r, g, b, 0.]));
    }
    Ok(data)
}
pub const SCENE_BYTES: u64 = 304 + 4 * engine_embedded::environment::UNIFORM_FLOATS as u64;
pub struct Shadow {
    pub cube: super::reflection::Pair,
    pub lightmaps: Buffer,
    pub layout: BindGroupLayout,
    pub view: TextureView,
    pub bind: BindGroup,
    pub globals: (Buffer, BindGroup),
    pub pipeline: RenderPipeline,
    pub enabled: bool,
    sampler: Sampler,
}
impl Shadow {
    pub fn new(
        device: &Device,
        camera: &BindGroupLayout,
        material: &BindGroupLayout,
        skin: &BindGroupLayout,
        shader: &ShaderModule,
    ) -> Self {
        let layout = device.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("Shadow sampling"),
            entries: &[
                BindGroupLayoutEntry {
                    binding: 0,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Depth,
                        view_dimension: TextureViewDimension::D2,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 1,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Sampler(SamplerBindingType::Comparison),
                    count: None,
                },
                super::block(2, ShaderStages::FRAGMENT),
                super::block(3, ShaderStages::FRAGMENT),
                super::block(6, ShaderStages::FRAGMENT),
                BindGroupLayoutEntry {
                    binding: 7,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Float { filterable: true },
                        view_dimension: TextureViewDimension::Cube,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 4,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Texture {
                        sample_type: TextureSampleType::Float { filterable: true },
                        view_dimension: TextureViewDimension::Cube,
                        multisampled: false,
                    },
                    count: None,
                },
                BindGroupLayoutEntry {
                    binding: 5,
                    visibility: ShaderStages::FRAGMENT,
                    ty: BindingType::Sampler(SamplerBindingType::Filtering),
                    count: None,
                },
            ],
        });
        let pl = device.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: None,
            bind_group_layouts: &[camera, material, skin],
            push_constant_ranges: &[],
        });
        let pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
            label: Some("Directional shadow"),
            layout: Some(&pl),
            vertex: VertexState {
                module: shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &vertex_layouts(),
            },
            fragment: Some(FragmentState {
                module: shader,
                entry_point: Some("fs_shadow"),
                compilation_options: Default::default(),
                targets: &[],
            }),
            primitive: PrimitiveState::default(),
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth24Plus,
                depth_write_enabled: true,
                depth_compare: CompareFunction::LessEqual,
                stencil: Default::default(),
                bias: DepthBiasState {
                    constant: 2,
                    slope_scale: 1.5,
                    clamp: 0.,
                },
            }),
            multisample: Default::default(),
            multiview: None,
            cache: None,
        });
        let ub = uniform(device, "Shadow scene", SCENE_BYTES);
        let group = bind_block(device, camera, &ub);
        let sampler = device.create_sampler(&SamplerDescriptor {
            compare: Some(CompareFunction::LessEqual),
            min_filter: FilterMode::Linear,
            mag_filter: FilterMode::Linear,
            ..Default::default()
        });
        let lightmaps = uniform(device, "Planar lightmaps", LIGHTMAP_BYTES);
        let cube = super::reflection::Pair::empty(device);
        let (view, bind) = Self::target(device, &layout, &sampler, &lightmaps, &cube, 1);
        Self {
            layout,
            view,
            bind,
            lightmaps,
            cube,
            globals: (ub, group),
            pipeline,
            enabled: false,
            sampler,
        }
    }
    fn target(
        device: &Device,
        layout: &BindGroupLayout,
        sampler: &Sampler,
        lightmaps: &Buffer,
        cube: &super::reflection::Pair,
        side: u32,
    ) -> (TextureView, BindGroup) {
        let view = device
            .create_texture(&TextureDescriptor {
                label: Some("Directional depth map"),
                size: Extent3d {
                    width: side,
                    height: side,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: TextureDimension::D2,
                format: TextureFormat::Depth24Plus,
                usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING,
                view_formats: &[],
            })
            .create_view(&Default::default());
        let bind = Self::bindings(device, layout, sampler, lightmaps, cube, &view);
        (view, bind)
    }
    fn bindings(
        device: &Device,
        layout: &BindGroupLayout,
        sampler: &Sampler,
        lightmaps: &Buffer,
        cube: &super::reflection::Pair,
        view: &TextureView,
    ) -> BindGroup {
        device.create_bind_group(&BindGroupDescriptor {
            label: None,
            layout,
            entries: &[
                BindGroupEntry {
                    binding: 0,
                    resource: BindingResource::TextureView(view),
                },
                BindGroupEntry {
                    binding: 1,
                    resource: BindingResource::Sampler(sampler),
                },
                BindGroupEntry {
                    binding: 2,
                    resource: lightmaps.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 3,
                    resource: cube.first.params.as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 4,
                    resource: BindingResource::TextureView(&cube.first.view),
                },
                BindGroupEntry {
                    binding: 6,
                    resource: cube.second.as_ref().map_or(&cube.disabled, |c| &c.params).as_entire_binding(),
                },
                BindGroupEntry {
                    binding: 7,
                    resource: BindingResource::TextureView(cube.second.as_ref().map_or(&cube.first.view, |c| &c.view)),
                },
                BindGroupEntry {
                    binding: 5,
                    resource: BindingResource::Sampler(&cube.first.sampler),
                },
            ],
        })
    }
    pub fn reflection(
        &mut self,
        device: &Device,
        queue: &Queue,
        source: &[engine_embedded::environment::ReflectionProbe],
    ) -> Result<(), String> {
        if self.cube.update(device, queue, source)? {
            self.bind = Self::bindings(
                device,
                &self.layout,
                &self.sampler,
                &self.lightmaps,
                &self.cube,
                &self.view,
            );
        }
        Ok(())
    }
    pub fn set_enabled(&mut self, device: &Device, enabled: bool) {
        if enabled != self.enabled {
            (self.view, self.bind) = Self::target(
                device,
                &self.layout,
                &self.sampler,
                &self.lightmaps,
                &self.cube,
                if enabled { 1024 } else { 1 },
            );
            self.enabled = enabled;
        }
    }
}

#[cfg(test)]
mod environment_tests {
    use super::*;

    #[test]
    fn uniform_layout_matches_shader_and_legacy_exposure_is_neutral() {
        let light = Lighting::default();
        let data = light.globals(Mat4::IDENTITY, Vec3::ZERO, false, Mat4::IDENTITY);
        assert_eq!(data.len() * 4, SCENE_BYTES as usize);
        assert_eq!(data[76 + 3], 1.);
        assert_eq!(data[76 + 7], -1.);
    }

    #[test]
    fn hidden_contact_sources_are_skipped() {
        let light: Lighting = serde_json::from_str(
            r#"{"environment":{
          "outside":{"sky":[1,1,1],"ground":[0,0,0]},
          "contacts":[
            {"entity":"gone","radius":1,"height":1,"strength":1},
            {"entity":"actor","offset":[0,-1,0],"radius":0.4,"height":0.1,"strength":0.5}
          ]
        }}"#,
        )
        .unwrap();
        let env = light.environment.unwrap();
        let mut data = engine_embedded::environment::Environment::uniforms(Some(&env), [0.; 3]);
        env.write_contacts(&mut data, |id| (id == "actor").then_some([2., 1., 3.]));
        assert_eq!(data[9], 1.);
        let i = engine_embedded::environment::CONTACT_OFFSET;
        assert_eq!(data[i..i + 6], [2., 0., 3., 0.4, 0.1, 0.5]);
    }
}

#[test]
fn projections_pack_mixed_sizes_without_crossing_the_webgl_uniform_limit() {
    let map = |resolution: u32, axis: &str, value: f32| PlanarLightmap {
        receiver:None,
        origin: [0.; 3],
        axis: axis.into(),
        size: [2., 3.],
        thickness: 0.1,
        resolution,
        pixels: vec![[value; 3]; (resolution * resolution) as usize],
    };
    let data = lightmap_data(&[map(2, "y", 1.), map(3, "-z", 2.)]).unwrap();
    assert_eq!(data[0][0], 2.);
    assert_eq!(data[5][3], -3.);
    assert_eq!(data[6][0], 4.);
    let start = 1 + 3 * MAX_MAPS;
    assert_eq!(data[start + 3][0], 1.);
    assert_eq!(data[start + 4][0], 2.);
    assert_eq!(data.len(), start + 13);
    assert!(LIGHTMAP_BYTES <= 16384);
    assert!(lightmap_data(&vec![map(16, "x", 0.); 4]).is_err());
    assert!(lightmap_data(&vec![map(2, "x", 0.); 9]).is_err());
}

#[cfg(test)]
mod shadow_bounds_tests {
    use super::*;

    #[test]
    fn stable_inside_and_expands_for_outside_casters() {
        let mut light = Lighting::default();
        let auto = light.matrix(-Vec3::ONE, Vec3::ONE);
        light.shadow_bounds = Some([[-3.; 3], [3.; 3]]);
        let fixed = light.matrix(-Vec3::ONE, Vec3::ONE);
        assert_ne!(fixed, auto);
        assert_eq!(fixed, light.matrix(Vec3::ZERO, Vec3::splat(2.)));
        assert_eq!(
            light.matrix(Vec3::ZERO, Vec3::splat(5.)),
            Lighting::default().matrix(Vec3::splat(-3.), Vec3::splat(5.))
        );
        light.shadow_bounds = Some([[1.; 3], [-1.; 3]]);
        assert_eq!(auto, light.matrix(-Vec3::ONE, Vec3::ONE));
    }
}
