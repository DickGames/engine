//! Shared wire validation for new and retained district releases.
use anyhow::{anyhow, bail, ensure, Result};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub fn validate_manifest(world: &Value) -> Result<()> {
    ensure!(
        world.get("version") == Some(&Value::from(1)),
        "Invalid district manifest"
    );
    let id = world
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Invalid district manifest"))?;
    ensure!(is_district_id(id), "Invalid district manifest");
    ensure!(
        world
            .get("revision")
            .and_then(Value::as_u64)
            .is_some_and(|n| n <= 9_007_199_254_740_991),
        "Invalid district manifest"
    );
    let districts = world
        .get("districts")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Invalid district manifest"))?;
    let resources = world
        .get("resources")
        .and_then(Value::as_object)
        .ok_or_else(|| anyhow!("Invalid district manifest"))?;

    let mut ids = BTreeSet::new();
    for district in districts {
        let district_id = district
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Invalid or duplicate district ID"))?;
        ensure!(
            is_district_id(district_id) && ids.insert(district_id.to_string()),
            "Invalid or duplicate district ID"
        );

        let bounds = district
            .get("bounds")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("Invalid bounds or entry: {district_id}"))?;
        let entry = district
            .get("entry")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("Invalid bounds or entry: {district_id}"))?;
        ensure!(
            bounds.len() == 4 && entry.len() == 3,
            "Invalid bounds or entry: {district_id}"
        );
        let b: Vec<f64> = bounds
            .iter()
            .map(finite_f64)
            .collect::<Result<Vec<_>>>()
            .map_err(|_| anyhow!("Invalid bounds or entry: {district_id}"))?;
        let e: Vec<f64> = entry
            .iter()
            .map(finite_f64)
            .collect::<Result<Vec<_>>>()
            .map_err(|_| anyhow!("Invalid bounds or entry: {district_id}"))?;
        ensure!(
            b[0] < b[2]
                && b[1] < b[3]
                && e[0] >= b[0]
                && e[0] <= b[2]
                && e[2] >= b[1]
                && e[2] <= b[3],
            "Invalid bounds or entry: {district_id}"
        );

        let mut tier_keys: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for tier in ["required", "far", "detail"] {
            let list = district
                .get(tier)
                .and_then(Value::as_array)
                .ok_or_else(|| anyhow!("Invalid district tier: {tier}"))?;
            ensure!(
                tier != "required" || !list.is_empty(),
                "Invalid district tier: {tier}"
            );
            let mut keys = Vec::with_capacity(list.len());
            for item in list {
                let key = item
                    .as_str()
                    .ok_or_else(|| anyhow!("Missing or invalid resource"))?;
                let bytes = resources
                    .get(key)
                    .and_then(|r| r.get("bytes"))
                    .and_then(Value::as_u64);
                ensure!(
                    is_resource_key(key) && bytes.is_some(),
                    "Missing or invalid resource: {key}"
                );
                keys.push(key);
            }
            tier_keys.insert(tier, keys);
        }

        let far = tier_keys.get("far").map(Vec::as_slice).unwrap_or(&[]);
        let detail = tier_keys.get("detail").map(Vec::as_slice).unwrap_or(&[]);
        let required = tier_keys.get("required").map(Vec::as_slice).unwrap_or(&[]);

        let mut grouped = BTreeSet::new();
        match district.get("groups") {
            None => {}
            Some(Value::Array(groups)) => {
                for group in groups {
                    validate_group(group, far, detail, &mut grouped)?;
                }
            }
            Some(_) => bail!("Invalid district groups"),
        }

        let scene = district
            .get("scene")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Missing required scene: {district_id}"))?;
        ensure!(
            required.contains(&scene),
            "Missing required scene: {district_id}"
        );
    }

    let start = world
        .get("start")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Unknown start district"))?;
    ensure!(ids.contains(start), "Unknown start district");
    Ok(())
}

fn validate_group(
    group: &Value,
    far: &[&str],
    detail: &[&str],
    grouped: &mut BTreeSet<String>,
) -> Result<()> {
    let asset = group
        .get("asset")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Invalid district group"))?;
    let distance = group
        .get("distance")
        .map(finite_f64)
        .transpose()?
        .ok_or_else(|| anyhow!("Invalid district group"))?;
    let hysteresis = group
        .get("hysteresis")
        .map(finite_f64)
        .transpose()?
        .ok_or_else(|| anyhow!("Invalid district group"))?;
    let members = group
        .get("members")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Invalid district group"))?;
    ensure!(
        far.contains(&asset)
            && asset.ends_with(".glb")
            && distance > 0.0
            && (0.0..1.0).contains(&hysteresis)
            && members.len() >= 2,
        "Invalid district group"
    );
    for member in members {
        let member_id = member
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| anyhow!("Invalid or duplicate district group member"))?;
        let member_asset = member
            .get("asset")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Invalid or duplicate district group member"))?;
        ensure!(
            grouped.insert(member_id.to_string()) && detail.contains(&member_asset),
            "Invalid or duplicate district group member"
        );
        for (field, len) in [
            ("position", 3usize),
            ("rotation", 4),
            ("scale", 3),
            ("color", 4),
        ] {
            let values = member
                .get(field)
                .and_then(Value::as_array)
                .ok_or_else(|| anyhow!("Invalid or duplicate district group member"))?;
            ensure!(
                values.len() == len && values.iter().all(|v| finite_f64(v).is_ok()),
                "Invalid or duplicate district group member"
            );
        }
    }
    Ok(())
}

fn finite_f64(value: &Value) -> Result<f64> {
    value
        .as_f64()
        .filter(|n| n.is_finite())
        .ok_or_else(|| anyhow!("expected finite number"))
}

fn is_district_id(id: &str) -> bool {
    let len = id.len();
    (1..=96).contains(&len)
        && id
            .bytes()
            .all(|b| matches!(b, b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'-'))
}

fn is_hex_sha256(digest: &str) -> bool {
    digest.len() == 64
        && digest
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn is_resource_key(key: &str) -> bool {
    match key.split_once('.') {
        Some((digest, ext)) => is_hex_sha256(digest) && matches!(ext, "json" | "glb" | "bin"),
        None => false,
    }
}

pub fn is_manifest_object_key(key: &str) -> bool {
    match key.split_once('.') {
        Some((digest, ext)) => is_hex_sha256(digest) && ext == "json",
        None => false,
    }
}
