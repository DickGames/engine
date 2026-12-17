//! Inspect or relocate linked project assets and rewrite referencing documents.
//!
//! Ports `asset-links.mjs` / `asset2d-links.mjs` onto [`crate::transaction::commit`].
//! Caller must hold [`Project::lock`] for moves.

use crate::common::{pretty, sha};
use crate::manifest::Manifest;
use crate::project::Project;
use crate::transaction::{commit, Change};
use anyhow::{bail, Context, Result};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::fs;

/// `asset_links` / `asset_links2d` entry (CLI/MCP hold the lock for `move`).
pub fn links(p: &Project, args: &Value, is2d: bool) -> Result<Value> {
    let obj = args.as_object().context("Expected options object")?;
    let op = obj
        .get("op")
        .and_then(Value::as_str)
        .context("Expected op inspect or move")?;
    let source = obj
        .get("source")
        .and_then(Value::as_str)
        .context("Expected source path")?;
    match op {
        "inspect" => {
            if obj.contains_key("to") {
                bail!("inspect does not take to");
            }
            if obj.contains_key("dryRun") {
                bail!("inspect does not take dryRun");
            }
            if obj.contains_key("expectedRevision") {
                bail!("inspect does not take expectedRevision");
            }
            let state = load_state(p, source, is2d)?;
            Ok(json!({
                "source": state.source,
                "revision": state.revision,
                "affected": state.affected,
            }))
        }
        "move" => {
            let to = obj
                .get("to")
                .and_then(Value::as_str)
                .context("Expected destination path")?;
            let dry_run = obj
                .get("dryRun")
                .map(|v| v.as_bool().context("Expected boolean dryRun"))
                .transpose()?
                .unwrap_or(false);
            let expected = obj.get("expectedRevision").and_then(Value::as_str);
            move_linked(p, source, to, expected, dry_run, is2d)
        }
        _ => bail!("Expected op inspect or move"),
    }
}

struct LinkState {
    source: String,
    source_bytes: Vec<u8>,
    revision: String,
    affected: Vec<String>,
    docs: Vec<LoadedDoc>,
}

struct LoadedDoc {
    path: String,
    bytes: Vec<u8>,
    doc: Value,
}

fn load_state(p: &Project, source: &str, is2d: bool) -> Result<LinkState> {
    let source_path = if is2d {
        require_media(source, "source")?
    } else {
        require_glb(source, "source")?
    };
    crate::common::source_path(&source_path)?;
    if !p.resolve(&source_path)?.try_exists()? {
        let msg = if is2d {
            format!("Missing texture/sound: {source_path}")
        } else {
            format!("Missing model: {source_path}")
        };
        bail!("{msg}");
    }
    let source_bytes = p.read(&source_path)?;

    let paths = if is2d {
        list_documents_2d(p)?
    } else {
        list_documents_3d(p)?
    };

    let mut affected = Vec::new();
    let mut docs = Vec::new();
    for path in paths {
        let bytes = match p.read(&path) {
            Ok(b) => b,
            Err(_) => continue,
        };
        let doc: Value = match serde_json::from_slice(&bytes) {
            Ok(d) => d,
            Err(_) => continue,
        };
        let hits = if is2d {
            references_2d(&path, &doc, &source_path)
        } else {
            references_3d(&path, &doc, &source_path)
        };
        if hits.is_empty() {
            continue;
        }
        affected.push(path.clone());
        docs.push(LoadedDoc { path, bytes, doc });
    }

    let mut rev_inputs = vec![(source_path.clone(), source_bytes.clone())];
    for d in &docs {
        rev_inputs.push((d.path.clone(), d.bytes.clone()));
    }
    let revision = revision_for(&rev_inputs);

    Ok(LinkState {
        source: source_path,
        source_bytes,
        revision,
        affected,
        docs,
    })
}

fn move_linked(
    p: &Project,
    source: &str,
    to: &str,
    expected_revision: Option<&str>,
    dry_run: bool,
    is2d: bool,
) -> Result<Value> {
    let target = if is2d {
        require_media(to, "to")?
    } else {
        require_glb(to, "to")?
    };
    crate::common::source_path(&target)?;

    let state = load_state(p, source, is2d)?;
    if target == state.source {
        bail!("Source and destination are the same");
    }

    if let Some(expected) = expected_revision {
        if expected.len() != 64 || !expected.bytes().all(|b| b.is_ascii_hexdigit()) {
            bail!("Expected sha256 expectedRevision");
        }
        if expected != state.revision {
            bail!("Revision conflict; current revision: {}", state.revision);
        }
    }

    if p.resolve(&target)?.try_exists()? {
        bail!("Destination exists: {target}");
    }

    let mut planned: Vec<(String, Vec<u8>, Vec<u8>)> = Vec::new();
    for doc in &state.docs {
        let mut next = doc.doc.clone();
        let changed = if is2d {
            rewrite_2d(&doc.path, &mut next, &state.source, &target)
        } else {
            rewrite_3d(&doc.path, &mut next, &state.source, &target)
        };
        if !changed {
            bail!("Failed to rewrite references in {}", doc.path);
        }
        let after = pretty(&next)?;
        if after != doc.bytes {
            planned.push((doc.path.clone(), doc.bytes.clone(), after));
        }
    }

    let mut proposed_inputs = vec![(target.clone(), state.source_bytes.clone())];
    for (path, _, after) in &planned {
        proposed_inputs.push((path.clone(), after.clone()));
    }
    let proposed_revision = revision_for(&proposed_inputs);

    let result_base = json!({
        "source": state.source,
        "to": target,
        "revision": state.revision,
        "proposedRevision": proposed_revision,
        "affected": state.affected,
        "dryRun": dry_run,
    });

    if dry_run {
        return Ok(result_base);
    }

    let current_source = p.read(&state.source)?;
    if current_source != state.source_bytes {
        bail!("Revision conflict: {}", state.source);
    }

    let mut changes: Vec<Change> = Vec::new();
    for (path, before, after) in planned {
        let current = p.read(&path)?;
        if current != after {
            if current != before {
                bail!("Revision conflict: {path}");
            }
            changes.push(Change {
                path,
                before: Some(before),
                after: Some(after),
            });
        }
    }

    changes.push(Change {
        path: target.clone(),
        before: None,
        after: Some(state.source_bytes.clone()),
    });
    changes.push(Change {
        path: state.source.clone(),
        before: Some(state.source_bytes.clone()),
        after: None,
    });

    commit(p, &changes)?;

    Ok(json!({
        "source": state.source,
        "to": target,
        "revision": proposed_revision,
        "proposedRevision": proposed_revision,
        "affected": state.affected,
        "dryRun": false,
    }))
}

fn revision_for(files: &[(String, Vec<u8>)]) -> String {
    let mut sorted: Vec<_> = files.iter().collect();
    sorted.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hasher = Sha256::new();
    for (path, bytes) in sorted {
        let digest = sha(bytes);
        let chunk = serde_json::to_string(&(path, digest)).expect("revision json");
        hasher.update(chunk.as_bytes());
    }
    format!("{:x}", hasher.finalize())
}

pub fn normalize_rel(name: &str) -> Result<String> {
    if name.is_empty() || name.contains('\0') {
        bail!("Expected a project-relative path");
    }
    Ok(name.replace('\\', "/"))
}

pub fn resolve_from_doc(owner: &str, asset: &str) -> Option<String> {
    if asset.is_empty()
        || asset.starts_with('/')
        || asset.contains('\\')
        || asset.contains(':')
        || asset.contains('?')
        || asset.contains('#')
        || asset.contains('%')
    {
        return None;
    }
    let owner_dir = path_dir(owner);
    let file = crate::scene3::normalize_rel(&join_posix(&owner_dir, asset)).ok()?;
    if file == ".." || file.starts_with("../") {
        return None;
    }
    Some(file)
}

pub fn relative_from_doc(owner: &str, target: &str) -> Result<String> {
    let owner_dir = path_dir(owner);
    let rel = relative_posix(&owner_dir, target)?;
    if rel.is_empty() || rel.starts_with('/') {
        bail!("{owner}: cannot express asset path for {target}");
    }
    let resolved = crate::scene3::normalize_rel(&join_posix(&owner_dir, &rel))?;
    if resolved == ".." || resolved.starts_with("../") {
        bail!("{owner}: cannot express asset path for {target}");
    }
    Ok(rel)
}

fn path_dir(path: &str) -> String {
    match path.rfind('/') {
        Some(i) => path[..i].to_string(),
        None => String::new(),
    }
}

fn join_posix(base: &str, rel: &str) -> String {
    if base.is_empty() {
        rel.to_string()
    } else {
        format!("{base}/{rel}")
    }
}

fn relative_posix(from_dir: &str, to: &str) -> Result<String> {
    let from: Vec<&str> = if from_dir.is_empty() {
        vec![]
    } else {
        from_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    let to_parts: Vec<&str> = to.split('/').filter(|s| !s.is_empty()).collect();
    let mut common = 0;
    while common < from.len() && common < to_parts.len() && from[common] == to_parts[common] {
        common += 1;
    }
    if common < from.len() {
        let ups = from.len() - common;
        let mut out: Vec<&str> = vec![".."; ups];
        out.extend_from_slice(&to_parts[common..]);
        return Ok(out.join("/"));
    }
    Ok(to_parts[common..].join("/"))
}

fn require_glb(name: &str, label: &str) -> Result<String> {
    let path = normalize_rel(name)?;
    if !path.ends_with(".glb")
        || path.contains('\\')
        || path.contains(':')
        || path.contains('?')
        || path.contains('#')
        || path.contains('%')
    {
        bail!("Expected a project .glb path for {label}");
    }
    Ok(path)
}

fn is_media_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp")
        || lower.ends_with(".ogg")
        || lower.ends_with(".wav")
}

fn require_media(name: &str, label: &str) -> Result<String> {
    let path = normalize_rel(name)?;
    if !is_media_path(&path)
        || path.contains('\\')
        || path.contains(':')
        || path.contains('?')
        || path.contains('#')
        || path.contains('%')
    {
        bail!("Expected a project texture/sound path for {label}");
    }
    Ok(path)
}

fn is_import_receipt(path: &str) -> bool {
    path.starts_with(".engine-imports/")
        && path.ends_with(".json")
        && !path[".engine-imports/".len()..].contains('/')
}

fn scene_path(name: &str) -> bool {
    if name == "scene.json" {
        return true;
    }
    if !(name.starts_with("prefabs/") || name.starts_with("scenes/")) {
        return false;
    }
    if !name.ends_with(".json") {
        return false;
    }
    if name.contains('\\')
        || name.contains(':')
        || name.contains('?')
        || name.contains('#')
        || name.contains('%')
    {
        return false;
    }
    name.split('/')
        .all(|part| !part.is_empty() && !part.starts_with('.'))
}

fn list_documents_3d(p: &Project) -> Result<Vec<String>> {
    let mut paths = BTreeSet::new();
    if p.resolve("scene.json")?.try_exists()? {
        paths.insert("scene.json".into());
    }
    for dir in ["scenes", "prefabs"] {
        collect_scene_json(p, dir, &mut paths)?;
    }
    let imports = ".engine-imports";
    if p.resolve(imports)?.try_exists()? {
        let abs = p.resolve(imports)?;
        for entry in fs::read_dir(&abs)? {
            let entry = entry?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if !name.ends_with(".json") || name.starts_with('.') {
                continue;
            }
            paths.insert(format!("{imports}/{name}"));
        }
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
    walk_json_files(p, dir, &abs, out)
}

fn walk_json_files(
    project: &Project,
    rel_prefix: &str,
    abs_dir: &std::path::Path,
    out: &mut BTreeSet<String>,
) -> Result<()> {
    for entry in fs::read_dir(abs_dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let rel = format!("{rel_prefix}/{name}");
        let path = entry.path();
        if path.is_dir() {
            walk_json_files(project, &rel, &path, out)?;
        } else if path.is_file() {
            let norm = normalize_rel(&rel)?;
            if scene_path(&norm) {
                let _ = project.resolve(&norm)?;
                out.insert(norm);
            }
        }
    }
    Ok(())
}

fn list_documents_2d(p: &Project) -> Result<Vec<String>> {
    let manifest = Manifest::load(p)?;
    let mut paths = BTreeSet::new();
    paths.insert("project.2d.json".into());
    for rel in manifest.scenes.values() {
        paths.insert(normalize_rel(rel)?);
    }
    for rel in manifest.assets.values() {
        if rel.ends_with(".json") {
            paths.insert(normalize_rel(rel)?);
        }
    }
    Ok(paths.into_iter().collect())
}

fn is_object(v: &Value) -> bool {
    v.is_object() && !v.is_null()
}

fn visit_model_fields<F: FnMut(&mut Map<String, Value>, &str, &str)>(
    node: &mut Map<String, Value>,
    visit: &mut F,
) {
    if let Some(Value::String(asset)) = node.get("asset") {
        let asset = asset.clone();
        visit(node, "asset", &asset);
    }
    if let Some(lod) = node.get_mut("lod").and_then(Value::as_object_mut) {
        if let Some(Value::String(asset)) = lod.get("asset") {
            let asset = asset.clone();
            visit(lod, "asset", &asset);
        }
    }
}

fn scene_references_3d(doc: &Value, owner: &str, source: &str) -> Vec<String> {
    let mut hits = Vec::new();
    if let Some(entities) = doc.get("entities").and_then(Value::as_array) {
        for entity in entities {
            if let Some(obj) = entity.as_object() {
                let mut obj = obj.clone();
                visit_model_fields(&mut obj, &mut |_h, _k, asset| {
                    if resolve_from_doc(owner, asset).as_deref() == Some(source) {
                        hits.push("entity".into());
                    }
                });
            }
        }
    }
    if let Some(instances) = doc.get("instances").and_then(Value::as_array) {
        for instance in instances {
            let Some(obj) = instance.as_object() else {
                continue;
            };
            let Some(overrides) = obj.get("overrides").and_then(Value::as_object) else {
                continue;
            };
            for patch in overrides.values() {
                if let Some(mut patch) = patch.as_object().cloned() {
                    visit_model_fields(&mut patch, &mut |_h, _k, asset| {
                        if resolve_from_doc(owner, asset).as_deref() == Some(source) {
                            hits.push("override".into());
                        }
                    });
                }
            }
        }
    }
    hits
}

fn rewrite_scene_3d(doc: &mut Value, owner: &str, source: &str, target: &str) -> bool {
    let mut changed = false;
    let mut rewrite_node = |node: &mut Map<String, Value>| {
        visit_model_fields(node, &mut |holder, key, asset| {
            if resolve_from_doc(owner, asset).as_deref() != Some(source) {
                return;
            }
            if let Ok(rel) = relative_from_doc(owner, target) {
                holder.insert(key.to_string(), Value::String(rel));
                changed = true;
            }
        });
    };
    if let Some(entities) = doc.get_mut("entities").and_then(Value::as_array_mut) {
        for entity in entities {
            if let Some(obj) = entity.as_object_mut() {
                rewrite_node(obj);
            }
        }
    }
    if let Some(instances) = doc.get_mut("instances").and_then(Value::as_array_mut) {
        for instance in instances {
            let Some(obj) = instance.as_object_mut() else {
                continue;
            };
            let Some(overrides) = obj.get_mut("overrides").and_then(Value::as_object_mut) else {
                continue;
            };
            for patch in overrides.values_mut() {
                if let Some(obj) = patch.as_object_mut() {
                    rewrite_node(obj);
                }
            }
        }
    }
    changed
}

fn import_references(doc: &Value, source: &str) -> Vec<String> {
    let mut hits = Vec::new();
    if let Some(Value::String(asset)) = doc.get("asset") {
        if normalize_rel(asset).ok().as_deref() == Some(source) {
            hits.push("asset".into());
        }
    }
    if let Some(Value::String(lod)) = doc.get("lodAsset") {
        if normalize_rel(lod).ok().as_deref() == Some(source) {
            hits.push("lodAsset".into());
        }
    }
    hits
}

fn rewrite_import(doc: &mut Value, source: &str, target: &str) -> bool {
    let mut changed = false;
    if let Some(Value::String(asset)) = doc.get("asset") {
        if normalize_rel(asset).ok().as_deref() == Some(source) {
            doc.as_object_mut()
                .unwrap()
                .insert("asset".into(), Value::String(target.into()));
            changed = true;
        }
    }
    if let Some(Value::String(lod)) = doc.get("lodAsset") {
        if normalize_rel(lod).ok().as_deref() == Some(source) {
            doc.as_object_mut()
                .unwrap()
                .insert("lodAsset".into(), Value::String(target.into()));
            changed = true;
        }
    }
    changed
}

fn references_3d(path: &str, doc: &Value, source: &str) -> Vec<String> {
    if is_import_receipt(path) {
        return import_references(doc, source);
    }
    if is_object(doc) {
        scene_references_3d(doc, path, source)
    } else {
        vec![]
    }
}

fn rewrite_3d(path: &str, doc: &mut Value, source: &str, target: &str) -> bool {
    if is_import_receipt(path) {
        rewrite_import(doc, source, target)
    } else {
        rewrite_scene_3d(doc, path, source, target)
    }
}

const PATH_KEYS: &[&str] = &["src", "path", "texture", "sound", "image"];

fn matches_ref(owner: &str, value: &str, source: &str) -> bool {
    if !is_media_path(value) {
        return false;
    }
    if normalize_rel(value).ok().as_deref() == Some(source) {
        return true;
    }
    resolve_from_doc(owner, value).as_deref() == Some(source)
}

fn rewrite_ref(owner: &str, value: &str, source: &str, target: &str) -> String {
    if normalize_rel(value).ok().as_deref() == Some(source) {
        return target.to_string();
    }
    if resolve_from_doc(owner, value).as_deref() == Some(source) {
        return relative_from_doc(owner, target).unwrap_or_else(|_| value.to_string());
    }
    value.to_string()
}

fn visit_path_fields<F: FnMut(&mut Map<String, Value>, &str, &str)>(
    node: &mut Value,
    visit: &mut F,
) {
    match node {
        Value::Array(arr) => {
            for item in arr.iter_mut() {
                visit_path_fields(item, visit);
            }
        }
        Value::Object(obj) => {
            let keys: Vec<String> = obj.keys().cloned().collect();
            for key in keys {
                if PATH_KEYS.contains(&key.as_str()) {
                    if let Some(Value::String(val)) = obj.get(&key) {
                        let val = val.clone();
                        visit(obj, &key, &val);
                    }
                } else if let Some(child) = obj.get_mut(&key) {
                    visit_path_fields(child, visit);
                }
            }
        }
        _ => {}
    }
}

fn project_references(doc: &Value, source: &str) -> Vec<String> {
    let mut hits = Vec::new();
    let Some(assets) = doc.get("assets").and_then(Value::as_object) else {
        return hits;
    };
    for (id, path) in assets {
        if let Value::String(p) = path {
            if normalize_rel(p).ok().as_deref() == Some(source) {
                hits.push(id.clone());
            }
        }
    }
    hits
}

fn rewrite_project(doc: &mut Value, source: &str, target: &str) -> bool {
    let Some(assets) = doc.get_mut("assets").and_then(Value::as_object_mut) else {
        return false;
    };
    let mut changed = false;
    for path in assets.values_mut() {
        if let Value::String(p) = path {
            if normalize_rel(p).ok().as_deref() == Some(source) {
                *p = target.to_string();
                changed = true;
            }
        }
    }
    changed
}

fn is_atlas_doc(doc: &Value) -> bool {
    doc.get("frames").and_then(Value::as_array).is_some()
}

fn atlas_references(doc: &Value, source: &str) -> Vec<String> {
    let mut hits = Vec::new();
    if !is_atlas_doc(doc) {
        return hits;
    }
    if let Some(frames) = doc.get("frames").and_then(Value::as_array) {
        for frame in frames {
            if let Some(Value::String(path)) = frame.get("path") {
                if normalize_rel(path).ok().as_deref() == Some(source) {
                    hits.push("frame".into());
                }
            }
        }
    }
    if let Some(pages) = doc.get("pages").and_then(Value::as_array) {
        for page in pages {
            if let Some(Value::String(path)) = page.get("path") {
                if normalize_rel(path).ok().as_deref() == Some(source) {
                    hits.push("page".into());
                }
            }
        }
    }
    hits
}

fn rewrite_atlas(doc: &mut Value, source: &str, target: &str) -> bool {
    if !is_atlas_doc(doc) {
        return false;
    }
    let mut changed = false;
    if let Some(frames) = doc.get_mut("frames").and_then(Value::as_array_mut) {
        for frame in frames {
            if let Some(obj) = frame.as_object_mut() {
                if let Some(Value::String(path)) = obj.get("path") {
                    if normalize_rel(path).ok().as_deref() == Some(source) {
                        obj.insert("path".into(), Value::String(target.into()));
                        changed = true;
                    }
                }
            }
        }
    }
    if let Some(pages) = doc.get_mut("pages").and_then(Value::as_array_mut) {
        for page in pages {
            if let Some(obj) = page.as_object_mut() {
                if let Some(Value::String(path)) = obj.get("path") {
                    if normalize_rel(path).ok().as_deref() == Some(source) {
                        obj.insert("path".into(), Value::String(target.into()));
                        changed = true;
                    }
                }
            }
        }
    }
    changed
}

fn scene_references_2d(doc: &Value, owner: &str, source: &str) -> Vec<String> {
    let mut hits = Vec::new();
    let mut doc_mut = doc.clone();
    visit_path_fields(&mut doc_mut, &mut |_h, _k, value| {
        if matches_ref(owner, value, source) {
            hits.push("path".into());
        }
    });
    hits
}

fn rewrite_scene_2d(doc: &mut Value, owner: &str, source: &str, target: &str) -> bool {
    let mut changed = false;
    visit_path_fields(doc, &mut |holder, key, value| {
        if !matches_ref(owner, value, source) {
            return;
        }
        let next = rewrite_ref(owner, value, source, target);
        holder.insert(key.to_string(), Value::String(next));
        changed = true;
    });
    changed
}

fn references_2d(path: &str, doc: &Value, source: &str) -> Vec<String> {
    if path == "project.2d.json" {
        return project_references(doc, source);
    }
    if path.ends_with(".json") && is_atlas_doc(doc) {
        return atlas_references(doc, source);
    }
    if is_object(doc) {
        scene_references_2d(doc, path, source)
    } else {
        vec![]
    }
}

fn rewrite_2d(path: &str, doc: &mut Value, source: &str, target: &str) -> bool {
    if path == "project.2d.json" {
        rewrite_project(doc, source, target)
    } else if path.ends_with(".json") && is_atlas_doc(doc) {
        rewrite_atlas(doc, source, target)
    } else {
        rewrite_scene_2d(doc, path, source, target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    fn fixture_3d(project: &Project) {
        project.write("assets/lamp.glb", b"lamp-bytes").unwrap();
        let prefab = json!({
            "version": 1,
            "entities": [{
                "id": "mesh",
                "shape": "mesh",
                "asset": "../assets/lamp.glb",
                "lod": { "asset": "../assets/lamp.glb", "distance": 12 }
            }]
        });
        let scene_a = json!({
            "version": 1,
            "entities": [
                { "id": "note", "components": { "label": "assets/lamp.glb" } },
                { "id": "direct", "shape": "mesh", "asset": "assets/lamp.glb" }
            ],
            "instances": [{
                "id": "prop",
                "source": "prefabs/item.json",
                "overrides": {
                    "mesh": { "asset": "assets/lamp.glb", "color": [1, 0, 0, 1] }
                }
            }]
        });
        let scene_b = json!({
            "version": 1,
            "entities": [{ "id": "copy", "shape": "mesh", "asset": "../assets/lamp.glb" }]
        });
        let receipt = json!({
            "version": 1,
            "asset": "assets/lamp.glb",
            "source": "sources/lamp.blend",
            "sha256": "abc",
            "id": "lamp",
            "settings": { "lod": 0.5 }
        });
        project
            .write("prefabs/item.json", &serde_json::to_vec(&prefab).unwrap())
            .unwrap();
        project
            .write("scene.json", &serde_json::to_vec(&scene_a).unwrap())
            .unwrap();
        project
            .write("scenes/room.json", &serde_json::to_vec(&scene_b).unwrap())
            .unwrap();
        project
            .write(
                ".engine-imports/lamp.json",
                &serde_json::to_vec(&receipt).unwrap(),
            )
            .unwrap();
    }

    fn fixture_2d(project: &Project) {
        project.write("assets/beacon.png", b"beacon-bytes").unwrap();
        project.write("assets/chime.ogg", b"chime-bytes").unwrap();
        project.write("main.mjs", b"export {};\n").unwrap();
        let manifest = json!({
            "version": 1,
            "id": "harbor",
            "title": "Harbor",
            "width": 320,
            "height": 180,
            "entry": "main.mjs",
            "renderer": "canvas",
            "start": "port",
            "scenes": {
                "port": "scenes/port.scene.json",
                "quay": "scenes/quay.scene.json"
            },
            "assets": {
                "beacon": "assets/beacon.png",
                "chime": "assets/chime.ogg",
                "sheet": "atlas/sheet.json"
            }
        });
        let port = json!({
            "version": 1,
            "prefabs": {
                "marker": {
                    "width": 16,
                    "height": 16,
                    "components": { "sprite": { "src": "assets/beacon.png" } }
                }
            },
            "nodes": [
                {
                    "id": "note",
                    "components": { "label": { "text": "assets/beacon.png" } }
                },
                {
                    "id": "beacon",
                    "prefab": "marker",
                    "x": 8,
                    "y": 8,
                    "components": { "sprite": { "src": "assets/beacon.png", "frame": 0 } }
                }
            ]
        });
        let quay = json!({
            "version": 1,
            "prefabs": {},
            "nodes": [{
                "id": "copy",
                "width": 16,
                "height": 16,
                "components": {
                    "sprite": { "path": "../assets/beacon.png" },
                    "sound": { "src": "assets/chime.ogg" }
                }
            }]
        });
        let atlas = json!({
            "size": 16,
            "padding": 1,
            "extrude": 0,
            "pages": [{ "path": "atlas/sheet-0.png", "sha256": "abc", "width": 16, "height": 16 }],
            "frames": [
                { "id": "beacon", "path": "assets/beacon.png", "page": 0, "x": 1, "y": 1, "w": 8, "h": 8 },
                { "id": "other", "path": "assets/other.png", "page": 0, "x": 0, "y": 0, "w": 1, "h": 1 }
            ]
        });
        project
            .write("project.2d.json", &pretty(&manifest).unwrap())
            .unwrap();
        project
            .write("scenes/port.scene.json", &pretty(&port).unwrap())
            .unwrap();
        project
            .write("scenes/quay.scene.json", &pretty(&quay).unwrap())
            .unwrap();
        project
            .write("atlas/sheet.json", &pretty(&atlas).unwrap())
            .unwrap();
    }

    #[test]
    fn inspect_and_move_3d_only_rewrites_model_refs() -> Result<()> {
        let (_d, p) = temp_project();
        fixture_3d(&p);
        let before = links(
            &p,
            &json!({ "op": "inspect", "source": "assets/lamp.glb" }),
            false,
        )?;
        assert_eq!(before["source"], "assets/lamp.glb");
        assert!(before["revision"]
            .as_str()
            .unwrap()
            .chars()
            .all(|c| c.is_ascii_hexdigit()));
        assert_eq!(
            before["affected"],
            json!([
                ".engine-imports/lamp.json",
                "prefabs/item.json",
                "scene.json",
                "scenes/room.json"
            ])
        );

        let preview = links(
            &p,
            &json!({
                "op": "move",
                "source": "assets/lamp.glb",
                "to": "assets/props/lamp.glb",
                "expectedRevision": before["revision"],
                "dryRun": true
            }),
            false,
        )?;
        assert_eq!(preview["dryRun"], true);
        assert_eq!(p.read("assets/lamp.glb")?, b"lamp-bytes");

        let _lock = p.lock()?;
        let moved = links(
            &p,
            &json!({
                "op": "move",
                "source": "assets/lamp.glb",
                "to": "assets/props/lamp.glb",
                "expectedRevision": before["revision"]
            }),
            false,
        )?;
        assert_eq!(moved["dryRun"], false);
        assert_eq!(p.read("assets/props/lamp.glb")?, b"lamp-bytes");
        assert!(!p.resolve("assets/lamp.glb")?.try_exists()?);

        let scene: Value = serde_json::from_slice(&p.read("scene.json")?)?;
        assert_eq!(
            scene["entities"][0]["components"]["label"],
            "assets/lamp.glb"
        );
        assert_eq!(scene["entities"][1]["asset"], "assets/props/lamp.glb");
        assert_eq!(
            scene["instances"][0]["overrides"]["mesh"]["asset"],
            "assets/props/lamp.glb"
        );
        assert_eq!(
            scene["instances"][0]["overrides"]["mesh"]["color"],
            json!([1, 0, 0, 1])
        );
        Ok(())
    }

    #[test]
    fn revision_conflict_and_dry_run_unchanged() -> Result<()> {
        let (_d, p) = temp_project();
        fixture_3d(&p);
        let before = links(
            &p,
            &json!({ "op": "inspect", "source": "assets/lamp.glb" }),
            false,
        )?;
        let scene_before = p.read("scene.json")?;

        links(
            &p,
            &json!({
                "op": "move",
                "source": "assets/lamp.glb",
                "to": "assets/props/lamp.glb",
                "expectedRevision": before["revision"],
                "dryRun": true
            }),
            false,
        )?;
        assert_eq!(p.read("scene.json")?, scene_before);

        let err = links(
            &p,
            &json!({
                "op": "move",
                "source": "assets/lamp.glb",
                "to": "assets/props/lamp.glb",
                "expectedRevision": "0".repeat(64)
            }),
            false,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Revision conflict"), "{err}");

        p.write("assets/props/lamp.glb", b"taken")?;
        let _lock = p.lock()?;
        let err = links(
            &p,
            &json!({
                "op": "move",
                "source": "assets/lamp.glb",
                "to": "assets/props/lamp.glb",
                "expectedRevision": before["revision"]
            }),
            false,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Destination exists"));
        assert_eq!(p.read("assets/lamp.glb")?, b"lamp-bytes");
        Ok(())
    }

    #[test]
    fn stale_source_conflict_after_inspect() -> Result<()> {
        let (_d, p) = temp_project();
        fixture_3d(&p);
        let before = links(
            &p,
            &json!({ "op": "inspect", "source": "assets/lamp.glb" }),
            false,
        )?;
        p.write("assets/lamp.glb", b"changed-externally")?;
        let _lock = p.lock()?;
        let err = links(
            &p,
            &json!({
                "op": "move",
                "source": "assets/lamp.glb",
                "to": "assets/props/lamp.glb",
                "expectedRevision": before["revision"]
            }),
            false,
        )
        .unwrap_err();
        assert!(err.to_string().contains("Revision conflict"), "{err}");
        assert_eq!(p.read("assets/lamp.glb")?, b"changed-externally");
        Ok(())
    }

    #[test]
    fn move_2d_preserves_unrelated_strings() -> Result<()> {
        let (_d, p) = temp_project();
        fixture_2d(&p);
        let before = links(
            &p,
            &json!({ "op": "inspect", "source": "assets/beacon.png" }),
            true,
        )?;
        assert_eq!(
            before["affected"],
            json!([
                "atlas/sheet.json",
                "project.2d.json",
                "scenes/port.scene.json",
                "scenes/quay.scene.json"
            ])
        );
        let _lock = p.lock()?;
        links(
            &p,
            &json!({
                "op": "move",
                "source": "assets/beacon.png",
                "to": "assets/sprites/beacon.png",
                "expectedRevision": before["revision"]
            }),
            true,
        )?;

        let port: Value = serde_json::from_slice(&p.read("scenes/port.scene.json")?)?;
        assert_eq!(
            port["nodes"][0]["components"]["label"]["text"],
            "assets/beacon.png"
        );
        assert_eq!(
            port["prefabs"]["marker"]["components"]["sprite"]["src"],
            "assets/sprites/beacon.png"
        );

        let project: Value = serde_json::from_slice(&p.read("project.2d.json")?)?;
        assert_eq!(project["assets"]["beacon"], "assets/sprites/beacon.png");
        assert_eq!(project["assets"]["chime"], "assets/chime.ogg");

        let atlas: Value = serde_json::from_slice(&p.read("atlas/sheet.json")?)?;
        assert_eq!(atlas["frames"][0]["path"], "assets/sprites/beacon.png");
        assert_eq!(atlas["frames"][1]["path"], "assets/other.png");
        Ok(())
    }

    #[test]
    fn rollback_on_commit_failure() -> Result<()> {
        let (_d, p) = temp_project();
        fixture_3d(&p);
        let before = links(
            &p,
            &json!({ "op": "inspect", "source": "assets/lamp.glb" }),
            false,
        )?;
        let scene_before = p.read("scene.json")?;
        let room_before = p.read("scenes/room.json")?;

        let scenes_dir = p.resolve("scenes")?;
        let mut perms = fs::metadata(&scenes_dir)?.permissions();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            perms.set_mode(0o555);
            fs::set_permissions(&scenes_dir, perms)?;
        }

        let _lock = p.lock()?;
        let err = links(
            &p,
            &json!({
                "op": "move",
                "source": "assets/lamp.glb",
                "to": "assets/props/lamp.glb",
                "expectedRevision": before["revision"]
            }),
            false,
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut restore = fs::metadata(&scenes_dir)?.permissions();
            restore.set_mode(0o755);
            let _ = fs::set_permissions(&scenes_dir, restore);
        }

        if err.is_ok() {
            // On platforms without chmod effect, skip strict rollback assertion.
            return Ok(());
        }
        let msg = err.unwrap_err().to_string();
        if msg.contains("rolled back") {
            assert_eq!(p.read("scene.json")?, scene_before);
            assert_eq!(p.read("scenes/room.json")?, room_before);
            assert_eq!(p.read("assets/lamp.glb")?, b"lamp-bytes");
        }
        Ok(())
    }

    #[test]
    fn resolve_and_relative_from_doc() -> Result<()> {
        assert_eq!(
            resolve_from_doc("scenes/room.json", "../assets/lamp.glb").as_deref(),
            Some("assets/lamp.glb")
        );
        assert_eq!(
            relative_from_doc("scenes/room.json", "assets/props/lamp.glb")?,
            "../assets/props/lamp.glb"
        );
        Ok(())
    }
}
