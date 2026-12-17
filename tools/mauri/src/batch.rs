//! Multi-scene revision-checked 2D batch edits (port of `tools/batch2d.mjs`).
//!
//! Caller holds [`Project::lock`] and ensures no pending file-transaction journal.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

use crate::common::{pretty, sha, source_path};
use crate::manifest::{valid_id, Manifest};
use crate::project::Project;
use crate::transaction::{self, Change};

const FORBIDDEN_KEYS: [&str; 6] = [
    "id",
    "children",
    "proto",
    "__proto__",
    "prototype",
    "constructor",
];

struct Planned {
    scene: String,
    original_text: String,
    text: String,
    proposed_revision: String,
}

/// Apply a batch of per-scene edits with CAS revisions and optional dry-run.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let args_obj = args
        .as_object()
        .ok_or_else(|| anyhow!("Expected arguments object"))?;
    let dry_run = match args_obj.get("dryRun") {
        None => false,
        Some(value) => value
            .as_bool()
            .ok_or_else(|| anyhow!("Expected boolean dryRun"))?,
    };
    let edits = args_obj
        .get("edits")
        .and_then(Value::as_array)
        .filter(|arr| !arr.is_empty())
        .ok_or_else(|| anyhow!("Expected nonempty edits"))?;

    let manifest = Manifest::load(p)?;
    let allowed: HashSet<&str> = manifest.scenes.values().map(String::as_str).collect();

    let mut by_scene: Vec<(String, &Value)> = Vec::with_capacity(edits.len());
    let mut seen = HashSet::new();
    for edit in edits {
        let edit_obj = edit
            .as_object()
            .ok_or_else(|| anyhow!("Expected edit object"))?;
        let scene = require_scene_path(
            edit_obj
                .get("scene")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("Expected a .scene.json path"))?,
        )?;
        if !allowed.contains(scene.as_str()) {
            bail!("Scene is not registered in project.2d.json: {scene}");
        }
        if !seen.insert(scene.clone()) {
            bail!("Duplicate scene in edits: {scene}");
        }
        by_scene.push((scene, edit));
    }

    let mut planned = Vec::with_capacity(by_scene.len());
    for (scene, edit) in by_scene {
        planned.push(plan_edit(p, &scene, edit)?);
    }

    let mut revisions = Map::new();
    for item in &planned {
        revisions.insert(item.scene.clone(), json!(item.proposed_revision));
    }

    let undo_edits: Vec<Value> = planned
        .iter()
        .map(|item| {
            json!({
                "scene": item.scene,
                "expectedRevision": item.proposed_revision,
                "source": item.original_text,
            })
        })
        .collect();
    let undo = json!({ "op": "batch", "edits": undo_edits });

    if dry_run {
        return Ok(json!({
            "revisions": revisions,
            "undo": undo,
            "dryRun": true,
        }));
    }

    let changes: Vec<Change> = planned
        .iter()
        .map(|item| Change {
            path: item.scene.clone(),
            before: Some(item.original_text.as_bytes().to_vec()),
            after: Some(item.text.as_bytes().to_vec()),
        })
        .collect();
    transaction::commit(p, &changes)?;

    Ok(json!({
        "revisions": revisions,
        "undo": undo,
    }))
}

fn require_scene_path(path: &str) -> Result<String> {
    if !path.ends_with(".scene.json") || path.contains('\0') {
        bail!("Expected a .scene.json path");
    }
    source_path(path)?;
    Ok(path.to_string())
}

fn require_revision(value: Option<&Value>) -> Result<&str> {
    value
        .and_then(Value::as_str)
        .filter(|s| s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .ok_or_else(|| anyhow!("Expected sha256 expectedRevision"))
}

fn require_node_path<'a>(path: &'a str, label: &str) -> Result<&'a str> {
    if path.contains('\0') || path.contains("..") {
        bail!("Expected safe {label} path");
    }
    if !path.is_empty() && !path.split('/').all(|s| !s.is_empty() && valid_id(s)) {
        bail!("Expected safe {label} path");
    }
    Ok(path)
}

fn plan_edit(p: &Project, scene: &str, edit: &Value) -> Result<Planned> {
    let edit_obj = edit
        .as_object()
        .ok_or_else(|| anyhow!("Expected edit object"))?;
    let expected_revision = require_revision(edit_obj.get("expectedRevision"))?;

    let bytes = p.read(scene)?;
    let original_text =
        String::from_utf8(bytes).with_context(|| format!("{scene} must be valid UTF-8"))?;
    let revision = sha(original_text.as_bytes());
    if revision != expected_revision {
        bail!("Revision conflict: {scene}; current revision: {revision}");
    }

    let has_source = edit_obj.contains_key("source");
    let text = if has_source {
        if edit_obj.contains_key("changes") && !edit_obj["changes"].is_null() {
            bail!("Expected changes or source, not both");
        }
        let source = edit_obj
            .get("source")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Expected source string"))?;
        let source_doc: Value =
            serde_json::from_str(source).context("Expected valid JSON in source")?;
        crate::scene::expand(&source_doc)?;
        source.to_string()
    } else {
        let changes = edit_obj
            .get("changes")
            .and_then(Value::as_array)
            .filter(|arr| !arr.is_empty())
            .ok_or_else(|| anyhow!("Expected nonempty changes"))?;
        let mut doc: Value = serde_json::from_str(&original_text)
            .with_context(|| format!("{scene} is not valid JSON"))?;
        for change in changes {
            apply_change(&mut doc, change)?;
        }
        crate::scene::expand(&doc)?;
        String::from_utf8(pretty(&doc)?).context("pretty JSON must be UTF-8")?
    };

    let proposed_revision = sha(text.as_bytes());
    Ok(Planned {
        scene: scene.to_string(),
        original_text,
        text,
        proposed_revision,
    })
}

fn apply_change(doc: &mut Value, change: &Value) -> Result<()> {
    let change_obj = change
        .as_object()
        .ok_or_else(|| anyhow!("Expected change object"))?;
    let has_set = change_obj.contains_key("set");
    let has_remove = change_obj.get("remove") == Some(&Value::Bool(true));
    let has_insert = change_obj.contains_key("insert");
    let has_components = change_obj.contains_key("components");
    let op_count = usize::from(has_set)
        + usize::from(has_remove)
        + usize::from(has_insert)
        + usize::from(has_components);
    if op_count != 1 {
        bail!("Expected exactly one change operation");
    }

    if has_set {
        let node = change_obj
            .get("node")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Expected safe node path"))?;
        require_node_path(node, "node")?;
        return crate::edit::apply_changes(doc, std::slice::from_ref(change));
    }

    if has_remove {
        let path = require_node_path(
            change_obj
                .get("node")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("Expected safe node path"))?,
            "node",
        )?;
        let nodes = doc
            .get_mut("nodes")
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
        let (list, index) = locate_mut(nodes, path)?;
        list.remove(index);
        return Ok(());
    }

    if has_insert {
        let node = assert_insert_node(
            change_obj
                .get("insert")
                .ok_or_else(|| anyhow!("insert must be a node object"))?,
            "insert",
        )?;
        let parent = match change_obj.get("parent") {
            None => "",
            Some(value) => require_node_path(
                value
                    .as_str()
                    .ok_or_else(|| anyhow!("Expected safe parent path"))?,
                "parent",
            )?,
        };
        let nodes = doc
            .get_mut("nodes")
            .ok_or_else(|| anyhow!("scene.nodes must be an array"))?;
        let list = if parent.is_empty() {
            nodes
                .as_array_mut()
                .ok_or_else(|| anyhow!("scene.nodes must be an array"))?
        } else {
            let parent_node = find_explicit_mut(nodes, parent)?;
            if !matches!(parent_node.get("children"), Some(Value::Array(_))) {
                if parent_node.contains_key("children") {
                    bail!("Unknown node: {parent}");
                }
                parent_node.insert("children".into(), Value::Array(Vec::new()));
            }
            parent_node
                .get_mut("children")
                .and_then(Value::as_array_mut)
                .ok_or_else(|| anyhow!("Unknown node: {parent}"))?
        };
        let id = node
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("insert.id must match /^[a-z][a-z0-9_-]*$/"))?
            .to_string();
        if list
            .iter()
            .any(|n| n.get("id").and_then(Value::as_str) == Some(id.as_str()))
        {
            bail!("Duplicate sibling id: {id}");
        }
        list.push(Value::Object(node));
        return Ok(());
    }

    let path = require_node_path(
        change_obj
            .get("node")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Expected safe node path"))?,
        "node",
    )?;
    let nodes = doc
        .get_mut("nodes")
        .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
    let target = find_explicit_mut(nodes, path)?;
    let components = change_obj
        .get("components")
        .and_then(Value::as_object)
        .ok_or_else(|| anyhow!("Expected components object"))?;
    let merge = components.get("merge");
    let remove = components.get("remove");
    if merge.is_none() && remove.is_none() {
        bail!("Expected components.merge and/or components.remove");
    }
    if let Some(merge_val) = merge {
        merge_components(target, merge_val)?;
    }
    if let Some(remove_val) = remove {
        let names = remove_val
            .as_array()
            .ok_or_else(|| anyhow!("Expected components.remove array"))?;
        for name_val in names {
            let name = name_val.as_str().unwrap_or("");
            if name.is_empty() || FORBIDDEN_KEYS.contains(&name) {
                bail!("Unsafe component name: {name}");
            }
            if let Some(Value::Object(map)) = target.get_mut("components") {
                map.remove(name);
            }
        }
    }
    Ok(())
}

fn assert_insert_node(raw: &Value, ctx: &str) -> Result<Map<String, Value>> {
    let obj = raw
        .as_object()
        .ok_or_else(|| anyhow!("{ctx} must be a node object"))?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("{ctx}.id must match /^[a-z][a-z0-9_-]*$/"))?;
    if !valid_id(id) {
        bail!("{ctx}.id must match /^[a-z][a-z0-9_-]*$/");
    }
    for key in obj.keys() {
        if key == "proto" {
            bail!("Cannot set proto");
        }
    }
    Ok(obj.clone())
}

fn merge_components(target: &mut Map<String, Value>, merge: &Value) -> Result<()> {
    let merge_obj = merge
        .as_object()
        .ok_or_else(|| anyhow!("Expected components.merge object"))?;
    if !matches!(target.get("components"), Some(Value::Object(_))) {
        target.insert("components".into(), Value::Object(Map::new()));
    }
    let components = target
        .get_mut("components")
        .and_then(Value::as_object_mut)
        .expect("components object");
    for (name, value) in merge_obj {
        if name.is_empty() || FORBIDDEN_KEYS.contains(&name.as_str()) {
            bail!("Unsafe component name: {name}");
        }
        let next = match components.get(name) {
            Some(prev) if is_plain(prev) && is_plain(value) => deep_merge(prev, value)?,
            _ => value.clone(),
        };
        components.insert(name.clone(), next);
    }
    Ok(())
}

fn is_plain(v: &Value) -> bool {
    v.is_object()
}

fn deep_merge(base: &Value, override_v: &Value) -> Result<Value> {
    let base_obj = base.as_object().expect("plain object");
    let ov_obj = override_v.as_object().expect("plain object");
    let mut out = base_obj.clone();
    for (k, v) in ov_obj {
        if FORBIDDEN_KEYS.contains(&k.as_str()) {
            bail!("Unsafe component key: {k}");
        }
        let next = match out.get(k) {
            Some(existing) if is_plain(existing) && is_plain(v) => deep_merge(existing, v)?,
            _ => v.clone(),
        };
        out.insert(k.clone(), next);
    }
    Ok(Value::Object(out))
}

fn find_explicit_mut<'a>(nodes: &'a mut Value, path: &str) -> Result<&'a mut Map<String, Value>> {
    require_node_path(path, "node")?;
    let mut current = nodes;
    let mut parts = path.split('/').peekable();
    while let Some(id) = parts.next() {
        let arr = current
            .as_array_mut()
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
        let index = arr
            .iter()
            .position(|n| n.get("id").and_then(Value::as_str) == Some(id))
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
        let node = arr
            .get_mut(index)
            .and_then(Value::as_object_mut)
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
        if parts.peek().is_none() {
            return Ok(node);
        }
        current = match node.get_mut("children") {
            Some(children) => children,
            None => bail!("Unknown node: {path}"),
        };
    }
    bail!("Unknown node: {path}")
}

fn locate_mut<'a>(nodes: &'a mut Value, path: &str) -> Result<(&'a mut Vec<Value>, usize)> {
    if path.is_empty() {
        bail!("Expected safe node path");
    }
    require_node_path(path, "node")?;
    let parts: Vec<&str> = path.split('/').collect();
    if parts.len() == 1 {
        let arr = nodes
            .as_array_mut()
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
        let index = arr
            .iter()
            .position(|n| n.get("id").and_then(Value::as_str) == Some(parts[0]))
            .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
        return Ok((arr, index));
    }
    let parent_path = parts[..parts.len() - 1].join("/");
    let id = parts[parts.len() - 1];
    let parent = find_explicit_mut(nodes, &parent_path)?;
    if !matches!(parent.get("children"), Some(Value::Array(_))) {
        parent.insert("children".into(), Value::Array(Vec::new()));
    }
    let children = parent
        .get_mut("children")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
    let index = children
        .iter()
        .position(|n| n.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| anyhow!("Unknown node: {path}"))?;
    Ok((children, index))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::fs;
    use tempfile::tempdir;

    fn scene_doc_a() -> Value {
        json!({
            "version": 1,
            "prefabs": {
                "sprite": { "width": 16, "height": 16, "components": { "sprite": {} } }
            },
            "nodes": [{
                "id": "root",
                "x": 0,
                "y": 0,
                "children": [
                    { "id": "hero", "prefab": "sprite", "x": 10, "components": { "marker": { "n": 1 } } },
                    { "id": "tree", "x": 5, "y": 5 }
                ]
            }]
        })
    }

    fn scene_doc_b() -> Value {
        json!({
            "version": 1,
            "prefabs": {},
            "nodes": [{ "id": "only", "x": 0, "y": 0 }]
        })
    }

    fn write_project(
        root: &std::path::Path,
        scenes: &[(&str, &str, &Value)],
    ) -> HashMap<String, String> {
        let mut scene_map = Map::new();
        let mut files = HashMap::new();
        for (id, rel, doc) in scenes {
            scene_map.insert((*id).into(), json!(rel));
            if let Some(parent) = std::path::Path::new(rel).parent() {
                if !parent.as_os_str().is_empty() {
                    fs::create_dir_all(root.join(parent)).unwrap();
                }
            }
            let bytes = pretty(doc).unwrap();
            fs::write(root.join(rel), &bytes).unwrap();
            files.insert((*rel).to_string(), sha(&bytes));
        }
        let start = scenes[0].0;
        let manifest = json!({
            "version": 1,
            "id": "batch",
            "title": "Batch",
            "width": 320,
            "height": 180,
            "entry": "main.mjs",
            "renderer": "canvas",
            "scenes": Value::Object(scene_map),
            "start": start,
            "assets": {}
        });
        fs::write(root.join("project.2d.json"), pretty(&manifest).unwrap()).unwrap();
        fs::write(root.join("main.mjs"), "export {};\n").unwrap();
        files
    }

    #[test]
    fn dry_run_validates_without_writing() {
        let dir = tempdir().unwrap();
        let files = write_project(dir.path(), &[("one", "a.scene.json", &scene_doc_a())]);
        let project = Project::open(dir.path()).unwrap();
        let before = fs::read(dir.path().join("a.scene.json")).unwrap();
        let rev = &files["a.scene.json"];

        let preview = run(
            &project,
            &json!({
                "dryRun": true,
                "edits": [{
                    "scene": "a.scene.json",
                    "expectedRevision": rev,
                    "changes": [{ "node": "root/tree", "set": { "x": 99 } }]
                }]
            }),
        )
        .unwrap();
        assert_eq!(preview["dryRun"], true);
        assert_ne!(preview["revisions"]["a.scene.json"], json!(rev));
        assert_eq!(fs::read(dir.path().join("a.scene.json")).unwrap(), before);

        let err = run(
            &project,
            &json!({
                "dryRun": "yes",
                "edits": [{
                    "scene": "a.scene.json",
                    "expectedRevision": rev,
                    "changes": [{ "node": "root/tree", "set": { "x": 99 } }]
                }]
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Expected boolean dryRun"));
    }

    #[test]
    fn cas_multi_scene_apply_undo_redo() {
        let dir = tempdir().unwrap();
        let files = write_project(
            dir.path(),
            &[
                ("one", "a.scene.json", &scene_doc_a()),
                ("two", "scenes/b.scene.json", &scene_doc_b()),
            ],
        );
        let project = Project::open(dir.path()).unwrap();
        let _lock = project.lock().unwrap();
        let original_a = fs::read(dir.path().join("a.scene.json")).unwrap();
        let original_b = fs::read(dir.path().join("scenes/b.scene.json")).unwrap();

        let applied = run(
            &project,
            &json!({
                "edits": [
                    {
                        "scene": "a.scene.json",
                        "expectedRevision": files["a.scene.json"],
                        "changes": [
                            { "node": "root/tree", "set": { "x": 9 } },
                            { "parent": "root", "insert": { "id": "bush", "x": 1, "y": 2 } },
                            { "node": "root/hero", "components": { "merge": { "marker": { "n": 2 } } } }
                        ]
                    },
                    {
                        "scene": "scenes/b.scene.json",
                        "expectedRevision": files["scenes/b.scene.json"],
                        "changes": [
                            { "node": "only", "remove": true },
                            { "insert": { "id": "repl", "x": 3, "y": 4 } }
                        ]
                    }
                ]
            }),
        )
        .unwrap();

        let changed_a = fs::read(dir.path().join("a.scene.json")).unwrap();
        let changed_b = fs::read(dir.path().join("scenes/b.scene.json")).unwrap();
        assert_ne!(changed_a, original_a);
        assert_ne!(changed_b, original_b);
        assert_eq!(applied["revisions"]["a.scene.json"], json!(sha(&changed_a)));
        assert_eq!(
            applied["revisions"]["scenes/b.scene.json"],
            json!(sha(&changed_b))
        );
        assert_eq!(applied["undo"]["op"], "batch");
        assert!(applied["undo"]["edits"].is_array());

        let a: Value = serde_json::from_slice(&changed_a).unwrap();
        assert_eq!(a["nodes"][0]["children"][1]["x"], 9);
        assert!(a["nodes"][0]["children"]
            .as_array()
            .unwrap()
            .iter()
            .any(|n| n["id"] == "bush"));
        assert_eq!(a["nodes"][0]["children"][0]["components"]["marker"]["n"], 2);
        let b: Value = serde_json::from_slice(&changed_b).unwrap();
        assert_eq!(b["nodes"][0]["id"], "repl");

        let undone = run(&project, &applied["undo"]).unwrap();
        assert_eq!(
            fs::read(dir.path().join("a.scene.json")).unwrap(),
            original_a
        );
        assert_eq!(
            fs::read(dir.path().join("scenes/b.scene.json")).unwrap(),
            original_b
        );
        assert_eq!(undone["revisions"]["a.scene.json"], json!(sha(&original_a)));
        assert_eq!(
            undone["revisions"]["scenes/b.scene.json"],
            json!(sha(&original_b))
        );

        let redone = run(&project, &undone["undo"]).unwrap();
        assert_eq!(
            fs::read(dir.path().join("a.scene.json")).unwrap(),
            changed_a
        );
        assert_eq!(
            fs::read(dir.path().join("scenes/b.scene.json")).unwrap(),
            changed_b
        );
        assert_eq!(
            redone["revisions"]["a.scene.json"],
            applied["revisions"]["a.scene.json"]
        );
        assert_eq!(
            redone["revisions"]["scenes/b.scene.json"],
            applied["revisions"]["scenes/b.scene.json"]
        );
    }

    #[test]
    fn revision_conflict_on_second_scene_writes_nothing() {
        let dir = tempdir().unwrap();
        let files = write_project(
            dir.path(),
            &[
                ("one", "a.scene.json", &scene_doc_a()),
                ("two", "b.scene.json", &scene_doc_b()),
            ],
        );
        let project = Project::open(dir.path()).unwrap();
        let _lock = project.lock().unwrap();
        let before_a = fs::read(dir.path().join("a.scene.json")).unwrap();
        let before_b = fs::read(dir.path().join("b.scene.json")).unwrap();
        let mut stale_b = before_b.clone();
        stale_b.push(b' ');
        fs::write(dir.path().join("b.scene.json"), &stale_b).unwrap();

        let err = run(
            &project,
            &json!({
                "edits": [
                    {
                        "scene": "a.scene.json",
                        "expectedRevision": files["a.scene.json"],
                        "changes": [{ "node": "root/tree", "set": { "x": 1 } }]
                    },
                    {
                        "scene": "b.scene.json",
                        "expectedRevision": files["b.scene.json"],
                        "changes": [{ "node": "only", "set": { "x": 2 } }]
                    }
                ]
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Revision conflict: b.scene.json"));
        assert_eq!(fs::read(dir.path().join("a.scene.json")).unwrap(), before_a);
        assert_eq!(fs::read(dir.path().join("b.scene.json")).unwrap(), stale_b);
    }

    #[test]
    fn rejects_unregistered_forbidden_and_expanded_only_nodes() {
        let dir = tempdir().unwrap();
        let files = write_project(dir.path(), &[("one", "a.scene.json", &scene_doc_a())]);
        let project = Project::open(dir.path()).unwrap();
        let rev = &files["a.scene.json"];

        let unregistered = run(
            &project,
            &json!({
                "edits": [{
                    "scene": "missing.scene.json",
                    "expectedRevision": rev,
                    "changes": [{ "node": "root", "set": { "x": 1 } }]
                }]
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(
            unregistered.contains("not registered") || unregistered.contains("reserved"),
            "{unregistered}"
        );

        let forbidden = run(
            &project,
            &json!({
                "edits": [{
                    "scene": "a.scene.json",
                    "expectedRevision": rev,
                    "changes": [{ "node": "root", "set": { "children": [] } }]
                }]
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(forbidden.contains("Cannot set children"));

        let expanded = run(
            &project,
            &json!({
                "edits": [{
                    "scene": "a.scene.json",
                    "expectedRevision": rev,
                    "changes": [{ "node": "root/hero/glow", "set": { "x": 1 } }]
                }]
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(expanded.contains("Unknown node"));
    }
}
