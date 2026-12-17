//! Stage the actual Rust game, viewer and authored scenes. The browser runs the
//! same web player as the SDK, without consulting a package manager.
use crate::{common, export, native, project::Project, rust_wasm};
use anyhow::{ensure, Result};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};

fn paths(dir: &Path) -> Result<Vec<String>> {
    let mut files = Vec::new();
    native::walk_dir(dir, &mut files)?;
    let mut paths = Vec::new();
    for file in files {
        paths.push(
            file.strip_prefix(dir)?
                .to_str()
                .ok_or_else(|| anyhow::anyhow!("non-UTF-8 filename"))?
                .replace('\\', "/"),
        );
    }
    paths.sort();
    Ok(paths)
}

pub fn revision(p: &Project) -> Result<String> {
    let mut inputs = vec![
        "web-budget.json",
        "districts.json",
        "scene.json",
        "game.json",
        "ui.json",
        "components.schema.json",
        "resources.schema.json",
        "Cargo.toml",
    ]
    .into_iter()
    .map(String::from)
    .collect::<Vec<_>>();
    for dir in ["src", "sources", "assets", "scenes", "prefabs"] {
        let folder = p.resolve(dir)?;
        if folder.is_dir() {
            inputs.extend(
                paths(&folder)?
                    .into_iter()
                    .map(|path| format!("{dir}/{path}")),
            );
        }
    }
    inputs.sort();
    let mut hash = Sha256::new();
    for rel in inputs {
        if p.resolve(&rel)?.is_file() {
            hash.update(serde_json::to_vec(&json!([
                rel,
                common::sha(&p.read(&rel)?)
            ]))?);
        }
    }
    Ok(format!("{:x}", hash.finalize()))
}
pub fn status(p: &Project) -> Result<Value> {
    let revision = revision(p)?;
    let built = p.resolve("dist/author-revision.txt")?;
    let build = if built.is_file() {
        Some(
            String::from_utf8(p.read("dist/author-revision.txt")?)?
                .trim()
                .to_string(),
        )
    } else {
        None
    };
    let label = match build.as_deref() {
        None => "unknown",
        Some(v) if v == revision => "matching",
        _ => "stale",
    };
    Ok(json!({"source":revision,"build":build,"buildStatus":label}))
}

pub fn build(p: &Project, hybrid: bool) -> Result<Value> {
    let before = revision(p)?;
    let stage = tempfile::tempdir()?;
    rust_wasm::compile(p, stage.path(), hybrid)?;
    let mut files = BTreeMap::new();
    if hybrid {
        // A hybrid project's own JS entry imports the generated web module.
        for rel in ["main.mjs", "index.html"] {
            files.insert(rel.to_owned(), p.read(rel)?);
        }
    } else {
        native::stage_content(p, stage.path())?;
        native::export_native_ui(p, stage.path())?;
        let sdk = Project::open(&common::sdk(p)?)?;
        for name in [
            "resource-stream.mjs",
            "outfit-plan.mjs",
            "appearance-pool.mjs",
            "district-cache.mjs",
            "adaptive-profile.mjs",
            "diagnostics.js",
            "player.js",
            "player-ui.js",
            "player-audio.mjs",
            "spatial-audio.mjs",
            "ui-layout.mjs",
            "save-slots.js",
            "input-bindings.mjs",
            "2d/mixer.mjs",
        ] {
            files.insert(name.to_owned(), sdk.read(&format!("web/{name}"))?);
        }
        if std::env::var("MAURI_INDEXEDDB").as_deref() == Ok("1") {
            files.insert(
                "indexeddb-slots.mjs".into(),
                sdk.read("web/indexeddb-slots.mjs")?,
            );
        }
        for name in ["decode.mjs", "LICENSE"] {
            files.insert(
                format!("msgpack/{name}"),
                sdk.read(&format!("web/vendor/msgpack/{name}"))?,
            );
        }
        let mut html = include_str!("../../player.html").to_owned();
        if p.resolve("game.json")?.is_file() {
            html = html.replace(
                "<!-- project-id -->",
                &format!(
                    r#"<meta name="engine-game-id" content="{}">"#,
                    native::native_game_id(p)?
                ),
            );
        }
        if stage.path().join("ui.json").is_file() {
            html = html.replace(
                "<!-- project-ui -->",
                r#"<link rel="game-ui" href="./ui.json">"#,
            );
        }
        files.insert("index.html".into(), html.into_bytes());
    }
    for path in paths(stage.path())? {
        if path.ends_with(".ts") || path.ends_with(".map") {
            continue;
        }
        let data = fs::read(stage.path().join(&path))?;
        ensure!(
            files.insert(path.clone(), data).is_none(),
            "duplicate output: {path}"
        );
    }
    let mut districts = Value::Null;
    if !hybrid && p.resolve("districts.json")?.is_file() {
        let spec = serde_json::from_slice(&p.read("districts.json")?)?;
        let manifest = crate::district_export::bake(&spec, &mut files)?;
        let installed = crate::district_history::retain(p, &manifest, &mut files)?;
        districts = crate::district_report::report(&manifest, installed.as_ref());
        files.insert(
            "districts/manifest.json".into(),
            crate::district_history::compact(&manifest)?,
        );
        let sdk = Project::open(&common::sdk(p)?)?;
        for name in ["districts.mjs", "resource-stream.mjs", "district-cache.mjs"] {
            files.insert(
                format!("districts/{name}"),
                sdk.read(&format!("web/{name}"))?,
            );
        }
    }
    ensure!(
        revision(p)? == before,
        "Project changed during build. Retry."
    );
    files.insert(
        "author-revision.txt".into(),
        format!("{before}\n").into_bytes(),
    );
    export::publish(p, &files)?;
    Ok(
        json!({"dist":p.root().join("dist"),"revision":before,"hybrid":hybrid,"districts":districts,"files":files.keys().collect::<Vec<_>>() }),
    )
}
