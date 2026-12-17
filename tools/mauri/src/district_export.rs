//! Bake `districts.json` and staged scene/assets into a district manifest and
//! content-addressed `districts/objects/*` payloads (port of `tools/districts.mjs`
//! scene baking for authored levels, without filesystem I/O).

use crate::common::sha;
use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};

use crate::district_manifest::validate_manifest;

/// Lexical POSIX normalize; returns `None` if the path escapes via `..`.
fn normalize_posix(path: &str) -> Option<String> {
    if path.contains('\\') || path.contains('\0') {
        return None;
    }
    let mut stack: Vec<&str> = Vec::new();
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            stack.pop()?;
            continue;
        }
        stack.push(segment);
    }
    Some(stack.join("/"))
}

fn parent_dir(rel: &str) -> &str {
    rel.rfind('/').map(|i| &rel[..i]).unwrap_or("")
}

fn file_ext(path: &str) -> Result<&'static str> {
    let ext = path.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    match ext {
        "glb" => Ok(".glb"),
        "bin" => Ok(".bin"),
        "json" => Ok(".json"),
        _ => bail!("Unsupported district payload extension: .{ext}"),
    }
}

fn validate_asset_path(path: &str) -> Result<()> {
    ensure!(
        path.starts_with("assets/"),
        "Expected exported asset: {path}"
    );
    ensure!(!path.contains('\\'), "Expected exported asset: {path}");
    let norm = normalize_posix(path).ok_or_else(|| anyhow!("Expected exported asset: {path}"))?;
    ensure!(norm == path, "Expected exported asset: {path}");
    Ok(())
}

fn validate_scene_path(scene: &str) -> Result<()> {
    ensure!(
        !scene.contains('\\') && !scene.contains('\0'),
        "Invalid district scene: {scene}"
    );
    let norm = normalize_posix(scene).ok_or_else(|| anyhow!("Invalid district scene: {scene}"))?;
    ensure!(norm == scene, "Invalid district scene: {scene}");
    let ok = scene == "scene.json"
        || (scene.starts_with("scenes/") && scene.ends_with(".json"))
        || (scene.starts_with("assets/") && scene.ends_with(".json"));
    ensure!(ok, "Invalid district scene: {scene}");
    Ok(())
}

fn validate_spec(spec: &Value) -> Result<()> {
    for option in ["autoLod", "autoHlod"] {
        ensure!(
            spec[option].is_null() || spec[option] == false,
            "{option} is unsupported in mauri build. Supply authored LOD assets."
        );
    }
    let districts = spec["districts"]
        .as_array()
        .context("Invalid district manifest")?;
    for d in districts {
        ensure!(d["id"].is_string(), "Invalid district ID");
        let scene = d
            .get("scene")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Invalid district scene"))?;
        validate_scene_path(scene)?;
        for tier in ["required", "far", "detail"] {
            if let Some(paths) = d.get(tier) {
                let arr = paths
                    .as_array()
                    .ok_or_else(|| anyhow!("Invalid district tier: {tier}"))?;
                for p in arr {
                    let path = p
                        .as_str()
                        .ok_or_else(|| anyhow!("Invalid district tier: {tier}"))?;
                    validate_asset_path(path)?;
                }
            }
        }
    }
    Ok(())
}

struct Baker<'a> {
    files: &'a mut BTreeMap<String, Vec<u8>>,
    resources: BTreeMap<String, u64>,
    inputs: HashMap<String, String>,
}

impl Baker<'_> {
    fn store(&mut self, bytes: Vec<u8>, ext: &str) -> Result<String> {
        ensure!(
            matches!(ext, ".glb" | ".bin" | ".json"),
            "Unsupported district payload"
        );
        let key = format!("{}{}", sha(&bytes), ext);
        if !self.resources.contains_key(&key) {
            let len = u64::try_from(bytes.len()).context("payload size")?;
            self.resources.insert(key.clone(), len);
            let rel = format!("districts/objects/{key}");
            if self.files.insert(rel, bytes).is_some() {
                bail!("duplicate districts/objects payload: {key}");
            }
        }
        Ok(key)
    }

    fn asset(&mut self, name: &str) -> Result<String> {
        validate_asset_path(name)?;
        if let Some(key) = self.inputs.get(name) {
            return Ok(key.clone());
        }
        let bytes = self
            .files
            .get(name)
            .ok_or_else(|| anyhow!("Unknown exported asset: {name}"))?;
        let key = self.store(bytes.clone(), file_ext(name)?)?;
        self.inputs.insert(name.to_string(), key.clone());
        Ok(key)
    }

    fn payload(&mut self, scene: &str, rel: &str) -> Result<String> {
        ensure!(!rel.starts_with('/'), "Expected relative path");
        let joined = if parent_dir(scene).is_empty() {
            rel.to_string()
        } else {
            format!("{}/{}", parent_dir(scene), rel)
        };
        let resolved =
            normalize_posix(&joined).ok_or_else(|| anyhow!("Expected exported asset: {rel}"))?;
        self.asset(&resolved)
    }
}

fn tier_bytes(resources: &BTreeMap<String, u64>, keys: &[String]) -> u64 {
    let mut seen = HashMap::new();
    let mut sum = 0u64;
    for k in keys {
        if seen.insert(k.clone(), ()).is_some() {
            continue;
        }
        if let Some(&b) = resources.get(k) {
            sum += b;
        }
    }
    sum
}

fn process_entity(
    entity: &mut Value,
    baker: &mut Baker<'_>,
    scene: &str,
    far: &mut Vec<String>,
    detail: &mut Vec<String>,
    models: &mut Vec<Value>,
) -> Result<()> {
    let Some(asset_rel) = entity.get("asset").and_then(Value::as_str) else {
        return Ok(());
    };
    let near = baker.payload(scene, asset_rel)?;
    if let Some(obj) = entity.as_object_mut() {
        obj.insert("asset".into(), Value::String(near.clone()));
    }
    let mut far_key = near.clone();
    if let Some(lod) = entity.get_mut("lod") {
        if let Some(lod_asset) = lod.get("asset").and_then(Value::as_str) {
            let fk = baker.payload(scene, lod_asset)?;
            if let Some(lod_obj) = lod.as_object_mut() {
                lod_obj.insert("asset".into(), Value::String(fk.clone()));
            }
            far_key = fk;
            push_unique(far, &far_key);
            push_unique(detail, &near);
        }
    }
    if !detail.iter().any(|k| k == &near) {
        push_unique(far, &far_key);
    }
    let eid = entity
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    models.push(json!({
        "id": eid,
        "near": near,
        "far": far_key,
    }));
    Ok(())
}

fn push_unique(set: &mut Vec<String>, key: &str) {
    if !set.iter().any(|k| k == key) {
        set.push(key.to_string());
    }
}

fn merge_tier(set: &mut Vec<String>, key: String) {
    push_unique(set, &key);
}

/// Bake district scenes from `spec` (`districts.json`) using staged `files`.
pub fn bake(spec: &Value, files: &mut BTreeMap<String, Vec<u8>>) -> Result<Value> {
    validate_spec(spec)?;
    let mut baker = Baker {
        files,
        resources: BTreeMap::new(),
        inputs: HashMap::new(),
    };
    let mut baked_districts = Vec::new();
    for d in spec["districts"].as_array().unwrap() {
        let id = d["id"].as_str().unwrap();
        let scene_path = d["scene"].as_str().unwrap();
        ensure!(
            baker.files.contains_key(scene_path),
            "Unknown exported scene: {scene_path}"
        );
        let mut scene: Value = serde_json::from_slice(
            baker
                .files
                .get(scene_path)
                .ok_or_else(|| anyhow!("Unknown exported scene: {scene_path}"))?,
        )
        .with_context(|| format!("parse scene {scene_path}"))?;

        let mut required = Vec::new();
        let mut far = Vec::new();
        let mut detail = Vec::new();
        let mut models = Vec::new();

        if let Some(entities) = scene.get_mut("entities").and_then(Value::as_array_mut) {
            for entity in entities {
                process_entity(
                    entity,
                    &mut baker,
                    scene_path,
                    &mut far,
                    &mut detail,
                    &mut models,
                )?;
            }
        }
        if let Some(lib) = scene
            .get_mut("prefab_library")
            .and_then(Value::as_object_mut)
        {
            for arr in lib.values_mut() {
                if let Some(entities) = arr.as_array_mut() {
                    for entity in entities {
                        process_entity(
                            entity,
                            &mut baker,
                            scene_path,
                            &mut far,
                            &mut detail,
                            &mut models,
                        )?;
                    }
                }
            }
        }

        for tier in ["required", "far", "detail"] {
            if let Some(paths) = d.get(tier).and_then(Value::as_array) {
                let set = match tier {
                    "required" => &mut required,
                    "far" => &mut far,
                    _ => &mut detail,
                };
                for p in paths {
                    let path = p.as_str().unwrap();
                    merge_tier(set, baker.asset(path)?);
                }
            }
        }

        let scene_bytes = serde_json::to_vec(&scene)?;
        let scene_key = baker.store(scene_bytes, ".json")?;
        merge_tier(&mut required, scene_key.clone());
        merge_tier(&mut far, scene_key.clone());

        required.sort();
        far.sort();
        detail.sort();

        let record_for_hash = json!({
            "id": id,
            "source": scene_path,
            "bounds": d["bounds"],
            "entry": d["entry"],
            "scene": scene_key,
            "required": &required,
            "far": &far,
            "detail": &detail,
        });
        let content = sha(serde_json::to_vec(&record_for_hash)?.as_slice());

        let size_keys = |keys: &[String]| tier_bytes(&baker.resources, keys);
        let mut model_sizes: Vec<Value> = models
            .iter()
            .map(|m| {
                let near = m["near"].as_str().unwrap();
                let far_k = m["far"].as_str().unwrap();
                let bytes = tier_bytes(&baker.resources, &[near.to_string(), far_k.to_string()]);
                json!({
                    "id": m["id"],
                    "near": near,
                    "far": far_k,
                    "bytes": bytes,
                })
            })
            .collect();
        model_sizes.sort_by(|a, b| {
            b["bytes"]
                .as_u64()
                .unwrap()
                .cmp(&a["bytes"].as_u64().unwrap())
        });
        model_sizes.truncate(10);

        let mut req_far: Vec<String> = required.clone();
        for k in &far {
            merge_tier(&mut req_far, k.clone());
        }
        let mut all: Vec<String> = req_far.clone();
        for k in &detail {
            merge_tier(&mut all, k.clone());
        }

        let costs = json!({
            "supportBytes": size_keys(&required),
            "farBytes": size_keys(&req_far),
            "fullBytes": size_keys(&all),
            "largestModels": model_sizes,
        });

        baked_districts.push(json!({
            "id": id,
            "source": scene_path,
            "bounds": d["bounds"],
            "entry": d["entry"],
            "scene": scene_key,
            "required": required,
            "far": far,
            "detail": detail,
            "costs": costs,
            "content": content,
        }));
    }

    let mut resources_obj = Map::new();
    for (key, bytes) in &baker.resources {
        resources_obj.insert(key.clone(), json!({ "bytes": bytes }));
    }

    let manifest = json!({
        "version": spec["version"],
        "id": spec["id"],
        "revision": spec["revision"],
        "start": spec["start"],
        "districts": baked_districts,
        "resources": Value::Object(resources_obj),
    });

    validate_manifest(&manifest)?;
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn fixture_files() -> BTreeMap<String, Vec<u8>> {
        let mut files = BTreeMap::new();
        files.insert("assets/floor.bin".into(), b"floor".to_vec());
        files.insert("assets/lamp.glb".into(), b"lamp".to_vec());
        files.insert("assets/far.glb".into(), b"far".to_vec());
        for id in ["west", "east"] {
            let scene = json!({
                "entities": [{
                    "id": id,
                    "asset": "../assets/lamp.glb",
                    "lod": { "asset": "../assets/far.glb" }
                }]
            });
            files.insert(
                format!("scenes/{id}.json"),
                serde_json::to_vec(&scene).unwrap(),
            );
        }
        files
    }

    fn spec() -> Value {
        json!({
            "version": 1,
            "id": "town",
            "revision": 1,
            "start": "west",
            "districts": [
                {
                    "id": "west",
                    "scene": "scenes/west.json",
                    "bounds": [0, 0, 10, 10],
                    "entry": [5, 0, 5],
                    "required": ["assets/floor.bin"]
                },
                {
                    "id": "east",
                    "scene": "scenes/east.json",
                    "bounds": [10, 0, 20, 10],
                    "entry": [15, 0, 5],
                    "required": ["assets/floor.bin"]
                }
            ]
        })
    }

    #[test]
    fn bake_is_deterministic_and_dedupes_payloads() {
        let spec = spec();
        let mut a_files = fixture_files();
        let m1 = bake(&spec, &mut a_files).unwrap();
        let mut b_files = fixture_files();
        let m2 = bake(&spec, &mut b_files).unwrap();
        assert_eq!(m1, m2);
        assert_eq!(m1["resources"].as_object().unwrap().len(), 5);
        let lamp_key = m1["districts"][0]["detail"][0].as_str().unwrap();
        assert_eq!(
            b_files
                .get(&format!("districts/objects/{lamp_key}"))
                .unwrap(),
            b"lamp"
        );
    }

    #[test]
    fn validate_manifest_rejects_duplicate_ids() {
        let spec = spec();
        let mut files = fixture_files();
        let mut world = bake(&spec, &mut files).unwrap();
        let dup = world["districts"][0].clone();
        world["districts"].as_array_mut().unwrap().push(dup);
        assert!(validate_manifest(&world).is_err());
    }

    #[test]
    fn rejects_auto_lod_and_auto_hlod() {
        let mut files = fixture_files();
        let mut s = spec();
        s["autoLod"] = json!({ "ratio": 0.5, "distance": 10 });
        assert!(bake(&s, &mut files)
            .unwrap_err()
            .to_string()
            .contains("autoLod"));
        s.as_object_mut().unwrap().remove("autoLod");
        s["autoHlod"] = json!({ "cellSize": 10 });
        assert!(bake(&s, &mut files)
            .unwrap_err()
            .to_string()
            .contains("autoHlod"));
    }

    #[test]
    fn rejects_asset_path_escape() {
        let mut files = fixture_files();
        let bad = json!({
            "version": 1,
            "id": "town",
            "revision": 1,
            "start": "west",
            "districts": [{
                "id": "west",
                "scene": "scenes/west.json",
                "bounds": [0, 0, 10, 10],
                "entry": [5, 0, 5],
                "required": ["assets/../floor.bin"]
            }]
        });
        assert!(bake(&bad, &mut files).is_err());
    }

    #[test]
    fn rewrites_scene_entities_and_prefab_assets() {
        let mut files = BTreeMap::new();
        files.insert("assets/m.glb".into(), b"mesh".to_vec());
        files.insert(
            "scene.json".into(),
            serde_json::to_vec(&json!({
                "entities": [{ "id": "a", "asset": "assets/m.glb" }],
                "prefab_library": {
                    "door": [{ "id": "d", "asset": "assets/m.glb" }]
                }
            }))
            .unwrap(),
        );
        let spec = json!({
            "version": 1,
            "id": "w",
            "revision": 0,
            "start": "a",
            "districts": [{
                "id": "a",
                "scene": "scene.json",
                "bounds": [0, 0, 1, 1],
                "entry": [0, 0, 0]
            }]
        });
        let manifest = bake(&spec, &mut files).unwrap();
        let scene_key = manifest["districts"][0]["scene"].as_str().unwrap();
        let scene: Value = serde_json::from_slice(
            files
                .get(&format!("districts/objects/{scene_key}"))
                .unwrap(),
        )
        .unwrap();
        let mesh_key = manifest["resources"]
            .as_object()
            .unwrap()
            .keys()
            .find(|k| k.ends_with(".glb"))
            .unwrap();
        assert_eq!(scene["entities"][0]["asset"], mesh_key.as_str());
        assert_eq!(
            scene["prefab_library"]["door"][0]["asset"],
            mesh_key.as_str()
        );
    }

    #[test]
    fn rejects_invalid_bounds() {
        let mut files = fixture_files();
        let mut s = spec();
        s["districts"][0]["entry"] = json!([99, 0, 5]);
        assert!(bake(&s, &mut files).is_err());
    }
}
