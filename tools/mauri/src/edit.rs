//! Revision-checked 2D scene inspect, apply, and undo (port of `tools/edit2d.mjs`).

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::fmt::Write as _;

use crate::manifest::Manifest;
use crate::project::Project;

const FORBIDDEN_KEYS: [&str; 6] = [
    "id",
    "children",
    "proto",
    "__proto__",
    "prototype",
    "constructor",
];

struct LoadedScene {
    revision: String,
    text: String,
    doc: Value,
    nodes: Vec<Value>,
}

/// Inspect, apply changes to, or undo edits on a 2D scene in `project`.
///
/// The caller owns any exclusive project lock on mutating operations (`apply`
/// and `undo`).
pub fn edit(project: &Project, manifest: &Manifest, args: &Value) -> Result<Value> {
    let args_obj = args
        .as_object()
        .ok_or_else(|| anyhow!("Expected arguments object"))?;
    let op = match args_obj.get("op").and_then(Value::as_str) {
        Some(op) if matches!(op, "inspect" | "apply" | "undo") => op,
        Some(other) => bail!("Unknown op: {other}"),
        None => bail!("Unknown op"),
    };
    let (scene_id, scene_path) = resolve_scene(manifest, args_obj)?;
    match op {
        "inspect" => inspect_scene(project, scene_path, args_obj),
        "undo" => undo_scene(project, scene_id, scene_path, args_obj),
        "apply" => apply_scene(project, scene_id, scene_path, args_obj),
        _ => unreachable!(),
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::new().chain_update(bytes).finalize();
    let mut out = String::with_capacity(64);
    for byte in digest {
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn require_scene_path(path: &str) -> Result<()> {
    if !path.ends_with(".scene.json") || path.contains('\0') {
        bail!("Expected a .scene.json path");
    }
    Ok(())
}

fn require_revision(value: Option<&Value>) -> Result<&str> {
    let rev = value
        .and_then(Value::as_str)
        .filter(|s| s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .ok_or_else(|| anyhow!("Expected sha256 expectedRevision"))?;
    Ok(rev)
}

fn resolve_scene<'a>(
    manifest: &'a Manifest,
    args: &'a Map<String, Value>,
) -> Result<(&'a str, &'a str)> {
    let scene_id = match args.get("scene") {
        None | Some(Value::Null) => manifest.start.as_str(),
        Some(value) => value
            .as_str()
            .ok_or_else(|| anyhow!("Expected scene id string"))?,
    };
    let path = manifest
        .scenes
        .get(scene_id)
        .ok_or_else(|| anyhow!("Unknown scene {scene_id}"))?;
    require_scene_path(path)?;
    Ok((scene_id, path.as_str()))
}

fn load_scene(project: &Project, rel: &str) -> Result<LoadedScene> {
    require_scene_path(rel)?;
    let bytes = project.read(rel)?;
    let revision = sha256_hex(&bytes);
    let text = String::from_utf8(bytes).with_context(|| format!("{rel} must be valid UTF-8"))?;
    let doc: Value =
        serde_json::from_str(&text).with_context(|| format!("{rel} is not valid JSON"))?;
    let nodes = crate::scene::expand(&doc)?;
    Ok(LoadedScene {
        revision,
        text,
        doc,
        nodes,
    })
}

fn inspect_scene(project: &Project, scene_path: &str, args: &Map<String, Value>) -> Result<Value> {
    let loaded = load_scene(project, scene_path)?;
    let mut nodes = loaded.nodes;
    if let Some(node_val) = args.get("node") {
        let node_path = node_val
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Expected node path"))?;
        nodes.retain(|n| n.get("path").and_then(Value::as_str) == Some(node_path));
        if nodes.is_empty() {
            bail!("Unknown node: {node_path}");
        }
    }
    Ok(json!({
        "revision": loaded.revision,
        "nodes": nodes,
    }))
}

fn undo_scene(
    project: &Project,
    scene_id: &str,
    scene_path: &str,
    args: &Map<String, Value>,
) -> Result<Value> {
    let expected_revision = require_revision(args.get("expectedRevision"))?;
    let source = args
        .get("source")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Expected source string"))?;
    let source_doc: Value =
        serde_json::from_str(source).context("Expected valid JSON in source")?;
    crate::scene::expand(&source_doc)?;

    let loaded = load_scene(project, scene_path)?;
    if loaded.revision != expected_revision {
        bail!("Revision conflict; current revision: {}", loaded.revision);
    }

    let revision = write_checked(project, scene_path, expected_revision, source.as_bytes())?;
    Ok(json!({
        "revision": revision,
        "undo": {
            "op": "undo",
            "scene": scene_id,
            "expectedRevision": revision,
            "source": loaded.text,
        },
    }))
}

fn apply_scene(
    project: &Project,
    scene_id: &str,
    scene_path: &str,
    args: &Map<String, Value>,
) -> Result<Value> {
    let expected_revision = require_revision(args.get("expectedRevision"))?;
    let dry_run = match args.get("dryRun") {
        None => false,
        Some(value) => value
            .as_bool()
            .ok_or_else(|| anyhow!("Expected boolean dryRun"))?,
    };

    let loaded = load_scene(project, scene_path)?;
    if loaded.revision != expected_revision {
        bail!("Revision conflict; current revision: {}", loaded.revision);
    }

    let changes = args
        .get("changes")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| anyhow!("Expected nonempty changes"))?;

    let mut next = loaded.doc;
    apply_changes(&mut next, changes)?;
    crate::scene::expand(&next)?;

    let mut text = serde_json::to_string_pretty(&next)?;
    text.push('\n');
    let revision = sha256_hex(text.as_bytes());
    let undo = json!({
        "op": "undo",
        "scene": scene_id,
        "expectedRevision": revision,
        "source": loaded.text,
    });

    if dry_run {
        return Ok(json!({
            "revision": revision,
            "undo": undo,
            "dryRun": true,
        }));
    }

    write_checked(project, scene_path, expected_revision, text.as_bytes())?;
    Ok(json!({
        "revision": revision,
        "undo": undo,
    }))
}

pub(crate) fn apply_changes(doc: &mut Value, changes: &[Value]) -> Result<()> {
    for change in changes {
        let change_obj = change
            .as_object()
            .ok_or_else(|| anyhow!("Expected change object"))?;
        let set_obj = change_obj
            .get("set")
            .and_then(Value::as_object)
            .ok_or_else(|| anyhow!("Expected change.set object"))?;
        for key in set_obj.keys() {
            if FORBIDDEN_KEYS.contains(&key.as_str()) {
                bail!("Cannot set {key}");
            }
        }
        let node_path = change_obj
            .get("node")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Expected node path"))?;
        let nodes = doc
            .get_mut("nodes")
            .ok_or_else(|| anyhow!("Unknown node: {node_path}"))?;
        let target = find_explicit_mut(nodes, node_path)?;
        for (key, value) in set_obj {
            target.insert(key.clone(), value.clone());
        }
    }
    Ok(())
}

fn find_explicit_mut<'a>(nodes: &'a mut Value, path: &str) -> Result<&'a mut Map<String, Value>> {
    if path.is_empty() {
        bail!("Expected node path");
    }
    let mut current_list = nodes;
    let mut parts = path.split('/').peekable();
    while let Some(id) = parts.next() {
        let arr = current_list
            .as_array_mut()
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
        let node = arr
            .iter_mut()
            .find(|n| {
                n.as_object()
                    .and_then(|obj| obj.get("id"))
                    .and_then(Value::as_str)
                    == Some(id)
            })
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
        if parts.peek().is_none() {
            return node
                .as_object_mut()
                .ok_or_else(|| anyhow!("Unknown node: {path}"));
        }
        current_list = node
            .as_object_mut()
            .and_then(|obj| obj.get_mut("children"))
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
    }
    bail!("Expected node path")
}

fn write_checked(
    project: &Project,
    rel: &str,
    expected_revision: &str,
    bytes: &[u8],
) -> Result<String> {
    let current = project.read(rel)?;
    let current_rev = sha256_hex(&current);
    if current_rev != expected_revision {
        bail!("Revision conflict; current revision: {current_rev}");
    }
    project.write(rel, bytes)?;
    Ok(sha256_hex(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::fs;
    use tempfile::tempdir;

    const SCENE_REL: &str = "scenes/isle.scene.json";

    fn sample_doc() -> Value {
        json!({
            "version": 1,
            "prefabs": {
                "sprite": {
                    "x": 1,
                    "y": 2,
                    "children": [{ "id": "glow", "x": 0, "y": 0 }]
                }
            },
            "nodes": [{
                "id": "root",
                "x": 0,
                "y": 0,
                "children": [
                    { "id": "hero", "prefab": "sprite", "x": 10, "y": 4 },
                    { "id": "tree", "x": 5, "y": 5 }
                ]
            }]
        })
    }

    fn setup_project(doc: &Value) -> (tempfile::TempDir, Project, Manifest, String, String) {
        let dir = tempdir().unwrap();
        fs::create_dir_all(dir.path().join("scenes")).unwrap();
        let text = format!("{}\n", serde_json::to_string(doc).unwrap());
        fs::write(dir.path().join(SCENE_REL), &text).unwrap();
        let revision = sha256_hex(text.as_bytes());
        let project = Project::open(dir.path()).unwrap();
        let manifest = Manifest {
            version: 1,
            id: "harbor".into(),
            title: "Harbor".into(),
            width: 320,
            height: 180,
            renderer: "canvas".into(),
            entry: "main.mjs".into(),
            start: "isle".into(),
            scenes: BTreeMap::from([("isle".into(), SCENE_REL.into())]),
            assets: BTreeMap::new(),
        };
        (dir, project, manifest, text, revision)
    }

    #[test]
    fn inspect_expands_nodes_and_filters_by_path() {
        let (_dir, project, manifest, _text, revision) = setup_project(&sample_doc());
        let full = edit(&project, &manifest, &json!({ "op": "inspect" })).unwrap();
        assert_eq!(full["revision"], revision);
        let paths: Vec<_> = full["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| n["path"].as_str().unwrap())
            .collect();
        assert_eq!(paths, ["root", "root/hero", "root/hero/glow", "root/tree"]);
        assert_eq!(full["nodes"][1]["x"], 10.0);
        assert_eq!(full["nodes"][1]["y"], 4.0);
        assert_eq!(full["nodes"][2]["parent"], "root/hero");

        let one = edit(
            &project,
            &manifest,
            &json!({ "op": "inspect", "node": "root/tree" }),
        )
        .unwrap();
        assert_eq!(one["nodes"].as_array().unwrap().len(), 1);
        assert_eq!(one["nodes"][0]["path"], "root/tree");

        let err = edit(
            &project,
            &manifest,
            &json!({ "op": "inspect", "node": "missing" }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Unknown node"));
    }

    #[test]
    fn inspect_selects_named_scene_and_rejects_unknown_scene() {
        let (dir, project, mut manifest, _text, _revision) = setup_project(&sample_doc());
        let harbor_rel = "scenes/harbor.scene.json";
        let harbor_text = "{\"version\":1,\"nodes\":[{\"id\":\"dock\",\"x\":7}]}\n";
        fs::write(dir.path().join(harbor_rel), harbor_text).unwrap();
        manifest.scenes.insert("harbor".into(), harbor_rel.into());

        let harbor = edit(
            &project,
            &manifest,
            &json!({ "op": "inspect", "scene": "harbor" }),
        )
        .unwrap();
        assert_eq!(harbor["revision"], sha256_hex(harbor_text.as_bytes()));
        assert_eq!(harbor["nodes"][0]["path"], "dock");

        let defaulted = edit(
            &project,
            &manifest,
            &json!({ "op": "inspect", "scene": Value::Null }),
        )
        .unwrap();
        assert_eq!(defaulted["nodes"][0]["path"], "root");

        let err = edit(
            &project,
            &manifest,
            &json!({ "op": "inspect", "scene": "missing" }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Unknown scene missing"));
    }

    #[test]
    fn apply_and_undo_roundtrip_restores_exact_bytes() {
        let (dir, project, manifest, text, revision) = setup_project(&sample_doc());
        let _lock = project.lock().unwrap();

        let applied = edit(
            &project,
            &manifest,
            &json!({
                "op": "apply",
                "expectedRevision": revision,
                "changes": [{ "node": "root/tree", "set": { "x": 9, "y": 8 } }],
            }),
        )
        .unwrap();
        assert_eq!(applied["undo"]["op"], "undo");
        assert_eq!(applied["undo"]["scene"], "isle");
        assert_eq!(applied["undo"]["source"], text);
        assert_eq!(applied["undo"]["expectedRevision"], applied["revision"]);

        let changed = fs::read_to_string(dir.path().join(SCENE_REL)).unwrap();
        assert_ne!(changed, text);
        assert_eq!(sha256_hex(changed.as_bytes()), applied["revision"]);

        let seen = edit(
            &project,
            &manifest,
            &json!({ "op": "inspect", "node": "root/tree" }),
        )
        .unwrap();
        assert_eq!(seen["nodes"][0]["x"], 9.0);
        assert_eq!(seen["nodes"][0]["y"], 8.0);

        let undone = edit(&project, &manifest, &applied["undo"]).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join(SCENE_REL)).unwrap(),
            text
        );
        assert_eq!(undone["revision"], revision);
        assert_eq!(undone["undo"]["scene"], "isle");
        assert_eq!(undone["undo"]["expectedRevision"], revision);
        assert_eq!(undone["undo"]["source"], changed);

        let redo = edit(&project, &manifest, &undone["undo"]).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join(SCENE_REL)).unwrap(),
            changed
        );
        assert_eq!(redo["revision"], applied["revision"]);
    }

    #[test]
    fn apply_rejects_stale_revision_forbidden_fields_and_expanded_only_nodes() {
        let (dir, project, manifest, text, revision) = setup_project(&sample_doc());

        let stale = edit(
            &project,
            &manifest,
            &json!({
                "op": "apply",
                "expectedRevision": "0".repeat(64),
                "changes": [{ "node": "root/tree", "set": { "x": 1 } }],
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(stale.contains("Revision conflict"));

        let bad_rev = edit(
            &project,
            &manifest,
            &json!({
                "op": "apply",
                "expectedRevision": "A".repeat(64),
                "changes": [{ "node": "root/tree", "set": { "x": 1 } }],
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(bad_rev.contains("expectedRevision"));

        for key in FORBIDDEN_KEYS {
            let err = edit(
                &project,
                &manifest,
                &json!({
                    "op": "apply",
                    "expectedRevision": revision,
                    "changes": [{ "node": "root/tree", "set": { key: "bad" } }],
                }),
            )
            .unwrap_err()
            .to_string();
            assert!(err.contains(&format!("Cannot set {key}")), "{err}");
        }

        let expanded_only = edit(
            &project,
            &manifest,
            &json!({
                "op": "apply",
                "expectedRevision": revision,
                "changes": [{ "node": "root/hero/glow", "set": { "x": 3 } }],
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(expanded_only.contains("Unknown node"));

        assert_eq!(
            fs::read_to_string(dir.path().join(SCENE_REL)).unwrap(),
            text
        );
    }

    #[test]
    fn apply_multi_change_failure_has_no_partial_writes() {
        let (dir, project, manifest, text, revision) = setup_project(&sample_doc());

        let bad_second = edit(
            &project,
            &manifest,
            &json!({
                "op": "apply",
                "expectedRevision": revision,
                "changes": [
                    { "node": "root/tree", "set": { "x": 99 } },
                    { "node": "root/missing", "set": { "y": 1 } }
                ],
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(bad_second.contains("Unknown node"));
        assert_eq!(
            fs::read_to_string(dir.path().join(SCENE_REL)).unwrap(),
            text
        );

        let bad_schema = edit(
            &project,
            &manifest,
            &json!({
                "op": "apply",
                "expectedRevision": revision,
                "changes": [
                    { "node": "root/tree", "set": { "x": 99 } },
                    { "node": "root/hero", "set": { "opacity": 2.0 } }
                ],
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(bad_schema.contains("opacity"));
        assert_eq!(
            fs::read_to_string(dir.path().join(SCENE_REL)).unwrap(),
            text
        );
    }

    #[test]
    fn dry_run_validates_without_writing() {
        let (dir, project, manifest, text, revision) = setup_project(&sample_doc());

        let preview = edit(
            &project,
            &manifest,
            &json!({
                "op": "apply",
                "expectedRevision": revision,
                "dryRun": true,
                "changes": [{ "node": "root/hero", "set": { "x": 42 } }],
            }),
        )
        .unwrap();
        assert_eq!(preview["dryRun"], true);
        assert_ne!(preview["revision"], revision);
        assert_eq!(preview["undo"]["scene"], "isle");
        assert_eq!(preview["undo"]["source"], text);
        assert_eq!(preview["undo"]["expectedRevision"], preview["revision"]);
        assert_eq!(
            fs::read_to_string(dir.path().join(SCENE_REL)).unwrap(),
            text
        );

        let bad_dry_run = edit(
            &project,
            &manifest,
            &json!({
                "op": "apply",
                "expectedRevision": revision,
                "dryRun": "yes",
                "changes": [{ "node": "root/hero", "set": { "x": 42 } }],
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(bad_dry_run.contains("Expected boolean dryRun"));
    }

    #[test]
    fn undo_rejects_stale_revision_and_invalid_source() {
        let (dir, project, manifest, text, revision) = setup_project(&sample_doc());

        let stale = edit(
            &project,
            &manifest,
            &json!({
                "op": "undo",
                "expectedRevision": "0".repeat(64),
                "source": text,
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(stale.contains("Revision conflict"));

        let bad_source = edit(
            &project,
            &manifest,
            &json!({
                "op": "undo",
                "expectedRevision": revision,
                "source": "{\"version\":2,\"nodes\":[]}\n",
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(bad_source.contains("version"));

        assert_eq!(
            fs::read_to_string(dir.path().join(SCENE_REL)).unwrap(),
            text
        );
    }

    #[test]
    fn rejects_bad_paths_invalid_docs_and_symlinks() {
        let (dir, project, mut manifest, _text, _revision) = setup_project(&sample_doc());

        manifest
            .scenes
            .insert("bad_ext".into(), "scene.json".into());
        let bad_ext = edit(
            &project,
            &manifest,
            &json!({ "op": "inspect", "scene": "bad_ext" }),
        )
        .unwrap_err()
        .to_string();
        assert!(bad_ext.contains(".scene.json"));

        fs::write(
            dir.path().join("scenes/bad.scene.json"),
            "{\"version\":2,\"nodes\":[]}\n",
        )
        .unwrap();
        manifest
            .scenes
            .insert("bad_doc".into(), "scenes/bad.scene.json".into());
        let bad_doc = edit(
            &project,
            &manifest,
            &json!({ "op": "inspect", "scene": "bad_doc" }),
        )
        .unwrap_err()
        .to_string();
        assert!(bad_doc.contains("version"));

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(
                dir.path().join(SCENE_REL),
                dir.path().join("scenes/link.scene.json"),
            )
            .unwrap();
            manifest
                .scenes
                .insert("linked".into(), "scenes/link.scene.json".into());
            let symlink_err = edit(
                &project,
                &manifest,
                &json!({ "op": "inspect", "scene": "linked" }),
            )
            .unwrap_err()
            .to_string();
            assert!(
                symlink_err.to_lowercase().contains("symlink"),
                "{symlink_err}"
            );
        }
    }
}
