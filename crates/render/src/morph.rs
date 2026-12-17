//! Optional CPU morph-target deformation on top of [`crate::asset::Primitive`].
//!
//! Import position and normal deltas once from a GLB, then evaluate weights
//! without rereading the file.
use crate::asset::{Primitive, Vertex};
use glam::Vec3;
use std::fmt;

/// Failures while importing or evaluating morph targets.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    Gltf(String),
    MissingMesh(usize),
    MissingPrimitive { mesh: usize, primitive: usize },
    MissingPositions,
    InvalidIndices,
    InvalidRestNormals,
    NonFiniteRest,
    InvalidDeltaLength { target: usize },
    NonFiniteDelta { target: usize },
    WeightCount { expected: usize, got: usize },
    NonFiniteWeight,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Gltf(e) => write!(f, "{e}"),
            Self::MissingMesh(i) => write!(f, "mesh {i} out of range"),
            Self::MissingPrimitive { mesh, primitive } => {
                write!(f, "mesh {mesh} primitive {primitive} out of range")
            }
            Self::MissingPositions => f.write_str("missing POSITION"),
            Self::InvalidIndices => f.write_str("invalid triangle indices"),
            Self::InvalidRestNormals => f.write_str("NORMAL length mismatch"),
            Self::NonFiniteRest => f.write_str("non-finite rest positions or normals"),
            Self::InvalidDeltaLength { target } => {
                write!(f, "morph target {target} delta length mismatch")
            }
            Self::NonFiniteDelta { target } => {
                write!(f, "morph target {target} has non-finite deltas")
            }
            Self::WeightCount { expected, got } => {
                write!(f, "expected {expected} morph weights, got {got}")
            }
            Self::NonFiniteWeight => f.write_str("non-finite morph weight"),
        }
    }
}

/// One morph target: per-vertex position and normal displacements.
#[derive(Clone, Debug, PartialEq)]
pub struct MorphTarget {
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
}

/// Rest primitive plus imported morph deltas and mesh default weights.
#[derive(Clone, Debug, PartialEq)]
pub struct MorphTargets {
    rest: Primitive,
    targets: Vec<MorphTarget>,
    default_weights: Vec<f32>,
}

impl MorphTargets {
    pub fn rest(&self) -> &Primitive {
        &self.rest
    }

    pub fn targets(&self) -> &[MorphTarget] {
        &self.targets
    }

    pub fn default_weights(&self) -> &[f32] {
        &self.default_weights
    }

    /// Apply `weights` to the stored rest primitive. Does not reread glTF data.
    pub fn evaluate(&self, weights: &[f32]) -> Result<Primitive, Error> {
        validate_weights(weights, self.targets.len())?;
        let mut out = Primitive {
            vertices: self.rest.vertices.clone(),
            indices: self.rest.indices.clone(),
            material: self.rest.material,
        };
        apply_morph(&mut out.vertices, &self.targets, weights)?;
        Ok(out)
    }

    /// Evaluate using the mesh default weights from the source glTF.
    pub fn evaluate_default(&self) -> Result<Primitive, Error> {
        self.evaluate(&self.default_weights)
    }
}

/// Read position and normal morph deltas for `mesh` / `primitive` in a GLB/glTF byte slice.
pub fn read_morph_targets(
    bytes: &[u8],
    mesh: usize,
    primitive: usize,
) -> Result<MorphTargets, Error> {
    let (doc, buffers, _) = gltf::import_slice(bytes).map_err(|e| Error::Gltf(e.to_string()))?;
    let m = doc
        .meshes()
        .nth(mesh)
        .ok_or(Error::MissingMesh(mesh))?;
    let p = m
        .primitives()
        .nth(primitive)
        .ok_or(Error::MissingPrimitive { mesh, primitive })?;
    let reader = p.reader(|b| Some(&buffers[b.index()]));
    let positions: Vec<[f32; 3]> = reader
        .read_positions()
        .ok_or(Error::MissingPositions)?
        .collect();
    if positions.is_empty() {
        return Err(Error::MissingPositions);
    }
    let n = positions.len();
    let normals: Vec<[f32; 3]> = reader
        .read_normals()
        .map(|it| it.collect())
        .unwrap_or_else(|| vec![[0.; 3]; n]);
    if normals.len() != n {
        return Err(Error::InvalidRestNormals);
    }
    let indices: Vec<u32> = reader
        .read_indices()
        .map(|i| i.into_u32().collect())
        .unwrap_or_else(|| (0..n as u32).collect());
    if indices.is_empty()
        || indices.len() % 3 != 0
        || indices.iter().any(|&i| i as usize >= n)
    {
        return Err(Error::InvalidIndices);
    }
    let mut vertices: Vec<Vertex> = positions
        .into_iter()
        .zip(normals)
        .map(|(position, normal)| Vertex {
            position,
            normal,
            uv: [0.; 2],
            color: [1.; 4],
            joints: [0; 4],
            weights: [0.; 4],
            atlas_uv: [-1.; 2],
        })
        .collect();
    for (v, x) in vertices.iter_mut().zip(
        reader
            .read_tex_coords(0)
            .into_iter()
            .flat_map(|it| it.into_f32()),
    ) {
        v.uv = x;
    }
    for (v, x) in vertices.iter_mut().zip(
        reader
            .read_colors(0)
            .into_iter()
            .flat_map(|it| it.into_rgba_f32()),
    ) {
        v.color = x;
    }
    for (v, x) in vertices.iter_mut().zip(
        reader
            .read_joints(0)
            .into_iter()
            .flat_map(|it| it.into_u16()),
    ) {
        v.joints = x;
    }
    for (v, x) in vertices.iter_mut().zip(
        reader
            .read_weights(0)
            .into_iter()
            .flat_map(|it| it.into_f32()),
    ) {
        v.weights = x;
    }
    for v in &vertices {
        if !Vec3::from_array(v.position).is_finite() || !Vec3::from_array(v.normal).is_finite() {
            return Err(Error::NonFiniteRest);
        }
    }
    let material = p.material().index().unwrap_or(0);
    let mut targets = Vec::new();
    for (ti, (pos, nrm, _)) in reader.read_morph_targets().enumerate() {
        let positions: Vec<[f32; 3]> = match pos {
            Some(it) => it.collect(),
            None => vec![[0.; 3]; n],
        };
        let normals: Vec<[f32; 3]> = match nrm {
            Some(it) => it.collect(),
            None => vec![[0.; 3]; n],
        };
        if positions.len() != n || normals.len() != n {
            return Err(Error::InvalidDeltaLength { target: ti });
        }
        for d in positions.iter().chain(normals.iter()) {
            if !Vec3::from_array(*d).is_finite() {
                return Err(Error::NonFiniteDelta { target: ti });
            }
        }
        targets.push(MorphTarget { positions, normals });
    }
    let count = targets.len();
    let default_weights = match m.weights() {
        Some(w) => {
            if w.len() != count {
                return Err(Error::WeightCount {
                    expected: count,
                    got: w.len(),
                });
            }
            if w.iter().any(|x| !x.is_finite()) {
                return Err(Error::NonFiniteWeight);
            }
            w.to_vec()
        }
        None => vec![0.; count],
    };
    Ok(MorphTargets {
        rest: Primitive {
            vertices,
            indices,
            material,
        },
        targets,
        default_weights,
    })
}

fn validate_weights(weights: &[f32], expected: usize) -> Result<(), Error> {
    if weights.len() != expected {
        return Err(Error::WeightCount {
            expected,
            got: weights.len(),
        });
    }
    if weights.iter().any(|w| !w.is_finite()) {
        return Err(Error::NonFiniteWeight);
    }
    Ok(())
}

fn apply_morph(
    vertices: &mut [Vertex],
    targets: &[MorphTarget],
    weights: &[f32],
) -> Result<(), Error> {
    for (v, vertex) in vertices.iter_mut().enumerate() {
        let mut pos = Vec3::from_array(vertex.position);
        let mut nrm = Vec3::from_array(vertex.normal);
        for (target, &w) in targets.iter().zip(weights) {
            if w == 0. {
                continue;
            }
            pos += Vec3::from_array(target.positions[v]) * w;
            nrm += Vec3::from_array(target.normals[v]) * w;
        }
        if !pos.is_finite() || !nrm.is_finite() {
            return Err(Error::NonFiniteRest);
        }
        vertex.position = pos.to_array();
        vertex.normal = nrm.normalize_or_zero().to_array();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn pad4(n: usize) -> usize {
        (n + 3) & !3
    }

    fn append_f32(bin: &mut Vec<u8>, values: &[f32]) -> (usize, usize) {
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let offset = bin.len();
        for v in values {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        (offset, bin.len() - offset)
    }

    fn append_u16(bin: &mut Vec<u8>, values: &[u16]) -> (usize, usize) {
        while bin.len() % 2 != 0 {
            bin.push(0);
        }
        let offset = bin.len();
        for v in values {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        (offset, bin.len() - offset)
    }

    fn pack_glb(doc: &Value, bin: &[u8]) -> Vec<u8> {
        let json_bytes = serde_json::to_vec(doc).expect("gltf json");
        let json_len = pad4(json_bytes.len());
        let bin_len = pad4(bin.len());
        let total = 12 + 8 + json_len + 8 + bin_len;
        let mut out = Vec::with_capacity(total);
        out.extend_from_slice(b"glTF");
        out.extend_from_slice(&2u32.to_le_bytes());
        out.extend_from_slice(&(total as u32).to_le_bytes());
        out.extend_from_slice(&(json_len as u32).to_le_bytes());
        out.extend_from_slice(&0x4e4f534au32.to_le_bytes());
        out.extend_from_slice(&json_bytes);
        while out.len() < 20 + json_len {
            out.push(b' ');
        }
        out.extend_from_slice(&(bin_len as u32).to_le_bytes());
        out.extend_from_slice(&0x004e4942u32.to_le_bytes());
        out.extend_from_slice(bin);
        while out.len() < total {
            out.push(0);
        }
        out
    }

    fn push_view(views: &mut Vec<Value>, offset: usize, length: usize, target: Option<u32>) -> usize {
        let mut v = json!({
            "buffer": 0,
            "byteOffset": offset,
            "byteLength": length,
        });
        if let Some(t) = target {
            v["target"] = json!(t);
        }
        views.push(v);
        views.len() - 1
    }

    fn push_f32_accessor(
        accessors: &mut Vec<Value>,
        views: &mut Vec<Value>,
        bin: &mut Vec<u8>,
        values: &[f32],
        type_name: &str,
        comps: usize,
        target: Option<u32>,
    ) -> usize {
        let (offset, length) = append_f32(bin, values);
        let view = push_view(views, offset, length, target);
        let count = values.len() / comps;
        let mut min = vec![f32::INFINITY; comps];
        let mut max = vec![f32::NEG_INFINITY; comps];
        for chunk in values.chunks_exact(comps) {
            for c in 0..comps {
                min[c] = min[c].min(chunk[c]);
                max[c] = max[c].max(chunk[c]);
            }
        }
        accessors.push(json!({
            "bufferView": view,
            "componentType": 5126,
            "count": count,
            "type": type_name,
            "min": min,
            "max": max,
        }));
        accessors.len() - 1
    }

    fn push_u16_accessor(
        accessors: &mut Vec<Value>,
        views: &mut Vec<Value>,
        bin: &mut Vec<u8>,
        values: &[u16],
        type_name: &str,
        comps: usize,
        target: Option<u32>,
    ) -> usize {
        let (offset, length) = append_u16(bin, values);
        let view = push_view(views, offset, length, target);
        accessors.push(json!({
            "bufferView": view,
            "componentType": 5123,
            "count": values.len() / comps,
            "type": type_name,
        }));
        accessors.len() - 1
    }

    /// Triangle with two morph targets and mesh default weights `[0.25, 0.]`.
    fn triangle_morph_glb() -> Vec<u8> {
        let mut bin = Vec::new();
        let mut views = Vec::new();
        let mut accessors = Vec::new();

        let positions = [0., 0., 0., 1., 0., 0., 0., 1., 0.];
        let normals = [0., 0., 1., 0., 0., 1., 0., 0., 1.];
        let indices = [0u16, 1, 2];
        // Target 0: lift tip (+Z) and tip the normal toward +Y.
        let t0_pos = [0., 0., 0., 0., 0., 0., 0., 0., 1.];
        let t0_nrm = [0., 0., 0., 0., 0., 0., 0., 1., 0.];
        // Target 1: slide first vertex along +X.
        let t1_pos = [1., 0., 0., 0., 0., 0., 0., 0., 0.];
        let t1_nrm = [0., 0., 0., 0., 0., 0., 0., 0., 0.];

        let pos_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &positions,
            "VEC3",
            3,
            Some(34962),
        );
        let nrm_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &normals,
            "VEC3",
            3,
            Some(34962),
        );
        let idx_acc = push_u16_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &indices,
            "SCALAR",
            1,
            Some(34963),
        );
        let t0_pos_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &t0_pos,
            "VEC3",
            3,
            Some(34962),
        );
        let t0_nrm_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &t0_nrm,
            "VEC3",
            3,
            Some(34962),
        );
        let t1_pos_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &t1_pos,
            "VEC3",
            3,
            Some(34962),
        );
        let t1_nrm_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &t1_nrm,
            "VEC3",
            3,
            Some(34962),
        );

        let doc = json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "byteLength": bin.len() }],
            "bufferViews": views,
            "accessors": accessors,
            "meshes": [{
                "weights": [0.25, 0.0],
                "primitives": [{
                    "attributes": {
                        "POSITION": pos_acc,
                        "NORMAL": nrm_acc
                    },
                    "indices": idx_acc,
                    "targets": [
                        { "POSITION": t0_pos_acc, "NORMAL": t0_nrm_acc },
                        { "POSITION": t1_pos_acc, "NORMAL": t1_nrm_acc }
                    ]
                }]
            }],
            "nodes": [{ "mesh": 0 }],
            "scenes": [{ "nodes": [0] }],
            "scene": 0
        });
        pack_glb(&doc, &bin)
    }

    fn close3(a: [f32; 3], b: [f32; 3]) -> bool {
        (0..3).all(|i| (a[i] - b[i]).abs() < 1e-5)
    }

    #[test]
    fn rest_weights_match_imported_rest() {
        let morph = read_morph_targets(&triangle_morph_glb(), 0, 0).unwrap();
        assert_eq!(morph.targets().len(), 2);
        assert_eq!(morph.default_weights(), &[0.25, 0.0]);
        let rest = morph.evaluate(&[0., 0.]).unwrap();
        assert_eq!(rest.indices, morph.rest().indices);
        for (a, b) in rest.vertices.iter().zip(&morph.rest().vertices) {
            assert!(close3(a.position, b.position));
            assert!(close3(a.normal, b.normal));
        }
    }

    #[test]
    fn default_weights_and_unit_blend() {
        let morph = read_morph_targets(&triangle_morph_glb(), 0, 0).unwrap();
        let def = morph.evaluate_default().unwrap();
        assert!(close3(def.vertices[2].position, [0., 1., 0.25]));
        let unit = morph.evaluate(&[1., 0.]).unwrap();
        assert!(close3(unit.vertices[2].position, [0., 1., 1.]));
        let expected_n = Vec3::new(0., 1., 1.).normalize().to_array();
        assert!(close3(unit.vertices[2].normal, expected_n));
        let both = morph.evaluate(&[1., 1.]).unwrap();
        assert!(close3(both.vertices[0].position, [1., 0., 0.]));
        assert!(close3(both.vertices[2].position, [0., 1., 1.]));
    }

    #[test]
    fn extrapolation_beyond_unit_weights() {
        let morph = read_morph_targets(&triangle_morph_glb(), 0, 0).unwrap();
        let over = morph.evaluate(&[2., -0.5]).unwrap();
        assert!(close3(over.vertices[2].position, [0., 1., 2.]));
        assert!(close3(over.vertices[0].position, [-0.5, 0., 0.]));
        let expected_n = Vec3::new(0., 2., 1.).normalize().to_array();
        assert!(close3(over.vertices[2].normal, expected_n));
    }

    #[test]
    fn rejects_bad_indices_weights_and_import_errors() {
        assert_eq!(
            read_morph_targets(&triangle_morph_glb(), 9, 0),
            Err(Error::MissingMesh(9))
        );
        assert_eq!(
            read_morph_targets(&triangle_morph_glb(), 0, 3),
            Err(Error::MissingPrimitive {
                mesh: 0,
                primitive: 3
            })
        );
        let morph = read_morph_targets(&triangle_morph_glb(), 0, 0).unwrap();
        assert_eq!(
            morph.evaluate(&[1.]),
            Err(Error::WeightCount {
                expected: 2,
                got: 1
            })
        );
        assert_eq!(
            morph.evaluate(&[1., f32::NAN]),
            Err(Error::NonFiniteWeight)
        );
        assert_eq!(
            morph.evaluate(&[1., f32::INFINITY]),
            Err(Error::NonFiniteWeight)
        );
    }

    #[test]
    fn rejects_mismatched_morph_delta_length() {
        let mut bin = Vec::new();
        let mut views = Vec::new();
        let mut accessors = Vec::new();
        let positions = [0., 0., 0., 1., 0., 0., 0., 1., 0.];
        let normals = [0., 0., 1., 0., 0., 1., 0., 0., 1.];
        let indices = [0u16, 1, 2];
        let short = [0., 0., 1.];
        let pos_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &positions,
            "VEC3",
            3,
            Some(34962),
        );
        let nrm_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &normals,
            "VEC3",
            3,
            Some(34962),
        );
        let idx_acc = push_u16_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &indices,
            "SCALAR",
            1,
            Some(34963),
        );
        let short_acc = push_f32_accessor(
            &mut accessors,
            &mut views,
            &mut bin,
            &short,
            "VEC3",
            3,
            Some(34962),
        );
        let doc = json!({
            "asset": { "version": "2.0" },
            "buffers": [{ "byteLength": bin.len() }],
            "bufferViews": views,
            "accessors": accessors,
            "meshes": [{
                "primitives": [{
                    "attributes": { "POSITION": pos_acc, "NORMAL": nrm_acc },
                    "indices": idx_acc,
                    "targets": [{ "POSITION": short_acc }]
                }]
            }],
            "nodes": [{ "mesh": 0 }],
            "scenes": [{ "nodes": [0] }],
            "scene": 0
        });
        let bytes = pack_glb(&doc, &bin);
        assert_eq!(
            read_morph_targets(&bytes, 0, 0),
            Err(Error::InvalidDeltaLength { target: 0 })
        );
    }
}
