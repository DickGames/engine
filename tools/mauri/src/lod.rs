//! Optional LOD for rigid opaque triangle GLB meshes.
//!
//! Conservative deterministic edge collapse over existing indexed vertices.
//! Original attribute accessors stay shared; only new index data is appended.

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Value};

const MODE_TRIANGLES: u64 = 4;
const COMPONENT_U8: u64 = 5121;
const COMPONENT_U16: u64 = 5123;
const COMPONENT_U32: u64 = 5125;
const COMPONENT_F32: u64 = 5126;

/// Soft caps so large inputs stay bounded.
const MAX_VERTICES: usize = 250_000;
const MAX_TRIANGLES: usize = 500_000;
const MAX_COLLAPSE_ATTEMPTS: usize = 250_000;

/// Build a lower-detail GLB by collapsing shortest interior edges.
///
/// `ratio` is the target triangle fraction in `(0, 1)`. Unsupported assets
/// (skins, alpha blend, Draco, morphs, compressed buffers) are rejected.
/// Geometry may be left unchanged when no safe collapse remains.
pub fn simplify(bytes: &[u8], ratio: f64) -> Result<Vec<u8>> {
    ensure!(
        ratio.is_finite() && ratio > 0.0 && ratio < 1.0,
        "LOD ratio must be between 0 and 1"
    );
    gltf::Gltf::from_slice(bytes).context("Invalid GLB")?;
    let (mut doc, bin) = crate::import::parse_glb(bytes)?;
    let mut bin = bin.unwrap_or_default();
    check_supported(&doc)?;

    let mut changed = false;
    let mesh_count = doc
        .get("meshes")
        .and_then(Value::as_array)
        .map(|m| m.len())
        .unwrap_or(0);
    for mesh_i in 0..mesh_count {
        let prim_count = doc["meshes"][mesh_i]["primitives"]
            .as_array()
            .map(|p| p.len())
            .unwrap_or(0);
        for prim_i in 0..prim_count {
            let prim = doc["meshes"][mesh_i]["primitives"][prim_i].clone();
            let Some(new_indices) = simplify_primitive(&doc, &bin, &prim, ratio)? else {
                continue;
            };
            append_indices(&mut doc, &mut bin, mesh_i, prim_i, &new_indices)?;
            changed = true;
        }
    }

    if !changed {
        return Ok(bytes.to_vec());
    }
    if let Some(buffers) = doc.get_mut("buffers").and_then(Value::as_array_mut) {
        if let Some(buf) = buffers.first_mut() {
            buf.as_object_mut()
                .ok_or_else(|| anyhow!("Invalid glTF buffer"))?
                .insert("byteLength".into(), json!(bin.len()));
        }
    } else {
        doc.as_object_mut()
            .ok_or_else(|| anyhow!("Invalid glTF document"))?
            .insert("buffers".into(), json!([{ "byteLength": bin.len() }]));
    }
    crate::import::write_glb(&doc, &bin)
}

fn check_supported(doc: &Value) -> Result<()> {
    if doc
        .get("extensionsRequired")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|ext| ext.as_str() != Some("KHR_materials_unlit"))
    {
        bail!("Unsupported required GLB extension");
    }
    if doc
        .get("bufferViews")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|v| {
            v.pointer("/extensions/EXT_meshopt_compression").is_some()
                || v.pointer("/extensions/KHR_meshopt_compression").is_some()
        })
    {
        bail!("Decode compressed mesh buffers before import");
    }
    if let Some(skins) = doc.get("skins").and_then(Value::as_array) {
        if !skins.is_empty() {
            bail!(
                "LOD is supported for rigid opaque meshes; omit lod for skinned or blended assets"
            );
        }
    }
    if doc
        .get("materials")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .any(|m| m.get("alphaMode").and_then(Value::as_str) == Some("BLEND"))
    {
        bail!("LOD is supported for rigid opaque meshes; omit lod for skinned or blended assets");
    }
    let meshes = doc.get("meshes").and_then(Value::as_array);
    for mesh in meshes.into_iter().flatten() {
        for prim in mesh
            .get("primitives")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let mode = prim
                .get("mode")
                .and_then(Value::as_u64)
                .unwrap_or(MODE_TRIANGLES);
            ensure!(
                mode == MODE_TRIANGLES,
                "Only triangle primitives are supported"
            );
            if prim
                .pointer("/extensions/KHR_draco_mesh_compression")
                .is_some()
            {
                bail!("Decode Draco meshes before import");
            }
            if prim
                .get("targets")
                .and_then(Value::as_array)
                .is_some_and(|t| !t.is_empty())
            {
                bail!("Morph targets are not supported");
            }
            let attrs = prim
                .get("attributes")
                .and_then(Value::as_object)
                .ok_or_else(|| anyhow!("Expected primitive attributes"))?;
            if attrs
                .keys()
                .any(|k| k.starts_with("JOINTS_") || k.starts_with("WEIGHTS_"))
            {
                bail!("LOD is supported for rigid opaque meshes; omit lod for skinned or blended assets");
            }
            ensure!(
                attrs.contains_key("POSITION"),
                "A mesh requires float POSITION/VEC3"
            );
        }
    }
    Ok(())
}

fn simplify_primitive(
    doc: &Value,
    bin: &[u8],
    prim: &Value,
    ratio: f64,
) -> Result<Option<Vec<u32>>> {
    let view = AccessorView { doc, bin };
    let attrs = prim
        .get("attributes")
        .and_then(Value::as_object)
        .ok_or_else(|| anyhow!("Expected primitive attributes"))?;
    let pos_i = attrs
        .get("POSITION")
        .and_then(Value::as_u64)
        .ok_or_else(|| anyhow!("A mesh requires float POSITION/VEC3"))? as usize;
    let positions = view.read_positions(pos_i)?;
    ensure!(
        positions.len() <= MAX_VERTICES,
        "Too many positions for LOD"
    );

    let indices = if let Some(ix) = prim.get("indices").and_then(Value::as_u64) {
        view.read_indices(ix as usize)?
    } else {
        (0..positions.len() as u32).collect()
    };
    ensure!(
        indices.len().is_multiple_of(3),
        "Invalid triangle index count"
    );
    let tri_count = indices.len() / 3;
    ensure!(tri_count <= MAX_TRIANGLES, "Too many triangles for LOD");
    if tri_count == 0 {
        return Ok(None);
    }
    let target = ((tri_count as f64) * ratio).floor() as usize;
    let target = target.max(1).min(tri_count);
    if target >= tri_count {
        return Ok(None);
    }

    let mut tris = TriMesh::from_indices(&indices, positions.len())?;
    collapse::reduce(&positions, &mut tris, target, MAX_COLLAPSE_ATTEMPTS)?;
    let out = tris.indices();
    if out.len() / 3 >= tri_count {
        return Ok(None);
    }
    ensure!(out.len() % 3 == 0, "Invalid triangle index count");
    Ok(Some(out))
}

fn append_indices(
    doc: &mut Value,
    bin: &mut Vec<u8>,
    mesh_i: usize,
    prim_i: usize,
    indices: &[u32],
) -> Result<()> {
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    let byte_offset = bin.len();
    let max_index = indices.iter().copied().max().unwrap_or(0);
    let (component, bytes) = if max_index <= u16::MAX as u32 {
        let mut raw = Vec::with_capacity(indices.len() * 2);
        for &i in indices {
            raw.extend_from_slice(&(i as u16).to_le_bytes());
        }
        (COMPONENT_U16, raw)
    } else {
        let mut raw = Vec::with_capacity(indices.len() * 4);
        for &i in indices {
            raw.extend_from_slice(&i.to_le_bytes());
        }
        (COMPONENT_U32, raw)
    };
    let byte_length = bytes.len();
    bin.extend_from_slice(&bytes);
    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }

    let views = doc
        .as_object_mut()
        .ok_or_else(|| anyhow!("Invalid glTF document"))?
        .entry("bufferViews")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| anyhow!("Invalid glTF bufferView"))?;
    let view_index = views.len();
    views.push(json!({
        "buffer": 0,
        "byteOffset": byte_offset,
        "byteLength": byte_length
    }));

    let accessors = doc
        .as_object_mut()
        .ok_or_else(|| anyhow!("Invalid glTF document"))?
        .entry("accessors")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| anyhow!("Invalid glTF accessor"))?;
    let accessor_index = accessors.len();
    let min_i = indices.iter().copied().min().unwrap_or(0);
    accessors.push(json!({
        "bufferView": view_index,
        "componentType": component,
        "count": indices.len(),
        "type": "SCALAR",
        "max": [max_index],
        "min": [min_i]
    }));

    doc["meshes"][mesh_i]["primitives"][prim_i]
        .as_object_mut()
        .ok_or_else(|| anyhow!("Expected mesh primitives"))?
        .insert("indices".into(), json!(accessor_index));
    Ok(())
}

struct AccessorView<'a> {
    doc: &'a Value,
    bin: &'a [u8],
}

impl<'a> AccessorView<'a> {
    fn accessor(&self, index: usize) -> Result<&'a Value> {
        self.doc
            .get("accessors")
            .and_then(Value::as_array)
            .and_then(|a| a.get(index))
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))
    }

    fn view_range(&self, bv_index: usize) -> Result<(usize, usize, Option<usize>)> {
        let bv = self
            .doc
            .get("bufferViews")
            .and_then(Value::as_array)
            .and_then(|a| a.get(bv_index))
            .ok_or_else(|| anyhow!("Invalid glTF bufferView"))?;
        let offset = bv.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let length = bv
            .get("byteLength")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("Invalid glTF bufferView"))? as usize;
        let stride = bv
            .get("byteStride")
            .and_then(Value::as_u64)
            .map(|s| s as usize);
        ensure!(
            offset
                .checked_add(length)
                .is_some_and(|e| e <= self.bin.len()),
            "Invalid glTF bufferView"
        );
        Ok((offset, length, stride))
    }

    fn read_positions(&self, index: usize) -> Result<Vec<[f32; 3]>> {
        let acc = self.accessor(index)?;
        ensure!(
            acc.get("type").and_then(Value::as_str) == Some("VEC3")
                && acc.get("componentType").and_then(Value::as_u64) == Some(COMPONENT_F32),
            "A mesh requires float POSITION/VEC3"
        );
        ensure!(
            acc.get("sparse").is_none(),
            "Sparse accessors are not supported"
        );
        let count = acc
            .get("count")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))? as usize;
        let bv = acc
            .get("bufferView")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))? as usize;
        let (base, _len, stride) = self.view_range(bv)?;
        let extra = acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let start = base + extra;
        let step = stride.unwrap_or(12);
        ensure!(step >= 12, "Invalid glTF bufferView");
        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            let at = start
                .checked_add(
                    i.checked_mul(step)
                        .ok_or_else(|| anyhow!("Invalid glTF accessor"))?,
                )
                .ok_or_else(|| anyhow!("Invalid glTF accessor"))?;
            ensure!(at + 12 <= self.bin.len(), "Invalid glTF accessor");
            let x = f32::from_le_bytes(self.bin[at..at + 4].try_into().unwrap());
            let y = f32::from_le_bytes(self.bin[at + 4..at + 8].try_into().unwrap());
            let z = f32::from_le_bytes(self.bin[at + 8..at + 12].try_into().unwrap());
            ensure!(
                x.is_finite() && y.is_finite() && z.is_finite(),
                "Invalid position"
            );
            out.push([x, y, z]);
        }
        Ok(out)
    }

    fn read_indices(&self, index: usize) -> Result<Vec<u32>> {
        let acc = self.accessor(index)?;
        ensure!(
            acc.get("type").and_then(Value::as_str) == Some("SCALAR"),
            "Invalid triangle index count"
        );
        ensure!(
            acc.get("sparse").is_none(),
            "Sparse accessors are not supported"
        );
        let count = acc
            .get("count")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("Invalid triangle index count"))? as usize;
        let component = acc
            .get("componentType")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))?;
        let width = match component {
            COMPONENT_U8 => 1usize,
            COMPONENT_U16 => 2,
            COMPONENT_U32 => 4,
            _ => bail!("Unsupported index component type"),
        };
        let bv = acc
            .get("bufferView")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))? as usize;
        let (base, _len, stride) = self.view_range(bv)?;
        let extra = acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let start = base + extra;
        let step = stride.unwrap_or(width);
        ensure!(step >= width, "Invalid glTF bufferView");
        let mut out = Vec::with_capacity(count);
        for i in 0..count {
            let at = start
                .checked_add(
                    i.checked_mul(step)
                        .ok_or_else(|| anyhow!("Invalid glTF accessor"))?,
                )
                .ok_or_else(|| anyhow!("Invalid glTF accessor"))?;
            ensure!(at + width <= self.bin.len(), "Invalid glTF accessor");
            let value = match width {
                1 => self.bin[at] as u32,
                2 => u16::from_le_bytes([self.bin[at], self.bin[at + 1]]) as u32,
                _ => u32::from_le_bytes([
                    self.bin[at],
                    self.bin[at + 1],
                    self.bin[at + 2],
                    self.bin[at + 3],
                ]),
            };
            out.push(value);
        }
        Ok(out)
    }
}

struct TriMesh {
    /// Packed triangle corners; empty slots use `u32::MAX`.
    corners: Vec<[u32; 3]>,
    vertex_count: usize,
}

impl TriMesh {
    fn from_indices(indices: &[u32], vertex_count: usize) -> Result<Self> {
        let mut corners = Vec::with_capacity(indices.len() / 3);
        for tri in indices.as_chunks::<3>().0 {
            let a = tri[0];
            let b = tri[1];
            let c = tri[2];
            ensure!(
                (a as usize) < vertex_count
                    && (b as usize) < vertex_count
                    && (c as usize) < vertex_count,
                "Invalid vertex index"
            );
            if a == b || b == c || a == c {
                continue;
            }
            corners.push([a, b, c]);
        }
        Ok(Self {
            corners,
            vertex_count,
        })
    }

    fn live_count(&self) -> usize {
        self.corners.iter().filter(|t| t[0] != u32::MAX).count()
    }

    fn indices(&self) -> Vec<u32> {
        let mut out = Vec::with_capacity(self.live_count() * 3);
        for t in &self.corners {
            if t[0] == u32::MAX {
                continue;
            }
            out.extend_from_slice(t);
        }
        out
    }
}

mod collapse {
    use super::TriMesh;
    use anyhow::Result;
    use std::collections::BTreeMap;

    #[derive(Clone, Copy, Eq, PartialEq, Ord, PartialOrd)]
    struct EdgeKey {
        a: u32,
        b: u32,
    }

    impl EdgeKey {
        fn new(u: u32, v: u32) -> Self {
            if u < v {
                Self { a: u, b: v }
            } else {
                Self { a: v, b: u }
            }
        }
    }

    pub(super) fn reduce(
        positions: &[[f32; 3]],
        mesh: &mut TriMesh,
        target_tris: usize,
        max_attempts: usize,
    ) -> Result<()> {
        // Each round rebuilds the edge map. Bound both scans and candidate checks.
        let max_attempts = max_attempts.min(8_000_000 / mesh.corners.len().max(1));
        let mut attempts = 0usize;
        while mesh.live_count() > target_tris && attempts < max_attempts {
            attempts += 1;
            let Some((remove, keep)) = next_collapse(positions, mesh) else {
                break;
            };
            apply_collapse(mesh, remove, keep);
        }
        Ok(())
    }

    fn next_collapse(positions: &[[f32; 3]], mesh: &TriMesh) -> Option<(u32, u32)> {
        let (edge_use, border_vertex) = edge_stats(mesh);
        let mut candidates: Vec<(u32, EdgeKey)> = Vec::new();
        for (key, count) in &edge_use {
            if *count != 2 {
                continue;
            }
            if border_vertex[key.a as usize] || border_vertex[key.b as usize] {
                // Border vertices stay locked (meshopt-style lockBorder).
                continue;
            }
            let len = edge_length_bits(positions, key.a, key.b)?;
            candidates.push((len, *key));
        }
        candidates.sort_unstable();
        for (_, key) in candidates
            .into_iter()
            .take((1_000_000 / mesh.corners.len().max(1)).clamp(1, 64))
        {
            // Deterministic survivor: lower index kept.
            let (remove, keep) = (key.b, key.a);
            if collapse_safe(mesh, positions, remove, keep) {
                return Some((remove, keep));
            }
        }
        None
    }

    fn edge_stats(mesh: &TriMesh) -> (BTreeMap<EdgeKey, u32>, Vec<bool>) {
        let mut counts = BTreeMap::new();
        let mut touch = |u: u32, v: u32| {
            if u == v {
                return;
            }
            *counts.entry(EdgeKey::new(u, v)).or_insert(0) += 1;
        };
        for t in &mesh.corners {
            if t[0] == u32::MAX {
                continue;
            }
            touch(t[0], t[1]);
            touch(t[1], t[2]);
            touch(t[2], t[0]);
        }
        let mut border = vec![false; mesh.vertex_count];
        for (key, count) in &counts {
            if *count == 1 {
                border[key.a as usize] = true;
                border[key.b as usize] = true;
            }
        }
        (counts, border)
    }

    fn edge_length_bits(positions: &[[f32; 3]], a: u32, b: u32) -> Option<u32> {
        let pa = positions.get(a as usize)?;
        let pb = positions.get(b as usize)?;
        let dx = pa[0] - pb[0];
        let dy = pa[1] - pb[1];
        let dz = pa[2] - pb[2];
        let d2 = dx * dx + dy * dy + dz * dz;
        if !d2.is_finite() || d2 <= 0.0 {
            return None;
        }
        Some(d2.to_bits())
    }

    fn face_normal(positions: &[[f32; 3]], tri: [u32; 3]) -> Option<[f32; 3]> {
        let a = positions.get(tri[0] as usize)?;
        let b = positions.get(tri[1] as usize)?;
        let c = positions.get(tri[2] as usize)?;
        let ux = b[0] - a[0];
        let uy = b[1] - a[1];
        let uz = b[2] - a[2];
        let vx = c[0] - a[0];
        let vy = c[1] - a[1];
        let vz = c[2] - a[2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        let len2 = nx * nx + ny * ny + nz * nz;
        if !len2.is_finite() || len2 <= f32::EPSILON * f32::EPSILON {
            return None;
        }
        Some([nx, ny, nz])
    }

    fn collapse_safe(mesh: &TriMesh, positions: &[[f32; 3]], remove: u32, keep: u32) -> bool {
        if remove == keep {
            return false;
        }
        for t in &mesh.corners {
            if t[0] == u32::MAX {
                continue;
            }
            if t[0] != remove && t[1] != remove && t[2] != remove {
                continue;
            }
            let mapped = [
                if t[0] == remove { keep } else { t[0] },
                if t[1] == remove { keep } else { t[1] },
                if t[2] == remove { keep } else { t[2] },
            ];
            if mapped[0] == mapped[1] || mapped[1] == mapped[2] || mapped[0] == mapped[2] {
                continue;
            }
            let before = match face_normal(positions, *t) {
                Some(n) => n,
                None => return false,
            };
            let after = match face_normal(positions, mapped) {
                Some(n) => n,
                None => return false,
            };
            if before[0] * after[0] + before[1] * after[1] + before[2] * after[2] <= 0.0 {
                return false;
            }
        }
        true
    }

    fn apply_collapse(mesh: &mut TriMesh, remove: u32, keep: u32) {
        for t in &mut mesh.corners {
            if t[0] == u32::MAX {
                continue;
            }
            if t[0] != remove && t[1] != remove && t[2] != remove {
                continue;
            }
            let mapped = [
                if t[0] == remove { keep } else { t[0] },
                if t[1] == remove { keep } else { t[1] },
                if t[2] == remove { keep } else { t[2] },
            ];
            if mapped[0] == mapped[1] || mapped[1] == mapped[2] || mapped[0] == mapped[2] {
                *t = [u32::MAX, u32::MAX, u32::MAX];
            } else {
                *t = mapped;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::simplify;
    use crate::import::write_glb;
    use serde_json::json;
    use sha2::{Digest, Sha256};

    fn grid_glb(n: usize) -> Vec<u8> {
        // Shared-vertex grid: (n+1)^2 verts, 2*n*n tris — nontrivial for collapse.
        let mut positions = Vec::new();
        for z in 0..=n {
            for x in 0..=n {
                let px = x as f32 / n as f32 - 0.5;
                let pz = z as f32 / n as f32 - 0.5;
                positions.push([px, 0.0f32, pz]);
            }
        }
        let stride = n + 1;
        let mut indices: Vec<u32> = Vec::new();
        for z in 0..n {
            for x in 0..n {
                let i = (z * stride + x) as u32;
                let i1 = i + 1;
                let j = i + stride as u32;
                let j1 = j + 1;
                indices.extend_from_slice(&[i, j, i1, i1, j, j1]);
            }
        }
        let mut bin = Vec::new();
        for p in &positions {
            for c in p {
                bin.extend_from_slice(&c.to_le_bytes());
            }
        }
        let pos_len = bin.len();
        let max_index = (positions.len() - 1) as u32;
        let index_offset = bin.len();
        if max_index <= u16::MAX as u32 {
            for &i in &indices {
                bin.extend_from_slice(&(i as u16).to_le_bytes());
            }
        } else {
            for &i in &indices {
                bin.extend_from_slice(&i.to_le_bytes());
            }
        }
        let index_len = bin.len() - index_offset;
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let component = if max_index <= u16::MAX as u32 {
            5123
        } else {
            5125
        };
        let doc = json!({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0}],
            "meshes": [{
                "primitives": [{
                    "attributes": {"POSITION": 0},
                    "indices": 1,
                    "mode": 4
                }]
            }],
            "accessors": [
                {
                    "bufferView": 0,
                    "componentType": 5126,
                    "count": positions.len(),
                    "type": "VEC3",
                    "max": [0.5, 0.0, 0.5],
                    "min": [-0.5, 0.0, -0.5]
                },
                {
                    "bufferView": 1,
                    "componentType": component,
                    "count": indices.len(),
                    "type": "SCALAR",
                    "max": [max_index],
                    "min": [0]
                }
            ],
            "bufferViews": [
                {"buffer": 0, "byteOffset": 0, "byteLength": pos_len},
                {"buffer": 0, "byteOffset": index_offset, "byteLength": index_len}
            ],
            "buffers": [{"byteLength": bin.len()}]
        });
        write_glb(&doc, &bin).expect("grid glb")
    }

    fn triangle_count(bytes: &[u8]) -> usize {
        let (doc, _) = crate::import::parse_glb(bytes).expect("parse");
        let acc = doc["meshes"][0]["primitives"][0]["indices"]
            .as_u64()
            .expect("indices") as usize;
        doc["accessors"][acc]["count"].as_u64().expect("count") as usize / 3
    }

    fn digest(bytes: &[u8]) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(bytes);
        h.finalize().into()
    }

    #[test]
    fn reduces_shared_grid_deterministically() {
        let src = grid_glb(6);
        let before = triangle_count(&src);
        assert!(before > 8, "fixture should be nontrivial");
        let out = simplify(&src, 0.5).expect("simplify");
        gltf::Gltf::from_slice(&out).expect("valid glb");
        let after = triangle_count(&out);
        assert!(
            after < before,
            "expected fewer triangles: {after} vs {before}"
        );
        assert_eq!(digest(&out), digest(&simplify(&src, 0.5).unwrap()));
        // Attribute accessors remain the originals; only indices are replaced.
        let (doc, _) = crate::import::parse_glb(&out).unwrap();
        assert_eq!(
            doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"],
            0
        );
        assert_ne!(doc["meshes"][0]["primitives"][0]["indices"], 1);
        assert!(doc["accessors"].as_array().unwrap().len() > 2);
    }

    #[test]
    fn rejects_ratio_and_skinned_assets() {
        let src = grid_glb(3);
        assert!(simplify(&src, 0.0).is_err());
        assert!(simplify(&src, 1.0).is_err());
        let mut bin = Vec::new();
        for v in [0.0f32, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0] {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        bin.extend_from_slice(&0u16.to_le_bytes());
        bin.extend_from_slice(&1u16.to_le_bytes());
        bin.extend_from_slice(&2u16.to_le_bytes());
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let doc = json!({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0, "skin": 0}, {"name": "joint"}],
            "meshes": [{
                "primitives": [{
                    "attributes": {"POSITION": 0},
                    "indices": 1,
                    "mode": 4
                }]
            }],
            "skins": [{"joints": [1]}],
            "accessors": [
                {
                    "bufferView": 0,
                    "componentType": 5126,
                    "count": 3,
                    "type": "VEC3",
                    "max": [1.0, 1.0, 0.0],
                    "min": [0.0, 0.0, 0.0]
                },
                {
                    "bufferView": 1,
                    "componentType": 5123,
                    "count": 3,
                    "type": "SCALAR",
                    "max": [2],
                    "min": [0]
                }
            ],
            "bufferViews": [
                {"buffer": 0, "byteOffset": 0, "byteLength": 36},
                {"buffer": 0, "byteOffset": 36, "byteLength": 6}
            ],
            "buffers": [{"byteLength": bin.len()}]
        });
        let skinned = write_glb(&doc, &bin).unwrap();
        let err = simplify(&skinned, 0.5).unwrap_err().to_string();
        assert!(err.contains("rigid opaque"), "{err}");
    }

    #[test]
    fn rejects_alpha_blend() {
        let src = grid_glb(2);
        let (mut doc, bin) = crate::import::parse_glb(&src).unwrap();
        let bin = bin.unwrap_or_default();
        doc.as_object_mut()
            .unwrap()
            .insert("materials".into(), json!([{ "alphaMode": "BLEND" }]));
        doc["meshes"][0]["primitives"][0]
            .as_object_mut()
            .unwrap()
            .insert("material".into(), json!(0));
        let blended = write_glb(&doc, &bin).unwrap();
        let err = simplify(&blended, 0.5).unwrap_err().to_string();
        assert!(err.contains("rigid opaque"), "{err}");
    }
}
