//! Compare a baked district manifest to an optional previously-installed one.
//!
//! Ports the `changes` helper and bake return shape from `tools/districts.mjs`.
//! Pure value transforms — no filesystem access.

use serde_json::{json, Map, Value};
use std::collections::HashMap;

const MANIFEST_PATH: &str = "districts/manifest.json";

/// Summarize bake output against an optional previously installed manifest.
///
/// `manifest` is a validated baked world (`districts`, `resources`). `installed`
/// is the prior installed world when one exists.
pub fn report(manifest: &Value, installed: Option<&Value>) -> Value {
    let districts = manifest
        .get("districts")
        .and_then(Value::as_array)
        .map(|a| a.as_slice())
        .unwrap_or(&[]);
    let resources = manifest.get("resources").and_then(Value::as_object);

    let mut costs = Vec::with_capacity(districts.len());
    for d in districts {
        let mut row = Map::new();
        if let Some(id) = d.get("id") {
            row.insert("id".into(), id.clone());
        }
        if let Some(Value::Object(c)) = d.get("costs") {
            for (k, v) in c {
                row.insert(k.clone(), v.clone());
            }
        }
        costs.push(Value::Object(row));
    }

    let unique_bytes = resources
        .map(|res| {
            res.values()
                .map(|r| r.get("bytes").and_then(Value::as_u64).unwrap_or(0))
                .sum::<u64>()
        })
        .unwrap_or(0);

    json!({
        "path": MANIFEST_PATH,
        "changes": changes(manifest, installed),
        "count": districts.len(),
        "costs": costs,
        "uniqueBytes": unique_bytes,
    })
}

fn changes(current: &Value, previous: Option<&Value>) -> Value {
    let mut old: HashMap<String, String> = HashMap::new();
    let mut old_order: Vec<String> = Vec::new();
    if let Some(prev) = previous {
        if let Some(districts) = prev.get("districts").and_then(Value::as_array) {
            for d in districts {
                let id = d.get("id").and_then(Value::as_str).unwrap_or("");
                let content = d.get("content").and_then(Value::as_str).unwrap_or("");
                if id.is_empty() {
                    continue;
                }
                if old.insert(id.to_string(), content.to_string()).is_none() {
                    old_order.push(id.to_string());
                }
            }
        }
    }

    let mut added = Vec::new();
    let mut changed = Vec::new();
    let mut unchanged = Vec::new();
    if let Some(districts) = current.get("districts").and_then(Value::as_array) {
        for d in districts {
            let id = d.get("id").and_then(Value::as_str).unwrap_or("");
            if id.is_empty() {
                continue;
            }
            let content = d.get("content").and_then(Value::as_str).unwrap_or("");
            match old.remove(id) {
                None => added.push(Value::String(id.to_string())),
                Some(prev) if prev == content => {
                    unchanged.push(Value::String(id.to_string()));
                }
                Some(_) => changed.push(Value::String(id.to_string())),
            }
        }
    }

    let removed: Vec<Value> = old_order
        .into_iter()
        .filter(|id| old.contains_key(id))
        .map(Value::String)
        .collect();

    let prev_resources = previous
        .and_then(|p| p.get("resources"))
        .and_then(Value::as_object);
    let mut new_bytes: u64 = 0;
    let mut shared_bytes: u64 = 0;
    if let Some(resources) = current.get("resources").and_then(Value::as_object) {
        for (key, r) in resources {
            let bytes = r.get("bytes").and_then(Value::as_u64).unwrap_or(0);
            let shared = prev_resources.is_some_and(|res| res.contains_key(key));
            if shared {
                shared_bytes += bytes;
            } else {
                new_bytes += bytes;
            }
        }
    }

    json!({
        "added": added,
        "changed": changed,
        "unchanged": unchanged,
        "removed": removed,
        "newBytes": new_bytes,
        "sharedBytes": shared_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn district(id: &str, content: &str, costs: Value) -> Value {
        json!({
            "id": id,
            "content": content,
            "costs": costs,
        })
    }

    fn world(districts: Vec<Value>, resources: Value) -> Value {
        json!({
            "version": 1,
            "id": "town",
            "revision": 1,
            "start": "west",
            "districts": districts,
            "resources": resources,
        })
    }

    fn costs_a() -> Value {
        json!({
            "supportBytes": 10,
            "farBytes": 20,
            "fullBytes": 30,
            "largestModels": [],
        })
    }

    #[test]
    fn report_without_previous_marks_all_added() {
        let manifest = world(
            vec![
                district("west", "aaa", costs_a()),
                district("east", "bbb", costs_a()),
            ],
            json!({
                "aa.bin": { "bytes": 4 },
                "bb.bin": { "bytes": 6 },
            }),
        );
        let out = report(&manifest, None);
        assert_eq!(out["path"], "districts/manifest.json");
        assert_eq!(out["count"], 2);
        assert_eq!(out["uniqueBytes"], 10);
        assert_eq!(out["changes"]["added"], json!(["west", "east"]));
        assert_eq!(out["changes"]["changed"], json!([]));
        assert_eq!(out["changes"]["unchanged"], json!([]));
        assert_eq!(out["changes"]["removed"], json!([]));
        assert_eq!(out["changes"]["newBytes"], 10);
        assert_eq!(out["changes"]["sharedBytes"], 0);
        assert_eq!(
            out["costs"],
            json!([
                { "id": "west", "supportBytes": 10, "farBytes": 20, "fullBytes": 30, "largestModels": [] },
                { "id": "east", "supportBytes": 10, "farBytes": 20, "fullBytes": 30, "largestModels": [] },
            ])
        );
    }

    #[test]
    fn classifies_unchanged_changed_added_removed() {
        let previous = world(
            vec![
                district("west", "same", costs_a()),
                district("east", "old", costs_a()),
                district("north", "gone", costs_a()),
            ],
            json!({
                "shared.bin": { "bytes": 5 },
                "old.bin": { "bytes": 3 },
            }),
        );
        let current = world(
            vec![
                district("west", "same", costs_a()),
                district("east", "new", costs_a()),
                district("south", "fresh", costs_a()),
            ],
            json!({
                "shared.bin": { "bytes": 5 },
                "fresh.bin": { "bytes": 7 },
            }),
        );
        let out = report(&current, Some(&previous));
        assert_eq!(out["changes"]["unchanged"], json!(["west"]));
        assert_eq!(out["changes"]["changed"], json!(["east"]));
        assert_eq!(out["changes"]["added"], json!(["south"]));
        assert_eq!(out["changes"]["removed"], json!(["north"]));
    }

    #[test]
    fn dedups_shared_and_new_bytes_across_resources() {
        let previous = world(
            vec![district("west", "a", costs_a())],
            json!({
                "keep.bin": { "bytes": 10 },
                "drop.bin": { "bytes": 99 },
            }),
        );
        let current = world(
            vec![district("west", "a", costs_a())],
            json!({
                "keep.bin": { "bytes": 10 },
                "new.bin": { "bytes": 4 },
            }),
        );
        let out = report(&current, Some(&previous));
        assert_eq!(out["uniqueBytes"], 14);
        assert_eq!(out["changes"]["sharedBytes"], 10);
        assert_eq!(out["changes"]["newBytes"], 4);
        assert_eq!(
            out["changes"]["sharedBytes"].as_u64().unwrap()
                + out["changes"]["newBytes"].as_u64().unwrap(),
            out["uniqueBytes"].as_u64().unwrap()
        );
        assert_eq!(out["changes"]["unchanged"], json!(["west"]));
        assert_eq!(out["changes"]["newBytes"], 4);
    }

    #[test]
    fn identical_rebuild_has_zero_new_bytes() {
        let manifest = world(
            vec![
                district("west", "w", costs_a()),
                district("east", "e", costs_a()),
            ],
            json!({
                "a.bin": { "bytes": 2 },
                "b.bin": { "bytes": 8 },
            }),
        );
        let out = report(&manifest, Some(&manifest));
        assert_eq!(out["changes"]["unchanged"], json!(["west", "east"]));
        assert_eq!(out["changes"]["changed"], json!([]));
        assert_eq!(out["changes"]["added"], json!([]));
        assert_eq!(out["changes"]["removed"], json!([]));
        assert_eq!(out["changes"]["newBytes"], 0);
        assert_eq!(out["changes"]["sharedBytes"], 10);
        assert_eq!(out["uniqueBytes"], 10);
    }
}
