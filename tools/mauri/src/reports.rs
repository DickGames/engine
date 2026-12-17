//! Read-only capture reports: simulation frames and resource lifetime.
//!
//! Ports `zone-report.mjs` and `lifetime-report.mjs`. No process spawning.

use crate::common::source_path;
use crate::project::Project;
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Map, Number, Value};
use std::collections::{HashMap, HashSet};

pub fn frame(p: &Project, args: &Value) -> Result<Value> {
    let options = args.as_object().context("Expected options object")?;
    let path = options
        .get("path")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("Expected path")?;
    let filter_id = options.get("id").map(|v| {
        let id = v
            .as_str()
            .filter(|s| !s.is_empty())
            .context("Expected string id filter")?;
        Ok::<_, anyhow::Error>(id)
    });
    let filter_id = match filter_id {
        None => None,
        Some(Ok(id)) => Some(id),
        Some(Err(e)) => return Err(e),
    };
    let doc = read_capture_json(p, path)?;
    let report = inspect_frames(&doc, filter_id)?;
    let mut out = Map::new();
    out.insert("path".into(), Value::String(path.to_string()));
    merge_report(&mut out, report);
    Ok(Value::Object(out))
}

pub fn lifetime(p: &Project, args: &Value) -> Result<Value> {
    let options = args.as_object().context("Expected options object")?;
    let path = options
        .get("path")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("Expected path")?;
    let doc = read_capture_json(p, path)?;
    let report = inspect_lifetime_capture(&doc)?;
    let mut out = Map::new();
    out.insert("path".into(), Value::String(path.to_string()));
    merge_report(&mut out, report);
    Ok(Value::Object(out))
}

fn merge_report(out: &mut Map<String, Value>, report: Value) {
    if let Value::Object(map) = report {
        for (k, v) in map {
            out.insert(k, v);
        }
    }
}

fn read_capture_json(p: &Project, rel: &str) -> Result<Value> {
    ensure!(!rel.is_empty(), "Expected path");
    ensure!(rel.ends_with(".json"), "Expected a .json path");
    source_path(rel)?;
    let bytes = match p.read(rel) {
        Err(err) => {
            if err.chain().any(|c| {
                c.downcast_ref::<std::io::Error>()
                    .is_some_and(|e| e.kind() == std::io::ErrorKind::NotFound)
            }) {
                bail!("Missing capture: {rel}");
            }
            return Err(err);
        }
        Ok(b) => b,
    };
    serde_json::from_slice(&bytes).map_err(|_| anyhow::anyhow!("Invalid capture JSON"))
}

fn is_object(value: &Value) -> bool {
    value.is_object() && !value.is_array()
}

fn sorted_ids<I: IntoIterator<Item = String>>(ids: I) -> Vec<String> {
    let mut v: Vec<String> = ids.into_iter().collect();
    v.sort();
    v
}

fn id_diff(
    before: &HashMap<String, Value>,
    after: &HashMap<String, Value>,
) -> (Vec<String>, Vec<String>) {
    let mut removed = Vec::new();
    let mut added = Vec::new();
    for id in before.keys() {
        if !after.contains_key(id) {
            removed.push(id.clone());
        }
    }
    for id in after.keys() {
        if !before.contains_key(id) {
            added.push(id.clone());
        }
    }
    (sorted_ids(removed), sorted_ids(added))
}

fn orphaned_ids(entries: &HashMap<String, Value>, owner_set: &HashSet<String>) -> Vec<String> {
    let mut ids = Vec::new();
    for row in entries.values() {
        if let Some(owner) = row.get("owner").and_then(Value::as_str) {
            if !owner_set.contains(owner) {
                if let Some(id) = row.get("id").and_then(Value::as_str) {
                    ids.push(id.to_string());
                }
            }
        }
    }
    sorted_ids(ids)
}

fn transfers(before: &HashMap<String, Value>, after: &HashMap<String, Value>) -> Vec<Value> {
    let mut out = Vec::new();
    for (id, next) in after {
        if let Some(prev) = before.get(id) {
            let from = prev.get("owner").and_then(Value::as_str);
            let to = next.get("owner").and_then(Value::as_str);
            if let (Some(from), Some(to)) = (from, to) {
                if from != to {
                    out.push(json!({ "id": id, "from": from, "to": to }));
                }
            }
        }
    }
    out.sort_by(|a, b| {
        let ai = a["id"].as_str().unwrap_or("");
        let bi = b["id"].as_str().unwrap_or("");
        ai.cmp(bi)
    });
    out
}

fn finite_vec(value: &Value, label: &str, issues: &mut Vec<String>) {
    let Some(arr) = value.as_array() else {
        issues.push(format!("invalid {label}"));
        return;
    };
    if arr.len() != 3 {
        issues.push(format!("invalid {label}"));
        return;
    }
    for item in arr {
        if !item.as_f64().is_some_and(f64::is_finite) {
            issues.push(format!("non-finite {label}"));
            return;
        }
    }
}

fn collect_assets(
    entity: &Map<String, Value>,
    id: &str,
    ownership: &mut HashMap<String, AssetEntry>,
) {
    let mut paths = Vec::new();
    if let Some(asset) = entity.get("asset").and_then(Value::as_str) {
        if !asset.is_empty() {
            paths.push(asset.to_string());
        }
    }
    if let Some(lod) = entity.get("lod").and_then(Value::as_object) {
        if let Some(asset) = lod.get("asset").and_then(Value::as_str) {
            if !asset.is_empty() {
                paths.push(asset.to_string());
            }
        }
    }
    for asset in paths {
        let entry = ownership.entry(asset).or_insert_with(|| AssetEntry {
            count: 0,
            owners: Vec::new(),
        });
        entry.count += 1;
        entry.owners.push(id.to_string());
    }
}

struct AssetEntry {
    count: u32,
    owners: Vec<String>,
}

fn assets_object(ownership: &HashMap<String, AssetEntry>) -> Map<String, Value> {
    let mut out = Map::new();
    for asset in sorted_ids(ownership.keys().cloned()) {
        let entry = &ownership[&asset];
        out.insert(
            asset,
            json!({
                "count": entry.count,
                "owners": sorted_ids(entry.owners.clone()),
            }),
        );
    }
    out
}

fn observed_counters(doc: &Map<String, Value>) -> Map<String, Value> {
    doc.iter()
        .filter(|(_, v)| v.is_boolean() || v.is_number())
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

struct FrameAnalysis {
    index: u64,
    visible: Vec<String>,
    created: Vec<String>,
    removed: Vec<String>,
    preserved: Vec<String>,
    assets: Map<String, Value>,
    parents: Map<String, Value>,
    issues: Vec<String>,
    ok: bool,
    ids: HashSet<String>,
}

fn analyze_frame(
    frame: &Value,
    index: u64,
    previous_ids: Option<&HashSet<String>>,
    filter_id: Option<&str>,
) -> Result<FrameAnalysis> {
    let frame = frame
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Expected frames[{index}] object"))?;
    let camera = frame
        .get("camera")
        .filter(|v| is_object(v))
        .ok_or_else(|| anyhow::anyhow!("Expected frames[{index}].camera object"))?;
    let entities = frame
        .get("entities")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("Expected frames[{index}].entities array"))?;

    let mut issues = Vec::new();
    if let Some(v) = camera.get("eye") {
        finite_vec(v, "camera.eye", &mut issues);
    } else {
        issues.push("invalid camera.eye".into());
    }
    if let Some(v) = camera.get("target") {
        finite_vec(v, "camera.target", &mut issues);
    } else {
        issues.push("invalid camera.target".into());
    }

    let mut seen = HashSet::new();
    let mut duplicates = HashSet::new();
    let mut visible = HashSet::new();
    let mut ownership: HashMap<String, AssetEntry> = HashMap::new();
    let mut parents: HashMap<String, String> = HashMap::new();

    for entity in entities {
        let Some(entity) = entity.as_object() else {
            issues.push("invalid entity".into());
            continue;
        };
        let id = entity.get("id").and_then(Value::as_str).unwrap_or("");
        if id.is_empty() {
            issues.push("missing id".into());
            continue;
        }
        if seen.contains(id) {
            duplicates.insert(id.to_string());
            if let Some(v) = entity.get("position") {
                finite_vec(v, &format!("position:{id}"), &mut issues);
            } else {
                issues.push(format!("invalid position:{id}"));
            }
            collect_assets(entity, id, &mut ownership);
            continue;
        }
        seen.insert(id.to_string());

        if let Some(v) = entity.get("position") {
            finite_vec(v, &format!("position:{id}"), &mut issues);
        } else {
            issues.push(format!("invalid position:{id}"));
        }

        if entity.contains_key("parent") {
            let parent = entity.get("parent");
            if parent.is_some_and(|v| !v.is_null()) {
                if let Some(p) = parent.and_then(Value::as_str).filter(|s| !s.is_empty()) {
                    parents.insert(id.to_string(), p.to_string());
                } else {
                    issues.push(format!("invalid parent:{id}"));
                }
            }
        }

        if entity.get("visible").and_then(Value::as_bool) != Some(false) {
            visible.insert(id.to_string());
        }
        collect_assets(entity, id, &mut ownership);
    }

    for id in sorted_ids(duplicates.iter().cloned()) {
        issues.push(format!("duplicate id:{id}"));
    }
    for (id, parent) in &parents {
        if !seen.contains(parent) {
            issues.push(format!("missing parent:{id}->{parent}"));
        }
    }

    let current = seen.clone();
    let mut created = Vec::new();
    let mut removed = Vec::new();
    let mut preserved = Vec::new();
    if let Some(previous_ids) = previous_ids {
        for id in &current {
            if previous_ids.contains(id) {
                preserved.push(id.clone());
            } else {
                created.push(id.clone());
            }
        }
        for id in previous_ids {
            if !current.contains(id) {
                removed.push(id.clone());
            }
        }
    } else {
        created.extend(current.iter().cloned());
    }

    let match_ids = |list: Vec<String>| -> Vec<String> {
        let ids: Vec<String> = list;
        match filter_id {
            None => sorted_ids(ids),
            Some(fid) => sorted_ids(ids.into_iter().filter(|id| id == fid)),
        }
    };

    let mut assets = assets_object(&ownership);
    if let Some(fid) = filter_id {
        let mut filtered = Map::new();
        for (asset, entry) in assets {
            let owners = entry["owners"].as_array().cloned().unwrap_or_default();
            if !owners.iter().any(|o| o.as_str() == Some(fid)) {
                continue;
            }
            let count = owners.iter().filter(|o| o.as_str() == Some(fid)).count() as u32;
            filtered.insert(asset, json!({ "count": count, "owners": [fid] }));
        }
        assets = filtered;
    }

    let parents_out = if filter_id.is_none() {
        let mut m = Map::new();
        for id in sorted_ids(parents.keys().cloned()) {
            m.insert(id.clone(), Value::String(parents[&id].clone()));
        }
        m
    } else if let Some(fid) = filter_id {
        let mut m = Map::new();
        if let Some(parent) = parents.get(fid) {
            m.insert(fid.to_string(), Value::String(parent.clone()));
        }
        m
    } else {
        Map::new()
    };

    Ok(FrameAnalysis {
        index,
        visible: match_ids(visible.into_iter().collect()),
        created: match_ids(created),
        removed: match_ids(removed),
        preserved: match_ids(preserved),
        assets,
        parents: parents_out,
        ok: issues.is_empty(),
        issues,
        ids: current,
    })
}

fn inspect_frames(doc: &Value, filter_id: Option<&str>) -> Result<Value> {
    let doc = doc
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Expected capture object"))?;
    if filter_id.is_some_and(|id| id.is_empty()) {
        bail!("Expected string id filter");
    }
    let frames_arr = doc
        .get("frames")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("Expected frames array"))?;

    let mut frames_out = Vec::new();
    let mut previous_ids: Option<HashSet<String>> = None;
    for (i, frame) in frames_arr.iter().enumerate() {
        let summary = analyze_frame(frame, i as u64, previous_ids.as_ref(), filter_id)?;
        previous_ids = Some(summary.ids.clone());
        frames_out.push(json!({
            "index": summary.index,
            "visible": summary.visible,
            "created": summary.created,
            "removed": summary.removed,
            "preserved": summary.preserved,
            "assets": summary.assets,
            "parents": summary.parents,
            "issues": summary.issues,
            "ok": summary.ok,
        }));
    }

    let ok = frames_out.iter().all(|f| f["ok"].as_bool() == Some(true));
    let mut report = Map::new();
    report.insert("observed".into(), Value::Object(observed_counters(doc)));
    report.insert("frames".into(), Value::Array(frames_out));
    report.insert("ok".into(), Value::Bool(ok));

    if doc.contains_key("physics") {
        let physics = doc
            .get("physics")
            .filter(|v| is_object(v))
            .ok_or_else(|| anyhow::anyhow!("Expected physics object"))?;
        let before = physics.get("before").context("Expected physics.before")?;
        let after = physics.get("after").context("Expected physics.after")?;
        let physics_report = inspect_body_changes(before, after)?;
        if physics_report["issues"]
            .as_array()
            .is_some_and(|a| !a.is_empty())
            || physics_report["orphaned"]
                .as_array()
                .is_some_and(|a| !a.is_empty())
        {
            report.insert("ok".into(), Value::Bool(false));
        }
        report.insert("physics".into(), physics_report);
    }

    Ok(Value::Object(report))
}

fn require_string(value: &Value, label: &str) -> Result<String> {
    value
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .with_context(|| format!("Expected non-empty string {label}"))
}

fn require_boolean(value: &Value, label: &str) -> Result<bool> {
    value
        .as_bool()
        .with_context(|| format!("Expected boolean {label}"))
}

struct Vec3 {
    finite: bool,
    x: f64,
    y: f64,
    z: f64,
}

fn require_vec3(value: &Value, label: &str, issues: &mut Vec<String>) -> Result<Vec3> {
    let arr = value
        .as_array()
        .filter(|a| a.len() == 3)
        .ok_or_else(|| anyhow::anyhow!("Expected vec3 {label}"))?;
    let mut finite = true;
    let mut nums = [0.0; 3];
    for (i, item) in arr.iter().enumerate() {
        if let Some(n) = item.as_f64().filter(|n| n.is_finite()) {
            nums[i] = n;
        } else {
            issues.push(format!("non-finite {label}[{i}]"));
            finite = false;
        }
    }
    Ok(Vec3 {
        finite,
        x: nums[0],
        y: nums[1],
        z: nums[2],
    })
}

struct BodySnapshot {
    owner_set: HashSet<String>,
    bodies: HashMap<String, Value>,
    issues: Vec<String>,
}

fn parse_body_snapshot(snapshot: &Value, label: &str) -> Result<BodySnapshot> {
    let snapshot = snapshot
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Expected {label} object"))?;
    let owners = snapshot
        .get("owners")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("Expected {label}.owners array"))?;
    let bodies_arr = snapshot
        .get("bodies")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("Expected {label}.bodies array"))?;

    let mut issues = Vec::new();
    let mut owner_set = HashSet::new();
    for id in owners {
        let id = id
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow::anyhow!("Expected non-empty string {label}.owners"))?;
        if !owner_set.insert(id.to_string()) {
            bail!("Duplicate owner id {id}");
        }
    }

    let mut bodies = HashMap::new();
    for (i, row) in bodies_arr.iter().enumerate() {
        let path = format!("{label}.bodies[{i}]");
        let row = row
            .as_object()
            .ok_or_else(|| anyhow::anyhow!("Expected {path} object"))?;
        for key in ["id", "owner", "position", "velocity"] {
            ensure!(row.contains_key(key), "Expected {path}.{key}");
        }
        let id = require_string(row.get("id").unwrap(), &format!("{path}.id"))?;
        let owner = require_string(row.get("owner").unwrap(), &format!("{path}.owner"))?;
        let _position = require_vec3(
            row.get("position").unwrap(),
            &format!("{path}.position"),
            &mut issues,
        )?;
        let velocity = require_vec3(
            row.get("velocity").unwrap(),
            &format!("{path}.velocity"),
            &mut issues,
        )?;
        if bodies.contains_key(&id) {
            bail!("Duplicate body id {id}");
        }
        let speed = if velocity.finite {
            Some(
                (velocity.x * velocity.x + velocity.y * velocity.y + velocity.z * velocity.z)
                    .sqrt(),
            )
        } else {
            None
        };
        let mut entry = json!({
            "id": id,
            "owner": owner,
            "position": row.get("position"),
            "velocity": row.get("velocity"),
            "speed": speed,
        });
        if row.contains_key("sleeping") {
            let sleeping =
                require_boolean(row.get("sleeping").unwrap(), &format!("{path}.sleeping"))?;
            entry["sleeping"] = json!(sleeping);
        }
        bodies.insert(id, entry);
    }

    Ok(BodySnapshot {
        owner_set,
        bodies,
        issues,
    })
}

fn max_speed_id(bodies: &HashMap<String, Value>) -> Option<String> {
    let mut best_id = None;
    let mut best_speed = f64::NEG_INFINITY;
    for id in sorted_ids(bodies.keys().cloned()) {
        let speed = bodies[&id].get("speed").and_then(Value::as_f64);
        let Some(speed) = speed else { continue };
        if speed > best_speed {
            best_speed = speed;
            best_id = Some(id);
        }
    }
    best_id
}

fn inspect_body_changes(before: &Value, after: &Value) -> Result<Value> {
    let a = parse_body_snapshot(before, "before")?;
    let b = parse_body_snapshot(after, "after")?;
    let (removed, added) = id_diff(&a.bodies, &b.bodies);
    let transferred = transfers(&a.bodies, &b.bodies);
    let orphaned = orphaned_ids(&b.bodies, &b.owner_set);
    let mut issues = a.issues;
    issues.extend(b.issues);
    let max_id = max_speed_id(&b.bodies);
    Ok(json!({
        "added": added,
        "removed": removed,
        "transferred": transferred,
        "maxSpeedId": max_id,
        "orphaned": orphaned,
        "issues": issues,
    }))
}

struct LifetimeSnapshot {
    owner_set: HashSet<String>,
    resources: HashMap<String, Value>,
    subscriptions: HashMap<String, Value>,
}

fn parse_lifetime_snapshot(snapshot: &Value, label: &str) -> Result<LifetimeSnapshot> {
    let snapshot = snapshot
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Expected {label} object"))?;
    let owners = snapshot
        .get("owners")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("Expected {label}.owners array"))?;
    let resources_arr = snapshot
        .get("resources")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("Expected {label}.resources array"))?;
    let subscriptions_arr = snapshot
        .get("subscriptions")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow::anyhow!("Expected {label}.subscriptions array"))?;

    let mut owner_set = HashSet::new();
    for id in owners {
        let id = id
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow::anyhow!("Expected non-empty string {label}.owners"))?;
        if !owner_set.insert(id.to_string()) {
            bail!("Duplicate owner id {id}");
        }
    }

    let mut resources = HashMap::new();
    for row in resources_arr {
        let row = row
            .as_object()
            .ok_or_else(|| anyhow::anyhow!("Expected {label}.resources object"))?;
        let id = require_string(row.get("id").unwrap(), &format!("{label}.resources.id"))?;
        let owner = require_string(
            row.get("owner").unwrap(),
            &format!("{label}.resources.owner"),
        )?;
        let bytes = row.get("bytes").and_then(Value::as_i64);
        if bytes.is_none() || bytes.unwrap() < 0 {
            bail!("Expected non-negative integer bytes for {id}");
        }
        if resources.contains_key(&id) {
            bail!("Duplicate resource id {id}");
        }
        resources.insert(
            id.clone(),
            json!({ "id": id, "owner": owner, "bytes": bytes }),
        );
    }

    let mut subscriptions = HashMap::new();
    for row in subscriptions_arr {
        let row = row
            .as_object()
            .ok_or_else(|| anyhow::anyhow!("Expected {label}.subscriptions object"))?;
        let id = require_string(row.get("id").unwrap(), &format!("{label}.subscriptions.id"))?;
        let owner = require_string(
            row.get("owner").unwrap(),
            &format!("{label}.subscriptions.owner"),
        )?;
        let event = require_string(
            row.get("event").unwrap(),
            &format!("{label}.subscriptions.event"),
        )?;
        if subscriptions.contains_key(&id) {
            bail!("Duplicate subscription id {id}");
        }
        subscriptions.insert(
            id.clone(),
            json!({ "id": id, "owner": owner, "event": event }),
        );
    }

    Ok(LifetimeSnapshot {
        owner_set,
        resources,
        subscriptions,
    })
}

fn retained_bytes(
    before: &HashMap<String, Value>,
    after: &HashMap<String, Value>,
) -> Map<String, Value> {
    let mut totals: HashMap<String, i64> = HashMap::new();
    for (id, row) in after {
        if !before.contains_key(id) {
            continue;
        }
        if let (Some(owner), Some(bytes)) = (
            row.get("owner").and_then(Value::as_str),
            row.get("bytes").and_then(Value::as_i64),
        ) {
            *totals.entry(owner.to_string()).or_insert(0) += bytes;
        }
    }
    let mut out = Map::new();
    for owner in sorted_ids(totals.keys().cloned()) {
        out.insert(owner.clone(), Value::Number(Number::from(totals[&owner])));
    }
    out
}

fn inspect_lifetime(before: &Value, after: &Value) -> Result<Value> {
    let a = parse_lifetime_snapshot(before, "before")?;
    let b = parse_lifetime_snapshot(after, "after")?;
    let (res_removed, res_added) = id_diff(&a.resources, &b.resources);
    let (sub_removed, sub_added) = id_diff(&a.subscriptions, &b.subscriptions);
    Ok(json!({
        "released": {
            "resources": res_removed,
            "subscriptions": sub_removed,
        },
        "created": {
            "resources": res_added,
            "subscriptions": sub_added,
        },
        "retainedBytes": retained_bytes(&a.resources, &b.resources),
        "orphaned": {
            "resources": orphaned_ids(&b.resources, &b.owner_set),
            "subscriptions": orphaned_ids(&b.subscriptions, &b.owner_set),
        },
        "transfers": {
            "resources": transfers(&a.resources, &b.resources),
            "subscriptions": transfers(&a.subscriptions, &b.subscriptions),
        },
    }))
}

fn inspect_lifetime_capture(doc: &Value) -> Result<Value> {
    let doc = doc
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("Expected capture object"))?;
    let lifetime = doc
        .get("lifetime")
        .filter(|v| is_object(v))
        .ok_or_else(|| anyhow::anyhow!("Expected lifetime object"))?;
    lifetime.get("before").context("Expected lifetime.before")?;
    lifetime.get("after").context("Expected lifetime.after")?;
    inspect_lifetime(
        lifetime.get("before").unwrap(),
        lifetime.get("after").unwrap(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Project;

    fn sample_capture() -> Value {
        json!({
            "cycles": 20,
            "guards": 1,
            "cups": 1,
            "bodies": 2,
            "entities": 6,
            "staleRejected": true,
            "rollback": true,
            "frames": [
                {
                    "camera": { "eye": [0, 7, 16], "target": [0, 0, 0], "fov": 48 },
                    "entities": [
                        { "id": "dock/floor", "position": [-10, -0.1, 0], "visible": true },
                        { "id": "dock/guard", "position": [-9.2, 0.55, 0.4], "visible": true, "asset": "assets/guard.glb" },
                        { "id": "dock/cup", "parent": "dock/guard", "position": [-9, 1, 0.6], "visible": true, "asset": "assets/cup.glb" },
                        { "id": "dock/hidden", "position": [0, 0, 0], "visible": false },
                    ],
                },
                {
                    "camera": { "eye": [10, 7, 16], "target": [10, 0, 0], "fov": 48 },
                    "entities": [
                        { "id": "cafe/floor", "position": [10, -0.1, 0], "visible": true },
                        { "id": "dock/guard", "position": [10.8, 0.55, -0.35], "visible": true, "asset": "assets/guard.glb" },
                        { "id": "dock/cup", "parent": "dock/guard", "position": [11, 1, -0.1], "visible": true, "asset": "assets/cup.glb",
                          "lod": { "asset": "assets/cup-lod.glb", "distance": 20 } },
                    ],
                },
            ],
        })
    }

    fn leak_capture() -> Value {
        let snap = |owners: &[&str], resources: Value, subscriptions: Value| json!({ "owners": owners, "resources": resources, "subscriptions": subscriptions });
        json!({
            "lifetime": {
                "before": snap(
                    &["persist", "zone"],
                    json!([
                        { "id": "mesh", "owner": "persist", "bytes": 40 },
                        { "id": "tex", "owner": "zone", "bytes": 100 },
                    ]),
                    json!([
                        { "id": "tick", "owner": "persist", "event": "frame" },
                        { "id": "zone-bus", "owner": "zone", "event": "unload" },
                    ]),
                ),
                "after": snap(
                    &["persist"],
                    json!([
                        { "id": "mesh", "owner": "persist", "bytes": 40 },
                        { "id": "tex", "owner": "zone", "bytes": 100 },
                    ]),
                    json!([
                        { "id": "tick", "owner": "persist", "event": "frame" },
                        { "id": "zone-bus", "owner": "zone", "event": "unload" },
                    ]),
                ),
            },
        })
    }

    #[test]
    fn inspect_frames_observed_and_frame_facts() {
        let report = inspect_frames(&sample_capture(), None).unwrap();
        assert_eq!(
            report["observed"],
            json!({
                "cycles": 20,
                "guards": 1,
                "cups": 1,
                "bodies": 2,
                "entities": 6,
                "staleRejected": true,
                "rollback": true,
            })
        );
        assert_eq!(report["ok"], true);
        assert_eq!(report["frames"].as_array().unwrap().len(), 2);
        let first = &report["frames"][0];
        assert_eq!(
            first["visible"],
            json!(["dock/cup", "dock/floor", "dock/guard"])
        );
        assert_eq!(
            first["created"],
            json!(["dock/cup", "dock/floor", "dock/guard", "dock/hidden"])
        );
        let second = &report["frames"][1];
        assert_eq!(second["created"], json!(["cafe/floor"]));
        assert_eq!(second["removed"], json!(["dock/floor", "dock/hidden"]));
        assert_eq!(second["preserved"], json!(["dock/cup", "dock/guard"]));
    }

    #[test]
    fn inspect_frames_filters_by_id() {
        let report = inspect_frames(&sample_capture(), Some("dock/cup")).unwrap();
        assert_eq!(report["frames"][0]["visible"], json!(["dock/cup"]));
        assert_eq!(report["frames"][1]["preserved"], json!(["dock/cup"]));
    }

    #[test]
    fn inspect_frames_physics_transfer() {
        let mut doc = sample_capture();
        if let Value::Object(ref mut m) = doc {
            m.insert(
                "physics".into(),
                json!({
                    "before": {
                        "owners": ["persist", "zone"],
                        "bodies": [
                            { "id": "crate", "owner": "persist", "position": [0,0,0], "velocity": [0,0,0] },
                            { "id": "ball", "owner": "zone", "position": [0,0,0], "velocity": [2,0,0] },
                        ],
                    },
                    "after": {
                        "owners": ["persist"],
                        "bodies": [
                            { "id": "crate", "owner": "persist", "position": [0,0,0], "velocity": [0,0,0] },
                            { "id": "ball", "owner": "persist", "position": [0,0,0], "velocity": [0.5,0,0] },
                        ],
                    },
                }),
            );
        }
        let report = inspect_frames(&doc, None).unwrap();
        assert_eq!(report["ok"], true);
        assert_eq!(report["physics"]["maxSpeedId"], "ball");
        assert_eq!(report["physics"]["transferred"][0]["id"], "ball");
    }

    #[test]
    fn inspect_lifetime_capture_leak() {
        let report = inspect_lifetime_capture(&leak_capture()).unwrap();
        assert_eq!(report["orphaned"]["resources"], json!(["tex"]));
        assert_eq!(report["orphaned"]["subscriptions"], json!(["zone-bus"]));
        assert_eq!(
            report["retainedBytes"],
            json!({ "persist": 40, "zone": 100 })
        );
    }

    #[test]
    fn frame_reads_project_capture() {
        let dir = tempfile::tempdir().unwrap();
        let captures = dir.path().join("captures");
        std::fs::create_dir_all(&captures).unwrap();
        let path = captures.join("zone-trip.json");
        std::fs::write(&path, serde_json::to_vec(&sample_capture()).unwrap()).unwrap();
        let project = Project::open(dir.path()).unwrap();
        let out = frame(&project, &json!({ "path": "captures/zone-trip.json" })).unwrap();
        assert_eq!(out["path"], "captures/zone-trip.json");
        assert_eq!(out["observed"]["cycles"], 20);
        assert_eq!(out["ok"], true);
    }

    #[test]
    fn lifetime_reads_project_capture() {
        let dir = tempfile::tempdir().unwrap();
        let captures = dir.path().join("captures");
        std::fs::create_dir_all(&captures).unwrap();
        std::fs::write(
            captures.join("lifetime.json"),
            serde_json::to_vec(&leak_capture()).unwrap(),
        )
        .unwrap();
        let project = Project::open(dir.path()).unwrap();
        let out = lifetime(&project, &json!({ "path": "captures/lifetime.json" })).unwrap();
        assert_eq!(out["orphaned"]["resources"], json!(["tex"]));
    }
}
