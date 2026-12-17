//! Retain the preceding district release across export swaps.
//!
//! Ports the archive section of `tools/districts.mjs`. Writes only into the
//! caller's `files` map; reads the installed build under `dist/`.

use crate::common::sha;
use crate::district_manifest::{is_manifest_object_key, is_resource_key, validate_manifest};
use crate::project::Project;
use anyhow::{anyhow, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashSet};

const INSTALLED_MANIFEST: &str = "dist/districts/manifest.json";
const INSTALLED_HISTORY: &str = "dist/districts/previous.json";
const HISTORY_REL: &str = "districts/previous.json";
const OBJECTS_PREFIX: &str = "districts/objects/";

/// Archive the current manifest and keep the last distinct installed release.
pub fn retain(
    p: &Project,
    manifest: &Value,
    files: &mut BTreeMap<String, Vec<u8>>,
) -> Result<Option<Value>> {
    archive(files, manifest)?;

    let Some(installed) = read_optional(p, INSTALLED_MANIFEST)? else {
        return Ok(None);
    };
    let installed: Value =
        serde_json::from_slice(&installed).context("installed district manifest")?;
    validate_manifest(&installed)?;
    let mut prior = &installed;
    let earlier;

    // Re-exporting unchanged content must not consume the retention window.
    if prior == manifest {
        if let Some(marker) = read_optional(p, INSTALLED_HISTORY)? {
            let history: Value =
                serde_json::from_slice(&marker).context("installed previous district marker")?;
            let key = history
                .get("manifest")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("Invalid previous district manifest key"))?;
            ensure!(
                is_manifest_object_key(key),
                "Invalid previous district manifest key"
            );
            let object_rel = format!("dist/{OBJECTS_PREFIX}{key}");
            let bytes = p.read(&object_rel)?;
            ensure!(
                format!("{}.json", sha(&bytes)) == key,
                "Damaged previous district manifest"
            );
            earlier =
                serde_json::from_slice(&bytes).context("previous district manifest object")?;
            validate_manifest(&earlier)?;
            prior = &earlier;
        }
    }

    let prior_key = archive(files, prior)?;
    if prior != manifest {
        let mut marker = serde_json::to_vec(&json!({ "manifest": prior_key }))?;
        marker.push(b'\n');
        files.insert(HISTORY_REL.to_string(), marker);
    }

    let current = current_resource_keys(manifest);
    for key in payload_keys(prior)? {
        if current.contains(key.as_str()) {
            continue;
        }
        let rel = format!("{OBJECTS_PREFIX}{key}");
        let from = format!("dist/{OBJECTS_PREFIX}{key}");
        let bytes = p.read(&from)?;
        let prefix = key.split_once('.').map(|(digest, _)| digest).unwrap_or("");
        ensure!(sha(&bytes) == prefix, "Damaged previous district payload");
        files.insert(rel, bytes);
    }
    Ok(Some(installed))
}

fn archive(files: &mut BTreeMap<String, Vec<u8>>, world: &Value) -> Result<String> {
    let data = compact(world)?;
    let key = format!("{}.json", sha(&data));
    files.insert(format!("{OBJECTS_PREFIX}{key}"), data);
    Ok(key)
}

// Web checkpoints use SHA-256(JSON.stringify(world)). Match ECMAScript for
// fractional coordinates, exponent thresholds and negative zero.
pub fn compact(value: &Value) -> Result<Vec<u8>> {
    use serde::Serialize;
    struct WebNumbers;
    impl serde_json::ser::Formatter for WebNumbers {
        fn write_f64<W: std::io::Write + ?Sized>(
            &mut self,
            out: &mut W,
            v: f64,
        ) -> std::io::Result<()> {
            if v == 0.0 {
                return out.write_all(b"0");
            }
            out.write_all(zmij_ecma::Buffer::new().format_finite(v).as_bytes())
        }
    }
    let mut bytes = Vec::new();
    value.serialize(&mut serde_json::Serializer::with_formatter(
        &mut bytes, WebNumbers,
    ))?;
    Ok(bytes)
}

fn read_optional(p: &Project, rel: &str) -> Result<Option<Vec<u8>>> {
    let path = p.resolve(rel)?;
    if !path.try_exists()? {
        return Ok(None);
    }
    Ok(Some(p.read(rel)?))
}

fn current_resource_keys(manifest: &Value) -> HashSet<&str> {
    manifest
        .get("resources")
        .and_then(Value::as_object)
        .map(|map| map.keys().map(String::as_str).collect())
        .unwrap_or_default()
}

fn payload_keys(world: &Value) -> Result<BTreeSet<String>> {
    let mut keys = BTreeSet::new();
    let districts = world
        .get("districts")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Invalid district manifest"))?;
    for district in districts {
        for tier in ["required", "far", "detail"] {
            let list = district
                .get(tier)
                .and_then(Value::as_array)
                .ok_or_else(|| anyhow!("Invalid district tier: {tier}"))?;
            for entry in list {
                let key = entry
                    .as_str()
                    .ok_or_else(|| anyhow!("Missing or invalid resource"))?;
                ensure!(is_resource_key(key), "Missing or invalid resource: {key}");
                keys.insert(key.to_string());
            }
        }
    }
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Map;

    #[test]
    fn release_numbers_match_web_checkpoints() {
        let input = json!([0.0, -0.0, 1.0, 1e-6, 1e-7, 0.125]);
        assert_eq!(compact(&input).unwrap(), b"[0,0,1,0.000001,1e-7,0.125]");
    }

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    fn scene_payload() -> (String, Vec<u8>) {
        let bytes = serde_json::to_vec(&json!({ "entities": [] })).unwrap();
        (format!("{}.json", sha(&bytes)), bytes)
    }

    fn world(revision: u64, lamp: &[u8], scene: &(String, Vec<u8>)) -> Value {
        let lamp_key = format!("{}.glb", sha(lamp));
        let mut resources = Map::new();
        resources.insert(scene.0.clone(), json!({ "bytes": scene.1.len() }));
        resources.insert(lamp_key.clone(), json!({ "bytes": lamp.len() }));
        json!({
            "version": 1,
            "id": "town",
            "revision": revision,
            "start": "a",
            "districts": [{
                "id": "a",
                "bounds": [0, 0, 10, 10],
                "entry": [5, 0, 5],
                "scene": scene.0,
                "required": [scene.0],
                "far": [lamp_key],
                "detail": [lamp_key]
            }],
            "resources": resources
        })
    }

    fn install(p: &Project, world: &Value, objects: &[(&str, &[u8])]) {
        let pretty = serde_json::to_vec_pretty(world).unwrap();
        p.write(INSTALLED_MANIFEST, &pretty).unwrap();
        for (key, bytes) in objects {
            p.write(&format!("dist/{OBJECTS_PREFIX}{key}"), bytes)
                .unwrap();
        }
    }

    fn seed_current(files: &mut BTreeMap<String, Vec<u8>>, objects: &[(&str, &[u8])]) {
        for (key, bytes) in objects {
            files.insert(format!("{OBJECTS_PREFIX}{key}"), bytes.to_vec());
        }
    }

    #[test]
    fn archives_current_without_installed_release() {
        let (_dir, p) = temp_project();
        let scene = scene_payload();
        let lamp = b"lamp-a";
        let manifest = world(1, lamp, &scene);
        let mut files = BTreeMap::new();
        seed_current(
            &mut files,
            &[
                (&scene.0, scene.1.as_slice()),
                (&format!("{}.glb", sha(lamp)), lamp),
            ],
        );
        retain(&p, &manifest, &mut files).unwrap();
        let key = format!("{}.json", sha(&compact(&manifest).unwrap()));
        assert_eq!(
            files.get(&format!("{OBJECTS_PREFIX}{key}")).unwrap(),
            &compact(&manifest).unwrap()
        );
        assert!(!files.contains_key(HISTORY_REL));
    }

    #[test]
    fn retains_distinct_previous_payloads_and_marker() {
        let (_dir, p) = temp_project();
        let scene = scene_payload();
        let old_lamp = b"original";
        let new_lamp = b"updated";
        let prior = world(1, old_lamp, &scene);
        let current = world(2, new_lamp, &scene);
        let old_key = format!("{}.glb", sha(old_lamp));
        let new_key = format!("{}.glb", sha(new_lamp));
        install(
            &p,
            &prior,
            &[(&scene.0, scene.1.as_slice()), (&old_key, old_lamp)],
        );

        let mut files = BTreeMap::new();
        seed_current(
            &mut files,
            &[(&scene.0, scene.1.as_slice()), (&new_key, new_lamp)],
        );
        retain(&p, &current, &mut files).unwrap();

        let prior_key = format!("{}.json", sha(&compact(&prior).unwrap()));
        assert_eq!(
            files.get(&format!("{OBJECTS_PREFIX}{prior_key}")).unwrap(),
            &compact(&prior).unwrap()
        );
        assert_eq!(
            files.get(&format!("{OBJECTS_PREFIX}{old_key}")).unwrap(),
            old_lamp
        );
        let marker: Value = serde_json::from_slice(files.get(HISTORY_REL).unwrap()).unwrap();
        assert_eq!(marker["manifest"], json!(prior_key));
    }

    #[test]
    fn identical_export_preserves_earlier_release() {
        let (_dir, p) = temp_project();
        let scene = scene_payload();
        let first_lamp = b"first";
        let second_lamp = b"second";
        let first = world(1, first_lamp, &scene);
        let second = world(2, second_lamp, &scene);
        let first_key = format!("{}.glb", sha(first_lamp));
        let second_key = format!("{}.glb", sha(second_lamp));
        let first_manifest_key = format!("{}.json", sha(&compact(&first).unwrap()));

        install(
            &p,
            &second,
            &[
                (&scene.0, scene.1.as_slice()),
                (&second_key, second_lamp),
                (&first_key, first_lamp),
                (&first_manifest_key, compact(&first).unwrap().as_slice()),
            ],
        );
        let mut marker = serde_json::to_vec(&json!({ "manifest": first_manifest_key })).unwrap();
        marker.push(b'\n');
        p.write(INSTALLED_HISTORY, &marker).unwrap();

        let mut files = BTreeMap::new();
        seed_current(
            &mut files,
            &[(&scene.0, scene.1.as_slice()), (&second_key, second_lamp)],
        );
        retain(&p, &second, &mut files).unwrap();

        assert_eq!(
            files
                .get(&format!("{OBJECTS_PREFIX}{first_manifest_key}"))
                .unwrap(),
            &compact(&first).unwrap()
        );
        assert_eq!(
            files.get(&format!("{OBJECTS_PREFIX}{first_key}")).unwrap(),
            first_lamp
        );
        let out: Value = serde_json::from_slice(files.get(HISTORY_REL).unwrap()).unwrap();
        assert_eq!(out["manifest"], json!(first_manifest_key));
    }

    #[test]
    fn rejects_damaged_previous_manifest_object() {
        let (_dir, p) = temp_project();
        let scene = scene_payload();
        let lamp = b"same";
        let world = world(1, lamp, &scene);
        let lamp_key = format!("{}.glb", sha(lamp));
        let bogus = format!("{}.json", sha(b"other"));
        install(
            &p,
            &world,
            &[
                (&scene.0, scene.1.as_slice()),
                (&lamp_key, lamp),
                (&bogus, b"{}"),
            ],
        );
        let mut marker = serde_json::to_vec(&json!({ "manifest": bogus })).unwrap();
        marker.push(b'\n');
        p.write(INSTALLED_HISTORY, &marker).unwrap();

        let mut files = BTreeMap::new();
        seed_current(
            &mut files,
            &[(&scene.0, scene.1.as_slice()), (&lamp_key, lamp)],
        );
        let err = retain(&p, &world, &mut files).unwrap_err().to_string();
        assert!(err.contains("Damaged previous district manifest"));
    }

    #[test]
    fn rejects_invalid_previous_manifest_key() {
        let (_dir, p) = temp_project();
        let scene = scene_payload();
        let lamp = b"same";
        let world = world(1, lamp, &scene);
        let lamp_key = format!("{}.glb", sha(lamp));
        install(
            &p,
            &world,
            &[(&scene.0, scene.1.as_slice()), (&lamp_key, lamp)],
        );
        p.write(INSTALLED_HISTORY, br#"{"manifest":"../escape.json"}"#)
            .unwrap();

        let mut files = BTreeMap::new();
        seed_current(
            &mut files,
            &[(&scene.0, scene.1.as_slice()), (&lamp_key, lamp)],
        );
        let err = retain(&p, &world, &mut files).unwrap_err().to_string();
        assert!(err.contains("Invalid previous district manifest key"));
    }

    #[test]
    fn skips_payloads_already_in_current_resources() {
        let (_dir, p) = temp_project();
        let scene = scene_payload();
        let shared = b"shared-lamp";
        let prior = world(1, shared, &scene);
        let current = world(2, shared, &scene);
        let key = format!("{}.glb", sha(shared));
        install(
            &p,
            &prior,
            &[(&scene.0, scene.1.as_slice()), (&key, shared)],
        );
        // Corrupt the installed payload; retain must not read it for current keys.
        p.write(&format!("dist/{OBJECTS_PREFIX}{key}"), b"corrupt")
            .unwrap();

        let mut files = BTreeMap::new();
        seed_current(
            &mut files,
            &[(&scene.0, scene.1.as_slice()), (&key, shared)],
        );
        retain(&p, &current, &mut files).unwrap();
        assert_eq!(
            files.get(&format!("{OBJECTS_PREFIX}{key}")).unwrap(),
            shared
        );
    }
}
