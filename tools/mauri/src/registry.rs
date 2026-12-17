//! Local-only extension registry for a 2D project (port of `tools/registry2d.mjs`).
//!
//! Ops: `discover`, `inspect`, `enable`, `disable`. JSON/files only — no entry
//! execution. Caller holds [`Project::lock`] and rejects a pending journal.

use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::ErrorKind;

use crate::common::{pretty, sha, source_path};
use crate::project::Project;

const LOCK_REL: &str = ".mauri2d/registry.lock.json";
const MODULE_REL: &str = ".mauri2d/registry.mjs";

#[derive(Clone, Debug)]
struct Package {
    id: String,
    api: u64,
    requires: Vec<String>,
    entry: String,
    path: String,
    sha256: String,
}

/// `project_2d` registry handler. Args: `{ op, packages? }` matching `registry2d.mjs`.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let obj = args
        .as_object()
        .ok_or_else(|| anyhow!("expected object arguments"))?;
    for key in obj.keys() {
        if key != "op" && key != "packages" {
            bail!("unsupported argument {key}");
        }
    }
    let op = obj
        .get("op")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Unknown op"))?;
    if !matches!(op, "discover" | "inspect" | "enable" | "disable") {
        bail!("Unknown op: {op}");
    }

    let found = discover(p)?;
    if op == "discover" {
        return Ok(packages_report(&found));
    }

    let map = by_id(&found)?;
    let lock = read_lock(p)?;
    let verified = verify_lock(lock.as_ref(), &map)?;

    if op == "inspect" {
        return Ok(json!({
            "packages": package_values(&found),
            "enabled": verified,
            "lock": lock_view(lock.as_ref()),
            "module": MODULE_REL,
        }));
    }

    let ids = require_packages(obj.get("packages"))?;
    let enabled = if op == "enable" {
        let mut current: BTreeSet<String> = verified.into_iter().collect();
        for id in enable_closure(&ids, &map)? {
            current.insert(id);
        }
        current.into_iter().collect::<Vec<_>>()
    } else {
        disable_closure(&ids, &verified, &map)?
    };

    let written = write_state(p, &enabled, &map)?;
    Ok(json!({
        "packages": package_values(&found),
        "enabled": written.enabled,
        "lock": {
            "path": LOCK_REL,
            "version": written.lock["version"],
            "enabled": written.lock["enabled"],
            "packages": written.lock["packages"],
        },
        "module": written.module,
    }))
}

struct Written {
    lock: Value,
    module: &'static str,
    enabled: Vec<String>,
}

fn packages_report(packages: &[Package]) -> Value {
    json!({ "packages": package_values(packages) })
}

fn package_values(packages: &[Package]) -> Vec<Value> {
    packages
        .iter()
        .map(|p| {
            json!({
                "id": p.id,
                "api": p.api,
                "requires": p.requires,
                "entry": p.entry,
                "path": p.path,
                "sha256": p.sha256,
            })
        })
        .collect()
}

fn lock_view(lock: Option<&Value>) -> Value {
    match lock {
        None => Value::Null,
        Some(doc) => json!({
            "path": LOCK_REL,
            "version": doc["version"],
            "enabled": doc["enabled"],
            "packages": doc["packages"],
        }),
    }
}

fn validate_id(id: &str, label: &str) -> Result<()> {
    let ok = {
        let mut chars = id.chars();
        match chars.next() {
            Some(c) if c.is_ascii_lowercase() => {
                chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
            }
            _ => false,
        }
    };
    if !ok {
        bail!("{label}: expected id matching /^[a-z][a-z0-9_-]*$/");
    }
    Ok(())
}

fn validate_rel_entry(entry: &str, label: &str) -> Result<()> {
    if entry.is_empty() || !entry.ends_with(".mjs") {
        bail!("{label}: entry must be a relative .mjs path");
    }
    if entry.contains(['\\', '\0', ':']) {
        bail!("{label}: entry must be a safe relative path");
    }
    if entry.starts_with('/') || entry == "." || entry == ".." {
        bail!("{label}: entry must be a safe relative path");
    }
    for part in entry.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            bail!("{label}: entry must not contain ..");
        }
    }
    Ok(())
}

fn parse_requires(raw: Option<&Value>, label: &str) -> Result<Vec<String>> {
    let Some(value) = raw else {
        return Ok(Vec::new());
    };
    let arr = value
        .as_array()
        .ok_or_else(|| anyhow!("{label}: requires must be an array"))?;
    let mut out = Vec::new();
    for d in arr {
        let id = d
            .as_str()
            .ok_or_else(|| anyhow!("{label}: requires must be an array"))?;
        validate_id(id, &format!("{label} requires"))?;
        if !out.iter().any(|x| x == id) {
            out.push(id.to_string());
        }
    }
    Ok(out)
}

fn assert_regular_file(p: &Project, rel: &str) -> Result<()> {
    source_path(rel)?;
    let path = match p.resolve(rel) {
        Ok(path) => path,
        Err(err) => {
            let msg = err.to_string();
            if msg.contains("symlink") {
                bail!("Symlinks are unsupported: {rel}");
            }
            return Err(err);
        }
    };
    match fs::symlink_metadata(&path) {
        Err(err) if err.kind() == ErrorKind::NotFound => bail!("Missing file: {rel}"),
        Err(err) => Err(err).with_context(|| format!("stat {rel}")),
        Ok(meta) if meta.file_type().is_symlink() => bail!("Symlinks are unsupported: {rel}"),
        Ok(meta) if !meta.is_file() => bail!("Expected a regular file: {rel}"),
        Ok(_) => Ok(()),
    }
}

fn discover(p: &Project) -> Result<Vec<Package>> {
    let mut packages = Vec::new();
    let ext_path = p.resolve("extensions").context("extensions path")?;
    let names = match fs::symlink_metadata(&ext_path) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(packages),
        Err(err) => return Err(err).context("stat extensions"),
        Ok(meta) if meta.file_type().is_symlink() => {
            bail!("Symlinks are unsupported: extensions");
        }
        Ok(meta) if !meta.is_dir() => bail!("Expected extensions directory"),
        Ok(_) => {
            let mut names = Vec::new();
            for entry in fs::read_dir(&ext_path).context("read extensions")? {
                let entry = entry.context("read extensions entry")?;
                let name = entry
                    .file_name()
                    .into_string()
                    .map_err(|_| anyhow!("invalid UTF-8 extension name"))?;
                names.push(name);
            }
            names.sort();
            names
        }
    };

    for name in names {
        let dir_rel = format!("extensions/{name}");
        let dir_abs = match p.resolve(&dir_rel) {
            Ok(path) => path,
            Err(err) => {
                let msg = err.to_string();
                if msg.contains("symlink") {
                    bail!("Symlinks are unsupported: {dir_rel}");
                }
                return Err(err);
            }
        };
        let st = match fs::symlink_metadata(&dir_abs) {
            Err(err) if err.kind() == ErrorKind::NotFound => continue,
            Err(err) => return Err(err).with_context(|| format!("stat {dir_rel}")),
            Ok(meta) => meta,
        };
        if st.file_type().is_symlink() {
            bail!("Symlinks are unsupported: {dir_rel}");
        }
        if !st.is_dir() {
            continue;
        }
        validate_id(&name, &format!("extensions/{name}"))?;

        let plugin_rel = format!("{dir_rel}/plugin.json");
        assert_regular_file(p, &plugin_rel)?;
        let bytes = p.read(&plugin_rel)?;
        let doc: Value = serde_json::from_slice(&bytes).map_err(|e| {
            if e.is_syntax() {
                anyhow!("{plugin_rel} is not valid JSON")
            } else {
                anyhow!(e)
            }
        })?;
        let obj = doc
            .as_object()
            .ok_or_else(|| anyhow!("{plugin_rel} must be an object"))?;
        let id = obj.get("id").and_then(Value::as_str).unwrap_or("");
        if id != name {
            bail!("Conflict: plugin id \"{id}\" does not match folder {name}");
        }
        validate_id(id, &format!("{plugin_rel} id"))?;
        let api = obj.get("api").and_then(Value::as_u64).unwrap_or(0);
        if api != 1 {
            bail!("Incompatible plugin api: {id}");
        }
        let requires = parse_requires(obj.get("requires"), &plugin_rel)?;
        let entry = obj
            .get("entry")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("{plugin_rel}: entry must be a relative .mjs path"))?;
        validate_rel_entry(entry, &plugin_rel)?;
        let entry_rel = format!("{dir_rel}/{entry}");
        assert_regular_file(p, &entry_rel)?;
        let entry_bytes = p.read(&entry_rel)?;
        packages.push(Package {
            id: id.to_string(),
            api: 1,
            requires,
            entry: entry.to_string(),
            path: plugin_rel,
            sha256: sha(&entry_bytes),
        });
    }
    Ok(packages)
}

fn by_id(packages: &[Package]) -> Result<HashMap<String, Package>> {
    let mut map = HashMap::new();
    for pkg in packages {
        if map.contains_key(&pkg.id) {
            bail!("Duplicate plugin id: {}", pkg.id);
        }
        map.insert(pkg.id.clone(), pkg.clone());
    }
    Ok(map)
}

fn enable_closure(ids: &[String], map: &HashMap<String, Package>) -> Result<Vec<String>> {
    let mut out = BTreeSet::new();
    let mut visiting = HashSet::new();

    fn visit(
        id: &str,
        map: &HashMap<String, Package>,
        out: &mut BTreeSet<String>,
        visiting: &mut HashSet<String>,
    ) -> Result<()> {
        if out.contains(id) {
            return Ok(());
        }
        if visiting.contains(id) {
            bail!("Cycle in plugin dependencies");
        }
        let pkg = map.get(id).ok_or_else(|| anyhow!("Missing plugin: {id}"))?;
        visiting.insert(id.to_string());
        for dep in &pkg.requires {
            visit(dep, map, out, visiting)?;
        }
        visiting.remove(id);
        out.insert(id.to_string());
        Ok(())
    }

    for id in ids {
        visit(id, map, &mut out, &mut visiting)?;
    }
    Ok(out.into_iter().collect())
}

fn disable_closure(
    ids: &[String],
    enabled: &[String],
    map: &HashMap<String, Package>,
) -> Result<Vec<String>> {
    let mut dropping: HashSet<String> = ids.iter().cloned().collect();
    for id in ids {
        if !enabled.iter().any(|e| e == id) {
            bail!("Missing plugin: {id}");
        }
    }
    let mut grew = true;
    while grew {
        grew = false;
        for id in enabled {
            if dropping.contains(id) {
                continue;
            }
            let pkg = map.get(id).ok_or_else(|| anyhow!("Missing plugin: {id}"))?;
            if pkg.requires.iter().any(|d| dropping.contains(d)) {
                dropping.insert(id.clone());
                grew = true;
            }
        }
    }
    let mut kept: Vec<String> = enabled
        .iter()
        .filter(|id| !dropping.contains(*id))
        .cloned()
        .collect();
    kept.sort();
    Ok(kept)
}

fn read_lock(p: &Project) -> Result<Option<Value>> {
    let path = p.resolve(LOCK_REL)?;
    match fs::symlink_metadata(&path) {
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err).context(LOCK_REL),
        Ok(meta) if meta.file_type().is_symlink() => {
            bail!("Symlinks are unsupported: {LOCK_REL}");
        }
        Ok(_) => {}
    }
    let bytes = p.read(LOCK_REL)?;
    let doc: Value = serde_json::from_slice(&bytes).map_err(|e| {
        if e.is_syntax() {
            anyhow!("{LOCK_REL} is not valid JSON")
        } else {
            anyhow!(e)
        }
    })?;
    let obj = doc
        .as_object()
        .ok_or_else(|| anyhow!("{LOCK_REL} is invalid"))?;
    if obj.get("version").and_then(Value::as_u64) != Some(1) {
        bail!("{LOCK_REL} is invalid");
    }
    if !obj.get("enabled").map(Value::is_array).unwrap_or(false) {
        bail!("{LOCK_REL} enabled must be an array");
    }
    match obj.get("packages") {
        Some(Value::Object(_)) => {}
        _ => bail!("{LOCK_REL} packages must be an object"),
    }
    Ok(Some(doc))
}

fn verify_lock(lock: Option<&Value>, map: &HashMap<String, Package>) -> Result<Vec<String>> {
    let Some(lock) = lock else {
        return Ok(Vec::new());
    };
    let enabled_arr = lock["enabled"]
        .as_array()
        .ok_or_else(|| anyhow!("{LOCK_REL} enabled must be an array"))?;
    let packages = lock["packages"]
        .as_object()
        .ok_or_else(|| anyhow!("{LOCK_REL} packages must be an object"))?;
    let mut enabled = Vec::new();
    for id_val in enabled_arr {
        let id = id_val
            .as_str()
            .ok_or_else(|| anyhow!("lock enabled: expected id matching /^[a-z][a-z0-9_-]*$/"))?;
        validate_id(id, "lock enabled")?;
        let pkg = map.get(id).ok_or_else(|| anyhow!("Missing plugin: {id}"))?;
        let locked = packages
            .get(id)
            .and_then(Value::as_object)
            .ok_or_else(|| anyhow!("Conflict: lock missing package {id}"))?;
        let locked_api = locked.get("api").and_then(Value::as_u64);
        let locked_entry = locked.get("entry").and_then(Value::as_str);
        if locked_api != Some(pkg.api) || locked_entry != Some(pkg.entry.as_str()) {
            bail!("Conflict: lock metadata mismatch for {id}");
        }
        let req = locked
            .get("requires")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("Conflict: lock metadata mismatch for {id}"))?;
        if req.len() != pkg.requires.len()
            || req
                .iter()
                .zip(pkg.requires.iter())
                .any(|(a, b)| a.as_str() != Some(b.as_str()))
        {
            bail!("Conflict: lock metadata mismatch for {id}");
        }
        let locked_sha = locked.get("sha256").and_then(Value::as_str);
        if locked_sha != Some(pkg.sha256.as_str()) {
            bail!("Tampered: {id} entry hash mismatch");
        }
        enabled.push(id.to_string());
    }
    enabled.sort();
    Ok(enabled)
}

fn build_lock(enabled: &[String], map: &HashMap<String, Package>) -> Value {
    let mut packages = Map::new();
    for id in enabled {
        let p = map.get(id).expect("enabled id present");
        packages.insert(
            id.clone(),
            json!({
                "api": p.api,
                "requires": p.requires,
                "entry": p.entry,
                "sha256": p.sha256,
            }),
        );
    }
    let mut sorted = enabled.to_vec();
    sorted.sort();
    json!({
        "version": 1,
        "enabled": sorted,
        "packages": packages,
    })
}

fn render_module(enabled: &[String], map: &HashMap<String, Package>) -> String {
    let mut ids = enabled.to_vec();
    ids.sort();
    let mut imports = Vec::new();
    let mut entries = Vec::new();
    for (i, id) in ids.iter().enumerate() {
        let p = map.get(id).expect("enabled id present");
        let alias = format!("s{i}");
        let rel = format!("../extensions/{}/{}", p.id, p.entry);
        let rel_lit = serde_json::to_string(&rel).expect("string");
        let id_lit = serde_json::to_string(&p.id).expect("string");
        let req_lit = serde_json::to_string(&p.requires).expect("array");
        imports.push(format!("import {{setup as {alias}}} from {rel_lit};"));
        entries.push(format!(
            "  {{id:{id_lit},api:1,requires:{req_lit},setup:{alias}}}"
        ));
    }
    let mut out = String::new();
    if !imports.is_empty() {
        out.push_str(&imports.join("\n"));
        out.push('\n');
    }
    out.push_str("export const plugins = [\n");
    if !entries.is_empty() {
        out.push_str(&entries.join(",\n"));
        out.push_str(",\n");
    }
    out.push_str("];\n");
    out
}

fn write_state(p: &Project, enabled: &[String], map: &HashMap<String, Package>) -> Result<Written> {
    let lock = build_lock(enabled, map);
    let mod_src = render_module(enabled, map);
    let lock_bytes = pretty(&lock)?;
    let mut plan = Vec::new();
    for (path, after) in [(LOCK_REL, lock_bytes), (MODULE_REL, mod_src.into_bytes())] {
        let before = if p.resolve(path)?.try_exists()? {
            Some(p.read(path)?)
        } else {
            None
        };
        plan.push(crate::transaction::Change {
            path: path.into(),
            before,
            after: Some(after),
        });
    }
    crate::transaction::commit(p, &plan)?;
    let enabled = lock["enabled"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    Ok(Written {
        lock,
        module: MODULE_REL,
        enabled,
    })
}

fn require_packages(packages: Option<&Value>) -> Result<Vec<String>> {
    let arr = packages
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .ok_or_else(|| anyhow!("Expected nonempty packages array"))?;
    let mut ids = Vec::new();
    for id_val in arr {
        let id = id_val
            .as_str()
            .ok_or_else(|| anyhow!("packages: expected id matching /^[a-z][a-z0-9_-]*$/"))?;
        validate_id(id, "packages")?;
        if !ids.iter().any(|x| x == id) {
            ids.push(id.to_string());
        }
    }
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::Path;

    const SETUP: &str = r#"export function setup(host) {
  host?.log?.push(import.meta.url);
  return () => {};
}
"#;

    fn open_empty() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    fn write_plugin(root: &Path, id: &str, requires: &[&str], entry: &str, body: &str) {
        let dir = root.join("extensions").join(id);
        fs::create_dir_all(&dir).unwrap();
        let doc = json!({
            "id": id,
            "api": 1,
            "requires": requires,
            "entry": entry,
        });
        let mut plugin = serde_json::to_vec_pretty(&doc).unwrap();
        plugin.push(b'\n');
        fs::write(dir.join("plugin.json"), plugin).unwrap();
        fs::write(dir.join(entry), body).unwrap();
    }

    /// Profile A: enable closes requires, writes lock+module, inspect agrees.
    #[test]
    fn enable_profile_closes_requires_and_writes_lock() {
        let (dir, p) = open_empty();
        write_plugin(dir.path(), "base", &[], "setup.mjs", SETUP);
        write_plugin(dir.path(), "extra", &["base"], "setup.mjs", SETUP);
        write_plugin(dir.path(), "unused", &[], "setup.mjs", SETUP);

        let discovered = run(&p, &json!({"op": "discover"})).unwrap();
        let ids: Vec<&str> = discovered["packages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| x["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, ["base", "extra", "unused"]);

        let enabled = run(&p, &json!({"op": "enable", "packages": ["extra"]})).unwrap();
        assert_eq!(enabled["enabled"], json!(["base", "extra"]));

        let lock: Value =
            serde_json::from_slice(&p.read(".mauri2d/registry.lock.json").unwrap()).unwrap();
        assert_eq!(lock["version"], 1);
        assert_eq!(lock["enabled"], json!(["base", "extra"]));
        assert_eq!(
            lock["packages"]["base"]["sha256"].as_str().unwrap(),
            sha(SETUP.as_bytes())
        );
        assert_eq!(lock["packages"]["extra"]["requires"], json!(["base"]));

        let mod_src = String::from_utf8(p.read(".mauri2d/registry.mjs").unwrap()).unwrap();
        assert!(mod_src.contains("../extensions/base/setup.mjs"));
        assert!(mod_src.contains("export const plugins"));

        let inspected = run(&p, &json!({"op": "inspect"})).unwrap();
        assert_eq!(inspected["enabled"], json!(["base", "extra"]));
        assert_eq!(inspected["module"], MODULE_REL);
    }

    /// Profile B: disable removes dependents; cycle and tamper rejected.
    #[test]
    fn disable_profile_removes_dependents_and_guards() {
        let (dir, p) = open_empty();
        write_plugin(dir.path(), "a", &[], "setup.mjs", SETUP);
        write_plugin(dir.path(), "b", &["a"], "setup.mjs", SETUP);
        write_plugin(dir.path(), "c", &["b"], "setup.mjs", SETUP);

        run(&p, &json!({"op": "enable", "packages": ["c"]})).unwrap();
        assert_eq!(
            run(&p, &json!({"op": "inspect"})).unwrap()["enabled"],
            json!(["a", "b", "c"])
        );

        let after = run(&p, &json!({"op": "disable", "packages": ["a"]})).unwrap();
        assert_eq!(after["enabled"], json!([]));

        write_plugin(dir.path(), "p", &["q"], "setup.mjs", SETUP);
        write_plugin(dir.path(), "q", &["p"], "setup.mjs", SETUP);
        let cycle = run(&p, &json!({"op": "enable", "packages": ["p"]}))
            .unwrap_err()
            .to_string();
        assert!(cycle.contains("Cycle in plugin dependencies"), "{cycle}");

        // Fresh project for tamper: enable then mutate entry bytes.
        let (dir2, p2) = open_empty();
        write_plugin(dir2.path(), "core", &[], "setup.mjs", SETUP);
        run(&p2, &json!({"op": "enable", "packages": ["core"]})).unwrap();
        fs::write(
            dir2.path().join("extensions/core/setup.mjs"),
            format!("{SETUP}// mutated\n"),
        )
        .unwrap();
        let tamper = run(&p2, &json!({"op": "inspect"})).unwrap_err().to_string();
        assert!(tamper.contains("Tampered: core"), "{tamper}");

        let trav = dir2.path().join("extensions/trav");
        fs::create_dir_all(&trav).unwrap();
        fs::write(
            trav.join("plugin.json"),
            serde_json::to_vec(&json!({
                "id": "trav",
                "api": 1,
                "requires": [],
                "entry": "../core/setup.mjs",
            }))
            .unwrap(),
        )
        .unwrap();
        let bad_entry = run(&p2, &json!({"op": "discover"}))
            .unwrap_err()
            .to_string();
        assert!(
            bad_entry.contains("must not contain ..") || bad_entry.contains("reserved"),
            "{bad_entry}"
        );
    }
}
