//! Reachable 2D content index and revisioned cache (port of `tools/content2d.mjs`).
//!
//! Scenes are expanded with [`crate::scene::expand`]; asset ids are collected from
//! the expanded graph only (no project-root scan). Cache lives under
//! `.engine-cache/content/`. The index file is written last so a failed import
//! cannot leave a stale revision map.

use crate::common::{pretty, sha, source_path};
use crate::manifest::Manifest;
use crate::project::Project;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io::Cursor;
use std::path::Path;

const INDEX_REL: &str = ".engine-cache/content/index.json";
const CACHE_DIR: &str = ".engine-cache/content/cache";
const COOKED_DIR: &str = ".engine-cache/content/cooked";

/// `project_2d` import handler. Caller holds the project lock and clears any journal.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let obj = args
        .as_object()
        .ok_or_else(|| anyhow!("expected object arguments"))?;
    let op = obj
        .get("op")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("missing op"))?;
    if op != "import" {
        bail!("unsupported content operation {op}");
    }
    for key in obj.keys() {
        if key != "op" && key != "textureFormat" {
            bail!("unsupported argument {key} for import");
        }
    }
    let format = parse_texture_format(obj.get("textureFormat"))?;
    let report = index_inner(p, true, format)?;
    let manifest = Manifest::load(p)?;
    Ok(json!({ "project": manifest, "index": report }))
}

/// Index manifest scenes and assets. `write` persists the revisioned blob cache
/// and index; `write = false` is side-effect free. Used by import and by build.
pub fn index(p: &Project, write: bool) -> Result<Value> {
    index_inner(p, write, None)
}

#[derive(Clone, Copy)]
enum TextureFormat {
    Png,
    Webp,
}

fn parse_texture_format(value: Option<&Value>) -> Result<Option<TextureFormat>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if s == "png" => Ok(Some(TextureFormat::Png)),
        Some(Value::String(s)) if s == "webp" => Ok(Some(TextureFormat::Webp)),
        Some(Value::String(_)) => bail!("Unsupported textureFormat"),
        Some(_) => bail!("Unsupported textureFormat"),
    }
}

fn index_inner(p: &Project, write: bool, texture_format: Option<TextureFormat>) -> Result<Value> {
    let manifest = Manifest::load(p)?;
    let previous = load_previous(p)?;

    let mut used_by: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for id in manifest.assets.keys() {
        used_by.insert(id.clone(), BTreeSet::new());
    }

    let mut scene_meta = BTreeMap::new();
    let mut scene_bytes: HashMap<String, Vec<u8>> = HashMap::new();
    let mut changed = BTreeSet::new();
    let mut affected = BTreeSet::new();

    for (scene_id, rel) in &manifest.scenes {
        source_path(rel).with_context(|| format!("scene \"{scene_id}\""))?;
        let bytes = read_labeled(p, rel, &format!("scene \"{scene_id}\""))?;
        let digest = sha(&bytes);
        scene_meta.insert(
            scene_id.clone(),
            Meta {
                path: rel.clone(),
                sha256: digest.clone(),
                bytes: bytes.len(),
                used_by: Vec::new(),
            },
        );
        if entry_changed(previous.scenes.get(scene_id), &digest) {
            changed.insert(scene_id.clone());
            affected.insert(scene_id.clone());
        }

        let doc: Value = serde_json::from_slice(&bytes).map_err(|e| {
            if e.is_syntax() {
                anyhow!("Scene \"{scene_id}\" ({rel}) is not valid JSON")
            } else {
                anyhow!(e)
            }
        })?;
        let expanded =
            crate::scene::expand(&doc).with_context(|| format!("Scene \"{scene_id}\" ({rel})"))?;
        let mut refs = BTreeSet::new();
        for node in &expanded {
            collect_asset_ids(node, &mut refs);
        }
        for asset_id in refs {
            if !manifest.assets.contains_key(&asset_id) {
                bail!("Missing asset \"{asset_id}\" referenced from scene \"{scene_id}\" ({rel})");
            }
            used_by
                .get_mut(&asset_id)
                .ok_or_else(|| anyhow!("internal: asset \"{asset_id}\" missing from usedBy map"))?
                .insert(scene_id.clone());
        }
        scene_bytes.insert(digest, bytes);
    }

    let mut asset_meta = BTreeMap::new();
    let mut asset_bytes: HashMap<String, Vec<u8>> = HashMap::new();
    for (id, rel) in &manifest.assets {
        source_path(rel).with_context(|| format!("asset \"{id}\""))?;
        let bytes = read_labeled(p, rel, &format!("asset \"{id}\""))?;
        let digest = sha(&bytes);
        let users: Vec<String> = used_by
            .get(id)
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default();
        if !users.is_empty() {
            validate_used_asset(rel, &bytes)?;
        }
        asset_meta.insert(
            id.clone(),
            Meta {
                path: rel.clone(),
                sha256: digest.clone(),
                bytes: bytes.len(),
                used_by: users.clone(),
            },
        );
        if entry_changed(previous.assets.get(id), &digest) {
            changed.insert(id.clone());
            for scene_id in &users {
                affected.insert(scene_id.clone());
            }
        }
        asset_bytes.insert(digest, bytes);
    }

    let unused: Vec<String> = asset_meta
        .iter()
        .filter(|(_, meta)| meta.used_by.is_empty())
        .map(|(id, _)| id.clone())
        .collect();

    let mut removed: Vec<String> = previous
        .assets
        .keys()
        .filter(|id| !manifest.assets.contains_key(*id))
        .cloned()
        .chain(
            previous
                .scenes
                .keys()
                .filter(|id| !manifest.scenes.contains_key(*id))
                .cloned(),
        )
        .collect();
    removed.sort();

    if write {
        persist_cache(p, &asset_bytes, &scene_bytes, &asset_meta, texture_format)?;
        write_index(p, &asset_meta, &scene_meta)?;
    }

    let assets_json = asset_meta
        .iter()
        .map(|(id, meta)| {
            (
                id.clone(),
                json!({
                    "path": meta.path,
                    "sha256": meta.sha256,
                    "bytes": meta.bytes,
                    "usedBy": meta.used_by,
                }),
            )
        })
        .collect::<Map<String, Value>>();

    Ok(json!({
        "assets": assets_json,
        "unused": unused,
        "changed": changed.into_iter().collect::<Vec<_>>(),
        "removed": removed,
        "affected": affected.into_iter().collect::<Vec<_>>(),
    }))
}

struct Meta {
    path: String,
    sha256: String,
    bytes: usize,
    used_by: Vec<String>,
}

struct Previous {
    assets: BTreeMap<String, PrevEntry>,
    scenes: BTreeMap<String, PrevEntry>,
}

struct PrevEntry {
    sha256: String,
}

fn load_previous(p: &Project) -> Result<Previous> {
    let path = p.resolve(INDEX_REL)?;
    if !path.is_file() {
        return Ok(Previous {
            assets: BTreeMap::new(),
            scenes: BTreeMap::new(),
        });
    }
    let bytes = p.read(INDEX_REL)?;
    let doc: Value = serde_json::from_slice(&bytes).map_err(|e| {
        if e.is_syntax() {
            anyhow!("{INDEX_REL} is not valid JSON")
        } else {
            anyhow!(e)
        }
    })?;
    let Some(obj) = doc.as_object() else {
        return Ok(Previous {
            assets: BTreeMap::new(),
            scenes: BTreeMap::new(),
        });
    };
    Ok(Previous {
        assets: parse_prev_map(obj.get("assets")),
        scenes: parse_prev_map(obj.get("scenes")),
    })
}

fn parse_prev_map(value: Option<&Value>) -> BTreeMap<String, PrevEntry> {
    let Some(Value::Object(map)) = value else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for (id, entry) in map {
        if let Some(sha256) = entry.get("sha256").and_then(Value::as_str) {
            out.insert(
                id.clone(),
                PrevEntry {
                    sha256: sha256.to_string(),
                },
            );
        }
    }
    out
}

fn entry_changed(prev: Option<&PrevEntry>, sha256: &str) -> bool {
    !matches!(prev,Some(entry) if entry.sha256==sha256)
}

fn read_labeled(p: &Project, rel: &str, label: &str) -> Result<Vec<u8>> {
    match p.read(rel) {
        Ok(bytes) => Ok(bytes),
        Err(err) => {
            let missing = p.resolve(rel).map(|path| !path.exists()).unwrap_or(false);
            if missing {
                bail!("Missing file: {rel} ({label})");
            }
            Err(err)
        }
    }
}

fn collect_asset_ids(value: &Value, found: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            if let Some(Value::String(id)) = map.get("asset") {
                found.insert(id.clone());
            }
            for child in map.values() {
                collect_asset_ids(child, found);
            }
        }
        Value::Array(items) => {
            for child in items {
                collect_asset_ids(child, found);
            }
        }
        _ => {}
    }
}

fn validate_used_asset(rel: &str, bytes: &[u8]) -> Result<()> {
    let ext = Path::new(rel)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp") {
        return Ok(());
    }
    image::load_from_memory(bytes).with_context(|| format!("invalid image asset: {rel}"))?;
    Ok(())
}

fn persist_cache(
    p: &Project,
    asset_bytes: &HashMap<String, Vec<u8>>,
    scene_bytes: &HashMap<String, Vec<u8>>,
    asset_meta: &BTreeMap<String, Meta>,
    texture_format: Option<TextureFormat>,
) -> Result<()> {
    let mut written = BTreeSet::new();
    for (digest, bytes) in asset_bytes {
        cache_blob(p, digest, bytes, &mut written)?;
    }
    for (digest, bytes) in scene_bytes {
        cache_blob(p, digest, bytes, &mut written)?;
    }
    if let Some(format) = texture_format {
        cook_used_textures(p, asset_meta, asset_bytes, format)?;
    }
    Ok(())
}

fn cache_blob(
    p: &Project,
    digest: &str,
    bytes: &[u8],
    written: &mut BTreeSet<String>,
) -> Result<()> {
    if !written.insert(digest.to_string()) {
        return Ok(());
    }
    let rel = format!("{CACHE_DIR}/{digest}");
    let path = p.resolve(&rel)?;
    if path.is_file() {
        return Ok(());
    }
    p.write(&rel, bytes)
}

fn cook_used_textures(
    p: &Project,
    asset_meta: &BTreeMap<String, Meta>,
    asset_bytes: &HashMap<String, Vec<u8>>,
    format: TextureFormat,
) -> Result<()> {
    let ext = match format {
        TextureFormat::Png => "png",
        TextureFormat::Webp => "webp",
    };
    for meta in asset_meta.values() {
        if meta.used_by.is_empty() {
            continue;
        }
        if !is_image_path(&meta.path) {
            continue;
        }
        let cooked_rel = format!("{COOKED_DIR}/{}.{ext}", meta.sha256);
        let cooked_path = p.resolve(&cooked_rel)?;
        if cooked_path.is_file() {
            continue;
        }
        let source = asset_bytes
            .get(&meta.sha256)
            .ok_or_else(|| anyhow!("missing cached bytes for {}", meta.path))?;
        let cooked = encode_texture(source, format)
            .with_context(|| format!("encode texture {}", meta.path))?;
        p.write(&cooked_rel, &cooked)?;
    }
    Ok(())
}

fn is_image_path(rel: &str) -> bool {
    matches!(
        Path::new(rel)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "png" | "jpg" | "jpeg" | "webp"
    )
}

fn encode_texture(bytes: &[u8], format: TextureFormat) -> Result<Vec<u8>> {
    let img = image::load_from_memory(bytes)?.to_rgba8();
    let mut out = Vec::new();
    let mut cursor = Cursor::new(&mut out);
    match format {
        TextureFormat::Png => {
            img.write_to(&mut cursor, image::ImageFormat::Png)?;
        }
        TextureFormat::Webp => {
            img.write_to(&mut cursor, image::ImageFormat::WebP)?;
        }
    }
    Ok(out)
}

fn write_index(
    p: &Project,
    asset_meta: &BTreeMap<String, Meta>,
    scene_meta: &BTreeMap<String, Meta>,
) -> Result<()> {
    let mut assets = Map::new();
    for (id, meta) in asset_meta {
        assets.insert(
            id.clone(),
            json!({
                "path": meta.path,
                "sha256": meta.sha256,
                "bytes": meta.bytes,
            }),
        );
    }
    let mut scenes = Map::new();
    for (id, meta) in scene_meta {
        scenes.insert(
            id.clone(),
            json!({
                "path": meta.path,
                "sha256": meta.sha256,
                "bytes": meta.bytes,
            }),
        );
    }
    let doc = Value::Object({
        let mut root = Map::new();
        root.insert("assets".into(), Value::Object(assets));
        root.insert("scenes".into(), Value::Object(scenes));
        root
    });
    p.write(INDEX_REL, &pretty(&doc)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};
    use serde_json::json;
    use std::fs;
    use std::io::Cursor;

    fn png_bytes(color: [u8; 4]) -> Vec<u8> {
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_pixel(2, 2, Rgba(color));
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
            .unwrap();
        out
    }

    fn write_project(
        p: &Project,
        scenes: &BTreeMap<&str, Value>,
        assets: &BTreeMap<&str, Vec<u8>>,
    ) {
        p.write("main.mjs", b"export {};\n").unwrap();
        let mut scene_map = Map::new();
        for id in scenes.keys() {
            scene_map.insert(
                (*id).into(),
                Value::String(format!("scenes/{id}.scene.json")),
            );
        }
        let mut asset_map = Map::new();
        for id in assets.keys() {
            asset_map.insert((*id).into(), Value::String(format!("assets/{id}.png")));
        }
        let start = scenes.keys().next().copied().unwrap_or("port");
        let manifest = json!({
            "version": 1,
            "id": "harbor",
            "title": "Harbor",
            "width": 640,
            "height": 360,
            "entry": "main.mjs",
            "renderer": "canvas",
            "scenes": scene_map,
            "start": start,
            "assets": asset_map,
        });
        p.write("project.2d.json", &pretty(&manifest).unwrap())
            .unwrap();
        for (id, doc) in scenes {
            p.write(&format!("scenes/{id}.scene.json"), &pretty(doc).unwrap())
                .unwrap();
        }
        for (id, bytes) in assets {
            p.write(&format!("assets/{id}.png"), bytes).unwrap();
        }
    }

    fn default_scenes() -> BTreeMap<&'static str, Value> {
        BTreeMap::from([
            (
                "port",
                json!({
                    "version": 1,
                    "prefabs": {
                        "box": {
                            "components": { "sprite": { "asset": "crate" } }
                        }
                    },
                    "nodes": [
                        {
                            "id": "p1",
                            "components": { "sprite": { "asset": "hero" } }
                        },
                        { "id": "b1", "prefab": "box" }
                    ]
                }),
            ),
            (
                "quay",
                json!({
                    "version": 1,
                    "prefabs": {},
                    "nodes": [{
                        "id": "q1",
                        "components": {
                            "sprite": { "nested": { "asset": "hero" } }
                        }
                    }]
                }),
            ),
        ])
    }

    fn default_assets() -> BTreeMap<&'static str, Vec<u8>> {
        BTreeMap::from([
            ("hero", png_bytes([17, 68, 221, 255])),
            ("crate", png_bytes([200, 120, 40, 255])),
            ("spare", png_bytes([10, 10, 10, 255])),
        ])
    }

    fn open_fixture() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let p = Project::open(dir.path()).unwrap();
        write_project(&p, &default_scenes(), &default_assets());
        (dir, p)
    }

    #[test]
    fn indexes_assets_unused_and_prefab_refs_without_writing() {
        let (_dir, p) = open_fixture();
        let report = index(&p, false).unwrap();
        assert_eq!(report["unused"], json!(["spare"]));
        assert_eq!(report["assets"]["hero"]["usedBy"], json!(["port", "quay"]));
        assert_eq!(report["assets"]["crate"]["usedBy"], json!(["port"]));
        assert_eq!(report["assets"]["spare"]["usedBy"], json!([]));
        let hero = png_bytes([17, 68, 221, 255]);
        assert_eq!(report["assets"]["hero"]["sha256"], json!(sha(&hero)));
        assert_eq!(report["assets"]["hero"]["bytes"], json!(hero.len()));
        assert_eq!(report["assets"]["hero"]["path"], json!("assets/hero.png"));
        assert!(!p.resolve(".engine-cache/content").unwrap().exists());
    }

    #[test]
    fn missing_asset_includes_scene_context() {
        let (_dir, p) = open_fixture();
        write_project(
            &p,
            &BTreeMap::from([
                (
                    "port",
                    json!({
                        "version": 1,
                        "prefabs": {},
                        "nodes": [{
                            "id": "p1",
                            "components": { "sprite": { "asset": "ghost" } }
                        }]
                    }),
                ),
                (
                    "quay",
                    json!({
                        "version": 1,
                        "prefabs": {},
                        "nodes": []
                    }),
                ),
            ]),
            &default_assets(),
        );
        let err = index(&p, false).unwrap_err().to_string();
        assert!(
            err.contains("Missing asset \"ghost\" referenced from scene \"port\""),
            "{err}"
        );
    }

    #[test]
    fn write_caches_blobs_and_second_pass_skips_unchanged() {
        let (_dir, p) = open_fixture();
        let first = index(&p, true).unwrap();
        let index_doc: Value = serde_json::from_slice(&p.read(INDEX_REL).unwrap()).unwrap();
        assert_eq!(
            index_doc["assets"]["hero"]["sha256"],
            first["assets"]["hero"]["sha256"]
        );
        let hero_sha = first["assets"]["hero"]["sha256"].as_str().unwrap();
        let cached = p.read(&format!("{CACHE_DIR}/{hero_sha}")).unwrap();
        assert_eq!(cached, png_bytes([17, 68, 221, 255]));

        let before: BTreeSet<_> = fs::read_dir(p.resolve(CACHE_DIR).unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        let second = index(&p, true).unwrap();
        assert_eq!(second["changed"], json!([]));
        assert_eq!(second["removed"], json!([]));
        assert_eq!(second["affected"], json!([]));
        let after: BTreeSet<_> = fs::read_dir(p.resolve(CACHE_DIR).unwrap())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(before, after);
    }

    #[test]
    fn invalidation_tracks_rename_content_and_removals() {
        let (_dir, p) = open_fixture();
        index(&p, true).unwrap();

        let hero = png_bytes([17, 68, 221, 255]);
        p.write("assets/renamed/hero.png", &hero).unwrap();
        let manifest = json!({
            "version": 1,
            "id": "harbor",
            "title": "Harbor",
            "width": 640,
            "height": 360,
            "entry": "main.mjs",
            "renderer": "canvas",
            "scenes": {
                "port": "scenes/port.scene.json",
                "quay": "scenes/quay.scene.json"
            },
            "start": "port",
            "assets": {
                "hero": "assets/renamed/hero.png",
                "crate": "assets/crate.png",
                "spare": "assets/spare.png"
            }
        });
        p.write("project.2d.json", &pretty(&manifest).unwrap())
            .unwrap();
        let same = index(&p, true).unwrap();
        let changed = same["changed"].as_array().unwrap();
        assert!(!changed.iter().any(|v| v == "hero"));
        assert_eq!(
            same["assets"]["hero"]["path"],
            json!("assets/renamed/hero.png")
        );

        p.write("assets/renamed/hero.png", &png_bytes([1, 2, 3, 255]))
            .unwrap();
        p.write(
            "scenes/port.scene.json",
            &pretty(&json!({
                "version": 1,
                "prefabs": {},
                "nodes": [{
                    "id": "p1",
                    "components": { "sprite": { "asset": "crate" } }
                }]
            }))
            .unwrap(),
        )
        .unwrap();
        let edited = index(&p, true).unwrap();
        assert_eq!(edited["changed"], json!(["hero", "port"]));
        assert_eq!(edited["affected"], json!(["port", "quay"]));

        let before_index = p.read(INDEX_REL).unwrap();
        let trimmed = json!({
            "version": 1,
            "id": "harbor",
            "title": "Harbor",
            "width": 640,
            "height": 360,
            "entry": "main.mjs",
            "renderer": "canvas",
            "scenes": { "quay": "scenes/quay.scene.json" },
            "start": "quay",
            "assets": { "hero": "assets/renamed/hero.png" }
        });
        p.write("project.2d.json", &pretty(&trimmed).unwrap())
            .unwrap();
        let dropped = index(&p, false).unwrap();
        assert_eq!(dropped["removed"], json!(["crate", "port", "spare"]));
        assert_eq!(dropped["unused"], json!([]));
        assert_eq!(p.read(INDEX_REL).unwrap(), before_index);
    }

    #[test]
    fn failure_leaves_index_unchanged() {
        let (_dir, p) = open_fixture();
        index(&p, true).unwrap();
        let before = p.read(INDEX_REL).unwrap();
        p.write(
            "scenes/port.scene.json",
            &pretty(&json!({
                "version": 1,
                "prefabs": {},
                "nodes": [{
                    "id": "p1",
                    "components": { "sprite": { "asset": "ghost" } }
                }]
            }))
            .unwrap(),
        )
        .unwrap();
        assert!(index(&p, true).is_err());
        assert_eq!(p.read(INDEX_REL).unwrap(), before);
    }

    #[test]
    fn run_import_writes_and_cooks_changed_textures() {
        let (_dir, p) = open_fixture();
        let out = run(&p, &json!({ "op": "import", "textureFormat": "png" })).unwrap();
        assert!(out["index"]["assets"]["hero"]["usedBy"]
            .as_array()
            .unwrap()
            .contains(&json!("port")));
        let hero_sha = out["index"]["assets"]["hero"]["sha256"]
            .as_str()
            .unwrap()
            .to_string();
        assert!(p
            .resolve(&format!("{COOKED_DIR}/{hero_sha}.png"))
            .unwrap()
            .is_file());
        assert!(!p
            .resolve(&format!(
                "{COOKED_DIR}/{}.png",
                out["index"]["assets"]["spare"]["sha256"].as_str().unwrap()
            ))
            .unwrap()
            .exists());

        let cooked_before = fs::read_dir(p.resolve(COOKED_DIR).unwrap())
            .unwrap()
            .count();
        let again = run(&p, &json!({ "op": "import", "textureFormat": "png" })).unwrap();
        assert_eq!(again["index"]["changed"], json!([]));
        assert_eq!(
            fs::read_dir(p.resolve(COOKED_DIR).unwrap())
                .unwrap()
                .count(),
            cooked_before
        );
    }

    #[test]
    fn rejects_asset_symlink() {
        let (dir, p) = open_fixture();
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            fs::write(outside.path().join("secret.png"), png_bytes([9, 9, 9, 255])).unwrap();
            std::os::unix::fs::symlink(
                outside.path().join("secret.png"),
                dir.path().join("assets/leak.png"),
            )
            .unwrap();
            let manifest = json!({
                "version": 1,
                "id": "harbor",
                "title": "Harbor",
                "width": 640,
                "height": 360,
                "entry": "main.mjs",
                "renderer": "canvas",
                "scenes": {
                    "port": "scenes/port.scene.json",
                    "quay": "scenes/quay.scene.json"
                },
                "start": "port",
                "assets": {
                    "hero": "assets/leak.png",
                    "crate": "assets/crate.png",
                    "spare": "assets/spare.png"
                }
            });
            p.write("project.2d.json", &pretty(&manifest).unwrap())
                .unwrap();
            let err = index(&p, false).unwrap_err().to_string().to_lowercase();
            assert!(
                err.contains("symlink"),
                "expected symlink rejection, got {err}"
            );
        }
        #[cfg(not(unix))]
        {
            let _ = (dir, p);
        }
    }
}
