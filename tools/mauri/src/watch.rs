//! CLI `watch2d`: poll 2D project sources and emit JSON Lines (port of `tools/watch2d.mjs`).
//!
//! On each successful scan this module calls
//! `crate::operations::dispatch(p, "project_2d", {"op":"build"})`, which acquires its own
//! project lock, updates the content index, and publishes `dist/`. Stdout lines are
//! `{"change":…}` / stderr `{"error":…}`. A closed stdout pipe ends the loop cleanly.
//! Lead owns CLI/MCP registration; this module does not spawn processes or call itself.

use crate::common::source_path;
use crate::manifest::Manifest;
use crate::project::Project;
use anyhow::{ensure, Context, Result};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Write};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const PROJECT_REL: &str = "project.2d.json";
const INDEX_REL: &str = ".engine-cache/content/index.json";
const COALESCE_MS: u64 = 50;

/// Poll `interval_ms` and rebuild when watched sources change. Stops when stdout closes.
pub fn watch(p: &Project, interval_ms: u64) -> Result<()> {
    ensure!(interval_ms > 0, "Invalid interval");
    let mut state = State::new(p)?;
    if !state.scan(p, true)? {
        return Ok(());
    }
    let interval = Duration::from_millis(interval_ms);
    let coalesce = Duration::from_millis(COALESCE_MS);
    loop {
        std::thread::sleep(interval);
        let fp = match fingerprint(p, state.manifest.as_ref()) {
            Ok(fp) => fp,
            Err(err) => {
                if !emit_error(&err)? {
                    return Ok(());
                }
                continue;
            }
        };
        if fp == state.last_fp {
            continue;
        }
        std::thread::sleep(coalesce);
        if !state.scan(p, false)? {
            return Ok(());
        }
    }
}

struct State {
    last_fp: String,
    manifest: Option<Manifest>,
    snapshot: Option<Value>,
}

impl State {
    fn new(p: &Project) -> Result<Self> {
        Ok(Self {
            last_fp: fingerprint(p, None)?,
            manifest: None,
            snapshot: None,
        })
    }

    /// One scan step. Returns `false` when the stdout pipe is closed.
    fn scan(&mut self, p: &Project, force: bool) -> Result<bool> {
        let fp = fingerprint(p, self.manifest.as_ref())?;
        if !force && self.snapshot.is_some() && fp == self.last_fp {
            return Ok(true);
        }
        match rebuild(p) {
            Ok(snapshot) => {
                let manifest = Manifest::load(p)?;
                self.last_fp = fingerprint(p, Some(&manifest))?;
                self.manifest = Some(manifest);
                self.snapshot = Some(snapshot.clone());
                emit_change(&snapshot)
            }
            Err(err) => {
                let open = emit_error(&err)?;
                self.last_fp = fingerprint(p, self.manifest.as_ref())?;
                Ok(open)
            }
        }
    }
}

fn rebuild(p: &Project) -> Result<Value> {
    let built = crate::operations::dispatch(p, "project_2d", json!({"op": "build"}))?;
    let content = built
        .get("content")
        .ok_or_else(|| anyhow::anyhow!("project_2d build did not return content index"))?;
    let revisions = load_revisions(p)?;
    Ok(json!({
        "project": built.get("project").cloned().unwrap_or(Value::Null),
        "changed": content.get("changed").cloned().unwrap_or_else(|| json!([])),
        "affected": content.get("affected").cloned().unwrap_or_else(|| json!([])),
        "removed": content.get("removed").cloned().unwrap_or_else(|| json!([])),
        "unused": content.get("unused").cloned().unwrap_or_else(|| json!([])),
        "revisions": revisions,
    }))
}

fn load_revisions(p: &Project) -> Result<Value> {
    let path = p.resolve(INDEX_REL)?;
    if !path.is_file() {
        return Ok(json!({ "assets": {}, "scenes": {} }));
    }
    let doc: Value = serde_json::from_slice(&p.read(INDEX_REL)?).with_context(|| INDEX_REL)?;
    Ok(json!({
        "assets": revision_map(doc.get("assets")),
        "scenes": revision_map(doc.get("scenes")),
    }))
}

fn revision_map(value: Option<&Value>) -> Map<String, Value> {
    let Some(Value::Object(map)) = value else {
        return Map::new();
    };
    let mut out = Map::new();
    for (id, entry) in map {
        if let Some(sha256) = entry.get("sha256").and_then(Value::as_str) {
            out.insert(id.clone(), Value::String(sha256.to_string()));
        }
    }
    out
}

fn watch_rels(manifest: Option<&Manifest>) -> Result<Vec<String>> {
    let mut rels = BTreeSet::new();
    rels.insert(PROJECT_REL.to_string());
    if let Some(m) = manifest {
        source_path(&m.entry).with_context(|| format!("entry {}", m.entry))?;
        rels.insert(m.entry.clone());
        for (id, rel) in &m.scenes {
            source_path(rel).with_context(|| format!("scene \"{id}\": {rel}"))?;
            rels.insert(rel.clone());
        }
        for (id, rel) in &m.assets {
            source_path(rel).with_context(|| format!("asset \"{id}\": {rel}"))?;
            rels.insert(rel.clone());
        }
    }
    Ok(rels.into_iter().collect())
}

fn fingerprint(p: &Project, manifest: Option<&Manifest>) -> Result<String> {
    let mut parts = Vec::new();
    for rel in watch_rels(manifest)? {
        parts.push(format!("{rel}={}", file_sig(p, &rel)?));
    }
    Ok(parts.join("|"))
}

fn file_sig(p: &Project, rel: &str) -> Result<String> {
    let path = p.resolve(rel)?;
    match fs::symlink_metadata(&path) {
        Ok(meta) => {
            let ms = mtime_ms(&meta)?;
            let kind = if meta.is_file() { "file" } else { "other" };
            Ok(format!("{kind}:{ms}:{}", meta.len()))
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok("missing".to_string()),
        Err(err) => Err(err).with_context(|| format!("stat {rel}")),
    }
}

fn mtime_ms(meta: &fs::Metadata) -> Result<u128> {
    let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    Ok(modified
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis())
}

fn emit_change(snapshot: &Value) -> Result<bool> {
    write_line(&mut io::stdout(), &json!({ "change": snapshot }))
}

fn emit_error(err: &anyhow::Error) -> Result<bool> {
    let _ = write_line(&mut io::stderr(), &json!({ "error": err.to_string() }));
    Ok(true)
}

fn write_line(out: &mut impl Write, value: &Value) -> Result<bool> {
    match writeln!(out, "{value}") {
        Ok(()) => {
            out.flush()?;
            Ok(true)
        }
        Err(err) if err.kind() == io::ErrorKind::BrokenPipe => Ok(false),
        Err(err) => Err(err.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::sha;
    use image::{ImageBuffer, Rgba};
    use std::io::Cursor;

    fn png_bytes(color: [u8; 4]) -> Vec<u8> {
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_pixel(2, 2, Rgba(color));
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), image::ImageFormat::Png)
            .unwrap();
        out
    }

    fn write_fixture(p: &Project) {
        let hero = png_bytes([17, 68, 221, 255]);
        let scene = json!({
            "version": 1,
            "prefabs": {},
            "nodes": [{
                "id": "hero",
                "components": { "sprite": { "asset": "hero" } }
            }]
        });
        let manifest = json!({
            "version": 1,
            "id": "harbor",
            "title": "Harbor",
            "width": 640,
            "height": 360,
            "entry": "main.mjs",
            "renderer": "canvas",
            "scenes": { "port": "scenes/port.scene.json" },
            "start": "port",
            "assets": { "hero": "assets/hero.png" },
        });
        p.write("main.mjs", b"export {};\n").unwrap();
        p.write(
            "project.2d.json",
            &crate::common::pretty(&manifest).unwrap(),
        )
        .unwrap();
        p.write(
            "scenes/port.scene.json",
            &crate::common::pretty(&scene).unwrap(),
        )
        .unwrap();
        p.write("assets/hero.png", &hero).unwrap();
    }

    fn open_fixture() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().unwrap();
        let p = Project::open(dir.path()).unwrap();
        write_fixture(&p);
        (dir, p)
    }

    #[test]
    fn invalid_interval_is_rejected() {
        let (_dir, p) = open_fixture();
        let err = watch(&p, 0).unwrap_err();
        assert!(err.to_string().contains("Invalid interval"));
    }

    #[test]
    fn watch_paths_reject_dist_and_temporary() {
        assert!(source_path("dist/out.png").is_err());
        assert!(source_path(".engine-cache/tmp/x").is_err());
        assert!(source_path("target/out.bin").is_err());
        assert!(source_path("assets/hero.png").is_ok());

        let (_dir, p) = open_fixture();
        let mut manifest = Manifest::load(&p).unwrap();
        manifest
            .assets
            .insert("bad".into(), "dist/sprite.png".into());
        let err = watch_rels(Some(&manifest)).unwrap_err();
        assert!(
            err.to_string().contains("reserved") || err.to_string().contains("dist"),
            "{err}"
        );

        manifest.assets.remove("bad");
        manifest
            .assets
            .insert("tmp".into(), ".engine-cache/x.png".into());
        let err = watch_rels(Some(&manifest)).unwrap_err();
        assert!(
            err.to_string().contains("reserved") || err.to_string().contains('.'),
            "{err}"
        );
    }

    #[test]
    fn fingerprint_ignores_dist_and_cache_noise() {
        let (_dir, p) = open_fixture();
        let manifest = Manifest::load(&p).unwrap();
        let before = fingerprint(&p, Some(&manifest)).unwrap();
        fs::create_dir_all(p.root().join("dist")).unwrap();
        fs::write(p.root().join("dist/index.html"), b"noise").unwrap();
        fs::create_dir_all(p.root().join(".engine-cache/tmp")).unwrap();
        fs::write(p.root().join(".engine-cache/tmp/x"), b"noise").unwrap();
        let after = fingerprint(&p, Some(&manifest)).unwrap();
        assert_eq!(before, after);
    }

    #[test]
    fn single_step_builds_and_reports_revisions() {
        let (_dir, p) = open_fixture();
        let hero = png_bytes([17, 68, 221, 255]);
        let mut state = State::new(&p).unwrap();
        assert!(state.scan(&p, true).unwrap());
        let snap = state.snapshot.as_ref().expect("snapshot");
        assert_eq!(snap["project"]["id"], json!("harbor"));
        let changed = snap["changed"].as_array().unwrap();
        assert!(changed.iter().any(|v| v == "hero"));
        assert!(changed.iter().any(|v| v == "port"));
        assert_eq!(snap["affected"], json!(["port"]));
        assert_eq!(snap["revisions"]["assets"]["hero"], json!(sha(&hero)));
        let scene_bytes = p.read("scenes/port.scene.json").unwrap();
        assert_eq!(
            snap["revisions"]["scenes"]["port"],
            json!(sha(&scene_bytes))
        );
        assert!(p.resolve("dist/index.html").unwrap().is_file());

        p.write("assets/hero.png", &png_bytes([221, 68, 17, 255]))
            .unwrap();
        assert!(state.scan(&p, true).unwrap());
        let again = state.snapshot.as_ref().unwrap();
        assert_eq!(again["changed"], json!(["hero"]));
        assert_eq!(again["affected"], json!(["port"]));
        assert_eq!(
            again["revisions"]["assets"]["hero"],
            json!(sha(&png_bytes([221, 68, 17, 255])))
        );
    }

    #[test]
    fn broken_scene_keeps_last_good_snapshot() {
        let (_dir, p) = open_fixture();
        let mut state = State::new(&p).unwrap();
        assert!(state.scan(&p, true).unwrap());
        let good = state.snapshot.clone().unwrap();
        p.write("scenes/port.scene.json", b"{ not json\n").unwrap();
        assert!(state.scan(&p, true).unwrap());
        assert_eq!(
            state.snapshot.as_ref().unwrap()["revisions"],
            good["revisions"]
        );
    }
}
