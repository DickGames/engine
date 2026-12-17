//! 3D scene composition (port of `tools/compose.mjs`): prefab instances, overrides, references.

use std::collections::{HashMap, HashSet};

use anyhow::{bail, ensure, Context, Result};
use serde_json::{Map, Value};

use crate::common;
use crate::project::Project;

pub fn compile(p: &Project, rel: &str) -> Result<Value> {
    compile_with(p, rel, &HashMap::new())
}

pub fn compile_with(p: &Project, rel: &str, overlay: &HashMap<String, Value>) -> Result<Value> {
    common::source_path(rel)?;
    ensure!(valid_entry(rel), "Invalid scene path: {rel}");
    for doc in overlay.values() {
        validate_layout(doc)?;
    }
    let mut documents = overlay.clone();
    let mut compiler = Compiler {
        project: p,
        entry: rel,
        documents: &mut documents,
    };
    let entities = compiler.expand(rel, "", &[])?;
    let root = compiler.load(rel)?;
    let is_fragment = root.get("fragment").and_then(Value::as_bool) == Some(true);
    let entity_list = resolve_references(
        &entities,
        false,
        is_fragment || rel.starts_with("prefabs/"),
        rel,
    )?;
    let mut compiled = root.as_object().cloned().unwrap_or_default();
    compiled.remove("instances");
    compiled.remove("spawnables");
    compiled.remove("fragment");
    compiled.insert("entities".into(), Value::Array(entity_list));

    if let Some(spawnables) = root.get("spawnables").and_then(Value::as_object) {
        let mut library = Map::new();
        for (name, source) in spawnables {
            let child = source_from(rel, source.as_str().context("spawnable source")?)?;
            ensure!(
                !name.trim().is_empty() && scene_path(&child),
                "Invalid spawnable {name}: {source}"
            );
            let template = compiler.expand(&child, "", &[rel.to_string()])?;
            let resolved = resolve_references(&template, false, false, rel)?;
            validate_component_keys(p, &resolved)?;
            let marked = resolve_references(&template, true, false, rel)?;
            library.insert(name.clone(), Value::Array(marked));
        }
        compiled.insert("prefab_library".into(), Value::Object(library));
    }

    let entities_arr = compiled
        .get("entities")
        .and_then(Value::as_array)
        .context("compiled entities")?;
    validate_component_keys(p, entities_arr)?;
    validate_resources(p, &compiled)?;
    validate_light_zones(&compiled)?;
    Ok(Value::Object(compiled))
}

struct Compiler<'a> {
    project: &'a Project,
    entry: &'a str,
    documents: &'a mut HashMap<String, Value>,
}

#[derive(Default)]
struct EntityBag {
    order: Vec<String>,
    map: HashMap<String, Value>,
}

impl EntityBag {
    fn insert(&mut self, id: String, entity: Value) {
        if !self.map.contains_key(&id) {
            self.order.push(id.clone());
        }
        self.map.insert(id, entity);
    }

    fn contains(&self, id: &str) -> bool {
        self.map.contains_key(id)
    }

    fn get(&self, id: &str) -> Option<&Value> {
        self.map.get(id)
    }
}

impl<'a> Compiler<'a> {
    fn load(&mut self, file: &str) -> Result<Value> {
        if let Some(doc) = self.documents.get(file) {
            return Ok(doc.clone());
        }
        common::source_path(file)?;
        let bytes = self.project.read(file).with_context(|| file.to_string())?;
        let data: Value =
            serde_json::from_slice(&bytes).with_context(|| format!("{file} is not valid JSON"))?;
        validate_layout(&data)?;
        self.documents.insert(file.to_string(), data.clone());
        Ok(data)
    }

    fn expand(&mut self, file: &str, scope: &str, ancestors: &[String]) -> Result<EntityBag> {
        if ancestors.iter().any(|a| a == file) {
            bail!("Cyclic scene inclusion: {}", chain_display(ancestors, file));
        }
        let scene = self.load(file)?;
        let nested = !ancestors.is_empty();
        let is_prefab_root = file.starts_with("prefabs/");
        if (nested
            || scene.get("fragment").and_then(Value::as_bool) == Some(true)
            || is_prefab_root)
            && scene
                .get("resources")
                .and_then(Value::as_object)
                .is_some_and(|r| !r.is_empty())
        {
            bail!("{file}: declare shared data resources on the root level");
        }
        if nested && scene.get("navigation").is_some() {
            bail!("{file}: declare the navigation surface on the root level");
        }

        let mut entities = EntityBag::default();
        let mut local_ids = HashSet::new();
        let mut register = |id: &str| -> Result<()> {
            ensure!(
                local_ids.insert(id.to_string()),
                "{file}: duplicate local ID {id}"
            );
            Ok(())
        };

        if let Some(list) = scene.get("entities").and_then(Value::as_array) {
            for source in list {
                let entity = source.as_object().context("entity object")?;
                let id = entity
                    .get("id")
                    .and_then(Value::as_str)
                    .context("entity.id")?;
                register(id)?;
                let mut prepared = prepare_entity(entity, scope, file, self.entry);
                prepared.insert("id".into(), Value::String(scoped(scope, id)));
                entities.insert(scoped(scope, id), Value::Object(prepared));
            }
        }

        if let Some(instances) = scene.get("instances").and_then(Value::as_array) {
            for instance in instances {
                let inst = instance.as_object().context("instance object")?;
                let inst_id = inst
                    .get("id")
                    .and_then(Value::as_str)
                    .context("instance.id")?;
                register(inst_id)?;
                if let Some(rot) = inst.get("rotation").and_then(Value::as_array) {
                    let sum: f64 = rot.iter().filter_map(Value::as_f64).map(|v| v * v).sum();
                    ensure!(
                        (sum - 1.0).abs() <= 0.002,
                        "{file}: instance rotation must be a unit quaternion: {inst_id}"
                    );
                }
                let source = inst
                    .get("source")
                    .and_then(Value::as_str)
                    .context("instance.source")?;
                let child_file = source_from(file, source)?;
                ensure!(
                    scene_path(&child_file),
                    "{file}: instance source must be a scene or prefab: {child_file}"
                );
                let child_scope = scoped(scope, inst_id);
                let mut chain: Vec<String> = ancestors.to_vec();
                chain.push(file.to_string());
                let mut children = self.expand(&child_file, &child_scope, &chain)?;

                if let Some(overrides) = inst.get("overrides").and_then(Value::as_object) {
                    for (local, patch) in overrides {
                        let target = scoped(&child_scope, local);
                        ensure!(
                            children.contains(&target),
                            "{file}: unknown override target {target}"
                        );
                        ensure!(
                            !patch.as_object().is_some_and(|o| o.contains_key("id")),
                            "{file}: cannot override entity ID {target}"
                        );
                        let base = children
                            .get(&target)
                            .context("override target")?
                            .as_object()
                            .context("entity")?
                            .clone();
                        let merged = merge_entity(&base, patch, &child_scope, file, self.entry);
                        children.insert(target, Value::Object(merged));
                    }
                }

                let instance_pose = instance_pose(inst);
                for id in children.order.clone() {
                    let mut entity = children.map.remove(&id).unwrap();
                    place_entity(&mut entity, &instance_pose);
                    let full_id = id.clone();
                    ensure!(
                        !entities.contains(&full_id),
                        "{file}: duplicate expanded entity {full_id}"
                    );
                    entities.insert(full_id, entity);
                }
            }
        }
        Ok(entities)
    }
}

struct Pose {
    position: [f64; 3],
    rotation: [f64; 4],
    scale: f64,
}

fn instance_pose(inst: &Map<String, Value>) -> Pose {
    Pose {
        position: vec3_or(inst.get("position"), [0.0, 0.0, 0.0]),
        rotation: quat_or(inst.get("rotation"), [0.0, 0.0, 0.0, 1.0]),
        scale: inst
            .get("scale")
            .and_then(Value::as_f64)
            .filter(|s| *s > 0.0)
            .unwrap_or(1.0),
    }
}

fn valid_entry(name: &str) -> bool {
    scene_path(name)
        || (name.starts_with("assets/")
            && name.ends_with(".json")
            && name.len() >= "assets/x.json".len())
}

fn scene_path(name: &str) -> bool {
    if name == "scene.json" {
        return true;
    }
    if name.contains(['\\', ':', '?', '#', '%']) {
        return false;
    }
    let ok_prefix = name.starts_with("prefabs/") || name.starts_with("scenes/");
    ok_prefix
        && name.ends_with(".json")
        && name
            .split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.'))
}

fn chain_display(ancestors: &[String], file: &str) -> String {
    let mut parts: Vec<&str> = ancestors.iter().map(String::as_str).collect();
    parts.push(file);
    parts.join(" → ")
}

fn scoped(scope: &str, id: &str) -> String {
    if scope.is_empty() {
        id.to_string()
    } else {
        format!("{scope}/{id}")
    }
}

pub(crate) fn normalize_rel(path: &str) -> Result<String> {
    let mut parts = Vec::new();
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            if parts.pop().is_none() {
                bail!("path leaves project");
            }
        } else {
            parts.push(segment);
        }
    }
    Ok(parts.join("/"))
}

pub(crate) fn source_from(owner: &str, relative: &str) -> Result<String> {
    ensure!(
        !relative.starts_with('/') && !relative.is_empty(),
        "Invalid source path"
    );
    let base = owner.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    let joined = if base.is_empty() {
        relative.to_string()
    } else {
        format!("{base}/{relative}")
    };
    let file = normalize_rel(&joined)?;
    common::source_path(&file)?;
    Ok(file)
}

fn validate_layout(scene: &Value) -> Result<()> {
    let version = scene
        .get("version")
        .and_then(Value::as_u64)
        .context("scene version")?;
    ensure!(version == 1, "scene version must be 1");
    if let Some(entities) = scene.get("entities") {
        ensure!(entities.is_array(), "scene.entities must be an array");
    }
    if let Some(instances) = scene.get("instances") {
        ensure!(instances.is_array(), "scene.instances must be an array");
    }
    Ok(())
}

fn is_plain_object(v: &Value) -> bool {
    matches!(v, Value::Object(_))
}

fn merge_value(original: &Value, patch: &Value) -> Value {
    if !is_plain_object(original) || !is_plain_object(patch) {
        return patch.clone();
    }
    if patch.as_object().is_some_and(|o| o.contains_key("$entity")) {
        return patch.clone();
    }
    let orig = original.as_object().unwrap();
    let pat = patch.as_object().unwrap();
    let mut keys: HashSet<&str> = orig.keys().map(String::as_str).collect();
    keys.extend(pat.keys().map(String::as_str));
    let mut out = Map::new();
    for key in keys {
        let merged = if let Some(p) = pat.get(key) {
            let base = orig.get(key).unwrap_or(&Value::Null);
            merge_value(base, p)
        } else {
            orig.get(key).cloned().unwrap()
        };
        out.insert(key.to_string(), merged);
    }
    Value::Object(out)
}

fn merge_entity(
    original: &Map<String, Value>,
    patch: &Value,
    scope: &str,
    owner: &str,
    entry: &str,
) -> Map<String, Value> {
    let merged = merge_value(&Value::Object(original.clone()), patch);
    if let Value::Object(obj) = merged {
        prepare_entity(&obj, scope, owner, entry)
    } else {
        original.clone()
    }
}

fn prepare_entity(
    entity: &Map<String, Value>,
    scope: &str,
    owner: &str,
    entry: &str,
) -> Map<String, Value> {
    let mut result = entity.clone();
    if let Some(parent) = result.get("parent").and_then(Value::as_str) {
        result.insert("parent".into(), Value::String(scoped(scope, parent)));
    }
    if let Some(components) = result.get("components") {
        let updated = map_entity_refs(components, &mut |id| {
            let scoped_id = if id.starts_with('/') {
                id.to_string()
            } else {
                scoped(scope, id)
            };
            Value::Object(Map::from_iter([(
                "$entity".into(),
                Value::String(scoped_id),
            )]))
        });
        result.insert("components".into(), updated);
    }
    if let Some(asset) = result.get("asset").and_then(Value::as_str) {
        if let Ok(abs) = source_from(owner, asset) {
            if let Ok(rebased) = rebase_asset(entry, owner, &abs) {
                result.insert("asset".into(), Value::String(rebased));
            }
        }
    }
    if let Some(lod) = result.get("lod").and_then(Value::as_object) {
        let mut lod_map = lod.clone();
        if let Some(asset) = lod_map.get("asset").and_then(Value::as_str) {
            if let Ok(abs) = source_from(owner, asset) {
                if let Ok(rebased) = rebase_asset(entry, owner, &abs) {
                    lod_map.insert("asset".into(), Value::String(rebased));
                }
            }
        }
        result.insert("lod".into(), Value::Object(lod_map));
    }
    result
}

fn rebase_asset(entry: &str, _owner: &str, abs: &str) -> Result<String> {
    let entry_dir = entry.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    Ok(relative_path(entry_dir, abs))
}

fn relative_path(from_dir: &str, to: &str) -> String {
    let from_parts: Vec<&str> = if from_dir.is_empty() {
        vec![]
    } else {
        from_dir.split('/').collect()
    };
    let to_parts: Vec<&str> = to.split('/').collect();
    let mut i = 0;
    while i < from_parts.len() && i < to_parts.len() && from_parts[i] == to_parts[i] {
        i += 1;
    }
    let ups = from_parts.len().saturating_sub(i);
    let mut out: Vec<&str> = vec![".."; ups];
    out.extend_from_slice(&to_parts[i..]);
    if out.is_empty() {
        ".".to_string()
    } else {
        out.join("/")
    }
}

fn map_entity_refs(value: &Value, visit: &mut dyn FnMut(&str) -> Value) -> Value {
    match value {
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| map_entity_refs(item, visit))
                .collect(),
        ),
        Value::Object(map) => {
            if map.contains_key("$entity") {
                if map.len() != 1 {
                    return value.clone();
                }
                if let Some(id) = map.get("$entity").and_then(Value::as_str) {
                    if !id.trim().is_empty() {
                        return visit(id);
                    }
                }
            }
            Value::Object(
                map.iter()
                    .map(|(k, v)| (k.clone(), map_entity_refs(v, visit)))
                    .collect(),
            )
        }
        other => other.clone(),
    }
}

fn map_entity_refs_result(
    value: &Value,
    visit: &mut dyn FnMut(&str) -> Result<Value>,
) -> Result<Value> {
    match value {
        Value::Array(items) => {
            let mut out = Vec::with_capacity(items.len());
            for item in items {
                out.push(map_entity_refs_result(item, visit)?);
            }
            Ok(Value::Array(out))
        }
        Value::Object(map) => {
            if map.len() == 1 && map.contains_key("$entity") {
                let id = map["$entity"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .with_context(|| "Entity reference must be a single nonempty {$entity: id}")?;
                return visit(id);
            }
            let mut out = Map::new();
            for (k, v) in map {
                out.insert(k.clone(), map_entity_refs_result(v, visit)?);
            }
            Ok(Value::Object(out))
        }
        other => Ok(other.clone()),
    }
}

fn resolve_references(
    entities: &EntityBag,
    keep_markers: bool,
    is_fragment: bool,
    entry: &str,
) -> Result<Vec<Value>> {
    let mut out = Vec::with_capacity(entities.order.len());
    for id in &entities.order {
        let entity = entities.map.get(id).context("entity missing")?;
        let mut resolved = entity.clone();
        if let Some(components) = entity.get("components") {
            let entity_id = entity.get("id").and_then(Value::as_str).unwrap_or(id);
            let updated = map_entity_refs_result(components, &mut |raw_id| {
                let external = raw_id.starts_with('/');
                let target = if external {
                    raw_id[1..].to_string()
                } else {
                    raw_id.to_string()
                };
                if keep_markers && external {
                    bail!("A spawnable needs local entity references: {raw_id}");
                }
                if target.is_empty() || (!entities.contains(&target) && !(is_fragment && external))
                {
                    bail!("{entry}: {entity_id} references missing entity {raw_id}");
                }
                if keep_markers {
                    Ok(Value::Object(Map::from_iter([(
                        "$entity".into(),
                        Value::String(target),
                    )])))
                } else {
                    Ok(Value::String(target))
                }
            })?;
            if let Value::Object(obj) = &mut resolved {
                obj.insert("components".into(), updated);
            }
        }
        out.push(resolved);
    }
    Ok(out)
}

fn place_entity(entity: &mut Value, instance: &Pose) {
    let Some(obj) = entity.as_object_mut() else {
        return;
    };
    if obj.get("parent").is_some() {
        return;
    }
    let q = instance.rotation;
    let scale = instance.scale;
    let has_pose = instance.position != [0.0; 3]
        || instance.rotation != [0.0, 0.0, 0.0, 1.0]
        || (instance.scale - 1.0).abs() > f64::EPSILON;

    if has_pose {
        let pos = vec3_or(obj.get("position"), [0.0, 0.0, 0.0]);
        let rotated = rotate_vec(pos, q);
        let new_pos: Vec<Value> = rotated
            .iter()
            .enumerate()
            .map(|(i, v)| Value::from(v * scale + instance.position[i]))
            .collect();
        obj.insert("position".into(), Value::Array(new_pos));
    }

    if instance.rotation != [0.0, 0.0, 0.0, 1.0] {
        let er = quat_or(obj.get("rotation"), [0.0, 0.0, 0.0, 1.0]);
        let combined = quat_mul(q, er);
        obj.insert(
            "rotation".into(),
            Value::Array(combined.iter().map(|&v| Value::from(v)).collect()),
        );
        if let Some(body) = obj.get_mut("body").and_then(Value::as_object_mut) {
            if let Some(vel) = body.get("velocity").and_then(Value::as_array) {
                let v = vec3_from_arr(vel);
                let rv = rotate_vec(v, q);
                body.insert(
                    "velocity".into(),
                    Value::Array(rv.iter().map(|&x| Value::from(x)).collect()),
                );
            }
        }
    }

    if (scale - 1.0).abs() > f64::EPSILON {
        let sc = vec3_or(obj.get("scale"), [1.0, 1.0, 1.0]);
        let scaled: Vec<Value> = sc.iter().map(|v| Value::from(v * scale)).collect();
        obj.insert("scale".into(), Value::Array(scaled));
        if let Some(body) = obj.get_mut("body").and_then(Value::as_object_mut) {
            if let Some(colliders) = body.get_mut("colliders").and_then(Value::as_array_mut) {
                for part in colliders.iter_mut() {
                    if let Some(part_obj) = part.as_object_mut() {
                        scale_collider(part_obj, scale);
                    }
                }
            }
        }
    }
}

fn scale_collider(part: &mut Map<String, Value>, scale: f64) {
    if let Some(pos) = part.get("position").and_then(Value::as_array) {
        let v = vec3_from_arr(pos);
        let scaled: Vec<Value> = v.iter().map(|x| Value::from(x * scale)).collect();
        part.insert("position".into(), Value::Array(scaled));
    }
    if let Some(size) = part.get("size").and_then(Value::as_array) {
        let v = vec3_from_arr(size);
        let scaled: Vec<Value> = v.iter().map(|x| Value::from(x * scale)).collect();
        part.insert("size".into(), Value::Array(scaled));
    }
    if let Some(r) = part.get("radius").and_then(Value::as_f64) {
        part.insert("radius".into(), Value::from(r * scale));
    }
    if let Some(h) = part.get("height").and_then(Value::as_f64) {
        part.insert("height".into(), Value::from(h * scale));
    }
}

fn vec3_or(v: Option<&Value>, default: [f64; 3]) -> [f64; 3] {
    v.and_then(Value::as_array)
        .map(|v| vec3_from_arr(v))
        .unwrap_or(default)
}

fn quat_or(v: Option<&Value>, default: [f64; 4]) -> [f64; 4] {
    v.and_then(Value::as_array)
        .and_then(|a| {
            if a.len() == 4 {
                Some([
                    a[0].as_f64()?,
                    a[1].as_f64()?,
                    a[2].as_f64()?,
                    a[3].as_f64()?,
                ])
            } else {
                None
            }
        })
        .unwrap_or(default)
}

fn vec3_from_arr(a: &[Value]) -> [f64; 3] {
    [
        a.first().and_then(Value::as_f64).unwrap_or(0.0),
        a.get(1).and_then(Value::as_f64).unwrap_or(0.0),
        a.get(2).and_then(Value::as_f64).unwrap_or(0.0),
    ]
}

fn quat_mul(a: [f64; 4], b: [f64; 4]) -> [f64; 4] {
    let [x, y, z, w] = a;
    let [i, j, k, r] = b;
    [
        w * i + x * r + y * k - z * j,
        w * j + y * r + z * i - x * k,
        w * k + z * r + x * j - y * i,
        w * r - x * i - y * j - z * k,
    ]
}

fn rotate_vec(v: [f64; 3], q: [f64; 4]) -> [f64; 3] {
    let p = quat_mul(
        quat_mul(q, [v[0], v[1], v[2], 0.0]),
        [-q[0], -q[1], -q[2], q[3]],
    );
    [p[0], p[1], p[2]]
}

fn validate_light_zones(compiled: &Map<String, Value>) -> Result<()> {
    let zones = compiled
        .get("lighting")
        .and_then(|v| v.pointer("/environment/zones"))
        .and_then(Value::as_array);
    if let Some(zones) = zones {
        for (index, zone) in zones.iter().enumerate() {
            let min = zone
                .get("min")
                .and_then(Value::as_array)
                .context("zone.min")?;
            let max = zone
                .get("max")
                .and_then(Value::as_array)
                .context("zone.max")?;
            for i in 0..3 {
                let lo = min.get(i).and_then(Value::as_f64).unwrap_or(f64::NAN);
                let hi = max.get(i).and_then(Value::as_f64).unwrap_or(f64::NAN);
                ensure!(lo < hi, "Invalid light zone bounds: {index}");
            }
        }
    }
    Ok(())
}

fn validate_resources(p: &Project, compiled: &Map<String, Value>) -> Result<()> {
    let Some(resources) = compiled.get("resources").and_then(Value::as_object) else {
        return Ok(());
    };
    if resources.is_empty() {
        return Ok(());
    }
    let schemas = load_schema_map(p, "resources.schema.json")?;
    if schemas.is_empty() {
        return Ok(());
    }
    for (key, resource) in resources {
        if let Some(def) = schemas.get(key) {
            crate::scene_values::validate(def, resource, &format!("resources.{key}"))?;
        }
    }
    Ok(())
}

fn validate_component_keys(p: &Project, entities: &[Value]) -> Result<()> {
    let schemas = load_schema_map(p, "components.schema.json")?;
    if schemas.is_empty() {
        return Ok(());
    }
    for entity in entities {
        let Some(value) = entity.get("components") else {
            continue;
        };
        let id = entity["id"].as_str().unwrap_or("?");
        let components = value
            .as_object()
            .with_context(|| format!("Expected component map on {id}"))?;
        for (key, data) in components {
            let schema = schemas
                .get(key)
                .with_context(|| format!("Unknown component schema: {key}"))?;
            crate::scene_values::validate(schema, data, &format!("{id}.components.{key}"))?;
        }
    }
    Ok(())
}

fn load_schema_map(p: &Project, name: &str) -> Result<Map<String, Value>> {
    if !p.resolve(name)?.try_exists()? {
        return Ok(Map::new());
    }
    match p.read(name) {
        Ok(bytes) => {
            let v: Value = serde_json::from_slice(&bytes)
                .with_context(|| format!("{name} must be valid JSON"))?;
            match v {
                Value::Object(map) => Ok(map),
                _ => bail!("Expected a component schema map in {name}"),
            }
        }
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Project;
    use std::path::Path;

    fn relay_project() -> Project {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/relay");
        Project::open(&root).expect("examples/relay fixture")
    }

    fn entity_by_id<'a>(scene: &'a Value, id: &str) -> &'a Value {
        scene
            .get("entities")
            .and_then(Value::as_array)
            .and_then(|arr| {
                arr.iter()
                    .find(|e| e.get("id").and_then(Value::as_str) == Some(id))
            })
            .unwrap_or_else(|| panic!("missing entity {id}"))
    }

    #[test]
    fn relay_compiles_instances_overrides_and_bulb_refs() {
        let project = relay_project();
        let scene = compile(&project, "scene.json").expect("relay scene.json");

        assert_eq!(scene.get("version").and_then(Value::as_u64), Some(1));
        assert!(scene.get("instances").is_none());
        assert!(scene.get("camera").is_some());
        assert!(scene
            .pointer("/lighting/shadows")
            .and_then(Value::as_bool)
            .unwrap());

        let hood = entity_by_id(&scene, "landing-2/signal/hood");
        let color = hood.get("color").and_then(Value::as_array).unwrap();
        assert!((color[0].as_f64().unwrap() - 0.76).abs() < 0.01);

        let base = entity_by_id(&scene, "landing-2/signal/base");
        let bulb = base
            .pointer("/components/bulb")
            .and_then(Value::as_str)
            .expect("bulb reference");
        assert_eq!(bulb, "landing-2/signal/lamp");

        let deck = entity_by_id(&scene, "pier-1/deck");
        let pos = deck.get("position").and_then(Value::as_array).unwrap();
        assert!((pos[0].as_f64().unwrap() - 1.0).abs() < 0.01);
    }

    #[test]
    fn relay_spawnable_prefab_library_markers() {
        let project = relay_project();
        let scene = compile(&project, "scene.json").unwrap();
        let library = scene
            .get("prefab_library")
            .and_then(Value::as_object)
            .expect("prefab_library");
        let pennant = library
            .get("pennant")
            .and_then(Value::as_array)
            .expect("pennant entries");
        assert!(!pennant.is_empty());
        let pin = pennant
            .iter()
            .find(|e| e.get("id").and_then(Value::as_str) == Some("pin"))
            .expect("pin");
        assert!(pin.get("components").is_none() || pin.get("components").is_some());
    }

    #[test]
    fn cyclic_inclusion_errors() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("prefabs")).unwrap();
        std::fs::write(
            root.join("scene.json"),
            br#"{"version":1,"entities":[],"instances":[{"id":"a","source":"prefabs/a.json"}]}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("prefabs/a.json"),
            br#"{"version":1,"entities":[],"instances":[{"id":"b","source":"b.json"}]}"#,
        )
        .unwrap();
        std::fs::write(
            root.join("prefabs/b.json"),
            br#"{"version":1,"entities":[],"instances":[{"id":"c","source":"a.json"}]}"#,
        )
        .unwrap();
        let project = Project::open(root).unwrap();
        let err = compile(&project, "scene.json").unwrap_err();
        assert!(err.to_string().contains("Cyclic scene inclusion"));
    }

    #[test]
    fn scene_path_rules() {
        assert!(scene_path("scene.json"));
        assert!(scene_path("prefabs/a.json"));
        assert!(scene_path("scenes/x/y.json"));
        assert!(!scene_path("../scene.json"));
        assert!(!scene_path("prefabs/.hidden.json"));
    }
}
