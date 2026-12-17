//! Render authored `ui.json` panels via the trusted SDK `engine-ui` GPU example
//! (port of `tools/ui-snapshot.mjs`). Validates layout data only; does not run
//! project game code.

use crate::common::{pretty, sdk, source_path};
use crate::project::Project;
use anyhow::{bail, ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

const DEFAULT_WIDTH: u32 = 1280;
const DEFAULT_HEIGHT: u32 = 720;
const PNG_SIG: &[u8] = b"\x89PNG\r\n\x1a\n";
const MAX_PROC_TAIL: usize = 5_000;

/// MCP / CLI handler. Requires `state`; optional `width` and `height` (1..=4096).
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let state = parse_state(args)?;
    let width = parse_dimension(args.get("width"), DEFAULT_WIDTH)?;
    let height = parse_dimension(args.get("height"), DEFAULT_HEIGHT)?;

    source_path("ui.json")?;
    let layout = p.read("ui.json")?;
    ensure!(
        serde_json::from_slice::<Value>(&layout)
            .with_context(|| "ui.json must be valid JSON")?
            .is_object(),
        "ui.json must be an object"
    );

    let engine = sdk(p)?;
    let temp = tempfile::tempdir().context("ui snapshot tempdir")?;
    let paths = stage_inputs(temp.path(), &layout, state)?;
    render_gpu(&engine, &paths, width, height)?;

    let png = fs::read(&paths.output).context("read ui snapshot PNG")?;
    verify_png(&png, width, height)?;
    Ok(image_response(&png))
}

struct StagePaths {
    layout: PathBuf,
    state: PathBuf,
    output: PathBuf,
}

fn stage_inputs(dir: &Path, layout: &[u8], state: &Value) -> Result<StagePaths> {
    let paths = StagePaths {
        layout: dir.join("ui.json"),
        state: dir.join("state.json"),
        output: dir.join("preview.png"),
    };
    fs::write(&paths.layout, layout).context("stage ui.json")?;
    fs::write(&paths.state, pretty(state)?).context("stage state.json")?;
    Ok(paths)
}

fn render_gpu(engine: &Path, paths: &StagePaths, width: u32, height: u32) -> Result<()> {
    let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".into());
    let output = Command::new(&cargo)
        .args([
            "run",
            "--quiet",
            "--locked",
            "-p",
            "engine-ui",
            "--example",
            "ui_snapshot",
            "--",
        ])
        .arg(&paths.layout)
        .arg(&paths.state)
        .arg(width.to_string())
        .arg(height.to_string())
        .arg(&paths.output)
        .current_dir(engine)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .with_context(|| format!("spawn {cargo} ui_snapshot"))?;
    ensure!(
        output.status.success(),
        "{}",
        cargo_failure(&cargo, &output)
    );
    Ok(())
}

fn cargo_failure(program: &str, output: &Output) -> String {
    let mut detail = String::from_utf8_lossy(&output.stderr).into_owned();
    if detail.trim().is_empty() {
        detail = String::from_utf8_lossy(&output.stdout).into_owned();
    }
    if detail.len() > MAX_PROC_TAIL {
        detail = detail[detail.len() - MAX_PROC_TAIL..].to_string();
    }
    format!(
        "{program} exited {:?}\n{detail}",
        output.status.code().unwrap_or(-1)
    )
}

fn parse_state(args: &Value) -> Result<&Value> {
    let state = args
        .get("state")
        .filter(|v| v.is_object())
        .context("Expected a state object")?;
    ensure!(!state.is_array(), "Expected a state object");
    Ok(state)
}

fn parse_dimension(value: Option<&Value>, default: u32) -> Result<u32> {
    match value {
        None => Ok(default),
        Some(Value::Number(n)) => {
            let f = n
                .as_f64()
                .filter(|v| v.is_finite())
                .context("Dimensions must be integers from 1 to 4096")?;
            ensure!(
                f.fract() == 0.0 && (1.0..=4096.0).contains(&f),
                "Dimensions must be integers from 1 to 4096"
            );
            Ok(f as u32)
        }
        Some(_) => bail!("Dimensions must be integers from 1 to 4096"),
    }
}

fn verify_png(bytes: &[u8], width: u32, height: u32) -> Result<()> {
    ensure!(
        bytes.len() >= 24 && bytes.starts_with(PNG_SIG),
        "ui snapshot output is not PNG"
    );
    ensure!(&bytes[12..16] == b"IHDR", "ui snapshot PNG missing IHDR");
    let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    ensure!(
        w == width && h == height,
        "ui snapshot size {w}x{h}, expected {width}x{height}"
    );
    Ok(())
}

fn image_response(png: &[u8]) -> Value {
    json!({
        "content": [{
            "type": "image",
            "mimeType": "image/png",
            "data": STANDARD.encode(png),
        }]
    })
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

    fn png_header(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::from(PNG_SIG);
        bytes.extend_from_slice(&13u32.to_be_bytes());
        bytes.extend_from_slice(b"IHDR");
        bytes.extend_from_slice(&width.to_be_bytes());
        bytes.extend_from_slice(&height.to_be_bytes());
        bytes
    }

    #[test]
    fn state_must_be_object() {
        assert!(parse_state(&json!({"state": {"hud": {}}})).is_ok());
        assert!(parse_state(&json!({})).is_err());
        assert!(parse_state(&json!({"state": []})).is_err());
        assert!(parse_state(&json!({"state": "x"})).is_err());
    }

    #[test]
    fn dimensions_bounded_integers() {
        assert_eq!(parse_dimension(None, 720).unwrap(), 720);
        assert_eq!(parse_dimension(Some(&json!(390)), 720).unwrap(), 390);
        assert_eq!(parse_dimension(Some(&json!(4096)), 720).unwrap(), 4096);
        assert!(parse_dimension(Some(&json!(0)), 720).is_err());
        assert!(parse_dimension(Some(&json!(4097)), 720).is_err());
        assert!(parse_dimension(Some(&json!(1280.5)), 720).is_err());
        assert!(parse_dimension(Some(&json!("720")), 720).is_err());
    }

    #[test]
    fn stages_isolated_json_inputs() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let layout = br#"{"version":1,"panels":[]}"#;
        let state = json!({"hud": {"title": "t"}});
        let paths = stage_inputs(dir.path(), layout, &state)?;
        assert_eq!(fs::read(&paths.layout)?, layout);
        let stored: Value = serde_json::from_slice(&fs::read(&paths.state)?)?;
        assert_eq!(stored, state);
        assert_eq!(paths.output, dir.path().join("preview.png"));
        Ok(())
    }

    #[test]
    fn verify_png_checks_magic_and_size() {
        let ok = png_header(390, 844);
        assert!(verify_png(&ok, 390, 844).is_ok());
        assert!(verify_png(&ok, 1280, 720).is_err());
        assert!(verify_png(b"not-png", 390, 844).is_err());
        assert!(verify_png(PNG_SIG, 390, 844).is_err());
    }

    #[test]
    fn image_response_shape() {
        let png = b"\x89PNG\r\n\x1a\n\x00";
        let out = image_response(png);
        let item = &out["content"][0];
        assert_eq!(item["type"], "image");
        assert_eq!(item["mimeType"], "image/png");
        assert_eq!(item["data"], json!(STANDARD.encode(png)));
    }

    #[test]
    fn ui_json_source_path_allows_project_root_file() {
        source_path("ui.json").unwrap();
    }

    #[test]
    #[ignore = "requires SDK checkout, Cargo, and a GPU adapter"]
    fn gpu_renders_relay_layout() -> Result<()> {
        let (_dir, project) = temp_project();
        project.write("ui.json", include_bytes!("../../../examples/relay/ui.json"))?;
        let state: Value = serde_json::from_slice(include_bytes!(
            "../../../crates/ui/examples/relay-state.json"
        ))?;
        let out = run(
            &project,
            &json!({
                "state": state,
                "width": 390,
                "height": 844,
            }),
        )?;
        let data = out["content"][0]["data"].as_str().context("image data")?;
        let png = STANDARD.decode(data).context("decode image")?;
        verify_png(&png, 390, 844)?;
        assert!(png.len() > 64);
        Ok(())
    }
}
