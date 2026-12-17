//! CDP-backed browser session for local `dist/` preview (M4).
//! Wraps [`crate::cdp::Chrome`] and [`crate::preview::Preview`]. Dispatch via [`call`].

use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::thread;
use std::time::{Duration, Instant};

use crate::cdp::Chrome;
use crate::preview::Preview;
use crate::project::Project;

const READY_WAIT: Duration = Duration::from_secs(40);
const READY_POLL: Duration = Duration::from_millis(50);

/// Live Chromium session over a loopback static preview of `dist/`.
/// Field order drops Chrome before Preview so the browser exits while the server still serves.
pub struct Browser {
    chrome: Chrome,
    /// Kept alive for the session; Drop closes the loopback listener.
    _preview: Preview,
    input: Value,
    mode: Mode,
    /// Export build revision (`dist/author-revision.txt`) captured at `game_run` for Engine 3D.
    session_build: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Engine,
    Game2d,
}

/// MCP/CLI entry for browser tools. Lead owns routing into this function.
pub fn call(p: &Project, active: &mut Option<Browser>, name: &str, args: &Value) -> Result<Value> {
    match name {
        "game_run" => {
            *active = None;
            let mut browser = Browser::start(p, args)?;
            let state = browser.inspect()?;
            *active = Some(browser);
            Ok(state)
        }
        "game_stop" => {
            let closed = active.take().is_some();
            Ok(json!({ "closed": closed }))
        }
        "game_revision" => match active.as_ref() {
            Some(browser) => browser.revision(p),
            None => crate::rust_export::status(p),
        },
        "game_input" | "game_step" | "game_scene" | "game_inspect" | "game_capture"
        | "game_camera" | "game_district" => {
            let browser = active.as_mut().context("Start game_run first")?;
            match name {
                "game_input" => browser.set_input(args),
                "game_step" => browser.step(args),
                "game_scene" => browser.change_scene(args),
                "game_inspect" => browser.inspect(),
                "game_capture" => browser.capture(p, args),
                "game_camera" => browser.inspect_camera(args),
                "game_district" => browser.change_district(args),
                _ => unreachable!(),
            }
        }
        _ => bail!("unknown browser tool {name}"),
    }
}

impl Browser {
    fn start(p: &Project, args: &Value) -> Result<Self> {
        let args = args.as_object().context("expected object arguments")?;
        for key in args.keys() {
            ensure!(
                matches!(key.as_str(), "renderer" | "width" | "height" | "trace"),
                "unsupported game_run argument {key}"
            );
        }
        ensure!(
            p.resolve("dist/index.html")?.is_file(),
            "missing dist/index.html; build first"
        );
        let renderer = require_renderer(args.get("renderer").and_then(Value::as_str))?;
        let _width = optional_viewport(args.get("width"), 960)?;
        let _height = optional_viewport(args.get("height"), 540)?;
        let trace = match args.get("trace") {
            None => false,
            Some(Value::Bool(v)) => *v,
            Some(_) => bail!("trace must be boolean"),
        };
        let is_2d = p
            .resolve("project.2d.json")
            .map(|path| path.is_file())
            .unwrap_or(false);

        let preview = Preview::start(p, 0)?;
        let url = launch_url(&preview.url, renderer, trace, is_2d);
        let mut chrome = Chrome::launch(&url)?;
        chrome.viewport(_width as u32, _height as u32)?;
        let mode = wait_ready(&mut chrome)?;
        if renderer == "webgpu" {
            ensure!(
                mode == Mode::Engine,
                "Requested WebGPU but session is not a 3D engine preview"
            );
            let backend = eval_json(
                &mut chrome,
                "() => globalThis.engine.backend()",
                &Value::Null,
            )?;
            ensure!(
                backend.as_str() == Some("BrowserWebGpu"),
                "Requested WebGPU but received {backend}"
            );
        }
        let session_build = if mode == Mode::Engine {
            export_build_revision(p)?
        } else {
            None
        };
        Ok(Self {
            chrome,
            _preview: preview,
            input: normalize_input(&json!({}))?,
            mode,
            session_build,
        })
    }

    /// Disk export status plus Engine 3D session freshness against the build at `game_run`.
    pub fn revision(&self, p: &Project) -> Result<Value> {
        revision_report(p, self.mode, self.session_build.as_deref())
    }

    pub(crate) fn probe(&mut self, func: &'static str, arg: &Value) -> Result<Value> {
        eval_json(&mut self.chrome, func, arg)
    }
    pub(crate) fn route_capture(&mut self, ui: bool) -> Result<Vec<u8>> {
        if ui {
            return self.chrome.capture();
        }
        self.chrome.eval("(()=>{const s=document.createElement('style');s.id='mauri-route-hide';s.textContent='body *{visibility:hidden!important}body canvas{visibility:visible!important}';document.head.append(s);return true})()")?;
        let png = self.chrome.capture();
        self.chrome
            .eval("document.querySelector('style#mauri-route-hide')?.remove()")?;
        png
    }
    pub fn project_2d(&mut self, p: &Project, args: &Value, mut view: Value) -> Result<Value> {
        ensure!(self.mode == Mode::Game2d, "Expected 2D game");
        if let Some(list) = args.get("actions") {
            view["state"] = crate::raw2::actions(&mut self.chrome, list)?;
        }
        if args["op"] == "snapshot" {
            let out = args["out"].as_str().unwrap_or("captures/snapshot.png");
            let mut shot = self.capture(p, &json!({"path":out}))?;
            view["files"] = json!({"png":out});
            view["sha256"] = shot["sha256"].clone();
            view["errors"] = json!(self.chrome.errors());
            // MCP clients can consume the state even when they omit image blocks.
            return Ok(json!({"content":[
                {"type":"text","text":view.to_string()},
                shot["content"][0].take()
            ]}));
        }
        view["errors"] = json!(self.chrome.errors());
        Ok(view)
    }
    fn set_input(&mut self, args: &Value) -> Result<Value> {
        let actions = args.get("actions").context("game_input requires actions")?;
        self.input = normalize_input(actions)?;
        Ok(self.input.clone())
    }

    fn step(&mut self, args: &Value) -> Result<Value> {
        ensure!(
            self.mode == Mode::Engine,
            "game_step requires a 3D engine session"
        );
        let ticks = match args.get("ticks") {
            None => 1_u32,
            Some(v) => v
                .as_u64()
                .filter(|n| (1..=3600).contains(n))
                .context("ticks must be 1..3600")? as u32,
        };
        let payload = json!({ "ticks": ticks, "input": self.input });
        let frame = eval_json(
            &mut self.chrome,
            r#"async ({ ticks, input }) => {
  const { commands = [], ...controls } = input;
  for (const name of commands) globalThis.engine.command(name);
  for (let i = 0; i < ticks; i++) {
    await globalThis.engine.step(
      1 / 60,
      i === 0 ? controls : { ...controls, interact: false, restart: false },
    );
  }
  return globalThis.engine.state();
}"#,
            &payload,
        )?;
        if let Some(obj) = self.input.as_object_mut() {
            obj.insert("interact".into(), json!(false));
            obj.insert("restart".into(), json!(false));
            obj.remove("commands");
        }
        Ok(frame)
    }

    fn change_scene(&mut self, args: &Value) -> Result<Value> {
        ensure!(
            self.mode == Mode::Engine,
            "game_scene requires a 3D engine session"
        );
        let path = args
            .get("path")
            .and_then(Value::as_str)
            .context("game_scene requires path")?;
        require_scene_path(path)?;
        eval_json(
            &mut self.chrome,
            r#"async (path) => globalThis.engine.changeScene(new URL(path, location.origin).href)"#,
            &json!(path),
        )
    }

    fn inspect(&mut self) -> Result<Value> {
        match self.mode {
            Mode::Engine => {
                let mut state = eval_json(
                    &mut self.chrome,
                    r#"() => ({
  backend: globalThis.engine.backend(),
  frame: globalThis.engine.state(),
  stats: globalThis.engine.stats?.() ?? null,
})"#,
                    &Value::Null,
                )?;
                if let Some(obj) = state.as_object_mut() {
                    obj.insert("errors".into(), json!(self.chrome.errors()));
                }
                Ok(state)
            }
            Mode::Game2d => {
                let state = eval_json(
                    &mut self.chrome,
                    r#"() => globalThis.game.state()"#,
                    &Value::Null,
                )?;
                Ok(json!({ "mode": "2d", "state": state }))
            }
        }
    }

    fn capture(&mut self, p: &Project, args: &Value) -> Result<Value> {
        let png = self.chrome.capture()?;
        let digest = sha256_hex(&png);
        let mut path_out = Value::Null;
        if let Some(path) = args.get("path").and_then(Value::as_str) {
            let rel = require_capture_path(path)?;
            let _ = p.resolve(rel)?;
            p.write(rel, &png)?;
            path_out = json!(rel);
        }
        let image = json!({
            "type": "image",
            "mimeType": "image/png",
            "data": STANDARD.encode(&png),
        });
        // Engine 3D: PNG first, then revision report with capture hash/path.
        // 2D (including project_2d) stays image-only in content.
        if self.mode == Mode::Engine {
            let mut meta = self.revision(p)?;
            meta["path"] = path_out.clone();
            meta["sha256"] = json!(digest);
            return Ok(json!({
                "content": [
                    image,
                    { "type": "text", "text": meta.to_string() },
                ],
                "path": path_out,
                "sha256": digest,
            }));
        }
        Ok(json!({
            "content": [image],
            "path": path_out,
            "sha256": digest,
        }))
    }

    fn inspect_camera(&mut self, args: &Value) -> Result<Value> {
        ensure!(
            self.mode == Mode::Engine,
            "game_camera requires a 3D engine session"
        );
        let camera = args.get("camera").cloned().unwrap_or(Value::Null);
        if !camera.is_null() {
            ensure!(camera.is_object(), "camera must be an object or null");
        }
        eval_json(
            &mut self.chrome,
            r#"async (camera) => globalThis.engine.inspectCamera(camera)"#,
            &camera,
        )?;
        Ok(json!({ "camera": camera }))
    }

    fn change_district(&mut self, args: &Value) -> Result<Value> {
        ensure!(
            self.mode == Mode::Engine,
            "game_district requires a 3D engine session"
        );
        let id = args
            .get("id")
            .and_then(Value::as_str)
            .context("game_district requires id")?;
        ensure!(!id.is_empty(), "district id must be non-empty");
        eval_json(
            &mut self.chrome,
            r#"async (id) => globalThis.engine.changeDistrict(id)"#,
            &json!(id),
        )
    }
}

fn launch_url(base: &str, renderer: &str, trace: bool, is_2d: bool) -> String {
    let root = base.trim_end_matches('/');
    if is_2d {
        format!("{root}/")
    } else {
        let mut url = format!("{root}/?paused&renderer={renderer}");
        if trace {
            url.push_str("&trace=1");
        }
        url
    }
}

fn wait_ready(chrome: &mut Chrome) -> Result<Mode> {
    let deadline = Instant::now() + READY_WAIT;
    loop {
        let probe = eval_json(
            chrome,
            r#"() => {
  if (globalThis.engineError) return { error: String(globalThis.engineError) };
  if (globalThis.engine) return { kind: "engine" };
  if (globalThis.game && typeof globalThis.game.state === "function") return { kind: "game" };
  return null;
}"#,
            &Value::Null,
        )?;
        if let Some(error) = probe.get("error").and_then(Value::as_str) {
            bail!("{error}");
        }
        match probe.get("kind").and_then(Value::as_str) {
            Some("engine") => return Ok(Mode::Engine),
            Some("game") => return Ok(Mode::Game2d),
            _ => {}
        }
        if Instant::now() >= deadline {
            bail!("preview did not become ready (engine or globalThis.game.state)");
        }
        thread::sleep(READY_POLL);
    }
}

/// Evaluate a trusted function expression with a JSON argument (no string injection).
fn eval_json(chrome: &mut Chrome, function_source: &str, arg: &Value) -> Result<Value> {
    let payload = serde_json::to_string(arg).context("serialize eval argument")?;
    let expression = format!("({function_source})({payload})");
    chrome.eval(&expression)
}

fn require_renderer(value: Option<&str>) -> Result<&str> {
    match value.unwrap_or("auto") {
        r @ ("auto" | "webgl2" | "webgpu") => Ok(r),
        _ => bail!("Unknown renderer"),
    }
}

fn optional_viewport(value: Option<&Value>, default: u64) -> Result<u64> {
    match value {
        None => Ok(default),
        Some(v) => {
            let n = v.as_u64().context("Invalid viewport")?;
            ensure!((1..=4096).contains(&n), "Invalid viewport");
            Ok(n)
        }
    }
}

pub(crate) fn normalize_input(value: &Value) -> Result<Value> {
    let object = value.as_object().context("Expected an action object")?;

    let mut result = serde_json::Map::new();
    for key in ["x", "z"] {
        let n = match object.get(key) {
            None => 0.0,
            Some(v) => v
                .as_f64()
                .with_context(|| format!("{key} must be between -1 and 1"))?,
        };
        ensure!(
            n.is_finite() && (-1.0..=1.0).contains(&n),
            "{key} must be between -1 and 1"
        );
        result.insert(key.into(), json!(n));
    }
    for key in ["interact", "restart"] {
        match object.get(key) {
            None => {
                result.insert(key.into(), json!(false));
            }
            Some(Value::Bool(v)) => {
                result.insert(key.into(), json!(*v));
            }
            Some(_) => bail!("{key} must be boolean"),
        }
    }
    if let Some(commands) = object.get("commands") {
        let list = commands
            .as_array()
            .context("commands must be a list of up to 64 valid UI command names")?;
        ensure!(
            list.len() <= 64,
            "commands must be a list of up to 64 valid UI command names"
        );
        let mut out = Vec::with_capacity(list.len());
        for cmd in list {
            let name = cmd
                .as_str()
                .context("commands must be a list of up to 64 valid UI command names")?;
            ensure!(
                is_command_name(name),
                "commands must be a list of up to 64 valid UI command names"
            );
            out.push(json!(name));
        }
        result.insert("commands".into(), Value::Array(out));
    }
    Ok(Value::Object(result))
}

fn is_command_name(name: &str) -> bool {
    let len = name.len();
    (1..=64).contains(&len)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn require_scene_path(path: &str) -> Result<()> {
    if path == "scene.json" {
        return Ok(());
    }
    // Port of preview.mjs: scenes/[\w-]+(?:/[\w-]+)*\.json
    let body = path
        .strip_prefix("scenes/")
        .and_then(|rest| rest.strip_suffix(".json"))
        .context("Expected a project scene path")?;
    ensure!(!body.is_empty(), "Expected a project scene path");
    for segment in body.split('/') {
        ensure!(
            !segment.is_empty()
                && segment
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'),
            "Expected a project scene path"
        );
    }
    Ok(())
}

fn require_capture_path(path: &str) -> Result<&str> {
    ensure!(
        path.starts_with("captures/") && path.ends_with(".png"),
        "Use captures/<name>.png"
    );
    ensure!(!path.contains('\0'), "Use captures/<name>.png");
    let rest = &path["captures/".len()..path.len() - ".png".len()];
    ensure!(!rest.is_empty(), "Use captures/<name>.png");
    for segment in path.split('/') {
        ensure!(
            !segment.is_empty() && segment != "." && segment != "..",
            "Use captures/<name>.png"
        );
    }
    Ok(path)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(out, "{byte:02x}");
    }
    out
}

fn export_build_revision(p: &Project) -> Result<Option<String>> {
    Ok(crate::rust_export::status(p)?
        .get("build")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned))
}

fn session_status(source: &str, session_build: Option<&str>) -> &'static str {
    match session_build {
        None => "unknown",
        Some(build) if build == source => "matching",
        Some(_) => "stale",
    }
}

fn revision_report(p: &Project, mode: Mode, session_build: Option<&str>) -> Result<Value> {
    let mut report = crate::rust_export::status(p)?;
    if mode == Mode::Engine {
        let source = report
            .get("source")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_owned();
        report["sessionBuild"] = json!(session_build);
        report["sessionStatus"] = json!(session_status(&source, session_build));
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    #[test]
    fn normalize_input_defaults_and_bounds() {
        let v = normalize_input(&json!({})).unwrap();
        assert_eq!(v["x"], json!(0.0));
        assert_eq!(v["z"], json!(0.0));
        assert_eq!(v["interact"], json!(false));
        assert_eq!(v["restart"], json!(false));

        assert!(normalize_input(&json!({"x": 1.5})).is_err());
        assert!(normalize_input(&json!({"interact": 1})).is_err());
        assert!(normalize_input(&json!([])).is_err());
    }

    #[test]
    fn normalize_input_commands() {
        let v = normalize_input(&json!({"commands": ["jump_1", "look-at"]})).unwrap();
        assert_eq!(v["commands"], json!(["jump_1", "look-at"]));
        assert!(normalize_input(&json!({"commands": ["bad name"]})).is_err());
        let too_long = "x".repeat(65);
        assert!(normalize_input(&json!({ "commands": [too_long] })).is_err());
    }

    #[test]
    fn scene_path_rules() {
        require_scene_path("scene.json").unwrap();
        require_scene_path("scenes/town.json").unwrap();
        require_scene_path("scenes/a/b-c.json").unwrap();
        assert!(require_scene_path("scenes/../x.json").is_err());
        assert!(require_scene_path("other.json").is_err());
        assert!(require_scene_path("scenes/.json").is_err());
    }

    #[test]
    fn capture_path_confined() {
        assert_eq!(
            require_capture_path("captures/a.png").unwrap(),
            "captures/a.png"
        );
        assert_eq!(
            require_capture_path("captures/run/frame.png").unwrap(),
            "captures/run/frame.png"
        );
        assert!(require_capture_path("captures/../x.png").is_err());
        assert!(require_capture_path("out.png").is_err());
        assert!(require_capture_path("captures/").is_err());
        assert!(require_capture_path("captures/.png").is_err());
        assert!(require_capture_path("captures/a.jpg").is_err());
    }

    #[test]
    fn capture_write_uses_project_resolve() -> Result<()> {
        let (_dir, p) = temp_project();
        let rel = require_capture_path("captures/shot.png")?;
        let bytes = b"\x89PNG\r\n\x1a\nfake";
        p.write(rel, bytes)?;
        assert_eq!(p.read(rel)?, bytes);
        assert!(p.resolve("captures/../Cargo.toml").is_err());
        Ok(())
    }

    #[test]
    fn call_requires_session_and_rejects_unknown() -> Result<()> {
        let (_dir, p) = temp_project();
        let mut active = None;
        let err = call(&p, &mut active, "game_inspect", &json!({})).unwrap_err();
        assert!(err.to_string().contains("game_run"));
        let stop = call(&p, &mut active, "game_stop", &json!({}))?;
        assert_eq!(stop, json!({"closed": false}));
        assert!(call(&p, &mut active, "game_route", &json!({})).is_err());
        Ok(())
    }

    #[test]
    fn game_run_requires_dist() -> Result<()> {
        let (_dir, p) = temp_project();
        let mut active = None;
        let err = call(&p, &mut active, "game_run", &json!({})).unwrap_err();
        assert!(err.to_string().contains("dist/index.html"));
        Ok(())
    }

    #[test]
    fn renderer_and_viewport_validation() {
        assert_eq!(require_renderer(None).unwrap(), "auto");
        assert_eq!(require_renderer(Some("webgl2")).unwrap(), "webgl2");
        assert!(require_renderer(Some("metal")).is_err());
        assert_eq!(optional_viewport(None, 960).unwrap(), 960);
        assert!(optional_viewport(Some(&json!(0)), 960).is_err());
        assert!(optional_viewport(Some(&json!(4097)), 960).is_err());
        assert!(optional_viewport(Some(&json!(-1)), 960).is_err());
    }

    #[test]
    fn launch_url_shapes() {
        assert_eq!(
            launch_url("http://127.0.0.1:9", "auto", false, true),
            "http://127.0.0.1:9/"
        );
        assert_eq!(
            launch_url("http://127.0.0.1:9/", "webgpu", true, false),
            "http://127.0.0.1:9/?paused&renderer=webgpu&trace=1"
        );
    }

    #[test]
    fn sha256_stable() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn session_status_matching_stale_unknown() {
        assert_eq!(session_status("abc", None), "unknown");
        assert_eq!(session_status("abc", Some("abc")), "matching");
        assert_eq!(session_status("abc", Some("def")), "stale");
    }

    #[test]
    fn revision_report_session_fields_for_engine() -> Result<()> {
        let (_dir, p) = temp_project();
        p.write("scene.json", br#"{"version":1}"#)?;
        let source = crate::rust_export::revision(&p)?;

        let unknown = revision_report(&p, Mode::Engine, None)?;
        assert_eq!(unknown["source"], json!(source));
        assert_eq!(unknown["build"], Value::Null);
        assert_eq!(unknown["buildStatus"], json!("unknown"));
        assert_eq!(unknown["sessionBuild"], Value::Null);
        assert_eq!(unknown["sessionStatus"], json!("unknown"));

        p.write("dist/author-revision.txt", format!("{source}\n").as_bytes())?;
        let matching = revision_report(&p, Mode::Engine, Some(source.as_str()))?;
        assert_eq!(matching["buildStatus"], json!("matching"));
        assert_eq!(matching["sessionBuild"], json!(source));
        assert_eq!(matching["sessionStatus"], json!("matching"));

        p.write("Cargo.toml", b"[package]\nname=\"t\"\nversion=\"0.1.0\"\n")?;
        let stale_source = crate::rust_export::revision(&p)?;
        assert_ne!(stale_source, source);
        let stale = revision_report(&p, Mode::Engine, Some(source.as_str()))?;
        assert_eq!(stale["source"], json!(stale_source));
        assert_eq!(stale["buildStatus"], json!("stale"));
        assert_eq!(stale["sessionBuild"], json!(source));
        assert_eq!(stale["sessionStatus"], json!("stale"));

        let two_d = revision_report(&p, Mode::Game2d, Some(source.as_str()))?;
        assert!(two_d.get("sessionStatus").is_none());
        assert!(two_d.get("sessionBuild").is_none());

        let disk = call(&p, &mut None, "game_revision", &json!({}))?;
        assert_eq!(disk["source"], json!(stale_source));
        assert!(disk.get("sessionStatus").is_none());
        Ok(())
    }
}
