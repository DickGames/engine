//! Scene atlas quality probe (port of `tools/probe-bake.mjs` `inspectAtlas`).
//!
//! Host parses the receiver GLB and entity transforms; `uv-atlas.mjs` scores UV islands.
use crate::{common, outfit, project::Project, scene3, trusted};
use anyhow::{bail, ensure, Context, Result};
use gltf::material::AlphaMode;
use gltf::mesh::Mode;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

/// Inspect secondary-UV atlas quality for one composed-scene receiver.
///
/// `path` is the project-relative scene path; `scene` is already composed.
/// `request` is `{receiver, resolution?}` matching CLI/MCP `atlas`.
pub fn inspect(p: &Project, path: &str, scene: &Value, request: &Value) -> Result<Value> {
    common::source_path(path)?;
    let receiver = request
        .get("receiver")
        .and_then(Value::as_str)
        .context("Expected GLB atlas receiver")?;
    let n = resolution(scene, receiver, request)?;
    let entities = entity_map(scene)?;
    let mesh = entities
        .get(receiver)
        .copied()
        .with_context(|| format!("Expected GLB atlas receiver: {receiver}"))?;
    ensure!(
        mesh.get("asset").and_then(Value::as_str).is_some(),
        "Expected GLB atlas receiver: {receiver}"
    );
    let faces = atlas_faces(p, path, mesh, &entities)?;
    let data = json!({ "faces": faces, "n": n });
    let mut quality = trusted::evaluate(
        &[("atlas.mjs", include_bytes!("../../uv-atlas.mjs"))],
        &data,
        r#"(async()=>{const {atlasQuality}=await import('/atlas.mjs');const data=await(await fetch('/input.json')).json();return atlasQuality(data.faces,data.n)})()"#,
    )?;
    let map = quality
        .as_object_mut()
        .context("atlasQuality returned a non-object")?;
    map.insert("receiver".into(), json!(receiver));
    Ok(quality)
}

fn resolution(scene: &Value, receiver: &str, request: &Value) -> Result<u64> {
    if let Some(raw) = request.get("resolution") {
        if !raw.is_null() {
            let n = json_integer(raw).context("Expected atlas resolution 2..16")?;
            ensure!((2..=16).contains(&n), "Expected atlas resolution 2..16");
            return Ok(n);
        }
    }
    let env = scene
        .pointer("/lighting/environment")
        .unwrap_or(&Value::Null);
    let mapped = |m: &Value| -> Result<Option<u64>> {
        if m.get("receiver").and_then(Value::as_str) != Some(receiver) {
            return Ok(None);
        }
        let Some(raw) = m.get("resolution") else {
            return Ok(None);
        };
        let n = json_integer(raw).context("Expected atlas resolution 2..16")?;
        ensure!((2..=16).contains(&n), "Expected atlas resolution 2..16");
        Ok(Some(n))
    };
    if let Some(m) = env.get("lightmap") {
        if let Some(n) = mapped(m)? {
            return Ok(n);
        }
    }
    for m in env
        .get("lightmaps")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        if let Some(n) = mapped(m)? {
            return Ok(n);
        }
    }
    Ok(16)
}

fn json_integer(v: &Value) -> Option<u64> {
    if let Some(n) = v.as_u64() {
        return Some(n);
    }
    if let Some(n) = v.as_i64() {
        if n >= 0 {
            return Some(n as u64);
        }
    }
    if let Some(f) = v.as_f64() {
        if f.fract() == 0.0 && (0.0..((u64::MAX as f64) + 1.0)).contains(&f) {
            return Some(f as u64);
        }
    }
    None
}

fn entity_map(scene: &Value) -> Result<HashMap<&str, &Value>> {
    let mut out = HashMap::new();
    for entity in scene
        .get("entities")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let id = entity
            .get("id")
            .and_then(Value::as_str)
            .context("scene entity id")?;
        ensure!(
            out.insert(id, entity).is_none(),
            "Duplicate entity id: {id}"
        );
    }
    Ok(out)
}

fn atlas_faces(
    p: &Project,
    path: &str,
    entity: &Value,
    entities: &HashMap<&str, &Value>,
) -> Result<Vec<Value>> {
    let chain = parent_chain(entity, entities)?;
    let world = |local: [f32; 3]| -> [f32; 3] {
        chain
            .iter()
            .fold(local, |point, e| entity_transform(e, point))
    };
    let tint = color3(entity.get("color"), [1.0, 1.0, 1.0]);
    let asset = entity
        .get("asset")
        .and_then(Value::as_str)
        .context("Expected GLB atlas receiver")?;
    let name = scene3::source_from(path, asset)?;
    ensure!(
        name.starts_with("assets/") && name.ends_with(".glb"),
        "Probe requires a project GLB"
    );
    let bytes = p.read(&name)?;
    glb_atlas_faces(&bytes, &name, tint, world)
}

fn parent_chain<'a>(
    entity: &'a Value,
    entities: &HashMap<&str, &'a Value>,
) -> Result<Vec<&'a Value>> {
    let mut chain = Vec::new();
    let mut seen = HashSet::new();
    let mut current = Some(entity);
    while let Some(e) = current {
        let id = e.get("id").and_then(Value::as_str).unwrap_or("?");
        ensure!(seen.insert(id), "Cyclic probe geometry");
        if let Some(body) = e.get("body") {
            let kind = body.get("kind").and_then(Value::as_str).unwrap_or("");
            ensure!(
                matches!(kind, "fixed" | "static"),
                "Probe requires static geometry: {id}"
            );
        }
        chain.push(e);
        current = e
            .get("parent")
            .and_then(Value::as_str)
            .and_then(|pid| entities.get(pid).copied());
    }
    Ok(chain)
}

fn entity_transform(entity: &Value, p: [f32; 3]) -> [f32; 3] {
    let scale = vec3(entity.get("scale"), [1.0, 1.0, 1.0]);
    let position = vec3(entity.get("position"), [0.0, 0.0, 0.0]);
    let q = quat(entity.get("rotation"));
    let v = [p[0] * scale[0], p[1] * scale[1], p[2] * scale[2]];
    let t = scale3(cross([q[0], q[1], q[2]], v), 2.0);
    let u = cross([q[0], q[1], q[2]], t);
    [
        position[0] + v[0] + q[3] * t[0] + u[0],
        position[1] + v[1] + q[3] * t[1] + u[1],
        position[2] + v[2] + q[3] * t[2] + u[2],
    ]
}

fn glb_atlas_faces(
    bytes: &[u8],
    name: &str,
    tint: [f32; 3],
    world: impl Fn([f32; 3]) -> [f32; 3],
) -> Result<Vec<Value>> {
    let doc = gltf::Gltf::from_slice(bytes).with_context(|| format!("Expected GLB: {name}"))?;
    let blob = doc
        .blob
        .as_deref()
        .with_context(|| format!("Missing GLB binary: {name}"))?;
    let scene = doc
        .default_scene()
        .or_else(|| doc.scenes().next())
        .with_context(|| format!("Missing GLB scene: {name}"))?;
    ensure!(
        doc.animations().next().is_none(),
        "Animated atlas receiver: {name}"
    );
    let identity = [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ];
    let mut stack: Vec<_> = scene.nodes().map(|n| (n, identity)).collect();
    let mut visited = HashSet::new();
    let mut faces = Vec::new();
    while let Some((node, parent)) = stack.pop() {
        ensure!(visited.insert(node.index()), "Repeated model node");
        ensure!(node.skin().is_none(), "Skinned probe occluder: {name}");
        let matrix = outfit::mat4_mul(&parent, &node.transform().matrix());
        stack.extend(node.children().map(|n| (n, matrix)));
        let Some(mesh) = node.mesh() else { continue };
        for part in mesh.primitives() {
            ensure!(
                part.mode() == Mode::Triangles,
                "Probe requires triangles: {name}"
            );
            if part.morph_targets().next().is_some() {
                bail!("Atlas requires opaque static primitives: {name}");
            }
            let mat = part.material();
            if mat.alpha_mode() != AlphaMode::Opaque {
                bail!("Atlas requires opaque static primitives: {name}");
            }
            let color = mul3(
                tint,
                [
                    mat.pbr_metallic_roughness().base_color_factor()[0],
                    mat.pbr_metallic_roughness().base_color_factor()[1],
                    mat.pbr_metallic_roughness().base_color_factor()[2],
                ],
            );
            let reader = part.reader(|b| (b.index() == 0).then_some(blob));
            let positions: Vec<[f32; 3]> = reader
                .read_positions()
                .with_context(|| format!("Missing POSITION: {name}"))?
                .collect();
            let uvs: Vec<[f32; 2]> = reader
                .read_tex_coords(1)
                .with_context(|| format!("Missing TEXCOORD_1: {name}"))?
                .into_f32()
                .collect();
            ensure!(
                uvs.len() == positions.len(),
                "Invalid TEXCOORD_1 count: {name}"
            );
            let indices: Vec<u32> = match reader.read_indices() {
                Some(i) => i.into_u32().collect(),
                None => (0..positions.len() as u32).collect(),
            };
            ensure!(
                !indices.is_empty() && indices.len().is_multiple_of(3),
                "Probe requires triangles: {name}"
            );
            for tri in indices.as_chunks::<3>().0 {
                let corners = [
                    world(outfit::transform_point(
                        &matrix,
                        *positions
                            .get(tri[0] as usize)
                            .context("Invalid vertex index")?,
                    )),
                    world(outfit::transform_point(
                        &matrix,
                        *positions
                            .get(tri[1] as usize)
                            .context("Invalid vertex index")?,
                    )),
                    world(outfit::transform_point(
                        &matrix,
                        *positions
                            .get(tri[2] as usize)
                            .context("Invalid vertex index")?,
                    )),
                ];
                let uv = [
                    *uvs.get(tri[0] as usize).context("Invalid UV index")?,
                    *uvs.get(tri[1] as usize).context("Invalid UV index")?,
                    *uvs.get(tri[2] as usize).context("Invalid UV index")?,
                ];
                if let Some(face) = triangle_face(corners, uv, color) {
                    faces.push(face);
                }
            }
        }
    }
    Ok(faces)
}

fn triangle_face(corners: [[f32; 3]; 3], uv: [[f32; 2]; 3], color: [f32; 3]) -> Option<Value> {
    let a = corners[0];
    let b = corners[1];
    let c = corners[2];
    let u = sub(b, a);
    let v = sub(c, a);
    let n = cross(u, v);
    let len2 = dot(n, n);
    if len2 < 1e-18 {
        return None;
    }
    let n = scale3(n, 1.0 / len2.sqrt());
    let color = [
        color[0].clamp(0.0, 1.0),
        color[1].clamp(0.0, 1.0),
        color[2].clamp(0.0, 1.0),
    ];
    Some(json!({
        "a": a,
        "u": u,
        "v": v,
        "n": n,
        "color": color,
        "lo": [
            a[0].min(b[0]).min(c[0]),
            a[1].min(b[1]).min(c[1]),
            a[2].min(b[2]).min(c[2]),
        ],
        "hi": [
            a[0].max(b[0]).max(c[0]),
            a[1].max(b[1]).max(c[1]),
            a[2].max(b[2]).max(c[2]),
        ],
        "corners": corners,
        "uv": uv,
    }))
}

fn vec3(v: Option<&Value>, default: [f32; 3]) -> [f32; 3] {
    let Some(arr) = v.and_then(Value::as_array) else {
        return default;
    };
    if arr.len() != 3 {
        return default;
    }
    let mut out = default;
    for i in 0..3 {
        if let Some(n) = arr[i].as_f64() {
            out[i] = n as f32;
        }
    }
    out
}

fn quat(v: Option<&Value>) -> [f32; 4] {
    let Some(arr) = v.and_then(Value::as_array) else {
        return [0.0, 0.0, 0.0, 1.0];
    };
    if arr.len() != 4 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    let mut out = [0.0, 0.0, 0.0, 1.0];
    for i in 0..4 {
        if let Some(n) = arr[i].as_f64() {
            out[i] = n as f32;
        }
    }
    out
}

fn color3(v: Option<&Value>, default: [f32; 3]) -> [f32; 3] {
    let Some(arr) = v.and_then(Value::as_array) else {
        return default;
    };
    if arr.len() < 3 {
        return default;
    }
    let mut out = default;
    for i in 0..3 {
        if let Some(n) = arr[i].as_f64() {
            out[i] = n as f32;
        }
    }
    out
}

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn scale3(a: [f32; 3], t: f32) -> [f32; 3] {
    [a[0] * t, a[1] * t, a[2] * t]
}

fn mul3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] * b[0], a[1] * b[1], a[2] * b[2]]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import::write_glb;
    use serde_json::json;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    fn triangle_glb(with_uv1: bool, animated: bool) -> Vec<u8> {
        let mut bin = Vec::new();
        for v in [
            0.0f32, 0.0, 0.0, //
            1.0, 0.0, 0.0, //
            0.0, 0.0, 1.0,
        ] {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        let pos_len = bin.len();
        if with_uv1 {
            for v in [0.0f32, 0.0, 1.0, 0.0, 0.0, 1.0] {
                bin.extend_from_slice(&v.to_le_bytes());
            }
        }
        let uv_len = bin.len() - pos_len;
        bin.extend_from_slice(&0u16.to_le_bytes());
        bin.extend_from_slice(&1u16.to_le_bytes());
        bin.extend_from_slice(&2u16.to_le_bytes());
        while !bin.len().is_multiple_of(4) {
            bin.push(0);
        }
        let mut attributes = json!({ "POSITION": 0 });
        let mut accessors = json!([
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
                "max": [1.0, 0.0, 1.0],
                "min": [0.0, 0.0, 0.0]
            },
            {
                "bufferView": if with_uv1 { 2 } else { 1 },
                "componentType": 5123,
                "count": 3,
                "type": "SCALAR",
                "max": [2],
                "min": [0]
            }
        ]);
        let mut buffer_views = json!([
            {"buffer": 0, "byteOffset": 0, "byteLength": pos_len},
            {"buffer": 0, "byteOffset": pos_len + uv_len, "byteLength": 6}
        ]);
        if with_uv1 {
            attributes["TEXCOORD_1"] = json!(2);
            accessors.as_array_mut().unwrap().push(json!({
                "bufferView": 1,
                "componentType": 5126,
                "count": 3,
                "type": "VEC2"
            }));
            buffer_views.as_array_mut().unwrap().insert(
                1,
                json!({"buffer": 0, "byteOffset": pos_len, "byteLength": uv_len}),
            );
        }
        let mut doc = json!({
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"mesh": 0}],
            "meshes": [{
                "primitives": [{
                    "attributes": attributes,
                    "indices": 1,
                    "mode": 4
                }]
            }],
            "accessors": accessors,
            "bufferViews": buffer_views,
            "buffers": [{"byteLength": bin.len()}]
        });
        if animated {
            doc.as_object_mut().unwrap().insert(
                "animations".into(),
                json!([{ "name": "Idle", "channels": [], "samplers": [] }]),
            );
        }
        write_glb(&doc, &bin).expect("glb")
    }

    #[test]
    fn rejects_reserved_scene_path() {
        let (_dir, p) = temp_project();
        let err = inspect(
            &p,
            "dist/scene.json",
            &json!({"entities": []}),
            &json!({"receiver": "floor"}),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("reserved") || err.contains("unsafe"), "{err}");
    }

    #[test]
    fn rejects_resolution_outside_range() {
        let (_dir, p) = temp_project();
        for n in [1, 17] {
            let err = inspect(
                &p,
                "scene.json",
                &json!({"entities": [{"id": "floor", "asset": "assets/t.glb"}]}),
                &json!({"receiver": "floor", "resolution": n}),
            )
            .unwrap_err()
            .to_string();
            assert!(err.contains("resolution"), "{err}");
        }
    }

    #[test]
    fn defaults_resolution_from_lightmaps() {
        let scene = json!({
            "lighting": {
                "environment": {
                    "lightmaps": [{"receiver": "left", "resolution": 4}]
                }
            }
        });
        assert_eq!(resolution(&scene, "left", &json!({})).unwrap(), 4);
        assert_eq!(resolution(&scene, "right", &json!({})).unwrap(), 16);
        assert_eq!(
            resolution(&scene, "left", &json!({"resolution": 8})).unwrap(),
            8
        );
    }

    #[test]
    fn rejects_receiver_without_project_glb() {
        let (_dir, p) = temp_project();
        let err = inspect(
            &p,
            "scene.json",
            &json!({"entities": [{"id": "box", "shape": "box"}]}),
            &json!({"receiver": "box"}),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Expected GLB atlas receiver"), "{err}");
    }

    #[test]
    fn rejects_missing_texcoord1() {
        let (_dir, p) = temp_project();
        let _lock = p.lock().unwrap();
        p.write("assets/plain.glb", &triangle_glb(false, false))
            .unwrap();
        let err = inspect(
            &p,
            "scene.json",
            &json!({"entities": [{"id": "floor", "asset": "assets/plain.glb"}]}),
            &json!({"receiver": "floor", "resolution": 4}),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("TEXCOORD_1"), "{err}");
    }

    #[test]
    fn rejects_animated_atlas_receiver() {
        let (_dir, p) = temp_project();
        let _lock = p.lock().unwrap();
        p.write("assets/spin.glb", &triangle_glb(true, true))
            .unwrap();
        let err = inspect(
            &p,
            "scene.json",
            &json!({"entities": [{"id": "floor", "asset": "assets/spin.glb"}]}),
            &json!({"receiver": "floor", "resolution": 4}),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Animated atlas receiver"), "{err}");
    }

    #[test]
    fn entity_transform_applies_scale_and_translation() {
        let e = json!({"position": [1.0, 2.0, 3.0], "scale": [2.0, 1.0, 1.0]});
        assert_eq!(entity_transform(&e, [1.0, 0.0, 0.0]), [3.0, 2.0, 3.0]);
    }

    #[test]
    fn triangle_face_skips_degenerate() {
        let corners = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]];
        assert!(triangle_face(
            corners,
            [[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]],
            [1.0, 1.0, 1.0]
        )
        .is_none());
    }

    #[test]
    #[ignore = "requires local Chrome"]
    fn inspect_reports_atlas_quality() -> Result<()> {
        let (_dir, p) = temp_project();
        let _lock = p.lock()?;
        p.write("assets/floor.glb", &triangle_glb(true, false))?;
        let scene = json!({"entities": [{"id": "floor", "asset": "assets/floor.glb"}]});
        let out = inspect(
            &p,
            "scene.json",
            &scene,
            &json!({"receiver": "floor", "resolution": 4}),
        )?;
        assert_eq!(out["receiver"], "floor");
        assert_eq!(out["resolution"], 4);
        assert_eq!(out["triangles"], 1);
        assert!(out["islands"].as_u64().unwrap() >= 1);
        assert!(out["occupied"].as_u64().unwrap() >= 1);
        Ok(())
    }
}
