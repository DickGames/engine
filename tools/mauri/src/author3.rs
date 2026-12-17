//! 3D scene authoring (port of `tools/scenes.mjs` and `tools/scene-batch.mjs`).
//!
//! Caller holds [`crate::project::Project::lock`] and must clear pending file-transaction
//! journals before commits.

use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use crate::common::{pretty, sha, source_path};
use crate::project::Project;
use crate::scene3;
use crate::transaction::{self, Change};

const UNDO_DIR: &str = ".engine-cache/undo";
const SCENE_SECTIONS: &[&str] = &[
    "camera",
    "hud",
    "lighting",
    "gravity",
    "fragment",
    "instances",
    "spawnables",
    "resources",
    "navigation",
];

/// MCP / CLI dispatch for 3D scene tools.
pub fn call(p: &Project, name: &str, args: &Value) -> Result<Value> {
    match name {
        "scene_schema" => scene_schema(p),
        "scene_inspect" => scene_inspect(p, args),
        "scene_apply" => scene_apply(p, args),
        "scene_batch" => scene_batch(p, args),
        "scene_undo" => scene_undo(p, args),
        other => bail!("unknown scene tool: {other}"),
    }
}

/// Unified entry when arguments carry `op` / `name` (same payload as individual tools).
fn scene_path(name: &str) -> bool {
    if name == "scene.json" {
        return true;
    }
    if name.contains(['\\', ':', '?', '#', '%']) {
        return false;
    }
    let ok = name.starts_with("prefabs/") || name.starts_with("scenes/");
    ok && name.ends_with(".json")
        && name
            .split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.'))
}

fn require_scene_path(path: &str) -> Result<String> {
    source_path(path)?;
    ensure!(
        scene_path(path),
        "Expected scene.json, scenes/<name>.json or prefabs/<name>.json"
    );
    Ok(path.to_string())
}

fn require_revision(value: Option<&Value>) -> Result<&str> {
    value
        .and_then(Value::as_str)
        .filter(|s| s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .ok_or_else(|| anyhow!("Expected sha256 expectedRevision"))
}

fn load_json(p: &Project, path: &str) -> Result<Value> {
    let bytes = p.read(path).with_context(|| path.to_string())?;
    serde_json::from_slice(&bytes).with_context(|| format!("{path} is not valid JSON"))
}

fn inspect_bytes(p: &Project, path: &str) -> Result<(String, Value, String)> {
    let rel = require_scene_path(path)?;
    let bytes = p.read(&rel)?;
    let text = String::from_utf8(bytes.clone()).context("scene must be UTF-8")?;
    let scene = serde_json::from_str(&text).context("scene JSON")?;
    Ok((rel, scene, sha(bytes.as_slice())))
}

fn scene_schema(p: &Project) -> Result<Value> {
    Ok(json!({
        "scene": builtin_scene_schema(),
        "components": optional_schema_map(p, "components.schema.json")?,
        "resources": optional_schema_map(p, "resources.schema.json")?,
    }))
}

fn optional_schema_map(p: &Project, name: &str) -> Result<Value> {
    match p.read(name) {
        Ok(bytes) => {
            let v: Value = serde_json::from_slice(&bytes)
                .with_context(|| format!("{name} must be valid JSON"))?;
            match v {
                Value::Object(map) => Ok(Value::Object(map)),
                _ => bail!("Expected a schema map in {name}"),
            }
        }
        Err(_) => Ok(json!({})),
    }
}

fn builtin_scene_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "version": { "const": 1 },
            "resources": { "type": "object" },
            "navigation": { "type": "object" },
            "gravity": { "type": "array" },
            "camera": { "type": "object" },
            "lighting": { "type": "object" },
            "hud": { "type": "object" },
            "fragment": { "type": "boolean" },
            "spawnables": { "type": "object" },
            "instances": { "type": "array" },
            "entities": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "parent": { "type": ["string", "null"] },
                        "position": { "type": "array" },
                        "rotation": { "type": "array" },
                        "scale": {},
                        "shape": { "enum": ["box", "mesh", "sphere"] },
                        "asset": { "type": ["string", "null"] },
                        "components": { "type": "object" },
                        "body": { "type": ["object", "null"] }
                    },
                    "required": ["id"]
                }
            }
        },
        "required": ["version"],
        "additionalProperties": false
    })
}

fn scene_inspect(p: &Project, args: &Value) -> Result<Value> {
    let obj = args.as_object().context("inspect arguments object")?;
    let spatial = ["route", "placement", "id"]
        .iter()
        .filter(|k| obj.contains_key(**k))
        .count()
        + usize::from(obj.contains_key("area") || obj.contains_key("near"));
    ensure!(spatial <= 1, "Choose one scene query");
    let path = obj
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or("scene.json");
    let (rel, scene, revision) = inspect_bytes(p, path)?;
    if let Some(query) = obj.get("atlas") {
        ensure!(spatial == 0, "Choose atlas or another query");
        let compiled = scene3::compile(p, &rel)?;
        let atlas = crate::probe_atlas::inspect(p, &rel, &compiled, query)?;
        return Ok(json!({"path":rel,"revision":revision,"atlas":atlas}));
    }
    let expanded = obj
        .get("expanded")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut out = json!({ "path": rel, "revision": revision, "scene": scene });
    if expanded {
        let compiled = scene3::compile(p, &rel)?;
        if let Some(map) = out.as_object_mut() {
            map.insert("compiled".into(), compiled);
        }
    }
    if spatial > 0 && !obj.contains_key("id") {
        let mut result =
            crate::spatial::query(p, &rel, out.get("compiled").unwrap_or(&scene), &scene, args)?;
        result["path"] = json!(rel);
        result["revision"] = json!(revision);
        if result["edit"].is_object() {
            result["edit"]["expectedRevision"] = json!(revision);
        }
        return Ok(result);
    }
    if let Some(id) = obj.get("id").and_then(Value::as_str) {
        let source = if expanded {
            out.get("compiled").unwrap_or(&out["scene"])
        } else {
            &out["scene"]
        };
        let entity = source
            .get("entities")
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter()
                    .find(|e| e.get("id").and_then(Value::as_str) == Some(id))
            })
            .ok_or_else(|| anyhow!("Unknown entity {id}"))?;
        return Ok(json!({
            "path": rel,
            "revision": revision,
            "entity": entity,
        }));
    }
    Ok(out)
}

fn scene_apply(p: &Project, args: &Value) -> Result<Value> {
    let obj = args.as_object().context("apply arguments object")?;

    let path = obj
        .get("path")
        .and_then(Value::as_str)
        .unwrap_or("scene.json");
    let dry_run = match obj.get("dryRun") {
        None => false,
        Some(v) => v
            .as_bool()
            .ok_or_else(|| anyhow!("Expected boolean dryRun"))?,
    };
    let expected = require_revision(obj.get("expectedRevision"))?;
    let ops = obj
        .get("operations")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .ok_or_else(|| anyhow!("Expected revision and a nonempty operations array"))?;
    apply_one(p, path, expected, ops, dry_run, obj.get("requirePlacement"))
}

fn scene_batch(p: &Project, args: &Value) -> Result<Value> {
    let obj = args.as_object().context("batch arguments object")?;
    let dry_run = match obj.get("dryRun") {
        None => false,
        Some(v) => v
            .as_bool()
            .ok_or_else(|| anyhow!("Expected boolean dryRun"))?,
    };
    let edits = obj
        .get("edits")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .ok_or_else(|| anyhow!("Expected edits with operations and optional boolean dryRun"))?;
    batch_apply(p, edits, dry_run)
}

struct PlannedFile {
    path: String,
    original: String,
    text: String,
    revision: String,
    proposed_revision: String,
    changes: Value,
}

fn apply_one(
    p: &Project,
    path: &str,
    expected: &str,
    operations: &[Value],
    dry_run: bool,
    placement: Option<&Value>,
) -> Result<Value> {
    let rel = require_scene_path(path)?;
    let (loaded_path, mut scene, revision) = inspect_bytes(p, &rel)?;
    ensure!(loaded_path == rel, "path mismatch");
    if revision != expected {
        bail!("Revision conflict; current revision: {revision}");
    }
    let original = String::from_utf8(p.read(&rel)?)?;
    ensure!(sha(original.as_bytes()) == revision, "Revision conflict");
    edit_entities(&mut scene, operations, p, &rel)?;
    validate_scene_document(p, &rel, &scene, None)?;
    let overlay = HashMap::from([(rel.clone(), scene.clone())]);
    validate_linked_documents(p, &overlay)?;
    if let Some(request) = placement {
        let compiled = scene3::compile_with(p, &rel, &overlay)?;
        crate::spatial::query(
            p,
            &rel,
            &compiled,
            &scene,
            &json!({"requirePlacement":request}),
        )?;
    }
    let text = scene_to_text(&scene)?;
    let proposed_revision = sha(text.as_bytes());
    let before: Value = serde_json::from_str(&original)?;
    let changes = scene_changes(&before, &scene);
    if dry_run {
        return Ok(json!({
            "path": rel,
            "revision": revision,
            "proposedRevision": proposed_revision,
            "changes": changes,
            "dryRun": true,
        }));
    }
    let change = Change {
        path: rel.clone(),
        before: Some(original.as_bytes().to_vec()),
        after: Some(text.as_bytes().to_vec()),
    };
    let record = serde_json::to_string(&json!({
        "path": rel,
        "revision": proposed_revision,
        "original": original,
    }))?;
    let checkpoint = sha(record.as_bytes());
    commit_with_checkpoint(p, vec![change], &checkpoint, record)?;
    Ok(json!({
        "path": rel,
        "revision": proposed_revision,
        "changes": changes,
        "checkpoint": checkpoint,
    }))
}

fn batch_apply(p: &Project, edits: &[Value], dry_run: bool) -> Result<Value> {
    // File order is part of the recovery checkpoint hash and the public report.
    let mut requests = BTreeMap::new();
    for edit in edits {
        let e = edit.as_object().context("edit object")?;
        let path = require_scene_path(
            e.get("path")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("Expected distinct scene paths"))?,
        )?;
        if !e
            .get("operations")
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty())
        {
            bail!("Expected edits with operations and optional boolean dryRun");
        }
        if requests.insert(path.clone(), edit).is_some() {
            bail!("Expected distinct scene paths");
        }
    }
    let mut overlay: HashMap<String, Value> = HashMap::new();
    let mut planned = Vec::new();
    for (path, edit) in &requests {
        let e = edit.as_object().unwrap();
        let expected = require_revision(e.get("expectedRevision"))?;
        let ops = e.get("operations").and_then(Value::as_array).unwrap();
        let (_, mut scene, revision) = inspect_bytes(p, path)?;
        if revision != expected {
            bail!("Revision conflict: {path}");
        }
        let original = String::from_utf8(p.read(path)?)?;
        ensure!(sha(original.as_bytes()) == revision, "Revision conflict");
        edit_entities(&mut scene, ops, p, path)?;
        overlay.insert(path.clone(), scene.clone());
        let text = scene_to_text(&scene)?;
        let before: Value = serde_json::from_str(&original)?;
        planned.push(PlannedFile {
            path: path.clone(),
            original,
            proposed_revision: sha(text.as_bytes()),
            text,
            revision,
            changes: scene_changes(&before, &scene),
        });
    }
    validate_linked_documents(p, &overlay)?;
    for path in list_documents(p, requests.keys())? {
        if let Some(doc) = overlay.get(&path) {
            validate_scene_document(p, &path, doc, Some(&overlay))?;
        }
    }
    finish_planned(p, dry_run, planned)
}

fn finish_planned(p: &Project, dry_run: bool, files: Vec<PlannedFile>) -> Result<Value> {
    let result_files: Vec<Value> = files
        .iter()
        .map(|f| {
            json!({
                "path": f.path,
                "revision": if dry_run { &f.revision } else { &f.proposed_revision },
                "proposedRevision": f.proposed_revision,
                "changes": f.changes,
            })
        })
        .collect();
    let body = json!({
        "dryRun": dry_run,
        "files": result_files,
    });
    if dry_run || files.is_empty() {
        return Ok(body);
    }
    let record_files: Vec<Value> = files
        .iter()
        .map(|f| {
            json!({
                "path": f.path,
                "revision": f.proposed_revision,
                "original": f.original,
            })
        })
        .collect();
    let record = serde_json::to_string(&json!({ "files": record_files }))?;
    let checkpoint = sha(record.as_bytes());
    let changes: Vec<Change> = files
        .iter()
        .map(|f| Change {
            path: f.path.clone(),
            before: Some(f.original.as_bytes().to_vec()),
            after: Some(f.text.as_bytes().to_vec()),
        })
        .collect();
    commit_with_checkpoint(p, changes, &checkpoint, record)?;
    let mut out = body;
    if let Some(map) = out.as_object_mut() {
        map.insert("checkpoint".into(), json!(checkpoint));
    }
    Ok(out)
}

fn scene_undo(p: &Project, args: &Value) -> Result<Value> {
    let checkpoint = args
        .get("checkpoint")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Invalid checkpoint"))?;
    if checkpoint.len() != 64
        || !checkpoint
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
    {
        bail!("Invalid checkpoint");
    }
    let rel = format!("{UNDO_DIR}/{checkpoint}.json");
    let raw = String::from_utf8(p.read(&rel).context("Damaged checkpoint")?)?;
    if sha(raw.as_bytes()) != checkpoint {
        bail!("Damaged checkpoint");
    }
    let record: Value = serde_json::from_str(&raw).context("Damaged checkpoint")?;
    if let Some(files) = record.get("files").and_then(Value::as_array) {
        return undo_batch_files(p, files);
    }
    let path = record
        .get("path")
        .and_then(Value::as_str)
        .context("Damaged checkpoint")?;
    let revision = record
        .get("revision")
        .and_then(Value::as_str)
        .context("Damaged checkpoint")?;
    let original = record
        .get("original")
        .and_then(Value::as_str)
        .context("Damaged checkpoint")?;
    undo_single(p, path, revision, original)
}

fn undo_single(p: &Project, path: &str, revision: &str, original: &str) -> Result<Value> {
    let rel = require_scene_path(path)?;
    let (_, _, current) = inspect_bytes(p, &rel)?;
    if current != revision {
        bail!("Revision conflict: scene changed after checkpoint");
    }
    let bytes = p.read(&rel)?;
    let text = String::from_utf8(bytes)?;
    if sha(text.as_bytes()) != revision {
        bail!("Revision conflict: {path}");
    }
    let change = Change {
        path: rel.clone(),
        before: Some(text.as_bytes().to_vec()),
        after: Some(original.as_bytes().to_vec()),
    };
    let inverse_record = serde_json::to_string(&json!({
        "path": rel,
        "revision": sha(original.as_bytes()),
        "original": text,
    }))?;
    let inverse = sha(inverse_record.as_bytes());
    commit_with_checkpoint(p, vec![change], &inverse, inverse_record)?;
    Ok(json!({
        "path": rel,
        "revision": sha(original.as_bytes()),
        "checkpoint": inverse,
    }))
}

fn undo_batch_files(p: &Project, files: &[Value]) -> Result<Value> {
    let mut changes = Vec::new();
    let mut inverse_files = Vec::new();
    for f in files {
        let path = f
            .get("path")
            .and_then(Value::as_str)
            .context("checkpoint")?;
        let revision = f
            .get("revision")
            .and_then(Value::as_str)
            .context("checkpoint")?;
        let original = f
            .get("original")
            .and_then(Value::as_str)
            .context("checkpoint")?;
        let rel = require_scene_path(path)?;
        let bytes = p.read(&rel)?;
        let text = String::from_utf8(bytes)?;
        if sha(text.as_bytes()) != revision {
            bail!("Revision conflict: {path}");
        }
        changes.push(Change {
            path: rel.clone(),
            before: Some(text.as_bytes().to_vec()),
            after: Some(original.as_bytes().to_vec()),
        });
        inverse_files.push(json!({
            "path": rel,
            "revision": sha(original.as_bytes()),
            "original": text,
        }));
    }
    let inverse_record = serde_json::to_string(&json!({ "files": inverse_files }))?;
    let inverse = sha(inverse_record.as_bytes());
    commit_with_checkpoint(p, changes, &inverse, inverse_record)?;
    Ok(json!({ "checkpoint": inverse }))
}

// Store exact preimages in the same durable commit as the documents.
fn commit_with_checkpoint(
    p: &Project,
    mut changes: Vec<Change>,
    key: &str,
    record: String,
) -> Result<()> {
    let path = format!("{UNDO_DIR}/{key}.json");
    if p.resolve(&path)?.try_exists()? {
        ensure!(p.read(&path)? == record.as_bytes(), "Damaged checkpoint");
    } else {
        changes.push(Change {
            path,
            before: None,
            after: Some(record.into_bytes()),
        });
    }
    transaction::commit(p, &changes)?;
    Ok(())
}

fn scene_to_text(scene: &Value) -> Result<String> {
    String::from_utf8(pretty(scene)?).context("pretty JSON must be UTF-8")
}

fn edit_entities(scene: &mut Value, operations: &[Value], p: &Project, path: &str) -> Result<()> {
    let map = scene.as_object_mut().context("scene object")?;
    if !map.contains_key("entities") {
        map.insert("entities".into(), json!([]));
    }
    for op in operations {
        if matches!(op["op"].as_str(), Some("relative" | "onTop")) {
            let position =
                crate::spatial::query(p, path, &Value::Object(map.clone()), &Value::Null, op)?;
            map.get_mut("entities")
                .and_then(Value::as_array_mut)
                .context("entities")?
                .iter_mut()
                .find(|e| e["id"] == op["id"])
                .context("Missing item")?["position"] = position;
            continue;
        }
        if spatial_edit(map, op, p)? {
            continue;
        }
        let op_obj = op.as_object().context("operation object")?;
        if op_obj.get("op").and_then(Value::as_str) == Some("add") {
            let entity = op_obj.get("entity").context("add requires entity")?.clone();
            ensure_entity_id(&entity)?;
            map.get_mut("entities")
                .and_then(Value::as_array_mut)
                .unwrap()
                .push(entity);
            continue;
        }
        if op_obj.get("op").and_then(Value::as_str) == Some("scene") {
            let values = op_obj
                .get("values")
                .and_then(Value::as_object)
                .context("scene values object")?;
            for (key, value) in values {
                if !SCENE_SECTIONS.contains(&key.as_str()) {
                    bail!("Unsupported scene property {key}");
                }
                map.insert(key.clone(), value.clone());
            }
            continue;
        }
        let id = op_obj
            .get("id")
            .and_then(Value::as_str)
            .context("operation id")?;
        let entities = map
            .get_mut("entities")
            .and_then(Value::as_array_mut)
            .context("entities array")?;
        let index = entities
            .iter()
            .position(|e| e.get("id").and_then(Value::as_str) == Some(id))
            .ok_or_else(|| anyhow!("Unknown entity {id}"))?;
        if op_obj.get("op").and_then(Value::as_str) == Some("remove") {
            entities.remove(index);
            continue;
        }
        if op_obj.get("op").and_then(Value::as_str) == Some("patch") {
            let values = op_obj
                .get("values")
                .and_then(Value::as_object)
                .filter(|o| !o.is_empty())
                .context("Expected patch values preserving entity id")?;
            if values.contains_key("id") {
                bail!("Expected patch values preserving entity id");
            }
            let merged = merge_entity(&entities[index], values);
            entities[index] = merged;
            continue;
        }
        bail!("Unsupported operation {:?}", op_obj.get("op"));
    }
    Ok(())
}

fn spatial_edit(scene: &mut Map<String, Value>, op: &Value, _p: &Project) -> Result<bool> {
    let op_obj = op.as_object().context("operation object")?;
    let kind = op_obj.get("op").and_then(Value::as_str);

    if kind == Some("repeat") {
        apply_repeat(scene, op_obj)?;
        return Ok(true);
    }
    if kind == Some("override") || kind == Some("revert") {
        apply_override(scene, op_obj, kind == Some("revert"))?;
        return Ok(true);
    }
    Ok(false)
}

fn apply_repeat(scene: &mut Map<String, Value>, op: &Map<String, Value>) -> Result<()> {
    let id = op.get("id").and_then(Value::as_str).context("repeat id")?;
    let step = op
        .get("step")
        .and_then(Value::as_array)
        .filter(|a| a.len() == 3 && a.iter().all(|v| v.as_f64().is_some()))
        .context("Expected step and 1..256 new instance IDs")?;
    let ids = op
        .get("ids")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty() && a.len() <= 256)
        .context("Expected step and 1..256 new instance IDs")?;
    let instances = scene
        .get_mut("instances")
        .and_then(Value::as_array_mut)
        .context("instances array")?;
    let source = instances
        .iter()
        .find(|i| i.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| anyhow!("Unknown instance {id}"))?
        .clone();
    let mut used: HashSet<String> = instances
        .iter()
        .filter_map(|i| i.get("id").and_then(Value::as_str).map(str::to_owned))
        .collect();
    for (i, new_id) in ids.iter().enumerate() {
        let new_id = new_id
            .as_str()
            .filter(|s| !s.is_empty())
            .context("Invalid or duplicate instance ID")?;
        if !used.insert(new_id.to_owned()) {
            bail!("Invalid or duplicate instance ID");
        }
        let mut inst = source.clone();
        if let Some(obj) = inst.as_object_mut() {
            obj.insert("id".into(), json!(new_id));
            let pos = obj
                .get("position")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_else(|| vec![json!(0.0); 3]);
            let mut next = Vec::new();
            for (axis, s) in pos.iter().zip(step.iter()) {
                let base = axis.as_f64().unwrap_or(0.0);
                let delta = s.as_f64().unwrap_or(0.0) * (i as f64 + 1.0);
                next.push(json!(base + delta));
            }
            obj.insert("position".into(), Value::Array(next));
        }
        instances.push(inst);
    }
    Ok(())
}

fn apply_override(
    scene: &mut Map<String, Value>,
    op: &Map<String, Value>,
    revert: bool,
) -> Result<()> {
    let id = op
        .get("id")
        .and_then(Value::as_str)
        .context("instance id")?;
    let entity = op
        .get("entity")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("Expected local entity ID")?;
    let instances = scene
        .get_mut("instances")
        .and_then(Value::as_array_mut)
        .context("instances array")?;
    let inst = instances
        .iter_mut()
        .find(|i| i.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| anyhow!("Unknown instance {id}"))?;
    let obj = inst.as_object_mut().context("instance object")?;
    let mut patches = obj
        .get("overrides")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    if revert {
        if patches.remove(entity).is_none() {
            bail!("No override for {entity}");
        }
    } else {
        let values = op
            .get("values")
            .and_then(Value::as_object)
            .context("Expected override fields preserving ID")?;
        if values.contains_key("id") {
            bail!("Expected override fields preserving ID");
        }
        let base = patches.get(entity).cloned().unwrap_or(json!({}));
        let merged = merge_entity(&base, values);
        patches.insert(entity.to_string(), merged);
    }
    if patches.is_empty() {
        obj.remove("overrides");
    } else {
        obj.insert("overrides".into(), Value::Object(patches));
    }
    Ok(())
}

fn merge_entity(base: &Value, patch: &Map<String, Value>) -> Value {
    let mut out = base.as_object().cloned().unwrap_or_default();
    for (k, v) in patch {
        out.insert(k.clone(), v.clone());
    }
    Value::Object(out)
}

fn ensure_entity_id(entity: &Value) -> Result<()> {
    let id = entity
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("entity id")?;
    ensure!(!id.contains('/') && !id.contains('\\'));
    Ok(())
}

pub(crate) fn scene_changes(before: &Value, updated: &Value) -> Value {
    let mut changes = Vec::new();
    let keys: BTreeSet<String> = before
        .as_object()
        .map(|o| o.keys().cloned().collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .chain(
            updated
                .as_object()
                .map(|o| o.keys().cloned().collect::<Vec<_>>())
                .unwrap_or_default(),
        )
        .collect();
    for key in keys {
        if key == "entities" {
            let a: HashMap<_, _> = before
                .get("entities")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|e| {
                    e.get("id")
                        .and_then(Value::as_str)
                        .map(|id| (id.to_string(), e.clone()))
                })
                .collect();
            let b: HashMap<_, _> = updated
                .get("entities")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|e| {
                    e.get("id")
                        .and_then(Value::as_str)
                        .map(|id| (id.to_string(), e.clone()))
                })
                .collect();
            for id in a.keys().chain(b.keys()).collect::<BTreeSet<_>>() {
                let before_e = a.get(id);
                let after_e = b.get(id);
                if before_e != after_e {
                    changes.push(json!({
                        "id": id,
                        "before": before_e,
                        "after": after_e,
                    }));
                }
            }
        } else if before.get(&key) != updated.get(&key) {
            changes.push(json!({
                "section": key,
                "before": before.get(&key),
                "after": updated.get(&key),
            }));
        }
    }
    Value::Array(changes)
}

fn validate_scene_document(
    p: &Project,
    path: &str,
    scene: &Value,
    overlay: Option<&HashMap<String, Value>>,
) -> Result<()> {
    ensure!(
        scene.get("version").and_then(Value::as_u64) == Some(1),
        "scene version must be 1"
    );
    let entities = scene.get("entities").and_then(Value::as_array);
    if let Some(list) = entities {
        let mut seen = HashSet::new();
        for e in list {
            let id = e.get("id").and_then(Value::as_str).context("entity id")?;
            if !seen.insert(id) {
                bail!("Duplicate entity {id}");
            }
        }
        validate_hierarchy(list)?;
    }
    validate_instance_overrides(p, path, scene, overlay)?;
    Ok(())
}

fn validate_hierarchy(entities: &[Value]) -> Result<()> {
    let nodes: HashMap<&str, &Value> = entities
        .iter()
        .filter_map(|e| e.get("id").and_then(Value::as_str).map(|id| (id, e)))
        .collect();
    let mut done = HashSet::new();
    for id in nodes.keys().copied() {
        let mut chain = HashSet::new();
        let mut at = Some(id);
        while let Some(current) = at {
            if done.contains(current) {
                break;
            }
            if !chain.insert(current) {
                bail!("Hierarchy cycle at {current}");
            }
            let node = nodes
                .get(current)
                .ok_or_else(|| anyhow!("Missing parent {current}"))?;
            at = node.get("parent").and_then(Value::as_str);
        }
        done.extend(chain);
    }
    Ok(())
}

fn local_entity_ids(doc: &Value) -> HashSet<String> {
    doc.get("entities")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|e| e.get("id").and_then(Value::as_str).map(str::to_string))
        .collect()
}

fn resolve_child_path(owner: &str, relative: &str) -> Result<String> {
    source_path(relative)?;
    let base = owner.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    let joined = if base.is_empty() {
        relative.to_string()
    } else {
        format!("{base}/{relative}")
    };
    scene3::normalize_rel(&joined)
}

fn document_or_load(
    p: &Project,
    path: &str,
    overlay: Option<&HashMap<String, Value>>,
) -> Result<Value> {
    if let Some(o) = overlay.and_then(|m| m.get(path)) {
        return Ok(o.clone());
    }
    load_json(p, path)
}

fn validate_instance_overrides(
    p: &Project,
    _owner: &str,
    scene: &Value,
    overlay: Option<&HashMap<String, Value>>,
) -> Result<()> {
    let Some(instances) = scene.get("instances").and_then(Value::as_array) else {
        return Ok(());
    };
    for inst in instances {
        let inst_id = inst
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("<instance>");
        let source = inst
            .get("source")
            .and_then(Value::as_str)
            .context("instance.source")?;
        let child = resolve_child_path(_owner, source)?;
        ensure!(scene_path(&child), "Invalid instance source {child}");
        let prefab = document_or_load(p, &child, overlay)?;
        let locals = local_entity_ids(&prefab);
        if let Some(overrides) = inst.get("overrides").and_then(Value::as_object) {
            for local in overrides.keys() {
                if !locals.contains(local) {
                    bail!("{child}: unknown override target {inst_id}/{local}");
                }
            }
        }
    }
    Ok(())
}

fn validate_linked_documents(p: &Project, overlay: &HashMap<String, Value>) -> Result<()> {
    let check_values = p.resolve("components.schema.json")?.try_exists()?
        || p.resolve("resources.schema.json")?.try_exists()?;
    for path in list_documents(p, overlay.keys())? {
        let doc = document_or_load(p, &path, Some(overlay))?;
        validate_instance_overrides(p, &path, &doc, Some(overlay))?;
        if check_values {
            scene3::compile_with(p, &path, overlay)?;
        }
    }
    Ok(())
}

pub(crate) fn list_documents<'a>(
    p: &Project,
    edited: impl Iterator<Item = &'a String>,
) -> Result<Vec<String>> {
    let mut paths: BTreeSet<String> = edited.cloned().collect();
    if p.resolve("scene.json")?.try_exists()? {
        paths.insert("scene.json".into());
    }
    for dir in ["scenes", "prefabs"] {
        collect_scene_json(p, dir, &mut paths)?;
    }
    Ok(paths.into_iter().collect())
}

fn collect_scene_json(p: &Project, dir: &str, out: &mut BTreeSet<String>) -> Result<()> {
    let abs = match p.resolve(dir) {
        Ok(a) => a,
        Err(_) => return Ok(()),
    };
    if !abs.is_dir() {
        return Ok(());
    }
    walk_scene_json(&abs, dir, out)
}

fn walk_scene_json(
    dir_abs: &std::path::Path,
    prefix: &str,
    out: &mut BTreeSet<String>,
) -> Result<()> {
    for entry in std::fs::read_dir(dir_abs)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel = format!("{prefix}/{name}");
        if entry.file_type()?.is_dir() {
            walk_scene_json(&entry.path(), &rel, out)?;
            continue;
        }
        if name.ends_with(".json") && scene_path(&rel) {
            out.insert(rel);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_project(scene: Value) -> (tempfile::TempDir, Project, String) {
        let dir = tempfile::tempdir().expect("tempdir");
        let bytes = pretty(&scene).unwrap();
        fs::write(dir.path().join("scene.json"), &bytes).unwrap();
        let rev = sha(&bytes);
        {
            let p = Project::open(dir.path()).unwrap();
            (dir, p, rev)
        }
    }

    #[test]
    fn invalid_component_cannot_reach_disk() -> Result<()> {
        let (_d, p, rev) = temp_project(json!({"version":1,"entities":[{"id":"player"}]}));
        let _lock = p.lock()?;
        p.write(
            "components.schema.json",
            br#"{"speed":{"type":"number","minimum":0}}"#,
        )?;
        let before = p.read("scene.json")?;
        for bad in [json!("invalid"), json!(-2)] {
            let edit = json!({"path":"scene.json","expectedRevision":rev,"operations":[
                {"op":"patch","id":"player","values":{"components":{"speed":bad}}}
            ]});
            for (name, args) in [
                ("scene_apply", edit.clone()),
                ("scene_batch", json!({"edits":[edit]})),
            ] {
                let error = call(&p, name, &args).unwrap_err();
                assert!(format!("{error:#}").contains("speed"), "{error:#}");
                assert_eq!(before, p.read("scene.json")?);
            }
        }
        Ok(())
    }

    #[test]
    fn inspect_revision_and_entity() -> Result<()> {
        let scene = json!({
            "version": 1,
            "entities": [{ "id": "a", "position": [0, 0, 0] }]
        });
        let (_d, p, rev) = temp_project(scene);
        let doc = call(&p, "scene_inspect", &json!({}))?;
        assert_eq!(doc["revision"], json!(rev));
        let one = call(&p, "scene_inspect", &json!({ "id": "a" }))?;
        assert_eq!(one["entity"]["id"], "a");
        Ok(())
    }

    #[test]
    fn apply_add_patch_remove_checkpoint_undo() -> Result<()> {
        let scene = json!({
            "version": 1,
            "entities": [{ "id": "keep", "position": [0, 0, 0] }]
        });
        let (dir, p, rev) = temp_project(scene);
        let _lock = p.lock()?;

        let preview = call(
            &p,
            "scene_apply",
            &json!({
                "dryRun": true,
                "expectedRevision": rev,
                "operations": [
                    { "op": "add", "entity": { "id": "new", "shape": "box" } },
                    { "op": "patch", "id": "keep", "values": { "scale": [2, 2, 2] } }
                ]
            }),
        )?;
        assert_eq!(preview["dryRun"], true);
        assert_eq!(preview["revision"], json!(rev));

        let applied = call(
            &p,
            "scene_apply",
            &json!({
                "expectedRevision": rev,
                "operations": [
                    { "op": "add", "entity": { "id": "new", "shape": "box" } },
                    { "op": "patch", "id": "keep", "values": { "scale": [2, 2, 2] } }
                ]
            }),
        )?;
        let checkpoint = applied["checkpoint"].as_str().unwrap();
        let changed = fs::read(dir.path().join("scene.json"))?;
        assert!(changed.windows(b"new".len()).any(|w| w == b"new"));

        let undone = call(&p, "scene_undo", &json!({ "checkpoint": checkpoint }))?;
        assert_eq!(
            fs::read(dir.path().join("scene.json"))?,
            pretty(&json!({"version":1,"entities":[{"id":"keep","position":[0,0,0]}]}))?
        );
        let redo_cp = undone["checkpoint"].as_str().unwrap();
        call(&p, "scene_undo", &json!({ "checkpoint": redo_cp }))?;
        assert_ne!(
            fs::read(dir.path().join("scene.json"))?,
            pretty(&json!({"version":1,"entities":[{"id":"keep","position":[0,0,0]}]}))?
        );
        Ok(())
    }

    #[test]
    fn batch_linked_override_validation_and_undo() -> Result<()> {
        let dir = tempfile::tempdir()?;
        fs::create_dir_all(dir.path().join("prefabs"))?;
        let prefab = json!({ "version": 1, "entities": [{ "id": "old" }] });
        let level = json!({
            "version": 1,
            "entities": [],
            "instances": [{
                "id": "item",
                "source": "prefabs/item.json",
                "overrides": { "old": { "shape": "sphere" } }
            }]
        });
        let prefab_bytes = pretty(&prefab)?;
        let level_bytes = pretty(&level)?;
        fs::write(dir.path().join("prefabs/item.json"), &prefab_bytes)?;
        fs::write(dir.path().join("scene.json"), &level_bytes)?;
        let p = Project::open(dir.path())?;
        let _lock = p.lock()?;
        let rev_p = sha(&prefab_bytes);
        let rev_l = sha(&level_bytes);

        let partial = json!({
            "edits": [{
                "path": "prefabs/item.json",
                "expectedRevision": rev_p,
                "operations": [
                    { "op": "remove", "id": "old" },
                    { "op": "add", "entity": { "id": "new" } }
                ]
            }]
        });
        assert!(call(&p, "scene_batch", &partial)
            .unwrap_err()
            .to_string()
            .contains("override target"));

        let edits = json!({
            "edits": [
                {
                    "path": "prefabs/item.json",
                    "expectedRevision": rev_p,
                    "operations": [
                        { "op": "remove", "id": "old" },
                        { "op": "add", "entity": { "id": "new" } }
                    ]
                },
                {
                    "path": "scene.json",
                    "expectedRevision": rev_l,
                    "operations": [{
                        "op": "scene",
                        "values": {
                            "instances": [{
                                "id": "item",
                                "source": "prefabs/item.json",
                                "overrides": { "new": { "shape": "sphere" } }
                            }]
                        }
                    }]
                }
            ]
        });
        let mut reversed = edits.clone();
        reversed["edits"].as_array_mut().unwrap().reverse();
        reversed["dryRun"] = json!(true);
        let preview = call(&p, "scene_batch", &reversed)?;
        let applied = call(&p, "scene_batch", &edits)?;
        assert_eq!(preview["files"][0]["path"], "prefabs/item.json");
        assert_eq!(applied["files"][0]["path"], "prefabs/item.json");
        let cp = applied["checkpoint"].as_str().unwrap();
        call(&p, "scene_undo", &json!({ "checkpoint": cp }))?;
        assert_eq!(fs::read(dir.path().join("scene.json"))?, level_bytes);
        assert_eq!(
            fs::read(dir.path().join("prefabs/item.json"))?,
            prefab_bytes
        );
        Ok(())
    }

    #[test]
    #[ignore = "requires local Chrome"]
    fn relative_rejects_unknown_roots() -> Result<()> {
        let (_d, p, rev) = temp_project(json!({ "version": 1, "entities": [] }));
        let err = call(
            &p,
            "scene_apply",
            &json!({
                "expectedRevision": rev,
                "operations": [{ "op": "relative", "id": "a", "anchor": "b", "offset": [1, 0, 0] }]
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("distinct root"), "{err}");
        Ok(())
    }

    #[test]
    #[ignore = "requires local Chrome"]
    fn stack_and_query() -> Result<()> {
        let (_d, p, rev) =
            temp_project(json!({"version":1,"entities":[{"id":"a"},{"id":"b","scale":[4,2,4]}]}));
        let result = call(
            &p,
            "scene_apply",
            &json!({"expectedRevision":rev,"operations":[{"op":"onTop","id":"a","anchor":"b"}]}),
        )?;
        let r = call(
            &p,
            "scene_inspect",
            &json!({"area":{"min":[-1,1.1,-1],"max":[1,2,1]}}),
        )?;
        ensure!(
            r.to_string().contains("\"a\"") && !r.to_string().contains("\"b\""),
            "{r}"
        );
        call(
            &p,
            "scene_undo",
            &json!({"checkpoint":result["checkpoint"]}),
        )?;
        Ok(())
    }

    #[test]
    fn schema_returns_maps() -> Result<()> {
        let (_d, p, _) = temp_project(json!({ "version": 1, "entities": [] }));
        let s = call(&p, "scene_schema", &json!({}))?;
        assert!(s.get("scene").is_some());
        assert!(s.get("components").is_some());
        assert!(s.get("resources").is_some());
        Ok(())
    }

    #[test]
    fn revision_conflict_on_apply() -> Result<()> {
        let (_d, p, rev) = temp_project(json!({ "version": 1, "entities": [] }));
        let _lock = p.lock()?;
        let err = call(
            &p,
            "scene_apply",
            &json!({
                "expectedRevision": "0".repeat(64),
                "operations": [{ "op": "scene", "values": { "gravity": [0, -9.8, 0] } }]
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Revision conflict"));
        assert_ne!(rev, "0".repeat(64));
        Ok(())
    }
}
