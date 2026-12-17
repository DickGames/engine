//! Port of `web/2d/scene-doc.mjs` `expandScene`: prefab merge, validation, flat emit.

use std::collections::{HashMap, HashSet};

use anyhow::{bail, ensure};
use serde_json::{json, Map, Number, Value};

const MAX_DEPTH: u32 = 32;
const MAX_PREFAB_CHAIN: u32 = 32;
const MAX_PREFABS: usize = 1024;
const MAX_NODES: u32 = 4096;
const MAX_TAGS: usize = 256;
const MAX_COMPONENTS: usize = 256;
const MAX_JSON_DEPTH: u32 = 32;
const MAX_JSON_VALUES: u32 = 50_000;

const UNSAFE_KEYS: [&str; 3] = ["__proto__", "constructor", "prototype"];

const DOC_KEYS: [&str; 3] = ["version", "prefabs", "nodes"];
const PREFAB_KEYS: [&str; 13] = [
    "prefab",
    "x",
    "y",
    "rotation",
    "scaleX",
    "scaleY",
    "width",
    "height",
    "visible",
    "opacity",
    "tags",
    "components",
    "children",
];
const NODE_KEYS: [&str; 14] = [
    "id",
    "prefab",
    "x",
    "y",
    "rotation",
    "scaleX",
    "scaleY",
    "width",
    "height",
    "visible",
    "opacity",
    "tags",
    "components",
    "children",
];
#[derive(Default)]
struct Budget {
    input_nodes: u32,
    json_values: u32,
}

#[derive(Clone, Default)]
struct Props {
    x: Option<f64>,
    y: Option<f64>,
    rotation: Option<f64>,
    scale_x: Option<f64>,
    scale_y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    visible: Option<bool>,
    opacity: Option<f64>,
    tags: Option<Vec<String>>,
}

struct Parsed {
    id: Option<String>,
    prefab: Option<String>,
    props: Props,
    components: HashMap<String, Value>,
    children: Vec<Parsed>,
}

#[derive(Clone)]
struct Resolved {
    props: Props,
    components: HashMap<String, Value>,
    children: Vec<ChildResolved>,
    max_child_depth: u32,
    expanded_size: u32,
    chain_depth: u32,
}

#[derive(Clone)]
struct ChildResolved {
    id: String,
    spec: Resolved,
}

fn contains_key(keys: &[&str], k: &str) -> bool {
    keys.contains(&k)
}

fn is_unsafe_key(k: &str) -> bool {
    UNSAFE_KEYS.contains(&k)
}

fn plain_object_keys(obj: &Map<String, Value>, ctx: &str) -> anyhow::Result<Vec<String>> {
    let mut names = Vec::with_capacity(obj.len());
    for (key, _) in obj {
        if is_unsafe_key(key) {
            bail!("{ctx} contains unsafe key \"{key}\"");
        }
        names.push(key.clone());
    }
    Ok(names)
}

fn assert_id(value: &Value, ctx: &str) -> anyhow::Result<String> {
    let s = value
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("{ctx} must match /^[a-z][a-z0-9_-]*$/"))?;
    if !crate::manifest::valid_id(s) {
        bail!("{ctx} must match /^[a-z][a-z0-9_-]*$/");
    }
    Ok(s.to_string())
}

fn norm_num(n: f64) -> f64 {
    if n == 0.0 {
        0.0
    } else {
        n
    }
}

fn assert_finite_number(value: &Value, ctx: &str) -> anyhow::Result<f64> {
    let n = value
        .as_f64()
        .filter(|v| v.is_finite())
        .ok_or_else(|| anyhow::anyhow!("{ctx} must be a finite number"))?;
    Ok(norm_num(n))
}

fn budget_tick_json(budget: &mut Budget) -> anyhow::Result<()> {
    budget.json_values += 1;
    if budget.json_values > MAX_JSON_VALUES {
        bail!("Scene exceeds max JSON value limit ({MAX_JSON_VALUES})");
    }
    Ok(())
}

fn validate_json_value(
    value: &Value,
    ctx: &str,
    depth: u32,
    seen: &mut HashSet<usize>,
    budget: &mut Budget,
) -> anyhow::Result<Value> {
    if depth > MAX_JSON_DEPTH {
        bail!("{ctx} exceeds max JSON depth ({MAX_JSON_DEPTH})");
    }
    budget_tick_json(budget)?;

    match value {
        Value::Null | Value::Bool(_) | Value::String(_) => Ok(value.clone()),
        Value::Number(n) => {
            if n.is_i64() || n.is_u64() {
                return Ok(value.clone());
            }
            let f = n
                .as_f64()
                .filter(|v| v.is_finite())
                .ok_or_else(|| anyhow::anyhow!("{ctx} must be a finite number"))?;
            Ok(Value::Number(
                Number::from_f64(norm_num(f)).expect("finite"),
            ))
        }
        Value::Array(arr) => {
            let ptr = value as *const Value as usize;
            if !seen.insert(ptr) {
                bail!("{ctx} contains a circular reference");
            }
            let mut out = Vec::with_capacity(arr.len());
            for (i, item) in arr.iter().enumerate() {
                out.push(validate_json_value(
                    item,
                    &format!("{ctx}[{i}]"),
                    depth + 1,
                    seen,
                    budget,
                )?);
            }
            seen.remove(&ptr);
            Ok(Value::Array(out))
        }
        Value::Object(obj) => {
            let ptr = value as *const Value as usize;
            if !seen.insert(ptr) {
                bail!("{ctx} contains a circular reference");
            }
            plain_object_keys(obj, ctx)?;
            let mut out = Map::new();
            for (k, v) in obj {
                out.insert(
                    k.clone(),
                    validate_json_value(v, &format!("{ctx}.{k}"), depth + 1, seen, budget)?,
                );
            }
            seen.remove(&ptr);
            Ok(Value::Object(out))
        }
    }
}

fn clone_json_value(value: &Value, depth: u32, budget: &mut Budget) -> anyhow::Result<Value> {
    if depth > MAX_JSON_DEPTH {
        bail!("Component value exceeds max JSON depth ({MAX_JSON_DEPTH})");
    }
    budget_tick_json(budget)?;

    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => Ok(value.clone()),
        Value::Array(arr) => {
            let mut out = Vec::with_capacity(arr.len());
            for v in arr {
                out.push(clone_json_value(v, depth + 1, budget)?);
            }
            Ok(Value::Array(out))
        }
        Value::Object(obj) => {
            let mut out = Map::new();
            for (k, v) in obj {
                out.insert(k.clone(), clone_json_value(v, depth + 1, budget)?);
            }
            Ok(Value::Object(out))
        }
    }
}

fn merge_json_objects(
    base: &Value,
    ov: &Value,
    depth: u32,
    budget: &mut Budget,
) -> anyhow::Result<Value> {
    if depth > MAX_JSON_DEPTH {
        bail!("Component value exceeds max JSON depth ({MAX_JSON_DEPTH})");
    }
    let base_obj = base.as_object().expect("validated object");
    let ov_obj = ov.as_object().expect("validated object");
    let mut out = Map::new();
    for (k, v) in base_obj {
        out.insert(k.clone(), clone_json_value(v, depth + 1, budget)?);
    }
    for (k, v) in ov_obj {
        let merged = if let Some(existing) = out.get(k) {
            if existing.is_object() && v.is_object() {
                merge_json_objects(existing, v, depth + 1, budget)?
            } else {
                clone_json_value(v, depth + 1, budget)?
            }
        } else {
            clone_json_value(v, depth + 1, budget)?
        };
        out.insert(k.clone(), merged);
    }
    Ok(Value::Object(out))
}

fn read_props(raw: &Map<String, Value>, ctx: &str) -> anyhow::Result<Props> {
    let mut props = Props::default();
    if raw.contains_key("x") {
        props.x = Some(assert_finite_number(&raw["x"], &format!("{ctx}.x"))?);
    }
    if raw.contains_key("y") {
        props.y = Some(assert_finite_number(&raw["y"], &format!("{ctx}.y"))?);
    }
    if raw.contains_key("rotation") {
        props.rotation = Some(assert_finite_number(
            &raw["rotation"],
            &format!("{ctx}.rotation"),
        )?);
    }
    if raw.contains_key("scaleX") {
        props.scale_x = Some(assert_finite_number(
            &raw["scaleX"],
            &format!("{ctx}.scaleX"),
        )?);
    }
    if raw.contains_key("scaleY") {
        props.scale_y = Some(assert_finite_number(
            &raw["scaleY"],
            &format!("{ctx}.scaleY"),
        )?);
    }
    if raw.contains_key("width") {
        let w = assert_finite_number(&raw["width"], &format!("{ctx}.width"))?;
        ensure!(w >= 0.0, "{ctx}.width must be >= 0");
        props.width = Some(w);
    }
    if raw.contains_key("height") {
        let h = assert_finite_number(&raw["height"], &format!("{ctx}.height"))?;
        ensure!(h >= 0.0, "{ctx}.height must be >= 0");
        props.height = Some(h);
    }
    if raw.contains_key("visible") {
        let v = raw["visible"]
            .as_bool()
            .ok_or_else(|| anyhow::anyhow!("{ctx}.visible must be a boolean"))?;
        props.visible = Some(v);
    }
    if raw.contains_key("opacity") {
        let o = assert_finite_number(&raw["opacity"], &format!("{ctx}.opacity"))?;
        ensure!(
            (0.0..=1.0).contains(&o),
            "{ctx}.opacity must be between 0 and 1"
        );
        props.opacity = Some(o);
    }
    if raw.contains_key("tags") {
        let tags_v = &raw["tags"];
        let arr = tags_v
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("{ctx}.tags must be an array of strings"))?;
        ensure!(
            arr.len() <= MAX_TAGS,
            "{ctx}.tags exceeds max length ({MAX_TAGS})"
        );
        let mut tags = Vec::with_capacity(arr.len());
        for (i, t) in arr.iter().enumerate() {
            let s = t
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("{ctx}.tags[{i}] must be a string"))?;
            tags.push(s.to_string());
        }
        props.tags = Some(tags);
    }
    Ok(props)
}

fn validate_node_or_prefab(
    raw: &Value,
    is_prefab: bool,
    ctx: &str,
    depth: u32,
    prefabs: &HashMap<String, Value>,
    budget: &mut Budget,
) -> anyhow::Result<Parsed> {
    if depth > MAX_DEPTH {
        bail!("{ctx} exceeds max depth ({MAX_DEPTH})");
    }
    if !is_prefab {
        budget.input_nodes += 1;
        if budget.input_nodes > MAX_NODES {
            bail!("Scene exceeds max node limit ({MAX_NODES})");
        }
    }

    let obj = raw
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("{ctx} must be a plain object"))?;
    let keys = plain_object_keys(obj, ctx)?;
    let allowed = if is_prefab {
        &PREFAB_KEYS[..]
    } else {
        &NODE_KEYS[..]
    };
    for k in &keys {
        if !contains_key(allowed, k) {
            bail!("{ctx} has unknown field \"{k}\"");
        }
    }

    let id = if is_prefab {
        None
    } else {
        ensure!(
            obj.contains_key("id"),
            "{ctx} is missing required field \"id\""
        );
        Some(assert_id(&obj["id"], &format!("{ctx}.id"))?)
    };

    let prefab = if obj.contains_key("prefab") {
        let name = assert_id(&obj["prefab"], &format!("{ctx}.prefab"))?;
        if is_unsafe_key(&name) || !prefabs.contains_key(&name) {
            bail!("{ctx}.prefab references missing prefab \"{name}\"");
        }
        Some(name)
    } else {
        None
    };

    let props = read_props(obj, ctx)?;

    let mut components = HashMap::new();
    if obj.contains_key("components") {
        let comp_obj = obj["components"]
            .as_object()
            .ok_or_else(|| anyhow::anyhow!("{ctx}.components must be a plain object"))?;
        plain_object_keys(comp_obj, &format!("{ctx}.components"))?;
        ensure!(
            comp_obj.len() <= MAX_COMPONENTS,
            "{ctx}.components exceeds max count ({MAX_COMPONENTS})"
        );
        let mut seen = HashSet::new();
        for (name, comp_val) in comp_obj {
            if name.is_empty() {
                bail!("{ctx}.components contains empty component name");
            }
            if !comp_val.is_object() {
                bail!("{ctx}.components.{name} must be a JSON object");
            }
            components.insert(
                name.clone(),
                validate_json_value(
                    comp_val,
                    &format!("{ctx}.components.{name}"),
                    0,
                    &mut seen,
                    budget,
                )?,
            );
        }
    }

    let mut children = Vec::new();
    if obj.contains_key("children") {
        let ch = obj["children"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("{ctx}.children must be an array"))?;
        let mut sibling_ids = HashSet::new();
        for (i, child) in ch.iter().enumerate() {
            let parsed = validate_node_or_prefab(
                child,
                false,
                &format!("{ctx}.children[{i}]"),
                depth + 1,
                prefabs,
                budget,
            )?;
            let cid = parsed.id.as_deref().expect("child has id");
            if !sibling_ids.insert(cid.to_string()) {
                bail!("{ctx}.children contains duplicate sibling id \"{cid}\"");
            }
            children.push(parsed);
        }
    }

    Ok(Parsed {
        id,
        prefab,
        props,
        components,
        children,
    })
}

fn merge_props(base: &Props, ov: &Props) -> Props {
    let mut props = Props::default();
    macro_rules! pick {
        ($f:ident) => {
            props.$f = ov.$f.or(base.$f);
        };
    }
    pick!(x);
    pick!(y);
    pick!(rotation);
    pick!(scale_x);
    pick!(scale_y);
    pick!(width);
    pick!(height);
    pick!(visible);
    pick!(opacity);
    if ov.tags.is_some() {
        props.tags = ov.tags.clone();
    } else {
        props.tags = base.tags.clone();
    }
    props
}

fn merge_specs(
    base: &Resolved,
    ov: &Resolved,
    depth: u32,
    budget: &mut Budget,
) -> anyhow::Result<Resolved> {
    let props = merge_props(&base.props, &ov.props);

    let mut components = HashMap::new();
    for (name, v) in &base.components {
        components.insert(name.clone(), clone_json_value(v, 0, budget)?);
    }
    for (name, v) in &ov.components {
        if let Some(existing) = components.get(name) {
            components.insert(name.clone(), merge_json_objects(existing, v, 0, budget)?);
        } else {
            components.insert(name.clone(), clone_json_value(v, 0, budget)?);
        }
    }

    let mut children = Vec::new();
    let mut index_by_id: HashMap<&str, usize> = HashMap::new();
    for entry in &base.children {
        index_by_id.insert(entry.id.as_str(), children.len());
        children.push(ChildResolved {
            id: entry.id.clone(),
            spec: entry.spec.clone(),
        });
    }
    for entry in &ov.children {
        if let Some(&idx) = index_by_id.get(entry.id.as_str()) {
            children[idx].spec = merge_specs(&children[idx].spec, &entry.spec, depth + 1, budget)?;
        } else {
            index_by_id.insert(entry.id.as_str(), children.len());
            children.push(ChildResolved {
                id: entry.id.clone(),
                spec: entry.spec.clone(),
            });
        }
    }

    let mut max_child_depth = 0u32;
    let mut expanded_size = 1u32;
    for c in &children {
        let d = 1 + c.spec.max_child_depth;
        max_child_depth = max_child_depth.max(d);
        expanded_size += c.spec.expanded_size;
        if expanded_size > MAX_NODES {
            bail!("Expanded scene exceeds max node limit ({MAX_NODES})");
        }
    }
    if depth + max_child_depth > MAX_DEPTH {
        bail!("Expanded scene exceeds max depth ({MAX_DEPTH})");
    }

    Ok(Resolved {
        props,
        components,
        children,
        max_child_depth,
        expanded_size,
        chain_depth: 0,
    })
}

fn resolve_parsed(
    parsed: &Parsed,
    parsed_prefabs: &HashMap<String, Parsed>,
    resolved_prefabs: &mut HashMap<String, Resolved>,
    visiting: &mut HashSet<String>,
    tree_depth: u32,
    budget: &mut Budget,
) -> anyhow::Result<Resolved> {
    if tree_depth > MAX_DEPTH {
        bail!("Expanded scene exceeds max depth ({MAX_DEPTH})");
    }

    let mut own_children = Vec::new();
    let mut max_child_depth = 0u32;
    let mut expanded_size = 1u32;
    for child in &parsed.children {
        let cid = child.id.as_deref().expect("child id");
        let child_spec = resolve_parsed(
            child,
            parsed_prefabs,
            resolved_prefabs,
            visiting,
            tree_depth + 1,
            budget,
        )?;
        let d = 1 + child_spec.max_child_depth;
        max_child_depth = max_child_depth.max(d);
        expanded_size += child_spec.expanded_size;
        if expanded_size > MAX_NODES {
            bail!("Expanded scene exceeds max node limit ({MAX_NODES})");
        }
        own_children.push(ChildResolved {
            id: cid.to_string(),
            spec: child_spec,
        });
    }
    if tree_depth + max_child_depth > MAX_DEPTH {
        bail!("Expanded scene exceeds max depth ({MAX_DEPTH})");
    }

    let own_spec = Resolved {
        props: parsed.props.clone(),
        components: parsed.components.clone(),
        children: own_children,
        max_child_depth,
        expanded_size,
        chain_depth: 0,
    };

    let Some(prefab_name) = &parsed.prefab else {
        return Ok(own_spec);
    };

    let base_spec = resolve_prefab(
        prefab_name,
        parsed_prefabs,
        resolved_prefabs,
        visiting,
        budget,
    )?;
    let chain_depth = 1 + base_spec.chain_depth;
    if chain_depth > MAX_PREFAB_CHAIN {
        bail!("Prefab inheritance chain exceeds max depth ({MAX_PREFAB_CHAIN})");
    }
    if tree_depth + base_spec.max_child_depth > MAX_DEPTH {
        bail!("Expanded scene exceeds max depth ({MAX_DEPTH})");
    }

    let mut merged = merge_specs(&base_spec, &own_spec, tree_depth, budget)?;
    merged.chain_depth = chain_depth;
    Ok(merged)
}

fn resolve_prefab(
    name: &str,
    parsed_prefabs: &HashMap<String, Parsed>,
    resolved_prefabs: &mut HashMap<String, Resolved>,
    visiting: &mut HashSet<String>,
    budget: &mut Budget,
) -> anyhow::Result<Resolved> {
    if let Some(r) = resolved_prefabs.get(name) {
        return Ok(r.clone());
    }
    if !visiting.insert(name.to_string()) {
        bail!("Circular prefab reference involving \"{name}\"");
    }
    let parsed = parsed_prefabs
        .get(name)
        .ok_or_else(|| anyhow::anyhow!("missing prefab \"{name}\""))?;
    let resolved = resolve_parsed(
        parsed,
        parsed_prefabs,
        resolved_prefabs,
        visiting,
        0,
        budget,
    )?;
    visiting.remove(name);
    resolved_prefabs.insert(name.to_string(), resolved.clone());
    Ok(resolved)
}

fn prop_f64(p: &Props, key: &str, default: f64) -> f64 {
    let v = match key {
        "x" => p.x,
        "y" => p.y,
        "rotation" => p.rotation,
        "scaleX" => p.scale_x,
        "scaleY" => p.scale_y,
        "width" => p.width,
        "height" => p.height,
        "opacity" => p.opacity,
        _ => None,
    };
    v.unwrap_or(default)
}

fn emit_node(
    id: &str,
    spec: &Resolved,
    parent_path: Option<&str>,
    depth: u32,
    out: &mut Vec<Value>,
    budget: &mut Budget,
) -> anyhow::Result<()> {
    if depth > MAX_DEPTH {
        bail!("Expanded scene exceeds max depth ({MAX_DEPTH})");
    }
    if out.len() >= MAX_NODES as usize {
        bail!("Expanded scene exceeds max node limit ({MAX_NODES})");
    }

    let path = match parent_path {
        None => id.to_string(),
        Some(p) => format!("{p}/{id}"),
    };
    let p = &spec.props;

    let mut components = Map::new();
    for (name, v) in &spec.components {
        components.insert(name.clone(), clone_json_value(v, 0, budget)?);
    }

    let visible = p.visible.unwrap_or(true);
    let tags: Vec<Value> = p
        .tags
        .as_ref()
        .map(|t| t.iter().map(|s| Value::String(s.clone())).collect())
        .unwrap_or_default();

    let parent = match parent_path {
        None => Value::Null,
        Some(p) => Value::String(p.to_string()),
    };
    out.push(json!({
        "path": path,
        "parent": parent,
        "id": id,
        "x": prop_f64(p, "x", 0.0),
        "y": prop_f64(p, "y", 0.0),
        "rotation": prop_f64(p, "rotation", 0.0),
        "scaleX": prop_f64(p, "scaleX", 1.0),
        "scaleY": prop_f64(p, "scaleY", 1.0),
        "width": prop_f64(p, "width", 0.0),
        "height": prop_f64(p, "height", 0.0),
        "visible": visible,
        "opacity": prop_f64(p, "opacity", 1.0),
        "tags": tags,
        "components": Value::Object(components),
    }));

    for child in &spec.children {
        emit_node(&child.id, &child.spec, Some(&path), depth + 1, out, budget)?;
    }
    Ok(())
}

/// Expand a version-1 scene document into flat parent-first node records.
pub fn expand(doc: &Value) -> anyhow::Result<Vec<Value>> {
    let obj = doc
        .as_object()
        .ok_or_else(|| anyhow::anyhow!("scene must be a plain object"))?;
    let doc_keys = plain_object_keys(obj, "scene")?;
    for k in &doc_keys {
        if !contains_key(&DOC_KEYS, k) {
            bail!("scene has unknown field \"{k}\"");
        }
    }

    ensure!(
        doc.get("version").and_then(Value::as_i64) == Some(1),
        "scene.version must be 1"
    );
    let nodes_raw = doc
        .get("nodes")
        .ok_or_else(|| anyhow::anyhow!("scene.nodes must be an array"))?;
    let nodes_arr = nodes_raw
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("scene.nodes must be an array"))?;

    let prefabs_obj = match doc.get("prefabs") {
        None => Map::new(),
        Some(Value::Object(m)) => m.clone(),
        Some(_) => bail!("scene.prefabs must be a plain object"),
    };
    let prefab_names = plain_object_keys(&prefabs_obj, "scene.prefabs")?;
    ensure!(
        prefab_names.len() <= MAX_PREFABS,
        "scene.prefabs exceeds max count ({MAX_PREFABS})"
    );

    let mut prefabs_map: HashMap<String, Value> = HashMap::new();
    for name in &prefab_names {
        assert_id(
            &Value::String(name.clone()),
            &format!("scene.prefabs[\"{name}\"]"),
        )?;
        prefabs_map.insert(name.clone(), prefabs_obj.get(name).unwrap().clone());
    }

    let mut budget = Budget::default();

    let mut parsed_prefabs = HashMap::new();
    for name in &prefab_names {
        let raw = &prefabs_map[name];
        parsed_prefabs.insert(
            name.clone(),
            validate_node_or_prefab(
                raw,
                true,
                &format!("scene.prefabs.{name}"),
                0,
                &prefabs_map,
                &mut budget,
            )?,
        );
    }

    let mut parsed_nodes = Vec::new();
    let mut root_ids = HashSet::new();
    for (i, raw) in nodes_arr.iter().enumerate() {
        let node = validate_node_or_prefab(
            raw,
            false,
            &format!("scene.nodes[{i}]"),
            0,
            &prefabs_map,
            &mut budget,
        )?;
        let nid = node.id.as_deref().expect("root id");
        if !root_ids.insert(nid.to_string()) {
            bail!("scene.nodes contains duplicate sibling id \"{nid}\"");
        }
        parsed_nodes.push(node);
    }

    let mut resolved_prefabs = HashMap::new();
    let mut visiting = HashSet::new();
    for name in parsed_prefabs.keys() {
        resolve_prefab(
            name,
            &parsed_prefabs,
            &mut resolved_prefabs,
            &mut visiting,
            &mut budget,
        )?;
    }

    let mut out = Vec::new();
    let mut visiting = HashSet::new();
    for node in &parsed_nodes {
        let nid = node.id.as_deref().expect("root id");
        let spec = resolve_parsed(
            node,
            &parsed_prefabs,
            &mut resolved_prefabs,
            &mut visiting,
            0,
            &mut budget,
        )?;
        emit_node(nid, &spec, None, 0, &mut out, &mut budget)?;
    }

    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::expand;
    use serde_json::json;

    #[test]
    fn empty_and_defaults() {
        assert!(expand(&json!({"version":1,"prefabs":{},"nodes":[]}))
            .unwrap()
            .is_empty());
        let nodes =
            expand(&json!({"version":1,"nodes":[{"id":"root_1","x":-0.0,"y":-0.0}]})).unwrap();
        assert_eq!(nodes.len(), 1);
        assert_eq!(nodes[0]["x"], 0.0);
        assert_eq!(nodes[0]["y"], 0.0);
        assert_eq!(nodes[0]["scaleX"], 1.0);
        assert_eq!(nodes[0]["visible"], true);
        assert_eq!(nodes[0]["opacity"], 1.0);
    }

    #[test]
    fn hierarchy_paths() {
        let out = expand(&json!({
            "version": 1,
            "prefabs": {},
            "nodes": [{
                "id": "world",
                "x": 10.0,
                "children": [
                    {"id": "player", "y": 20.0, "children": [{"id": "sprite", "width": 32.0, "height": 48.0}]},
                    {"id": "enemy-1", "children": [{"id": "sprite", "visible": false}]}
                ]
            }, {"id": "hud", "opacity": 0.5}]
        }))
        .unwrap();
        let paths: Vec<_> = out.iter().map(|n| n["path"].as_str().unwrap()).collect();
        assert_eq!(
            paths,
            [
                "world",
                "world/player",
                "world/player/sprite",
                "world/enemy-1",
                "world/enemy-1/sprite",
                "hud"
            ]
        );
        assert_eq!(out[2]["width"], 32.0);
        assert_eq!(out[4]["visible"], false);
    }

    #[test]
    fn prefab_merge_nested_overrides() {
        let doc = json!({
            "version": 1,
            "prefabs": {
                "entity": {
                    "x": 1.0, "y": 2.0, "scaleX": 2.0,
                    "tags": ["entity"],
                    "components": {
                        "sprite": {"src": "base.png", "tint": "white", "frame": {"x": 0, "y": 0, "w": 16, "h": 16}, "layers": [1, 2]},
                        "physics": {"mass": 10, "solid": true}
                    },
                    "children": [
                        {"id": "shadow", "opacity": 0.4, "components": {"sprite": {"src": "shadow.png", "blur": 2}}},
                        {"id": "hitbox", "width": 10.0, "height": 10.0}
                    ]
                },
                "fire_fx": {"components": {"fx": {"flame": true, "intensity": 3}}},
                "enemy": {
                    "prefab": "entity",
                    "y": 20.0,
                    "tags": ["enemy", "hostile"],
                    "components": {
                        "sprite": {"tint": "red", "frame": {"x": 16}, "layers": [3]},
                        "ai": {"aggro": 5}
                    },
                    "children": [
                        {"id": "shadow", "opacity": 0.6, "children": [{"id": "glow", "x": 9.0}, {"id": "spark", "y": 4.0}]},
                        {"id": "weapon", "x": 5.0}
                    ]
                }
            },
            "nodes": [{
                "id": "boss",
                "prefab": "enemy",
                "x": 100.0,
                "components": {"sprite": {"tint": "gold", "frame": {"y": 32}}},
                "children": [
                    {"id": "hitbox", "width": 24.0},
                    {"id": "weapon", "prefab": "fire_fx", "y": 8.0}
                ]
            }]
        });
        let out = expand(&doc).unwrap();
        let by_path: std::collections::HashMap<_, _> = out
            .iter()
            .map(|n| (n["path"].as_str().unwrap().to_string(), n))
            .collect();
        let boss = by_path["boss"];
        assert_eq!(boss["x"], 100.0);
        assert_eq!(boss["y"], 20.0);
        assert_eq!(boss["scaleX"], 2.0);
        assert_eq!(boss["tags"], json!(["enemy", "hostile"]));
        let sprite = &boss["components"]["sprite"];
        assert_eq!(sprite["tint"], "gold");
        assert_eq!(sprite["frame"]["x"], 16);
        assert_eq!(sprite["frame"]["y"], 32);
        assert_eq!(sprite["layers"], json!([3]));
        assert_eq!(by_path["boss/hitbox"]["width"], 24.0);
        assert_eq!(by_path["boss/weapon"]["y"], 8.0);
        assert_eq!(by_path["boss/weapon"]["components"]["fx"]["intensity"], 3);
    }

    #[test]
    fn prefab_cycle_direct() {
        let err =
            expand(&json!({"version":1,"prefabs":{"a":{"prefab":"a"}},"nodes":[]})).unwrap_err();
        assert!(err.to_string().to_lowercase().contains("circular"));
    }

    #[test]
    fn prefab_cycle_mutual() {
        let err = expand(&json!({
            "version": 1,
            "prefabs": {"a": {"prefab": "b"}, "b": {"prefab": "a"}},
            "nodes": []
        }))
        .unwrap_err();
        assert!(err.to_string().to_lowercase().contains("circular"));
    }

    #[test]
    fn duplicate_root_sibling_ids() {
        assert!(
            expand(&json!({"version":1,"nodes":[{"id":"a"},{"id":"a"}]}))
                .unwrap_err()
                .to_string()
                .contains("duplicate sibling id")
        );
    }

    #[test]
    fn missing_prefab_and_bad_id() {
        assert!(
            expand(&json!({"version":1,"nodes":[{"id":"a","prefab":"nope"}]}))
                .unwrap_err()
                .to_string()
                .contains("missing prefab")
        );
        assert!(expand(&json!({"version":1,"nodes":[{"id":"Upper"}]}))
            .unwrap_err()
            .to_string()
            .contains("must match"));
    }

    #[test]
    fn unsafe_key_in_prefab() {
        let err =
            expand(&json!({"version":1,"prefabs":{"__proto__":{"x":1}},"nodes":[]})).unwrap_err();
        assert!(err.to_string().contains("unsafe key"));
    }
}
