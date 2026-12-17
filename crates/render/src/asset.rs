//! glTF source meshes stay in node-local coordinates so repeated nodes share GPU buffers.
#[path = "pose_graph.rs"]
pub mod pose_graph;
#[path = "retarget.rs"]
pub mod retarget;
use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Quat, Vec3, Vec4};
use gltf::{
    animation::{util::ReadOutputs, Interpolation},
    image::Format,
    mesh::Mode,
};

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq, Pod, Zeroable)]
pub struct Vertex {
    pub position: [f32; 3],
    pub normal: [f32; 3],
    pub uv: [f32; 2],
    pub color: [f32; 4],
    pub joints: [u16; 4],
    pub weights: [f32; 4],
    pub atlas_uv: [f32;2],
}
#[derive(Clone, Debug, PartialEq)]
pub struct Primitive {
    pub vertices: Vec<Vertex>,
    pub indices: Vec<u32>,
    pub material: usize,
}
#[derive(Clone, Copy)]
pub struct Material {
    pub color: [f32; 4],
    pub emissive: [f32; 3],
    pub base: Option<crate::texture::Map>,
    pub mr: Option<crate::texture::Map>,
    pub normal: Option<crate::texture::Map>,
    pub base_uv: u8,
    pub mr_uv: u8,
    pub normal_uv: u8,
    pub normal_scale: f32,
    pub roughness: f32,
    pub metallic: f32,
    pub unlit: bool,
    pub cutoff: f32,
    pub blend: bool,
    pub double_sided: bool,
}
impl Default for Material {
    fn default() -> Self {
        Self {
            color: [1.; 4],
            emissive: [0.; 3],
            base: None,
            mr: None,
            normal: None,
            base_uv: 0,
            mr_uv: 0,
            normal_uv: 0,
            normal_scale: 1.,
            roughness: 1.,
            metallic: 0.,
            unlit: false,
            cutoff: -1.,
            blend: false,
            double_sided: false,
        }
    }
}
impl Material {
    /// Validate that all scalar parameters are finite and UV sets are within 0..=1.
    pub fn validate(&self) -> Result<(), String> {
        if self.base_uv > 1 || self.mr_uv > 1 || self.normal_uv > 1 {
            return Err("Material UV set must be 0 or 1".into());
        }
        if !self.color.iter().all(|v| v.is_finite())
            || !self.emissive.iter().all(|v| v.is_finite() && *v >= 0.)
            || !self.roughness.is_finite()
            || !self.metallic.is_finite()
            || !self.normal_scale.is_finite()
            || !self.cutoff.is_finite()
        {
            return Err("Material contains non-finite or invalid scalar values".into());
        }
        Ok(())
    }

    /// Pack shader uniform rows matching `struct Mat` in `shader.wgsl`.
    pub fn uniform_data(&self) -> [[f32; 4]; 4] {
        [
            self.color,
            [
                self.roughness,
                self.metallic,
                self.unlit as u8 as f32,
                self.cutoff,
            ],
            [
                self.normal.is_some() as u8 as f32,
                self.base_uv as f32,
                self.mr_uv as f32,
                self.normal_uv as f32,
            ],
            [
                self.emissive[0],
                self.emissive[1],
                self.emissive[2],
                self.normal_scale,
            ],
        ]
    }
}
pub struct Image {
    pub rgba: Vec<u8>,
    pub width: u32,
    pub height: u32,
}
#[derive(Clone, Copy)]
pub struct Node {
    pub transform: Mat4,
    pub trs: (Vec3, Quat, Vec3),
    pub parent: Option<usize>,
    pub mesh: Option<usize>,
    pub skin: Option<usize>,
}
pub struct Skin {
    pub joints: Vec<usize>,
    pub inverse: Vec<Mat4>,
}
pub enum Property {
    Translation,
    Rotation,
    Scale,
}
pub struct Channel {
    node: usize,
    property: Property,
    times: Vec<f32>,
    values: Vec<Vec4>,
    interpolation: Interpolation,
}
#[derive(Default)]
pub struct Clip {
    pub name: String,
    duration: f32,
    channels: Vec<Channel>,
}
pub struct Skeleton {
    pub nodes: Vec<Node>,
    pub order: Vec<usize>,
    pub roots_meshes: Vec<Vec<usize>>,
    pub skins: Vec<Skin>,
    pub clips: Vec<Clip>,
}
pub struct Asset {
    pub primitives: Vec<Primitive>,
    pub materials: Vec<Material>,
    pub images: Vec<Image>,
    pub skeleton: Skeleton,
}

#[derive(serde::Deserialize)]
pub struct AnimationLayer {
    pub clip: String,
    pub time: f32,
    pub weight: f32,
    #[serde(default = "crate::yes")]
    pub looping: bool,
}

#[path="asset_tween.rs"]
pub(crate) mod tween;
type Trs = (Vec3, Quat, Vec3);
impl Clip {
    fn sample(&self, time: f32, looping: bool, local: &mut [Trs], touched: &mut [bool]) {
        let time = if looping && self.duration > 0. {
            time.rem_euclid(self.duration)
        } else {
            time.clamp(0., self.duration)
        };
        for c in &self.channels {
            let v = c.sample(time);
            let item = &mut local[c.node];
            touched[c.node] = true;
            match c.property {
                Property::Translation => item.0 = v.truncate(),
                Property::Scale => item.2 = v.truncate(),
                Property::Rotation => item.1 = Quat::from_array(v.to_array()).normalize(),
            }
        }
    }
}

impl Skeleton {
    fn selected(&self, name: Option<&str>) -> Option<&Clip> {
        match name {
            Some(name) => self.clips.iter().find(|clip| clip.name == name),
            None => self.clips.first(),
        }
    }
    pub fn pose(&self, selected: Option<&str>, time: f32) -> Vec<Mat4> {
        let mut scratch = PoseScratch::default();
        scratch.single_pose(self, self.selected(selected), time, true);
        scratch.finish(self);
        scratch.matrices
    }

    pub fn blend_pose(&self, layers: &[AnimationLayer]) -> Result<Vec<Mat4>, String> {
        let mut scratch = PoseScratch::default();
        scratch.blend(self, layers)?;
        scratch.finish(self);
        Ok(scratch.matrices)
    }
}

/// One transient pose workspace per renderer, reused across characters and frames.
#[derive(Default)]
pub struct PoseScratch {
    matrices: Vec<Mat4>,
    local: Vec<Trs>,
    sample: Vec<Trs>,
    touched: Vec<bool>,
}

impl PoseScratch {
    pub(crate) fn evaluate(
        &mut self,
        sk: &Skeleton,
        selected: Option<&str>,
        time: f32,
        layers: &[AnimationLayer],
    ) -> Result<&[Mat4], String> {
        self.sample_local(sk, selected, time, layers)?;
        self.finish(sk);
        Ok(&self.matrices)
    }

    pub(crate) fn sample_local(
        &mut self,
        sk: &Skeleton,
        selected: Option<&str>,
        time: f32,
        layers: &[AnimationLayer],
    ) -> Result<(), String> {
        if layers.is_empty() {
            self.single_pose(sk, sk.selected(selected), time, true);
        } else {
            self.blend(sk, layers)?;
        }
        Ok(())
    }

    fn reset(&mut self, sk: &Skeleton) {
        self.local.clear();
        self.local.extend(sk.nodes.iter().map(|n| n.trs));
        self.touched.clear();
        self.touched.resize(sk.nodes.len(), false);
    }

    fn single_pose(&mut self, sk: &Skeleton, clip: Option<&Clip>, time: f32, looping: bool) {
        self.reset(sk);
        if let Some(clip) = clip {
            clip.sample(time, looping, &mut self.local, &mut self.touched);
        }
    }

    fn blend(&mut self, sk: &Skeleton, layers: &[AnimationLayer]) -> Result<(), String> {
        self.reset(sk);
        let mut total = 0f64;
        for layer in layers {
            if !layer.time.is_finite() || !layer.weight.is_finite() || layer.weight < 0. {
                return Err("Invalid animation layer time or weight".into());
            }
            let mut matches = sk.clips.iter().filter(|clip| clip.name == layer.clip);
            let clip = matches
                .next()
                .ok_or_else(|| format!("Missing animation clip {}", layer.clip))?;
            if matches.next().is_some() {
                return Err(format!("Ambiguous animation clip {}", layer.clip));
            }
            if layer.weight == 0. {
                continue;
            }
            if total == 0. {
                clip.sample(
                    layer.time,
                    layer.looping,
                    &mut self.local,
                    &mut self.touched,
                );
            } else {
                self.sample.clear();
                self.sample.extend(sk.nodes.iter().map(|n| n.trs));
                clip.sample(
                    layer.time,
                    layer.looping,
                    &mut self.sample,
                    &mut self.touched,
                );
                let factor = (f64::from(layer.weight) / (total + f64::from(layer.weight))) as f32;
                for (joint, other) in self.local.iter_mut().zip(&self.sample) {
                    joint.0 = joint.0.lerp(other.0, factor);
                    joint.1 = joint.1.slerp(other.1, factor).normalize();
                    joint.2 = joint.2.lerp(other.2, factor);
                }
            }
            total += f64::from(layer.weight);
        }
        if total == 0. {
            return Err("Animation blend has no contributing clips".into());
        }
        Ok(())
    }

    fn finish(&mut self, sk: &Skeleton) {
        self.matrices.clear();
        self.matrices
            .extend(self.local.iter().enumerate().map(|(i, &(t, r, s))| {
                if self.touched[i] {
                    Mat4::from_scale_rotation_translation(s, r, t)
                } else {
                    sk.nodes[i].transform
                }
            }));
        for &i in &sk.order {
            if let Some(parent) = sk.nodes[i].parent {
                self.matrices[i] = self.matrices[parent] * self.matrices[i];
            }
        }
    }
}
impl Channel {
    fn sample(&self, t: f32) -> Vec4 {
        let a = self.times.partition_point(|v| *v <= t).saturating_sub(1);
        let b = (a + 1).min(self.times.len() - 1);
        let dt = self.times[b] - self.times[a];
        let f = if dt > 0. {
            ((t - self.times[a]) / dt).clamp(0., 1.)
        } else {
            0.
        };
        match self.interpolation {
            Interpolation::Step => self.values[a],
            Interpolation::CubicSpline => {
                let f2 = f * f;
                let f3 = f2 * f;
                self.values[a * 3 + 1] * (2. * f3 - 3. * f2 + 1.)
                    + self.values[a * 3 + 2] * (dt * (f3 - 2. * f2 + f))
                    + self.values[b * 3 + 1] * (-2. * f3 + 3. * f2)
                    + self.values[b * 3] * (dt * (f3 - f2))
            }
            Interpolation::Linear if matches!(self.property, Property::Rotation) => {
                let q = Quat::from_array(self.values[a].to_array())
                    .slerp(Quat::from_array(self.values[b].to_array()), f);
                Vec4::from_array(q.to_array())
            }
            Interpolation::Linear => self.values[a].lerp(self.values[b], f),
        }
    }
}
impl Asset {
    pub fn load(bytes: &[u8]) -> Result<Self, String> {
        Self::load_marked(bytes,&mut Vec::new())
    }
    pub(crate) fn load_marked(bytes: &[u8],marked:&mut Vec<usize>) -> Result<Self, String> {
        let (doc, buffers, images) = gltf::import_slice(bytes).map_err(|e| e.to_string())?;
        if let Some(ext) = doc
            .extensions_required()
            .find(|e| *e != "KHR_materials_unlit")
        {
            return Err(format!("Unsupported required glTF extension: {ext}"));
        }
        let images = images
            .into_iter()
            .map(|img| {
                let count = img.width as usize * img.height as usize;
                let mut out = Vec::with_capacity(count * 4);
                match img.format {
                    Format::R8G8B8A8 => out = img.pixels,
                    Format::R8G8B8 => {
                        for p in img.pixels.chunks_exact(3) {
                            out.extend_from_slice(p);
                            out.push(255);
                        }
                    }
                    Format::R8 => {
                        for x in img.pixels {
                            out.extend_from_slice(&[x, x, x, 255]);
                        }
                    }
                    Format::R8G8 => {
                        for p in img.pixels.chunks_exact(2) {
                            out.extend_from_slice(&[p[0], p[0], p[0], p[1]]);
                        }
                    }
                    _ => return Err("Textures must use 8-bit channels".into()),
                }
                Ok(Image {
                    rgba: out,
                    width: img.width,
                    height: img.height,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let uv_set = |coord: u32| -> Result<u8, String> {
            match coord {
                0 | 1 => Ok(coord as u8),
                _ => Err(format!(
                    "Unsupported TEXCOORD_{coord}; only TEXCOORD_0 and TEXCOORD_1 are supported"
                )),
            }
        };
        let mut materials = Vec::new();
        for mat in doc.materials() {
            let p = mat.pbr_metallic_roughness();
            let base = p.base_color_texture();
            let mr = p.metallic_roughness_texture();
            let normal = mat.normal_texture();
            let base_uv = base
                .as_ref()
                .map(|t| uv_set(t.tex_coord()))
                .transpose()?
                .unwrap_or(0);
            let mr_uv = mr
                .as_ref()
                .map(|t| uv_set(t.tex_coord()))
                .transpose()?
                .unwrap_or(0);
            let normal_uv = normal
                .as_ref()
                .map(|t| uv_set(t.tex_coord()))
                .transpose()?
                .unwrap_or(0);
            let normal_scale = normal.as_ref().map_or(1., |t| t.scale());
            let material = Material {
                color: p.base_color_factor(),
                emissive: mat.emissive_factor(),
                base: base.map(|t| crate::texture::Map::from_gltf(t.texture())),
                mr: mr.map(|t| crate::texture::Map::from_gltf(t.texture())),
                normal: normal.map(|t| crate::texture::Map::from_gltf(t.texture())),
                base_uv,
                mr_uv,
                normal_uv,
                normal_scale,
                roughness: p.roughness_factor(),
                metallic: p.metallic_factor(),
                unlit: mat.unlit(),
                cutoff: if mat.alpha_mode() == gltf::material::AlphaMode::Mask {
                    mat.alpha_cutoff().unwrap_or(0.5)
                } else {
                    -1.
                },
                blend: mat.alpha_mode() == gltf::material::AlphaMode::Blend,
                double_sided: mat.double_sided(),
            };
            material.validate()?;
            materials.push(material);
        }
        let default = materials.len();
        materials.push(Material::default());
        let mut primitives = Vec::new();
        let mut meshes = Vec::new();
        for m in doc.meshes() {
            if m.extras().as_ref().and_then(|raw|serde_json::from_str::<serde_json::Value>(raw.get()).ok())
                .is_some_and(|v|v["rigidJointBounds"]==true) { marked.push(m.index()); }
            let mut ids = Vec::new();
            for p in m.primitives() {
                if p.mode() != Mode::Triangles {
                    return Err(format!("Mesh {} requires triangle primitives", m.index()));
                }
                let r = p.reader(|b| Some(&buffers[b.index()]));
                let mut vertices: Vec<_> = r
                    .read_positions()
                    .ok_or("Missing POSITION")?
                    .map(|position| Vertex {
                        position,
                        normal: [0.; 3],
                        uv: [0.; 2],
                        color: [1.; 4],
                        joints: [0; 4],
                        weights: [0.; 4],
                        atlas_uv: [-1.;2],
                    })
                    .collect();
                let mut indices: Vec<u32> = r
                    .read_indices()
                    .map(|i| i.into_u32().collect())
                    .unwrap_or_else(|| (0..vertices.len() as u32).collect());
                if indices.is_empty()
                    || indices.len() % 3 != 0
                    || indices.iter().any(|&i| i as usize >= vertices.len())
                {
                    return Err("Invalid triangle indices".into());
                }
                let mut has_uv0 = false;
                if let Some(coords) = r.read_tex_coords(0) {
                    has_uv0 = true;
                    let mut count = 0;
                    for (v, x) in vertices.iter_mut().zip(coords.into_f32()) {
                        if !x[0].is_finite() || !x[1].is_finite() {
                            return Err("Non-finite TEXCOORD_0".into());
                        }
                        v.uv = x;
                        count += 1;
                    }
                    if count != vertices.len() {
                        return Err("Invalid TEXCOORD_0 count".into());
                    }
                }
                let mut has_uv1 = false;
                if let Some(coords) = r.read_tex_coords(1) {
                    has_uv1 = true;
                    let mut count = 0;
                    for (v, x) in vertices.iter_mut().zip(coords.into_f32()) {
                        if !x[0].is_finite() || !x[1].is_finite() {
                            return Err("Non-finite TEXCOORD_1".into());
                        }
                        v.atlas_uv = x;
                        count += 1;
                    }
                    if count != vertices.len() {
                        return Err("Invalid TEXCOORD_1 count".into());
                    }
                }
                let material = p.material().index().unwrap_or(default);
                let mat = &materials[material];
                let needs_uv = |set: u8| {
                    (mat.base.is_some() && mat.base_uv == set)
                        || (mat.mr.is_some() && mat.mr_uv == set)
                        || (mat.normal.is_some() && mat.normal_uv == set)
                };
                if needs_uv(0) && !has_uv0 {
                    return Err(format!("Mesh {} primitive missing TEXCOORD_0", m.index()));
                }
                if needs_uv(1) && !has_uv1 {
                    return Err(format!("Mesh {} primitive missing TEXCOORD_1", m.index()));
                }
                for (v, x) in vertices.iter_mut().zip(
                    r.read_colors(0)
                        .into_iter()
                        .flat_map(|it| it.into_rgba_f32()),
                ) {
                    v.color = x;
                }
                for (v, x) in vertices
                    .iter_mut()
                    .zip(r.read_joints(0).into_iter().flat_map(|it| it.into_u16()))
                {
                    v.joints = x;
                }
                for (v, x) in vertices
                    .iter_mut()
                    .zip(r.read_weights(0).into_iter().flat_map(|it| it.into_f32()))
                {
                    v.weights = x;
                }
                if let Some(normals) = r.read_normals() {
                    for (v, n) in vertices.iter_mut().zip(normals) {
                        v.normal = n;
                    }
                } else {
                    // The glTF default is a face normal. Adjacent noncoplanar faces need distinct vertices.
                    let mut flat = Vec::with_capacity(indices.len());
                    for ix in indices.chunks_exact(3) {
                        let mut tri = [
                            vertices[ix[0] as usize],
                            vertices[ix[1] as usize],
                            vertices[ix[2] as usize],
                        ];
                        let [a, b, c] = tri.map(|v| Vec3::from(v.position));
                        let n = (b - a).cross(c - a).normalize_or_zero().to_array();
                        for v in &mut tri {
                            v.normal = n;
                        }
                        flat.extend(tri);
                    }
                    vertices = flat;
                    indices = (0..vertices.len() as u32).collect();
                }
                ids.push(primitives.len());
                primitives.push(Primitive {
                    vertices,
                    indices,
                    material,
                });
            }
            meshes.push(ids);
        }
        let mut nodes: Vec<_> = doc
            .nodes()
            .map(|n| {
                let t = n.transform();
                let matrix = Mat4::from_cols_array_2d(&t.clone().matrix());
                let (p, q, s) = t.decomposed();
                Node {
                    transform: matrix,
                    trs: (p.into(), Quat::from_array(q), s.into()),
                    parent: None,
                    mesh: n.mesh().map(|m| m.index()),
                    skin: n.skin().map(|s| s.index()),
                }
            })
            .collect();
        let mut order = Vec::new();
        let scene = doc
            .default_scene()
            .or_else(|| doc.scenes().next())
            .ok_or("No glTF scene")?;
        let mut stack: Vec<_> = scene.nodes().map(|n| (n, None)).collect();
        let mut visited = vec![false; nodes.len()];
        while let Some((n, parent)) = stack.pop() {
            let i = n.index();
            if visited[i] {
                return Err("Repeated node in scene hierarchy".into());
            }
            visited[i] = true;
            nodes[i].parent = parent;
            order.push(i);
            stack.extend(n.children().map(|c| (c, Some(i))));
        }
        let mut skins = Vec::new();
        for s in doc.skins() {
            let joints = s.joints().map(|n| n.index()).collect::<Vec<_>>();
            if joints.len() > 64 {
                return Err("Skin exceeds 64 joints per mesh".into());
            }
            let inverse = s
                .reader(|b| Some(&buffers[b.index()]))
                .read_inverse_bind_matrices()
                .map(|v| v.map(|m| Mat4::from_cols_array_2d(&m)).collect())
                .unwrap_or_else(|| vec![Mat4::IDENTITY; joints.len()]);
            if inverse.len() != joints.len() {
                return Err("Invalid inverse bind count".into());
            }
            skins.push(Skin { joints, inverse });
        }
        let mut clips = Vec::new();
        for a in doc.animations() {
            let mut clip = Clip {
                name: a.name().unwrap_or("").into(),
                ..Default::default()
            };
            for c in a.channels() {
                let reader = c.reader(|b| Some(&buffers[b.index()]));
                let times: Vec<_> = reader
                    .read_inputs()
                    .ok_or("Missing animation times")?
                    .collect();
                if times.is_empty() || times.windows(2).any(|w| w[1] <= w[0]) {
                    return Err("Invalid animation times".into());
                }
                let (property, values): (Property, Vec<Vec4>) =
                    match reader.read_outputs().ok_or("Missing animation outputs")? {
                        ReadOutputs::Translations(v) => (
                            Property::Translation,
                            v.map(|s| Vec3::from(s).extend(0.)).collect(),
                        ),
                        ReadOutputs::Rotations(v) => (
                            Property::Rotation,
                            v.into_f32().map(Vec4::from_array).collect(),
                        ),
                        ReadOutputs::Scales(v) => (
                            Property::Scale,
                            v.map(|s| Vec3::from(s).extend(0.)).collect(),
                        ),
                        ReadOutputs::MorphTargetWeights(_) => {
                            return Err("Morph target animation is unsupported".into())
                        }
                    };
                let interpolation = c.sampler().interpolation();
                if values.len()
                    != times.len()
                        * if interpolation == Interpolation::CubicSpline {
                            3
                        } else {
                            1
                        }
                {
                    return Err("Invalid animation sample count".into());
                }
                clip.duration = clip.duration.max(*times.last().unwrap());
                clip.channels.push(Channel {
                    node: c.target().node().index(),
                    property,
                    times,
                    values,
                    interpolation,
                });
            }
            clips.push(clip);
        }
        Ok(Self {
            primitives,
            materials,
            images,
            skeleton: Skeleton {
                nodes,
                order,
                skins,
                clips,
                roots_meshes: meshes,
            },
        })
    }
}

#[cfg(test)]
mod animation_tests {
    use super::*;

    fn actor() -> Asset {
        Asset::load(include_bytes!(
            "../../../examples/switchpost/assets/surveyor.glb"
        ))
        .unwrap()
    }
    fn layer(name: &str, time: f32, weight: f32, looping: bool) -> AnimationLayer {
        AnimationLayer {
            clip: name.into(),
            time,
            weight,
            looping,
        }
    }
    fn close(a: Mat4, b: Mat4) -> bool {
        a.abs_diff_eq(b, 1e-5)
    }

    #[test]
    fn full_weight_matches_the_clip_and_non_looping_holds_the_final_key() {
        let skeleton = actor().skeleton;
        let wave = |time, looping| {
            skeleton
                .blend_pose(&[layer("Wave", time, 1., looping)])
                .unwrap()
        };
        let a = wave(0.25, true);
        assert!(a
            .iter()
            .zip(skeleton.pose(Some("Wave"), 0.25))
            .all(|(a, b)| close(*a, b)));
        let last = wave(1.1, false);
        assert!(last.iter().zip(wave(99., false)).all(|(a, b)| close(*a, b)));
        let t = 0.275;
        assert!(wave(t, true)
            .iter()
            .zip(wave(t + 1.1, true))
            .all(|(a, b)| close(*a, b)));
        assert!(last.iter().zip(wave(t, true)).any(|(a, b)| !close(*a, b)));
        assert!(skeleton
            .blend_pose(&[layer("unknown", 0., 1., true)])
            .is_err());
        assert!(skeleton.blend_pose(&[layer("Wave", 0., 0., true)]).is_err());
    }

    #[test]
    fn blends_local_rotation_translation_and_scale_before_composing_parent_transform() {
        let root = Node {
            parent: None,
            transform: Mat4::from_translation(Vec3::X),
            trs: (Vec3::X, Quat::IDENTITY, Vec3::ONE),
            mesh: None,
            skin: None,
        };
        let child = Node {
            parent: Some(0),
            ..root
        };
        let quarter = Quat::from_rotation_z(std::f32::consts::FRAC_PI_2);
        let channel = |node, property, value| Channel {
            node,
            property,
            times: vec![0.],
            values: vec![value],
            interpolation: Interpolation::Step,
        };
        let skeleton = Skeleton {
            nodes: vec![root, child],
            order: vec![0, 1],
            skins: vec![],
            roots_meshes: vec![],
            clips: vec![
                Clip {
                    name: "a".into(),
                    ..Default::default()
                },
                Clip {
                    name: "b".into(),
                    duration: 1.,
                    channels: vec![
                        channel(
                            0,
                            Property::Rotation,
                            Vec4::from_array((-quarter).to_array()),
                        ),
                        channel(0, Property::Scale, Vec4::new(3., 1., 1., 0.)),
                        channel(1, Property::Translation, Vec4::new(3., 0., 0., 0.)),
                    ],
                },
            ],
        };
        let pose = skeleton
            .blend_pose(&[layer("a", 0., 0.5, true), layer("b", 0., 0.5, true)])
            .unwrap();
        let halfway = Mat4::from_scale_rotation_translation(
            Vec3::new(2., 1., 1.),
            Quat::from_rotation_z(std::f32::consts::FRAC_PI_4),
            Vec3::X,
        );
        assert!(close(pose[0], halfway));
        assert!(close(
            pose[1],
            halfway * Mat4::from_translation(Vec3::new(2., 0., 0.))
        ));
    }
}
