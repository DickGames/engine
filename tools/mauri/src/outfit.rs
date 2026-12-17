//! Pack rigid or skinned GLB outfit parts (port of `rigid-outfit.mjs` / `skinned-outfit.mjs`).
//!
//! Writes new project-relative `.glb` outputs only via [`crate::transaction::commit`].
//! Caller holds [`Project::lock`] and clears any pending journal.

use crate::common::source_path;
use crate::project::Project;
use crate::transaction::{self, Change};
use anyhow::{anyhow, bail, Context, Result};
use gltf::animation::Interpolation;
use gltf::material::AlphaMode;

use gltf::{Gltf, Scene};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

const JSON_CHUNK: u32 = 0x4e4f534a;
const BIN_CHUNK: u32 = 0x004e4942;
const MODE_TRIANGLES: u64 = 4;
const COMPONENT_FLOAT: u64 = 5126;
const COMPONENT_U16: u64 = 5123;
const COMPONENT_U8: u64 = 5121;

/// Pack one rigid source or multiple skinned parts into a new GLB under `output`.
pub fn pack(p: &Project, args: &Value, skinned: bool) -> Result<Value> {
    let obj = args
        .as_object()
        .ok_or_else(|| anyhow!("Expected arguments object"))?;
    let output = obj
        .get("output")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Provide a new .glb output path"))?;
    require_glb_output(output)?;
    source_path(output)?;
    assert_absent(p, output)?;

    let (packed, stats) = if skinned {
        let parts = load_skinned_inputs(p, obj)?;
        pack_skinned(&parts)?
    } else {
        let path = obj
            .get("path")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Expected path"))?;
        source_path(path)?;
        let bytes = p.read(path).with_context(|| format!("read {path}"))?;
        let s = pack_rigid(&bytes)?;
        (s.bytes, s.stats)
    };

    gltf::Gltf::from_slice(&packed).map_err(|e| anyhow!("Invalid packed GLB: {e}"))?;
    transaction::commit(
        p,
        &[Change {
            path: output.to_string(),
            before: None,
            after: Some(packed),
        }],
    )?;
    Ok(json!({
        "output": output,
        "stats": stats,
    }))
}

#[derive(Debug)]
struct PackRigidOut {
    bytes: Vec<u8>,
    stats: Value,
}

struct SkinnedInput {
    bytes: Vec<u8>,
    tint: [f32; 3],
}

// --- Project I/O ---

fn require_glb_output(path: &str) -> Result<()> {
    if !path.to_ascii_lowercase().ends_with(".glb") {
        bail!("Provide a new .glb output path");
    }
    Ok(())
}

fn assert_absent(p: &Project, rel: &str) -> Result<()> {
    if p.resolve(rel)?.try_exists()? {
        bail!("Refusing to overwrite {rel}");
    }
    Ok(())
}

fn load_skinned_inputs(p: &Project, obj: &Map<String, Value>) -> Result<Vec<SkinnedInput>> {
    let parts = obj
        .get("parts")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Provide at least two skinned parts"))?;
    if parts.len() < 2 {
        bail!("Provide at least two skinned parts");
    }
    let mut out = Vec::with_capacity(parts.len());
    for entry in parts {
        let e = entry
            .as_object()
            .ok_or_else(|| anyhow!("Each part must be an object"))?;
        let path = e
            .get("path")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Each part requires path"))?;
        source_path(path)?;
        let tint = parse_tint(e.get("tint"))?;
        let bytes = p.read(path).with_context(|| format!("read {path}"))?;
        out.push(SkinnedInput { bytes, tint });
    }
    Ok(out)
}

fn parse_tint(v: Option<&Value>) -> Result<[f32; 3]> {
    let tint = match v {
        None | Some(Value::Null) => [1.0_f32, 1.0, 1.0],
        Some(Value::Array(a)) => {
            if a.len() != 3 {
                bail!("Expected linear RGB tint in [0,1]");
            }
            let mut t = [0.0; 3];
            for (i, item) in a.iter().enumerate() {
                let f = item
                    .as_f64()
                    .ok_or_else(|| anyhow!("Expected linear RGB tint in [0,1]"))?
                    as f32;
                if !f.is_finite() || !(0.0..=1.0).contains(&f) {
                    bail!("Expected linear RGB tint in [0,1]");
                }
                t[i] = f;
            }
            t
        }
        _ => bail!("Expected linear RGB tint in [0,1]"),
    };
    Ok(tint)
}

// --- GLB container ---

fn parse_glb(source: &[u8]) -> Result<(Value, Vec<u8>)> {
    if source.len() < 20
        || &source[0..4] != b"glTF"
        || u32_le(source, 4)? != 2
        || u32_le(source, 8)? as usize != source.len()
    {
        bail!("Expected GLB");
    }
    let mut doc = None;
    let mut binary = None;
    let mut at = 12usize;
    while at < source.len() {
        if at + 8 > source.len() {
            bail!("Truncated GLB");
        }
        let chunk_len = u32_le(source, at)? as usize;
        let chunk_type = u32_le(source, at + 4)?;
        let end = at
            .checked_add(8)
            .and_then(|n| n.checked_add(chunk_len))
            .ok_or_else(|| anyhow!("Invalid GLB chunk"))?;
        if end > source.len() || end % 4 != 0 {
            bail!("Invalid GLB chunk");
        }
        let data = &source[at + 8..end];
        if chunk_type == JSON_CHUNK {
            doc = Some(serde_json::from_slice(data).context("Invalid GLB JSON")?);
        } else if chunk_type == BIN_CHUNK {
            binary = Some(data.to_vec());
        }
        at = end;
    }
    let doc = doc.ok_or_else(|| anyhow!("Invalid GLB header"))?;
    let bin = binary.ok_or_else(|| anyhow!("Requires a self-contained GLB without extensions"))?;
    Ok((doc, bin))
}

use crate::import::write_glb;

#[cfg(test)]
fn glb_json(bytes: &[u8]) -> Result<Value> {
    let (doc, _) = parse_glb(bytes)?;
    Ok(doc)
}

fn validate_embedded_glb(doc: &Value) -> Result<()> {
    if doc
        .get("extensionsUsed")
        .and_then(Value::as_array)
        .is_some_and(|a| !a.is_empty())
    {
        bail!("Requires a self-contained GLB without extensions");
    }
    let buffers = doc
        .get("buffers")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Requires a self-contained GLB without extensions"))?;
    if buffers.len() != 1 || buffers[0].get("uri").is_some() {
        bail!("Requires a self-contained GLB without extensions");
    }
    if let Some(images) = doc.get("images").and_then(Value::as_array) {
        if images.iter().any(|i| i.get("uri").is_some()) {
            bail!("Requires a self-contained GLB without extensions");
        }
    }
    Ok(())
}

fn u32_le(bytes: &[u8], at: usize) -> Result<u32> {
    let slice = bytes
        .get(at..at + 4)
        .ok_or_else(|| anyhow!("Truncated GLB"))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn padded(n: usize) -> usize {
    n.wrapping_add(3) & !3
}

// --- Accessor I/O ---

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
struct AttrKey {
    semantic: &'static str,
    ty: &'static str,
    component: u64,
    normalized: bool,
}

#[derive(Clone)]
struct DecodedAttr {
    key: AttrKey,
    data: Vec<u8>,
    count: usize,
}

#[derive(Clone)]
struct DecodedPrim {
    attributes: HashMap<String, DecodedAttr>,
    indices: Option<Vec<u16>>,
    material: Option<usize>,
    has_morphs: bool,
    mode: u64,
}

struct GltfJsonView<'a> {
    doc: &'a Value,
    bin: &'a [u8],
}

impl<'a> GltfJsonView<'a> {
    fn accessor(&self, index: usize) -> Result<&Value> {
        self.doc
            .get("accessors")
            .and_then(Value::as_array)
            .and_then(|a| a.get(index))
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))
    }

    fn buffer_view_range(&self, bv_index: usize) -> Result<(usize, usize, Option<usize>)> {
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
        if offset
            .checked_add(length)
            .filter(|e| *e <= self.bin.len())
            .is_none()
        {
            bail!("Invalid glTF bufferView");
        }
        Ok((offset, length, stride))
    }

    fn read_accessor_bytes(&self, index: usize) -> Result<Vec<u8>> {
        let acc = self.accessor(index)?;
        let bv_idx = acc
            .get("bufferView")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))? as usize;
        let (mut off, _len, _) = self.buffer_view_range(bv_idx)?;
        off += acc.get("byteOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
        let count = acc.get("count").and_then(Value::as_u64).unwrap_or(0) as usize;
        let component = acc
            .get("componentType")
            .and_then(Value::as_u64)
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))?;
        let ty = acc
            .get("type")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))?;
        let elems = type_component_count(ty)?;
        let comp_bytes = component_byte_width(component)?;
        let need = count
            .checked_mul(elems)
            .and_then(|n| n.checked_mul(comp_bytes))
            .ok_or_else(|| anyhow!("Invalid glTF accessor"))?;
        if off
            .checked_add(need)
            .filter(|e| *e <= self.bin.len())
            .is_none()
        {
            bail!("Invalid glTF accessor");
        }
        Ok(self.bin[off..off + need].to_vec())
    }

    fn decode_primitive(&self, prim: &Value) -> Result<DecodedPrim> {
        self.decode_primitive_inner(prim, false)
    }

    fn decode_primitive_skinned(&self, prim: &Value) -> Result<DecodedPrim> {
        self.decode_primitive_inner(prim, true)
    }

    fn decode_primitive_inner(&self, prim: &Value, skin_attrs: bool) -> Result<DecodedPrim> {
        let mode = prim
            .get("mode")
            .and_then(Value::as_u64)
            .unwrap_or(MODE_TRIANGLES);
        let has_morphs = prim
            .get("targets")
            .and_then(Value::as_array)
            .is_some_and(|t| !t.is_empty());
        let attrs_obj = prim
            .get("attributes")
            .and_then(Value::as_object)
            .ok_or_else(|| anyhow!("Expected primitive attributes"))?;
        let mut attributes = HashMap::new();
        for (sem, idx) in attrs_obj {
            let is_skin = sem.starts_with("JOINTS_") || sem.starts_with("WEIGHTS_");
            if is_skin && !skin_attrs {
                continue;
            }
            if is_skin && sem != "JOINTS_0" && sem != "WEIGHTS_0" {
                bail!("Only four skin weights are supported");
            }
            let i = idx
                .as_u64()
                .ok_or_else(|| anyhow!("Invalid attribute index"))? as usize;
            let acc = self.accessor(i)?;
            let key = AttrKey {
                semantic: attribute_semantic(sem)?,
                ty: match acc["type"].as_str() {
                    Some("SCALAR") => "SCALAR",
                    Some("VEC2") => "VEC2",
                    Some("VEC3") => "VEC3",
                    Some("VEC4") => "VEC4",
                    _ => bail!("Invalid glTF accessor"),
                },
                component: acc
                    .get("componentType")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| anyhow!("Invalid glTF accessor"))?,
                normalized: acc
                    .get("normalized")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            };
            let data = self.read_accessor_bytes(i)?;
            let count = acc.get("count").and_then(Value::as_u64).unwrap_or(0) as usize;
            attributes.insert(sem.clone(), DecodedAttr { key, data, count });
        }
        let indices = if let Some(ix) = prim.get("indices").and_then(Value::as_u64) {
            let bytes = self.read_accessor_bytes(ix as usize)?;
            let acc = self.accessor(ix as usize)?;
            if acc.get("componentType").and_then(Value::as_u64) != Some(COMPONENT_U16) {
                bail!("Only 16-bit indices are supported in outfit pack");
            }
            let count = acc.get("count").and_then(Value::as_u64).unwrap_or(0) as usize;
            let mut out = Vec::with_capacity(count);
            for i in 0..count {
                let at = i * 2;
                out.push(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
            }
            Some(out)
        } else {
            None
        };
        let material = prim
            .get("material")
            .and_then(Value::as_u64)
            .map(|m| m as usize);
        Ok(DecodedPrim {
            attributes,
            indices,
            material,
            has_morphs,
            mode,
        })
    }
}

fn attribute_semantic(s: &str) -> Result<&'static str> {
    Ok(match s {
        "POSITION" => "POSITION",
        "NORMAL" => "NORMAL",
        "TANGENT" => "TANGENT",
        "TEXCOORD_0" => "TEXCOORD_0",
        "COLOR_0" => "COLOR_0",
        "JOINTS_0" => "JOINTS_0",
        "WEIGHTS_0" => "WEIGHTS_0",
        _ => bail!("Unsupported attribute {s}"),
    })
}

fn type_component_count(ty: &str) -> Result<usize> {
    Ok(match ty {
        "SCALAR" => 1,
        "VEC2" => 2,
        "VEC3" => 3,
        "VEC4" => 4,
        "MAT4" => 16,
        _ => bail!("Unsupported accessor type {ty}"),
    })
}

fn component_byte_width(component: u64) -> Result<usize> {
    Ok(match component {
        COMPONENT_FLOAT => 4,
        COMPONENT_U16 => 2,
        COMPONENT_U8 => 1,
        5125 => 4,
        _ => bail!("Unsupported component type {component}"),
    })
}

fn layout_key(prim: &DecodedPrim, include_indices: bool) -> String {
    let mut parts = Vec::new();
    parts.push(include_indices.to_string());
    let mut keys: Vec<_> = prim.attributes.keys().cloned().collect();
    keys.sort();
    for k in keys {
        let a = &prim.attributes[&k];
        parts.push(format!(
            "[\"{}\",\"{}\",{},{},{}]",
            k, a.key.ty, a.key.component, a.key.normalized, ""
        ));
    }
    serde_json::to_string(&parts).unwrap_or_default()
}

fn material_signature(doc: &Value, index: Option<usize>) -> String {
    let Some(i) = index else {
        return "null".into();
    };
    let mats = doc.get("materials").and_then(Value::as_array);
    let Some(mat) = mats.and_then(|a| a.get(i)) else {
        return format!("missing:{i}");
    };
    serde_json::to_string(mat).unwrap_or_default()
}

// --- Matrix math (row storage as gltf-rs `Transform::matrix`) ---

pub(crate) fn mat4_mul(a: &[[f32; 4]; 4], b: &[[f32; 4]; 4]) -> [[f32; 4]; 4] {
    std::array::from_fn(|c| std::array::from_fn(|r| (0..4).map(|k| a[k][r] * b[c][k]).sum()))
}

pub(crate) fn transform_point(m: &[[f32; 4]; 4], p: [f32; 3]) -> [f32; 3] {
    [
        p[0] * m[0][0] + p[1] * m[1][0] + p[2] * m[2][0] + m[3][0],
        p[0] * m[0][1] + p[1] * m[1][1] + p[2] * m[2][1] + m[3][1],
        p[0] * m[0][2] + p[1] * m[1][2] + p[2] * m[2][2] + m[3][2],
    ]
}

fn transform_direction(m: &[[f32; 4]; 4], v: [f32; 3]) -> [f32; 3] {
    let out = [
        v[0] * m[0][0] + v[1] * m[1][0] + v[2] * m[2][0],
        v[0] * m[0][1] + v[1] * m[1][1] + v[2] * m[2][1],
        v[0] * m[0][2] + v[1] * m[1][2] + v[2] * m[2][2],
    ];
    let len = (out[0] * out[0] + out[1] * out[1] + out[2] * out[2]).sqrt();
    if len > 0.0 && len.is_finite() {
        [out[0] / len, out[1] / len, out[2] / len]
    } else {
        out
    }
}

fn inverse_bind_matrix(world_row: &[[f32; 4]; 4]) -> [f32; 32] {
    let m = flatten_row_major(world_row);
    let s = m[0] * m[0] + m[1] * m[1] + m[2] * m[2];
    if !(s > 0.0 && s.is_finite()) {
        return [0.0; 32];
    }
    let mut a = [0.0_f32; 16];
    a[15] = 1.0;
    for r in 0..3 {
        for c in 0..3 {
            a[4 * c + r] = m[4 * r + c] / s;
        }
        a[12 + r] = -a[r] * m[12] - a[4 + r] * m[13] - a[8 + r] * m[14];
    }
    let mut out = [0.0_f32; 32];
    out[..16].copy_from_slice(&a);
    out
}

fn flatten_row_major(m: &[[f32; 4]; 4]) -> [f32; 16] {
    let mut out = [0.0; 16];
    for r in 0..4 {
        for c in 0..4 {
            out[4 * r + c] = m[r][c];
        }
    }
    out
}

fn uniform_scale(scale: [f32; 3]) -> Result<()> {
    let [x, y, z] = scale;
    if !(x > 0.0 && x.is_finite() && x == y && x == z) {
        bail!("Requires positive uniform scales");
    }
    Ok(())
}

// --- Rigid pack ---

fn pack_rigid(bytes: &[u8]) -> Result<PackRigidOut> {
    let (doc, bin) = parse_glb(bytes)?;
    validate_embedded_glb(&doc)?;

    let gltf = Gltf::from_slice(bytes).map_err(|e| anyhow!("Expected GLB: {e}"))?;
    let buffers = gltf
        .blob
        .as_ref()
        .map(|b| vec![b.as_slice()])
        .ok_or_else(|| anyhow!("Requires a self-contained GLB without extensions"))?;

    let scenes: Vec<_> = gltf.scenes().collect();
    if scenes.len() != 1 {
        bail!("Expected one scene with 1–64 rigid mesh nodes and no existing skins");
    }
    if gltf.skins().next().is_some() {
        bail!("Expected one scene with 1–64 rigid mesh nodes and no existing skins");
    }

    let scene0 = scenes[0].clone();
    let active = scene_active_nodes(scene0.clone())?;
    let mut mesh_nodes = Vec::new();
    for node in gltf.nodes() {
        if node.mesh().is_some() {
            if !active.contains(&node.index()) {
                bail!("Detached nodes are unsupported");
            }
            mesh_nodes.push(node.index());
        } else if !active.contains(&node.index()) {
            bail!("Detached nodes are unsupported");
        }
        let (_, _, scale) = node.transform().decomposed();
        uniform_scale(scale)?;
    }

    if mesh_nodes.is_empty() || mesh_nodes.len() > 64 {
        bail!("Expected one scene with 1–64 rigid mesh nodes and no existing skins");
    }

    validate_rigid_animations(&gltf, &buffers)?;

    let parents = parent_table(&gltf, scene0);
    let worlds: HashMap<usize, [[f32; 4]; 4]> = mesh_nodes
        .iter()
        .map(|&ni| {
            let w = world_matrix(&gltf, &parents, ni);
            (ni, w)
        })
        .collect();

    let view = GltfJsonView {
        doc: &doc,
        bin: &bin,
    };
    let mut before = 0usize;
    let mut groups: Vec<PrimGroup> = Vec::new();

    for (joint_idx, &node_i) in mesh_nodes.iter().enumerate() {
        let node = gltf.nodes().nth(node_i).unwrap();
        let mesh = node.mesh().unwrap();
        let world = worlds[&node_i];
        for prim_i in 0..mesh.primitives().count() {
            let prim_json = mesh_primitive_json(&doc, mesh.index(), prim_i)?;
            let decoded = view.decode_primitive(&prim_json)?;
            validate_rigid_primitive(&gltf, &decoded, &prim_json)?;
            before += 1;
            let transformed = transform_primitive_data(&decoded, &world, joint_idx as u16)?;
            let layout = layout_key(&transformed, transformed.indices.is_some());
            let mat_sig = material_signature(&doc, transformed.material);
            let group = groups
                .iter_mut()
                .find(|g| g.layout == layout && g.material_sig == mat_sig);
            if let Some(g) = group {
                g.parts.push(transformed);
            } else {
                groups.push(PrimGroup {
                    layout,
                    material_sig: mat_sig,
                    parts: vec![transformed],
                });
            }
        }
    }

    let mut built = OutfitBuilder::from_document(&doc, &bin)?;
    built.mesh_extras = Some(json!({"rigidJointBounds": true}));
    built.mesh_name = Some("Packed outfit".into());
    built.skin_name = Some("Rigid parts".into());
    built.start_mesh();

    let mut packed_primitives = Vec::new();
    for g in &groups {
        let merged = merge_primitives(&g.parts)?;
        packed_primitives.push(merged);
    }
    for p in packed_primitives {
        built.push_primitive(p, &doc)?;
    }

    let bind_flat: Vec<f32> = mesh_nodes
        .iter()
        .flat_map(|&ni| {
            let m = inverse_bind_matrix(&worlds[&ni]);
            m[..16].to_vec()
        })
        .collect();

    let scene_roots = scene_root_indices(&doc, 0)?;
    if scene_roots.len() == 1 {
        built.skin_skeleton = Some(scene_roots[0]);
    } else {
        let rig_root = built.add_node("Rig root".into(), None, None)?;
        for root in scene_roots {
            built.reparent_under(root, rig_root);
        }
        built.skin_skeleton = Some(rig_root);
    }

    built.set_skin_joints(&mesh_nodes, &bind_flat)?;
    let outfit_node = built.add_node("Packed outfit".into(), None, Some(built.skin_index()))?;
    built.set_node_mesh(outfit_node, built.mesh_index());
    built.scene_add_child(0, outfit_node);

    for &ni in &mesh_nodes {
        built.clear_node_mesh(ni);
    }

    let (out_doc, blob) = built.finish()?;
    let output = write_glb(&out_doc, &blob)?;
    Gltf::from_slice(&output).context("Invalid packed GLB")?;
    let clips = gltf.animations().count();
    Ok(PackRigidOut {
        bytes: output.clone(),
        stats: json!({
            "before": before,
            "after": groups.len(),
            "joints": mesh_nodes.len(),
            "clips": clips,
            "bytes": output.len(),
        }),
    })
}

fn validate_rigid_animations(gltf: &Gltf, buffers: &[&[u8]]) -> Result<()> {
    for anim in gltf.animations() {
        for channel in anim.channels() {
            let path = channel.target().property();
            if matches!(path, gltf::animation::Property::MorphTargetWeights) {
                bail!("Morph animation is unsupported");
            }
            if matches!(path, gltf::animation::Property::Scale) {
                if channel.sampler().interpolation() == Interpolation::CubicSpline {
                    bail!("Cubic scale curves are unsupported");
                }
                let reader = channel.reader(|b| buffers.get(b.index()).copied());
                if let Some(scales) = reader.read_outputs().and_then(|o| match o {
                    gltf::animation::util::ReadOutputs::Scales(s) => Some(s),
                    _ => None,
                }) {
                    for s in scales {
                        uniform_scale([s[0], s[1], s[2]])?;
                    }
                }
            }
        }
    }
    Ok(())
}

fn validate_rigid_primitive(gltf: &Gltf, prim: &DecodedPrim, raw: &Value) -> Result<()> {
    if let Some(attrs) = raw.get("attributes").and_then(Value::as_object) {
        if attrs
            .keys()
            .any(|k| k.starts_with("JOINTS_") || k.starts_with("WEIGHTS_"))
        {
            bail!("Expected normals and rigid vertices");
        }
    }
    if prim.mode != MODE_TRIANGLES {
        bail!("Only opaque or masked triangles without morphs are supported");
    }
    if prim.has_morphs {
        bail!("Only opaque or masked triangles without morphs are supported");
    }
    if !prim.attributes.contains_key("NORMAL") {
        bail!("Expected normals and rigid vertices");
    }
    if let Some(mat_i) = prim.material {
        let mat = gltf
            .materials()
            .nth(mat_i)
            .ok_or_else(|| anyhow!("Invalid material index"))?;
        if mat.alpha_mode() == AlphaMode::Blend {
            bail!("Only opaque or masked triangles without morphs are supported");
        }
    }
    Ok(())
}

struct PrimGroup {
    layout: String,
    material_sig: String,
    parts: Vec<DecodedPrim>,
}

fn transform_primitive_data(
    prim: &DecodedPrim,
    world: &[[f32; 4]; 4],
    joint: u16,
) -> Result<DecodedPrim> {
    let vert_count = prim
        .attributes
        .get("POSITION")
        .map(|a| a.count)
        .ok_or_else(|| anyhow!("Expected POSITION"))?;
    let mut out = prim.clone();
    if let Some(pos) = out.attributes.get_mut("POSITION") {
        pos.data = transform_vec3_f32(&pos.data, world, true);
    }
    if let Some(n) = out.attributes.get_mut("NORMAL") {
        n.data = transform_vec3_f32(&n.data, world, false);
    }
    if let Some(t) = out.attributes.get_mut("TANGENT") {
        t.data = transform_vec4_tangent(&t.data, world);
    }
    let mut joints = vec![0u8; vert_count * 8];
    let mut weights_f32 = vec![0u8; vert_count * 16];
    for i in 0..vert_count {
        let ji = i * 8;
        joints[ji..ji + 2].copy_from_slice(&joint.to_le_bytes());
        let wi = i * 16;
        weights_f32[wi..wi + 4].copy_from_slice(&1.0f32.to_le_bytes());
    }
    out.attributes.insert(
        "JOINTS_0".into(),
        DecodedAttr {
            key: AttrKey {
                semantic: "JOINTS_0",
                ty: "VEC4",
                component: COMPONENT_U16,
                normalized: false,
            },
            data: joints,
            count: vert_count,
        },
    );
    out.attributes.insert(
        "WEIGHTS_0".into(),
        DecodedAttr {
            key: AttrKey {
                semantic: "WEIGHTS_0",
                ty: "VEC4",
                component: COMPONENT_FLOAT,
                normalized: false,
            },
            data: weights_f32,
            count: vert_count,
        },
    );
    if let Some(ref mut idx) = out.indices {
        for v in idx {
            if *v as usize >= vert_count {
                bail!("Index out of range after rigid transform");
            }
        }
    }
    Ok(out)
}

fn transform_vec3_f32(data: &[u8], m: &[[f32; 4]; 4], position: bool) -> Vec<u8> {
    let count = data.len() / 12;
    let mut out = Vec::with_capacity(count * 12);
    for i in 0..count {
        let at = i * 12;
        let p = [
            f32::from_le_bytes(data[at..at + 4].try_into().unwrap()),
            f32::from_le_bytes(data[at + 4..at + 8].try_into().unwrap()),
            f32::from_le_bytes(data[at + 8..at + 12].try_into().unwrap()),
        ];
        let q = if position {
            transform_point(m, p)
        } else {
            transform_direction(m, p)
        };
        out.extend_from_slice(&q[0].to_le_bytes());
        out.extend_from_slice(&q[1].to_le_bytes());
        out.extend_from_slice(&q[2].to_le_bytes());
    }
    out
}

fn transform_vec4_tangent(data: &[u8], m: &[[f32; 4]; 4]) -> Vec<u8> {
    let count = data.len() / 16;
    let mut out = Vec::with_capacity(count * 16);
    for i in 0..count {
        let at = i * 16;
        let p = [
            f32::from_le_bytes(data[at..at + 4].try_into().unwrap()),
            f32::from_le_bytes(data[at + 4..at + 8].try_into().unwrap()),
            f32::from_le_bytes(data[at + 8..at + 12].try_into().unwrap()),
        ];
        let q = transform_direction(m, p);
        out.extend_from_slice(&q[0].to_le_bytes());
        out.extend_from_slice(&q[1].to_le_bytes());
        out.extend_from_slice(&q[2].to_le_bytes());
        out.push(data[at + 12]);
        out.push(data[at + 13]);
        out.push(data[at + 14]);
        out.push(data[at + 15]);
    }
    out
}

fn merge_primitives(parts: &[DecodedPrim]) -> Result<DecodedPrim> {
    if parts.is_empty() {
        bail!("Empty primitive group");
    }
    if parts.len() == 1 {
        return Ok(parts[0].clone());
    }
    let mut base = parts[0].clone();
    let mut vert_off = base
        .attributes
        .get("POSITION")
        .map(|a| a.count)
        .unwrap_or(0);
    for part in &parts[1..] {
        if part.mode != base.mode || part.material != base.material {
            bail!("Cannot merge incompatible primitives");
        }
        for (k, attr) in &part.attributes {
            let dst = base.attributes.get_mut(k).context("layout mismatch")?;
            if dst.key != attr.key {
                bail!("layout mismatch");
            }
            dst.data.extend_from_slice(&attr.data);
            dst.count += attr.count;
        }
        if let (Some(ref mut bi), Some(pi)) = (&mut base.indices, &part.indices) {
            for &ix in pi {
                let v = ix as usize + vert_off;
                if v > u16::MAX as usize {
                    bail!("Merged indices exceed 16-bit range");
                }
                bi.push(v as u16);
            }
        }
        vert_off += part
            .attributes
            .get("POSITION")
            .map(|a| a.count)
            .unwrap_or(0);
    }
    Ok(base)
}

// --- Skinned pack ---

fn pack_skinned(inputs: &[SkinnedInput]) -> Result<(Vec<u8>, Value)> {
    if inputs.len() < 2 {
        bail!("Provide at least two skinned parts");
    }
    let mut base_doc = None;
    let mut base_bin = None;
    let mut base_sig = None;
    let mut base_mesh_node = None;
    let mut groups: Vec<PrimGroup> = Vec::new();
    let mut before = 0usize;

    for input in inputs {
        let (doc, bin) = parse_glb(&input.bytes)?;
        validate_embedded_glb(&doc)?;
        let gltf = Gltf::from_slice(&input.bytes).map_err(|e| anyhow!("Expected GLB: {e}"))?;
        let rig = rig_signature(&gltf, &doc, &bin)?;
        // Joint order, bind matrices and clips are part of rig.signature.
        // Attribute accessors are rebuilt, but texture indices still refer to the first GLB.
        if let Some(base) = base_doc.as_ref() {
            let base: &Value = base;
            if doc["materials"] != base["materials"]
                || doc["textures"] != base["textures"]
                || doc["images"] != base["images"]
            {
                bail!("Incompatible material or image tables in skinned parts");
            }
            for image in doc["images"].as_array().into_iter().flatten() {
                let view = image["bufferView"]
                    .as_u64()
                    .context("Expected embedded texture")? as usize;
                let span = |d: &Value| -> Result<std::ops::Range<usize>> {
                    let v = &d["bufferViews"][view];
                    let start = v["byteOffset"].as_u64().unwrap_or_default() as usize;
                    let len = v["byteLength"].as_u64().context("Missing texture length")? as usize;
                    Ok(start..start.checked_add(len).context("Invalid texture length")?)
                };
                let bytes: &Vec<u8> = base_bin.as_ref().context("Missing base")?;
                if bin.get(span(&doc)?).context("Invalid texture")?
                    != bytes.get(span(base)?).context("Invalid base texture")?
                {
                    bail!("Incompatible texture bytes")
                }
            }
        }
        match (&base_sig, &base_doc) {
            (None, None) => {
                base_sig = Some(rig.signature);
                base_doc = Some(doc.clone());
                base_bin = Some(bin.clone());
                base_mesh_node = Some(rig.mesh_node);
            }
            (Some(sig), Some(_)) if *sig == rig.signature => {}
            _ => bail!("Incompatible hierarchy, skin or animation"),
        }
        let mesh_node = rig.mesh_node;
        let mesh_i = gltf
            .nodes()
            .nth(mesh_node)
            .and_then(|n| n.mesh().map(|m| m.index()))
            .ok_or_else(|| anyhow!("Expected one scene and one skinned mesh node per part"))?;
        let prim_count = mesh_primitive_count(&doc, mesh_i)?;
        let source_view = GltfJsonView {
            doc: &doc,
            bin: &bin,
        };
        for prim_i in 0..prim_count {
            let prim_json = mesh_primitive_json(&doc, mesh_i, prim_i)?;
            let mut decoded = source_view.decode_primitive_skinned(&prim_json)?;
            validate_skinned_primitive(&gltf, &decoded)?;
            for ix in decoded.indices.as_ref().into_iter().flatten() {
                let joints = decoded.attributes.get("JOINTS_0").context("JOINTS_0")?;
                let max_vert = joints.count;
                if *ix as usize >= max_vert {
                    bail!("Joint index out of range");
                }
            }
            colorize_primitive(&mut decoded, input.tint)?;
            before += 1;
            let layout = layout_key(&decoded, true);
            let mat_sig = material_signature(&doc, decoded.material);
            if let Some(g) = groups
                .iter_mut()
                .find(|g| g.layout == layout && g.material_sig == mat_sig)
            {
                g.parts.push(decoded);
            } else {
                groups.push(PrimGroup {
                    layout,
                    material_sig: mat_sig,
                    parts: vec![decoded],
                });
            }
        }
    }

    let doc = base_doc.ok_or_else(|| anyhow!("missing base document"))?;
    let bin = base_bin.ok_or_else(|| anyhow!("missing base buffer"))?;
    let mesh_node = base_mesh_node.ok_or_else(|| anyhow!("missing mesh node"))?;
    let mut built = OutfitBuilder::from_document(&doc, &bin)?;
    built.mesh_name = Some("Packed outfit".into());
    built.start_mesh();
    let mut packed = Vec::new();
    for g in &groups {
        packed.push(merge_primitives(&g.parts)?);
    }
    for p in packed {
        built.push_primitive(p, &doc)?;
    }
    built.set_node_mesh(mesh_node, built.mesh_index());
    let (out_doc, blob) = built.finish()?;
    let output = write_glb(&out_doc, &blob)?;
    Gltf::from_slice(&output).context("Invalid packed GLB")?;
    let clips = out_doc
        .get("animations")
        .and_then(Value::as_array)
        .map(|a| a.len())
        .unwrap_or(0);
    Ok((
        output.clone(),
        json!({
            "before": before,
            "after": groups.len(),
            "clips": clips,
            "bytes": output.len(),
        }),
    ))
}

fn validate_skinned_primitive(gltf: &Gltf, prim: &DecodedPrim) -> Result<()> {
    if prim.mode != MODE_TRIANGLES {
        bail!("Requires indexed opaque skinned triangles without morph targets");
    }
    if prim.has_morphs {
        bail!("Requires indexed opaque skinned triangles without morph targets");
    }
    if prim.indices.is_none()
        || !prim.attributes.contains_key("JOINTS_0")
        || !prim.attributes.contains_key("WEIGHTS_0")
    {
        bail!("Requires indexed opaque skinned triangles without morph targets");
    }
    if let Some(mat_i) = prim.material {
        let mat = gltf
            .materials()
            .nth(mat_i)
            .ok_or_else(|| anyhow!("Invalid material index"))?;
        if mat.alpha_mode() != AlphaMode::Opaque {
            bail!("Requires indexed opaque skinned triangles without morph targets");
        }
    }
    Ok(())
}

fn colorize_primitive(prim: &mut DecodedPrim, tint: [f32; 3]) -> Result<()> {
    let count = prim
        .attributes
        .get("POSITION")
        .map(|a| a.count)
        .ok_or_else(|| anyhow!("Expected POSITION"))?;
    let old = prim.attributes.get("COLOR_0");
    let mut colors = Vec::with_capacity(count * 16);
    for i in 0..count {
        let (r, g, b, a) = if let Some(c) = old {
            let at = i * 16;
            if c.data.len() < at + 16 {
                bail!("Invalid COLOR_0 length");
            }
            (
                f32::from_le_bytes(c.data[at..at + 4].try_into().unwrap()),
                f32::from_le_bytes(c.data[at + 4..at + 8].try_into().unwrap()),
                f32::from_le_bytes(c.data[at + 8..at + 12].try_into().unwrap()),
                f32::from_le_bytes(c.data[at + 12..at + 16].try_into().unwrap()),
            )
        } else {
            (1.0, 1.0, 1.0, 1.0)
        };
        colors.extend_from_slice(&(r * tint[0]).to_le_bytes());
        colors.extend_from_slice(&(g * tint[1]).to_le_bytes());
        colors.extend_from_slice(&(b * tint[2]).to_le_bytes());
        colors.extend_from_slice(&a.to_le_bytes());
    }
    prim.attributes.insert(
        "COLOR_0".into(),
        DecodedAttr {
            key: AttrKey {
                semantic: "COLOR_0",
                ty: "VEC4",
                component: COMPONENT_FLOAT,
                normalized: false,
            },
            data: colors,
            count,
        },
    );
    Ok(())
}

struct RigSig {
    signature: String,
    mesh_node: usize,
}

fn rig_signature(gltf: &Gltf, doc: &Value, bin: &[u8]) -> Result<RigSig> {
    let scenes: Vec<_> = gltf.scenes().collect();
    if scenes.len() != 1 {
        bail!("Expected one scene and one skinned mesh node per part");
    }
    let scene = scenes[0].clone();
    let meshes: Vec<_> = gltf
        .nodes()
        .filter(|n| n.mesh().is_some())
        .map(|n| n.index())
        .collect();
    if meshes.len() != 1 {
        bail!("Expected one scene and one skinned mesh node per part");
    }
    let mesh_node = meshes[0];
    let node = gltf.nodes().nth(mesh_node).unwrap();
    let skin = node
        .skin()
        .ok_or_else(|| anyhow!("Expected one scene and one skinned mesh node per part"))?;
    let active = scene_active_nodes(scene.clone())?;
    if !active.contains(&mesh_node) || skin.joints().any(|j| !active.contains(&j.index())) {
        bail!("Detached mesh or joint");
    }

    let node_index = |ni: usize| ni;
    let roots: Vec<usize> = scene.nodes().map(|n| node_index(n.index())).collect();

    let mut nodes_payload = Vec::new();
    for n in gltf.nodes() {
        let ni = n.index();
        let (t, r, s) = n.transform().decomposed();
        let children: Vec<usize> = n.children().map(|c| c.index()).collect();
        let name = if ni == mesh_node {
            ""
        } else {
            n.name().unwrap_or("")
        };
        nodes_payload.push(json!([name, t, r, s, children]));
    }

    let joints: Vec<usize> = skin.joints().map(|j| j.index()).collect();
    let skeleton = skin.skeleton().map(|n| n.index()).unwrap_or(0);
    let bind = match skin.inverse_bind_matrices() {
        Some(acc) => accessor_data_tuple(doc, bin, acc.index())?,
        None => Value::Null,
    };

    let mut clips = Vec::new();
    for anim in gltf.animations() {
        let mut channels = Vec::new();
        for ch in anim.channels() {
            let target = ch.target().node().index();
            let path = animation_path(ch.target().property());
            let sampler = ch.sampler();
            let interp = animation_interpolation(sampler.interpolation());
            let input = accessor_data_tuple(doc, bin, sampler.input().index())?;
            let output = accessor_data_tuple(doc, bin, sampler.output().index())?;
            channels.push(json!([target, path, interp, input, output]));
        }
        clips.push(json!([anim.name().unwrap_or(""), channels]));
    }

    let signature = serde_json::to_string(&json!({
        "roots": roots,
        "mesh": mesh_node,
        "nodes": nodes_payload,
        "joints": joints,
        "skeleton": skeleton,
        "bind": bind,
        "clips": clips,
    }))?;
    Ok(RigSig {
        signature,
        mesh_node,
    })
}

fn animation_path(p: gltf::animation::Property) -> &'static str {
    match p {
        gltf::animation::Property::Translation => "translation",
        gltf::animation::Property::Rotation => "rotation",
        gltf::animation::Property::Scale => "scale",
        gltf::animation::Property::MorphTargetWeights => "weights",
    }
}

fn animation_interpolation(i: Interpolation) -> &'static str {
    match i {
        Interpolation::Linear => "LINEAR",
        Interpolation::Step => "STEP",
        Interpolation::CubicSpline => "CUBICSPLINE",
    }
}

fn accessor_data_tuple(doc: &Value, bin: &[u8], index: usize) -> Result<Value> {
    let view = GltfJsonView { doc, bin };
    let acc = view.accessor(index)?;
    let ty = acc.get("type").and_then(Value::as_str).unwrap_or("");
    let component = acc
        .get("componentType")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let normalized = acc
        .get("normalized")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let data = view.read_accessor_bytes(index)?;
    let arr: Vec<u64> = data.iter().map(|b| u64::from(*b)).collect();
    Ok(json!([ty, component, normalized, arr]))
}

// --- Scene graph helpers ---

fn parent_table(gltf: &Gltf, scene: Scene<'_>) -> Vec<Option<usize>> {
    let n = gltf.nodes().count();
    let mut parents = vec![None; n];
    for root in scene.nodes() {
        fill_parents(root, None, &mut parents);
    }
    parents
}

fn fill_parents(node: gltf::Node<'_>, parent: Option<usize>, parents: &mut [Option<usize>]) {
    parents[node.index()] = parent;
    for child in node.children() {
        fill_parents(child, Some(node.index()), parents);
    }
}

fn world_matrix(gltf: &Gltf, parents: &[Option<usize>], node_i: usize) -> [[f32; 4]; 4] {
    let node = gltf.nodes().nth(node_i).unwrap();
    let local = node.transform().matrix();
    if let Some(p) = parents[node_i] {
        mat4_mul(&world_matrix(gltf, parents, p), &local)
    } else {
        local
    }
}

fn scene_active_nodes(scene: Scene<'_>) -> Result<HashSet<usize>> {
    let mut active = HashSet::new();
    let mut stack: Vec<_> = scene.nodes().collect();
    while let Some(n) = stack.pop() {
        active.insert(n.index());
        stack.extend(n.children());
    }
    Ok(active)
}

fn scene_root_indices(doc: &Value, scene: usize) -> Result<Vec<usize>> {
    let nodes = doc
        .get("scenes")
        .and_then(Value::as_array)
        .and_then(|s| s.get(scene))
        .and_then(|s| s.get("nodes"))
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Invalid scene"))?;
    Ok(nodes
        .iter()
        .filter_map(Value::as_u64)
        .map(|n| n as usize)
        .collect())
}

fn mesh_primitive_count(doc: &Value, mesh: usize) -> Result<usize> {
    doc.get("meshes")
        .and_then(Value::as_array)
        .and_then(|m| m.get(mesh))
        .and_then(|m| m.get("primitives"))
        .and_then(Value::as_array)
        .map(|p| p.len())
        .ok_or_else(|| anyhow!("Invalid mesh"))
}

fn mesh_primitive_json(doc: &Value, mesh: usize, prim: usize) -> Result<Value> {
    doc.get("meshes")
        .and_then(Value::as_array)
        .and_then(|m| m.get(mesh))
        .and_then(|m| m.get("primitives"))
        .and_then(Value::as_array)
        .and_then(|p| p.get(prim))
        .cloned()
        .ok_or_else(|| anyhow!("Invalid mesh primitive"))
}

// --- Document builder ---

struct OutfitBuilder {
    doc: Value,
    bin: Vec<u8>,
    accessors: Vec<Value>,
    buffer_views: Vec<Value>,
    meshes: Vec<Value>,
    nodes: Vec<Value>,
    skins: Vec<Value>,
    materials: Vec<Value>,
    skin_skeleton: Option<usize>,
    mesh_name: Option<String>,
    mesh_extras: Option<Value>,
    skin_name: Option<String>,
}

impl OutfitBuilder {
    fn from_document(source: &Value, bin: &[u8]) -> Result<Self> {
        Ok(Self {
            doc: source.clone(),
            bin: bin.to_vec(),
            accessors: source
                .get("accessors")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            buffer_views: source
                .get("bufferViews")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            meshes: source
                .get("meshes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            nodes: source
                .get("nodes")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            skins: source
                .get("skins")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            materials: source
                .get("materials")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default(),
            skin_skeleton: None,
            mesh_name: None,
            mesh_extras: None,
            skin_name: None,
        })
    }

    fn start_mesh(&mut self) {
        self.meshes.clear();
        if self.meshes.is_empty() {
            let mut mesh = Map::new();
            if let Some(name) = self.mesh_name.clone() {
                mesh.insert("name".into(), json!(name));
            }
            if let Some(ex) = self.mesh_extras.clone() {
                mesh.insert("extras".into(), ex);
            }
            mesh.insert("primitives".into(), json!([]));
            self.meshes.push(Value::Object(mesh));
        }
    }

    fn mesh_index(&self) -> usize {
        if self.meshes.is_empty() {
            0
        } else {
            self.meshes.len() - 1
        }
    }

    fn skin_index(&self) -> usize {
        self.skins.len().saturating_sub(1)
    }

    fn append_bytes(&mut self, data: &[u8]) -> usize {
        let start = self.bin.len();
        self.bin.extend_from_slice(data);
        let pad = padded(data.len()) - data.len();
        self.bin.extend(std::iter::repeat_n(0u8, pad));
        start
    }

    fn push_accessor(&mut self, data: &[u8], ty: &str, component: u64, count: usize) -> usize {
        let offset = self.append_bytes(data);
        let bv = self.buffer_views.len();
        self.buffer_views.push(json!({
            "buffer": 0,
            "byteOffset": offset,
            "byteLength": data.len(),
        }));
        let acc = self.accessors.len();
        self.accessors.push(json!({
            "bufferView": bv,
            "componentType": component,
            "count": count,
            "type": ty,
        }));
        acc
    }

    fn push_primitive(&mut self, prim: DecodedPrim, _source_doc: &Value) -> Result<()> {
        let mut attrs = Map::new();
        let mut keys: Vec<_> = prim.attributes.keys().cloned().collect();
        keys.sort();
        for k in keys {
            let a = &prim.attributes[&k];
            let acc = self.push_accessor(&a.data, a.key.ty, a.key.component, a.count);
            if a.key.normalized {
                self.accessors[acc]["normalized"] = json!(true);
            }
            if k == "POSITION" {
                if a.key.ty != "VEC3"
                    || a.key.component != COMPONENT_FLOAT
                    || a.count == 0
                    || a.data.len() != 12 * a.count
                {
                    bail!("Expected float VEC3 positions");
                }
                let mut lo = [f32::INFINITY; 3];
                let mut hi = [f32::NEG_INFINITY; 3];
                for (n, bytes) in a.data.as_chunks::<4>().0.iter().enumerate() {
                    let v = f32::from_le_bytes(*bytes);
                    if !v.is_finite() {
                        bail!("Invalid packed position")
                    }
                    lo[n % 3] = lo[n % 3].min(v);
                    hi[n % 3] = hi[n % 3].max(v);
                }
                self.accessors[acc]["min"] = json!(lo);
                self.accessors[acc]["max"] = json!(hi);
            }
            attrs.insert(k, json!(acc));
        }
        let indices = if let Some(ix) = prim.indices {
            let mut bytes = Vec::with_capacity(ix.len() * 2);
            for i in &ix {
                bytes.extend_from_slice(&i.to_le_bytes());
            }
            Some(self.push_accessor(&bytes, "SCALAR", COMPONENT_U16, ix.len()))
        } else {
            None
        };
        let mut prim_json = Map::new();
        prim_json.insert("attributes".into(), Value::Object(attrs));
        prim_json.insert("mode".into(), json!(MODE_TRIANGLES));
        if let Some(i) = indices {
            prim_json.insert("indices".into(), json!(i));
        }
        if let Some(m) = prim.material {
            prim_json.insert("material".into(), json!(m));
        }
        if self.meshes.is_empty() {
            self.start_mesh();
        }
        let mesh = self.meshes.last_mut().unwrap();
        let prims = mesh
            .get_mut("primitives")
            .and_then(Value::as_array_mut)
            .unwrap();
        prims.push(Value::Object(prim_json));
        Ok(())
    }

    fn set_skin_joints(&mut self, joints: &[usize], bind_flat: &[f32]) -> Result<()> {
        let mut bytes = Vec::with_capacity(bind_flat.len() * 4);
        for f in bind_flat {
            bytes.extend_from_slice(&f.to_le_bytes());
        }
        let acc = self.push_accessor(&bytes, "MAT4", COMPONENT_FLOAT, joints.len());
        let mut skin = Map::new();
        if let Some(name) = self.skin_name.take() {
            skin.insert("name".into(), json!(name));
        }
        skin.insert("joints".into(), json!(joints));
        skin.insert("inverseBindMatrices".into(), json!(acc));
        if let Some(sk) = self.skin_skeleton {
            skin.insert("skeleton".into(), json!(sk));
        }
        self.skins.push(Value::Object(skin));
        Ok(())
    }

    fn add_node(
        &mut self,
        name: String,
        mesh: Option<usize>,
        skin: Option<usize>,
    ) -> Result<usize> {
        let mut n = Map::new();
        n.insert("name".into(), json!(name));
        if let Some(m) = mesh {
            n.insert("mesh".into(), json!(m));
        }
        if let Some(s) = skin {
            n.insert("skin".into(), json!(s));
        }
        let idx = self.nodes.len();
        self.nodes.push(Value::Object(n));
        Ok(idx)
    }

    fn set_node_mesh(&mut self, node: usize, mesh: usize) {
        if let Some(n) = self.nodes.get_mut(node).and_then(Value::as_object_mut) {
            n.insert("mesh".into(), json!(mesh));
        }
    }

    fn clear_node_mesh(&mut self, node: usize) {
        if let Some(n) = self.nodes.get_mut(node).and_then(Value::as_object_mut) {
            n.remove("mesh");
        }
    }

    fn reparent_under(&mut self, child: usize, parent: usize) {
        if let Some(p) = self.nodes.get_mut(parent).and_then(Value::as_object_mut) {
            let entry = p.entry("children").or_insert(json!([]));
            if let Some(arr) = entry.as_array_mut() {
                arr.push(json!(child));
            }
        }
        if let Some(scene) = self.doc.get_mut("scenes").and_then(Value::as_array_mut) {
            if let Some(s) = scene.get_mut(0).and_then(Value::as_object_mut) {
                if let Some(nodes) = s.get_mut("nodes").and_then(Value::as_array_mut) {
                    nodes.retain(|v| v.as_u64() != Some(child as u64));
                }
            }
        }
    }

    fn scene_add_child(&mut self, scene: usize, node: usize) {
        if let Some(scenes) = self.doc.get_mut("scenes").and_then(Value::as_array_mut) {
            if let Some(s) = scenes.get_mut(scene).and_then(Value::as_object_mut) {
                let entry = s.entry("nodes").or_insert(json!([]));
                if let Some(arr) = entry.as_array_mut() {
                    arr.push(json!(node));
                }
            }
        }
    }

    fn finish(mut self) -> Result<(Value, Vec<u8>)> {
        if let Some(obj) = self.doc.as_object_mut() {
            obj.insert("accessors".into(), Value::Array(self.accessors));
            obj.insert("bufferViews".into(), Value::Array(self.buffer_views));
            obj.insert("meshes".into(), Value::Array(self.meshes));
            obj.insert("nodes".into(), Value::Array(self.nodes));
            if !self.skins.is_empty() {
                obj.insert("skins".into(), Value::Array(self.skins));
            }
            if !self.materials.is_empty() {
                obj.insert("materials".into(), Value::Array(self.materials));
            }
            obj.insert("buffers".into(), json!([{"byteLength": self.bin.len()}]));
        }
        Ok((self.doc, self.bin))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::sha;
    use crate::project::Project;
    use serde_json::json;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    fn rigid_fixture_glb() -> Vec<u8> {
        let mut bin = Vec::new();
        for v in [
            0.0f32, 0.0, 0.0, //
            1.0, 0.0, 0.0, //
            0.0, 1.0, 0.0,
        ] {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        for v in [0.0f32, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0] {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        bin.extend_from_slice(&0u16.to_le_bytes());
        bin.extend_from_slice(&1u16.to_le_bytes());
        bin.extend_from_slice(&2u16.to_le_bytes());
        while bin.len() % 4 != 0 {
            bin.push(0);
        }
        let doc = json!({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [
                {"name": "root", "translation": [1.0, 2.0, 3.0], "scale": [2.0, 2.0, 2.0], "children": [1]},
                {"name": "a", "mesh": 0, "children": [2]},
                {"name": "b", "mesh": 0, "translation": [1.0, 0.0, 0.0], "rotation": [0.0, 0.0, 0.70710677, 0.70710677]}
            ],
            "meshes": [{
                "primitives": [{
                    "attributes": {"POSITION": 0, "NORMAL": 1},
                    "indices": 2,
                    "mode": 4,
                    "material": 0
                }]
            }],
            "materials": [{"name": "red", "pbrMetallicRoughness": {"baseColorFactor": [1.0, 0.0, 0.0, 1.0]}}],
            "accessors": [
                {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3","min":[0,0,0],"max":[1,1,0]},
                {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "byteOffset": 36},
                {"bufferView": 0, "componentType": 5123, "count": 3, "type": "SCALAR", "byteOffset": 72}
            ],
            "bufferViews": [{"buffer": 0, "byteLength": 78}],
            "buffers": [{"byteLength": 78}],
            "animations": [{
                "name": "move",
                "channels": [{"sampler": 0, "target": {"node": 2, "path": "translation"}}],
                "samplers": [{"input": 3, "output": 4, "interpolation": "LINEAR"}]
            }]
        });
        let mut doc2 = doc.clone();
        let times: Vec<u8> = [0.0f32, 1.0].iter().flat_map(|f| f.to_le_bytes()).collect();
        let trans: Vec<u8> = [1.0f32, 0.0, 0.0, 2.0, 0.0, 0.0]
            .iter()
            .flat_map(|f| f.to_le_bytes())
            .collect();
        bin.extend_from_slice(&times);
        bin.extend_from_slice(&trans);
        doc2.as_object_mut().unwrap().insert(
            "accessors".into(),
            json!([
                {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3","min":[0,0,0],"max":[1,1,0]},
                {"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3", "byteOffset": 36},
                {"bufferView": 0, "componentType": 5123, "count": 3, "type": "SCALAR", "byteOffset": 72},
                {"bufferView": 0, "componentType": 5126, "count": 2, "type": "SCALAR", "byteOffset": 78},
                {"bufferView": 0, "componentType": 5126, "count": 2, "type": "VEC3", "byteOffset": 86}
            ]),
        );
        doc2.as_object_mut().unwrap().insert(
            "bufferViews".into(),
            json!([{"buffer": 0, "byteLength": 110}]),
        );
        doc2.as_object_mut()
            .unwrap()
            .insert("buffers".into(), json!([{"byteLength": 110}]));
        write_glb(&doc2, &bin).expect("fixture glb")
    }

    #[test]
    fn rigid_pack_stats_and_skin() -> Result<()> {
        let input = rigid_fixture_glb();
        let out = pack_rigid(&input)?;
        assert_eq!(out.stats["before"], 2);
        assert_eq!(out.stats["after"], 1);
        assert_eq!(out.stats["joints"], 2);
        assert_eq!(out.stats["clips"], 1);
        let gltf = Gltf::from_slice(&out.bytes)?;
        assert_eq!(gltf.skins().count(), 1);
        let skin = gltf.skins().next().unwrap();
        assert_eq!(skin.joints().count(), 2);
        let mesh = gltf.meshes().next().unwrap().primitives().next().unwrap();
        let readers = mesh.reader(|_| gltf.blob.as_deref());
        let joints = readers.read_joints(0).expect("joints");
        let positions = readers.read_positions().expect("positions");
        assert_eq!(positions.count(), 6);
        assert_eq!(joints.into_u16().count(), 6);
        Ok(())
    }

    #[test]
    fn rigid_rejects_non_uniform_scale() {
        let mut bytes = rigid_fixture_glb();
        let mut doc = glb_json(&bytes).unwrap();
        doc["nodes"][2]["scale"] = json!([1.0, 2.0, 1.0]);
        bytes = write_glb(&doc, &parse_glb(&bytes).unwrap().1).unwrap();
        let err = pack_rigid(&bytes).unwrap_err().to_string();
        assert!(err.contains("uniform"), "{err}");
    }

    #[test]
    fn rigid_rejects_second_pack() {
        let once = pack_rigid(&rigid_fixture_glb()).unwrap().bytes;
        let err = pack_rigid(&once).unwrap_err().to_string();
        assert!(err.contains("skins"), "{err}");
    }

    #[test]
    fn pack_writes_new_file() -> Result<()> {
        let (_dir, p) = temp_project();
        let _lock = p.lock()?;
        let glb = rigid_fixture_glb();
        p.write("parts/in.glb", &glb)?;
        let result = pack(
            &p,
            &json!({
                "path": "parts/in.glb",
                "output": "parts/out.glb"
            }),
            false,
        )?;
        assert_eq!(result["output"], "parts/out.glb");
        assert!(p.resolve("parts/out.glb")?.try_exists()?);
        let reread = p.read("parts/out.glb")?;
        assert_eq!(sha(&reread), sha(&pack_rigid(&glb)?.bytes));
        Ok(())
    }

    #[test]
    fn pack_refuses_overwrite() -> Result<()> {
        let (_dir, p) = temp_project();
        let _lock = p.lock()?;
        p.write("parts/in.glb", &rigid_fixture_glb())?;
        p.write("parts/out.glb", b"existing")?;
        let err = pack(
            &p,
            &json!({"path": "parts/in.glb", "output": "parts/out.glb"}),
            false,
        )
        .unwrap_err();
        assert!(err.to_string().contains("overwrite"));
        Ok(())
    }

    #[test]
    fn skinned_requires_two_parts() -> Result<()> {
        let (_dir, p) = temp_project();
        let _lock = p.lock()?;
        p.write("a.glb", &rigid_fixture_glb())?;
        let err = pack(
            &p,
            &json!({
                "parts": [{"path": "a.glb"}],
                "output": "out.glb"
            }),
            true,
        )
        .unwrap_err();
        assert!(err.to_string().contains("two skinned"));
        Ok(())
    }

    #[test]
    fn rejects_external_gltf_images() {
        let doc = json!({
            "asset": {"version": "2.0"},
            "buffers": [{"uri": "x.bin", "byteLength": 3}],
            "bufferViews": [{"buffer": 0, "byteLength": 3}]
        });
        let bytes = write_glb(&doc, &[1, 2, 3]).unwrap();
        let err = pack_rigid(&bytes).unwrap_err().to_string();
        assert!(err.contains("self-contained"), "{err}");
    }
}
