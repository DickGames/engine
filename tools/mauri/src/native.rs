//! Native desktop host: generate `.engine-cache/native` Cargo player and run the project's rules crate.
//!
//! Mirrors [`tools/native.mjs`] without Node. Composed scenes go through [`crate::scene3::compile`].

use crate::common::{self, sdk};
use crate::project::Project;
use anyhow::{bail, ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::ffi::OsStr;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Output, Stdio};
use tempfile::TempDir;

const CACHE_NATIVE: &str = ".engine-cache/native";
const CAPTURE_W: u32 = 960;
const CAPTURE_H: u32 = 540;
const MAX_PROC_BYTES: usize = 512_000;
const HOST_PKG: &str = "sdk-native-player";

/// Launch or capture the project's native game.
///
/// - `capture: false` — open a window (blocks until the window closes).
/// - `capture: true`, `out: "captures/….png"` — one offscreen frame (prefix validated).
/// - `route: true` — run the generated host in stdio route mode (`--route`). Optional `port` is reserved.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let mode = RunMode::from_args(args)?;
    let (game_id, cache, content) = prepare(p)?;
    match mode {
        RunMode::Window => {
            run_cargo(
                p.root(),
                &cache.join("Cargo.toml"),
                &[content.path().as_os_str()],
            )?;
            Ok(json!({ "mode": "window", "gameId": game_id }))
        }
        RunMode::Capture { out } => {
            let preview = content.path().join("native-preview.png");
            let output = run_cargo(
                p.root(),
                &cache.join("Cargo.toml"),
                &[content.path().as_os_str(), preview.as_os_str()],
            )?;
            let backend = parse_backend(&output);
            let dest = p.resolve(&out)?;
            if let Some(parent) = dest.parent() {
                fs::create_dir_all(parent)
                    .with_context(|| format!("create {}", parent.display()))?;
            }
            let bytes =
                fs::read(&preview).with_context(|| format!("read {}", preview.display()))?;
            write_new_file(&dest, &bytes)?;
            Ok(json!({
                "path": out,
                "width": CAPTURE_W,
                "height": CAPTURE_H,
                "tick": 1,
                "backend": backend,
                "gameId": game_id,
            }))
        }
        RunMode::Route { port } => {
            let output = run_cargo(
                p.root(),
                &cache.join("Cargo.toml"),
                &[content.path().as_os_str(), OsStr::new("--route")],
            )?;
            Ok(json!({
                "mode": "route",
                "backend": parse_backend(&output),
                "port": port,
                "gameId": game_id,
            }))
        }
    }
}

#[derive(Debug)]
enum RunMode {
    Window,
    Capture { out: String },
    Route { port: Option<u16> },
}

impl RunMode {
    fn from_args(args: &Value) -> Result<Self> {
        let map = args
            .as_object()
            .context("native args must be a JSON object")?;
        for key in map.keys() {
            ensure!(
                matches!(key.as_str(), "capture" | "out" | "route" | "port"),
                "unsupported native argument: {key}"
            );
        }
        let route = map.get("route").and_then(Value::as_bool).unwrap_or(false);
        let capture = map.get("capture").and_then(Value::as_bool).unwrap_or(false);
        ensure!(!(route && capture), "capture and route cannot both be true");
        let port = match map.get("port") {
            None => None,
            Some(v) => {
                let n = v
                    .as_u64()
                    .filter(|p| *p <= u16::MAX as u64)
                    .map(|p| p as u16)
                    .context("port must be an integer 0..=65535")?;
                Some(n)
            }
        };
        if route {
            return Ok(RunMode::Route { port });
        }
        if capture {
            let out = map
                .get("out")
                .and_then(Value::as_str)
                .context("capture requires out")?;
            validate_capture_out(out)?;
            return Ok(RunMode::Capture {
                out: out.to_string(),
            });
        }
        ensure!(
            map.get("out").is_none() && port.is_none(),
            "out and port are only valid with capture or route"
        );
        Ok(RunMode::Window)
    }
}

fn validate_capture_out(out: &str) -> Result<()> {
    common::source_path(out)?;
    ensure!(
        out.starts_with("captures/"),
        "capture out must be under captures/"
    );
    ensure!(out.ends_with(".png"), "capture out must be a .png file");
    Ok(())
}

pub(crate) fn native_game_id(p: &Project) -> Result<String> {
    if let Ok(bytes) = p.read("game.json") {
        let value: Value = serde_json::from_slice(&bytes).context("parse game.json")?;
        let map = value.as_object().context("game.json must be an object")?;
        if let Some(id) = map.get("id") {
            let id = id.as_str().context("game.json id must be a string")?;
            ensure!(
                !id.is_empty()
                    && id.len() <= 96
                    && id
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_ascii_alphanumeric())
                    && id
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')),
                "game.json id must be 1–96 ASCII letters, digits, dots, dashes or underscores, starting with a letter or digit"
            );
            return Ok(id.to_string());
        }
    }
    let canonical = p
        .root()
        .canonicalize()
        .context("canonicalize project root")?;
    let digest = Sha256::digest(canonical.to_string_lossy().as_bytes());
    Ok(format!("checkout-{}", hex_prefix(&digest, 40)))
}

fn hex_prefix(bytes: &[u8], n: usize) -> String {
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    hex.chars().take(n).collect()
}

fn sync_host(
    p: &Project,
    engine: &Path,
    cache: &Path,
    project_root: &Path,
    rules_name: &str,
    game_id: &str,
) -> Result<()> {
    let rel = |target: &Path| -> Result<String> {
        relative_path(cache, target).map(|s| s.replace('\\', "/"))
    };
    let rules_path = rel(project_root)?;
    let core_path = rel(&engine.join("crates/core"))?;
    let viewer_path = rel(&engine.join("crates/viewer"))?;

    let cargo_toml = format!(
        r#"[package]
name = "{HOST_PKG}"
version = "0.1.0"
edition = "2021"
publish = false

[workspace]

[dependencies]
serde_json = "1"
rules = {{ package = {rules_name:?}, path = {rules_path:?} }}
engine-core = {{ path = {core_path:?}, default-features = false }}
game_viewer = {{ package = "engine-viewer", path = {viewer_path:?}, default-features = false }}

[profile.dev]
debug = 0
incremental = false
"#
    );
    write_if_changed(
        p,
        &format!("{CACHE_NATIVE}/Cargo.toml"),
        cargo_toml.as_bytes(),
    )?;

    let main_rs = format!(
        r#"mod route;
use std::{{
    fs,
    path::{{Path, PathBuf}},
}};
fn main() -> Result<(), String> {{
    let root = PathBuf::from(
        std::env::args_os()
            .nth(1)
            .ok_or("Expected cooked content directory")?,
    );
    let source = fs::read_to_string(root.join("scene.json")).map_err(|e| e.to_string())?;
    let mut game = engine_core::Runtime::<rules::ProjectRules>::from_json(&source)?;
    if let Some(path) = std::env::args_os().nth(2) {{
        if path == "--route" {{
            return route::serve(game, &root);
        }}
        game.step_fixed(engine_core::Input::default());
        println!(
            "{{}}",
            game_viewer::native::capture(
                &game.frame_json(),
                &root,
                Path::new(&path),
                {CAPTURE_W},
                {CAPTURE_H},
                0.
            )?
        );
        return Ok(());
    }}
    game_viewer::native::run_window_at(
        game,
        &root,
        Path::new("scene.json"),
        {:?},
    )
}}
"#,
        game_id
    );
    write_if_changed(
        p,
        &format!("{CACHE_NATIVE}/src/main.rs"),
        main_rs.as_bytes(),
    )?;

    let route_rs = fs::read(engine.join("tools/native-route.rs"))
        .with_context(|| format!("read {}", engine.join("tools/native-route.rs").display()))?;
    write_if_changed(p, &format!("{CACHE_NATIVE}/src/route.rs"), &route_rs)?;

    let lock_rel = format!("{CACHE_NATIVE}/Cargo.lock");
    if !p.resolve(&lock_rel)?.is_file() {
        let lock = fs::read(engine.join("Cargo.lock"))
            .with_context(|| format!("read {}", engine.join("Cargo.lock").display()))?;
        p.write(&lock_rel, &lock)?;
    }
    Ok(())
}

fn write_if_changed(p: &Project, rel: &str, bytes: &[u8]) -> Result<()> {
    match p.read(rel) {
        Ok(existing) if existing == bytes => Ok(()),
        _ => p.write(rel, bytes),
    }
}

pub(crate) fn stage_content(p: &Project, stage: &Path) -> Result<()> {
    fs::create_dir_all(stage).context("create content stage")?;
    let mut entries = vec!["scene.json".to_string()];
    for dir in ["scenes", "assets"] {
        let source = match p.resolve(dir) {
            Ok(path) if path.is_dir() => path,
            _ => continue,
        };
        copy_tree(&source, &stage.join(dir))?;
        extend_json_entries(p, stage, dir, &mut entries)?;
    }
    p.read("scene.json")
        .context("missing scene.json in project")?;
    for rel in entries {
        let compiled = crate::scene3::compile(p, &rel)?;
        let scene = compiled.get("scene").cloned().unwrap_or(compiled);
        let mut bytes = serde_json::to_vec(&scene)?;
        bytes.push(b'\n');
        fs::write(stage.join(&rel), &bytes).with_context(|| format!("write cooked {rel}"))?;
    }
    Ok(())
}

fn extend_json_entries(
    p: &Project,
    stage: &Path,
    dir: &str,
    entries: &mut Vec<String>,
) -> Result<()> {
    let source = p.resolve(dir)?;
    let mut files = Vec::new();
    walk_dir(&source, &mut files)?;
    files.sort();
    for file in files {
        if file.extension().and_then(OsStr::to_str) != Some("json") {
            continue;
        }
        let tail = file
            .strip_prefix(&source)
            .with_context(|| format!("path under {dir}"))?;
        let rel = format!("{dir}/{}", tail.to_string_lossy().replace('\\', "/"));
        let staged = stage.join(&rel);
        let bytes = fs::read(&staged).with_context(|| format!("read staged {rel}"))?;
        let authored: Value = match serde_json::from_slice(&bytes) {
            Ok(v) => v,
            Err(_) if dir == "assets" => continue,
            Err(err) => bail!("{rel}: {err}"),
        };
        let Some(map) = authored.as_object() else {
            if dir == "assets" {
                continue;
            }
            bail!("{rel}: expected a JSON object");
        };
        if dir == "assets" && !is_asset_scene_document(map) {
            continue;
        }
        if map.get("fragment") == Some(&Value::Bool(true)) {
            let _ = fs::remove_file(&staged);
            continue;
        }
        entries.push(rel);
    }
    Ok(())
}

fn is_asset_scene_document(map: &Map<String, Value>) -> bool {
    map.get("version") == Some(&json!(1))
        && (map.contains_key("entities") || map.contains_key("instances"))
}

pub(crate) fn walk_dir(dir: &Path, files: &mut Vec<PathBuf>) -> Result<()> {
    for entry in fs::read_dir(dir).with_context(|| format!("read dir {}", dir.display()))? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_symlink() {
            bail!(
                "symlinks are unsupported in staged content: {}",
                entry.path().display()
            );
        }
        let path = entry.path();
        if ty.is_dir() {
            walk_dir(&path, files)?;
        } else if ty.is_file() {
            files.push(path);
        }
    }
    Ok(())
}

fn copy_tree(src: &Path, dst: &Path) -> Result<()> {
    fs::create_dir_all(dst).with_context(|| format!("create {}", dst.display()))?;
    for entry in fs::read_dir(src).with_context(|| format!("read dir {}", src.display()))? {
        let entry = entry?;
        let ty = entry.file_type()?;
        if ty.is_symlink() {
            bail!("symlinks are unsupported: {}", entry.path().display());
        }
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_tree(&from, &to)?;
        } else if ty.is_file() {
            fs::copy(&from, &to).with_context(|| format!("copy {}", from.display()))?;
        }
    }
    Ok(())
}

fn write_new_file(path: &Path, bytes: &[u8]) -> Result<()> {
    use std::fs::OpenOptions;
    use std::io::Write;
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .with_context(|| format!("create capture {}", path.display()))?;
    file.write_all(bytes)
        .with_context(|| format!("write capture {}", path.display()))?;
    Ok(())
}

pub(crate) fn export_native_ui(p: &Project, stage: &Path) -> Result<()> {
    let Ok(bytes) = p.read("ui.json") else {
        return Ok(());
    };
    let value: Value = serde_json::from_slice(&bytes).context("parse ui.json")?;
    ensure!(value.is_object(), "ui.json must be an object");
    fs::write(stage.join("ui.json"), &bytes).context("write staged ui.json")?;
    Ok(())
}

fn cargo_metadata(manifest: &Path, cwd: &Path) -> Result<CargoMetadata> {
    let cargo = cargo_program();
    let output = Command::new(&cargo)
        .args([
            "+stable",
            "metadata",
            "--manifest-path",
            &manifest.to_string_lossy(),
            "--format-version",
            "1",
            "--no-deps",
        ])
        .current_dir(cwd)
        .stdin(Stdio::null())
        .output()
        .with_context(|| format!("spawn {cargo} metadata"))?;
    ensure!(output.status.success(), "{}", proc_error(&cargo, &output));
    serde_json::from_slice(&output.stdout).context("parse cargo metadata")
}

fn run_cargo(cwd: &Path, manifest: &Path, trailing: &[&OsStr]) -> Result<String> {
    let cargo = cargo_program();
    let mut cmd = Command::new(&cargo);
    cmd.args(["+stable", "run", "--manifest-path"])
        .arg(manifest)
        .arg("--");
    for arg in trailing {
        cmd.arg(arg);
    }
    cmd.current_dir(cwd)
        .stdin(Stdio::inherit())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    apply_cargo_path(&mut cmd);
    let output = cmd.output().with_context(|| format!("spawn {cargo} run"))?;
    ensure!(output.status.success(), "{}", proc_error(&cargo, &output));
    Ok(limit_stdout(&output.stdout))
}

fn cargo_program() -> String {
    std::env::var("CARGO").unwrap_or_else(|_| "cargo".into())
}

fn apply_cargo_path(cmd: &mut Command) {
    if let Some(home) = std::env::var_os("HOME") {
        let cargo_bin = PathBuf::from(home).join(".cargo").join("bin");
        if let Ok(path) = std::env::var("PATH") {
            let sep = if cfg!(windows) { ";" } else { ":" };
            let _ = cmd.env("PATH", format!("{}{}{}", cargo_bin.display(), sep, path));
        }
    }
}

fn limit_stdout(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    if text.len() <= MAX_PROC_BYTES {
        return text.into_owned();
    }
    text[text.len() - MAX_PROC_BYTES..].to_string()
}

fn proc_error(program: &str, output: &Output) -> String {
    let mut err = String::from_utf8_lossy(&output.stderr).into_owned();
    if err.len() > 5_000 {
        err = err[err.len() - 5_000..].to_string();
    }
    if err.is_empty() {
        err = limit_stdout(&output.stdout);
        if err.len() > 5_000 {
            err = err[err.len() - 5_000..].to_string();
        }
    }
    format!("{program} exited {:?}", output.status.code().unwrap_or(-1)) + "\n" + &err
}

fn parse_backend(stdout: &str) -> String {
    stdout.trim().lines().last().unwrap_or_default().to_string()
}

fn relative_path(from: &Path, to: &Path) -> Result<String> {
    let from = from
        .canonicalize()
        .with_context(|| format!("canonicalize {}", from.display()))?;
    let to = to
        .canonicalize()
        .with_context(|| format!("canonicalize {}", to.display()))?;
    let mut from_iter = from.components().peekable();
    let mut to_iter = to.components().peekable();
    while from_iter.peek() == to_iter.peek() {
        if from_iter.peek().is_none() {
            break;
        }
        from_iter.next();
        to_iter.next();
    }
    let ups = from_iter
        .filter(|c| matches!(c, Component::Normal(_)))
        .count();
    let mut rel = vec![".."; ups];
    rel.extend(
        to_iter
            .filter(|c| matches!(c, Component::Normal(_)))
            .filter_map(|c| c.as_os_str().to_str()),
    );
    if rel.is_empty() {
        Ok(".".into())
    } else {
        Ok(rel.join("/"))
    }
}

#[derive(Debug, Deserialize)]
struct CargoMetadata {
    packages: Vec<CargoPackage>,
}

#[derive(Debug, Deserialize)]
struct CargoPackage {
    name: String,
    manifest_path: String,
    targets: Vec<CargoTarget>,
}

#[derive(Debug, Deserialize)]
struct CargoTarget {
    crate_types: Vec<String>,
}

impl CargoMetadata {
    fn rules_package(&self, manifest: &Path) -> Result<&CargoPackage> {
        let want = manifest
            .canonicalize()
            .with_context(|| format!("canonicalize {}", manifest.display()))?
            .to_string_lossy()
            .replace('\\', "/");
        self.packages
            .iter()
            .find(|pkg| pkg.manifest_path.replace('\\', "/") == want)
            .with_context(|| "cargo metadata missing root package")
    }
}

fn prepare(p: &Project) -> Result<(String, PathBuf, TempDir)> {
    let engine = sdk(p)?;
    let manifest = p.resolve("Cargo.toml")?;
    ensure!(manifest.is_file(), "missing Cargo.toml in project root");
    let meta = cargo_metadata(&manifest, p.root())?;
    let rules = meta.rules_package(&manifest)?;
    ensure!(
        rules
            .targets
            .iter()
            .any(|t| t.crate_types.iter().any(|c| c == "rlib")),
        "A native game needs an rlib target"
    );

    let game_id = native_game_id(p)?;
    let cache = p.resolve(CACHE_NATIVE)?;
    fs::create_dir_all(&cache).with_context(|| format!("create {}", cache.display()))?;
    sync_host(p, &engine, &cache, p.root(), &rules.name, &game_id)?;

    let content = TempDir::new_in(&cache).context("native content tempdir")?;
    stage_content(p, content.path())?;
    export_native_ui(p, content.path())?;

    Ok((game_id, cache, content))
}

pub struct Route {
    child: std::process::Child,
    reader: std::io::BufReader<std::process::ChildStdout>,
    content: TempDir,
    input: Value,
    dimensions: Value,
    pub backend: Value,
}

impl Route {
    pub fn start(p: &Project, options: &Value) -> Result<Self> {
        let _guard = p.lock()?;
        ensure!(
            !p.resolve(".engine-cache/file-transaction.journal")?
                .try_exists()?,
            "Pending file transaction"
        );
        let (_, cache, content) = prepare(p)?;
        let mut cmd = Command::new(cargo_program());
        cmd.current_dir(p.root())
            .args(["+stable", "run", "--quiet", "--manifest-path"])
            .arg(cache.join("Cargo.toml"))
            .arg("--")
            .arg(content.path())
            .arg("--route")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        apply_cargo_path(&mut cmd);
        let mut child = cmd.spawn()?;
        let reader = std::io::BufReader::new(child.stdout.take().context("route stdout")?);
        Ok(Self {
            child,
            reader,
            content,
            input: crate::browser::normalize_input(&json!({}))?,
            dimensions: options.clone(),
            backend: Value::Null,
        })
    }
    pub fn ask(&mut self, cmd: Value) -> Result<Value> {
        use std::io::{BufRead, Read, Write};
        let stream = self.child.stdin.as_mut().context("closed route")?;
        writeln!(stream, "{cmd}")?;
        stream.flush()?;
        loop {
            let mut line = String::new();
            ensure!(
                self.reader
                    .by_ref()
                    .take(16 * 1024 * 1024)
                    .read_line(&mut line)?
                    > 0,
                "Native route host closed"
            );
            ensure!(line.ends_with('\n'), "Native route response too long");
            if let Some(body) = line.strip_prefix("SDK_ROUTE ") {
                let packet: Value = serde_json::from_str(body)?;
                if let Some(error) = packet["error"].as_str() {
                    bail!("{error}")
                }
                return Ok(packet["value"].clone());
            }
        }
    }
    pub fn call(&mut self, name: &str, args: &Value) -> Result<Value> {
        match name {
            "game_step" => self.ask(json!({"op":"step","input":self.input,"ticks":args["ticks"]})),
            "game_inspect" => self.ask(json!({"op":"state"})),
            "game_input" => {
                self.input = crate::browser::normalize_input(&args["actions"])?;
                Ok(Value::Null)
            }
            "game_camera" => self.ask(json!({"op":"camera","camera":args["camera"]})),
            _ => bail!("Unsupported native route operation {name}"),
        }
    }
    pub fn capture(&mut self) -> Result<Vec<u8>> {
        self.backend=self.ask(json!({"op":"capture","width":self.dimensions["width"],"height":self.dimensions["height"]}))?;
        Ok(fs::read(self.content.path().join("route.png"))?)
    }
}
impl Drop for Route {
    fn drop(&mut self) {
        drop(self.child.stdin.take());
        for _ in 0..100 {
            if matches!(self.child.try_wait(), Ok(Some(_))) {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn capture_out_requires_captures_prefix_and_png() {
        assert!(validate_capture_out("captures/native.png").is_ok());
        assert!(validate_capture_out("captures/a/b.png").is_ok());
        assert!(validate_capture_out("native.png").is_err());
        assert!(validate_capture_out("captures/native.jpg").is_err());
        assert!(validate_capture_out("../captures/x.png").is_err());
    }

    #[test]
    fn run_mode_rejects_capture_and_route() {
        let err = RunMode::from_args(&json!({"capture": true, "route": true})).unwrap_err();
        assert!(err.to_string().contains("cannot both"));
    }

    #[test]
    fn run_mode_capture_requires_out() {
        assert!(RunMode::from_args(&json!({"capture": true})).is_err());
    }

    #[test]
    fn native_game_id_reads_game_json() {
        let dir = tempfile::tempdir().unwrap();
        let p = Project::open(dir.path()).unwrap();
        p.write("game.json", br#"{"id":"relay-game"}"#).unwrap();
        assert_eq!(native_game_id(&p).unwrap(), "relay-game");
    }

    #[test]
    fn native_game_id_falls_back_to_checkout_hash() {
        let dir = tempfile::tempdir().unwrap();
        let p = Project::open(dir.path()).unwrap();
        let id = native_game_id(&p).unwrap();
        assert!(id.starts_with("checkout-"));
        assert_eq!(id.len(), "checkout-".len() + 40);
    }

    #[test]
    fn parse_backend_uses_last_stdout_line() {
        assert_eq!(parse_backend("info\nmetal\n"), "metal");
        assert_eq!(parse_backend("wgpu"), "wgpu");
    }

    #[test]
    fn relative_path_to_sibling_directory() {
        let base = tempfile::tempdir().unwrap();
        let child = base.path().join("child");
        fs::create_dir(&child).unwrap();
        let rel = relative_path(&child, base.path()).unwrap();
        assert_eq!(rel, "..");
    }

    #[test]
    fn host_cargo_snippet_uses_rules_package_name() {
        let dir = tempfile::tempdir().unwrap();
        let p = Project::open(dir.path()).unwrap();
        let cache = dir.path().join(".engine-cache/native");
        fs::create_dir_all(&cache).unwrap();
        let engine = sdk(&p).expect("engine sdk for tests");
        sync_host(&p, &engine, &cache, dir.path(), "relay-game", "relay-game").unwrap();
        let text = String::from_utf8(p.read(".engine-cache/native/Cargo.toml").unwrap()).unwrap();
        assert!(text.contains(r#"rules = { package = "relay-game""#));
        assert!(text.contains("engine-core"));
        assert!(text.contains("engine-viewer"));
        let main_rs =
            String::from_utf8(p.read(".engine-cache/native/src/main.rs").unwrap()).unwrap();
        assert!(main_rs.contains("run_window_at"));
        assert!(main_rs.contains("\"relay-game\""));
        assert!(
            fs::metadata(p.resolve(".engine-cache/native/src/route.rs").unwrap())
                .unwrap()
                .len()
                > 0
        );
    }

    #[test]
    fn is_asset_scene_document_detects_levels() {
        let mut map = Map::new();
        map.insert("version".into(), json!(1));
        map.insert("entities".into(), json!([]));
        assert!(is_asset_scene_document(&map));
        map.remove("entities");
        assert!(!is_asset_scene_document(&map));
    }
}
