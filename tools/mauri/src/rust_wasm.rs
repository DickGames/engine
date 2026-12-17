//! Cargo + wasm-bindgen pipeline for wasm32 game cdylibs and the SDK viewer.
//!
//! Lead owns staging, static assets, loader, scene wiring and call sites.
//! This module only builds Rust cdylibs and emits JS glue into `stage`.

use crate::common;
use crate::project::Project;
use anyhow::{anyhow, bail, Context, Result};
use serde_json::{json, Value};
use std::env;
use std::ffi::OsString;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

const WASM_TARGET: &str = "wasm32-unknown-unknown";
const TOOLCHAIN: &str = "+stable";
const VIEWER_PACKAGE: &str = "engine-viewer";
const VIEWER_OUT: &str = "game_viewer";
const GAME_OUT: &str = "game";
const BINDGEN_HINT: &str =
    "Install with: cargo +stable install wasm-bindgen-cli --version 0.2.108 --locked";
const TARGET_HINT: &str =
    "Install with: rustup target add wasm32-unknown-unknown --toolchain stable";
const CARGO_HINT: &str = "Install Rust stable (rustup) or set CARGO to a cargo executable on PATH";

/// Build the project's wasm32 cdylib into `stage` as `game`.
///
/// When `hybrid` is false, also build the SDK `engine-viewer` cdylib into
/// `stage` as `game_viewer`, matching `web/build.mjs` profiles.
pub fn compile(p: &Project, stage: &Path, hybrid: bool) -> Result<()> {
    let tools = Tools::resolve()?;
    ensure_wasm_target(&tools)?;
    fs::create_dir_all(stage).with_context(|| format!("create stage {}", stage.display()))?;

    let root = p.root();
    let manifest = root.join("Cargo.toml");
    if !manifest.is_file() {
        bail!(
            "missing Cargo.toml at {}; Rust games need an explicit manifest",
            manifest.display()
        );
    }

    let meta = cargo_metadata(&tools, root, &manifest)?;
    let cdylib = find_cdylib(&meta, &manifest)?;
    let artifact = meta
        .target_directory
        .join(WASM_TARGET)
        .join("release")
        .join(wasm_artifact_name(&cdylib));

    cargo_build_game(&tools, root, &manifest)?;
    if !artifact.is_file() {
        bail!(
            "expected wasm artifact missing after build: {}",
            artifact.display()
        );
    }
    wasm_bindgen(&tools, root, stage, GAME_OUT, &artifact)?;

    if !hybrid {
        let sdk = common::sdk(p)?;
        let sdk_manifest = sdk.join("Cargo.toml");
        if !sdk_manifest.is_file() {
            bail!(
                "SDK Cargo.toml missing at {}; set MAURI_SDK to the Engine checkout",
                sdk_manifest.display()
            );
        }
        let profile = viewer_profile()?;
        cargo_build_viewer(&tools, &sdk, &sdk_manifest, &profile)?;
        let sdk_meta = cargo_metadata(&tools, &sdk, &sdk_manifest)?;
        let viewer = sdk_meta
            .target_directory
            .join(WASM_TARGET)
            .join(&profile)
            .join(format!("{VIEWER_OUT}.wasm"));
        if !viewer.is_file() {
            bail!(
                "expected viewer wasm missing after build: {}",
                viewer.display()
            );
        }
        wasm_bindgen(&tools, &sdk, stage, VIEWER_OUT, &viewer)?;
    }

    Ok(())
}

/// Run `cargo test` for the game crate; returns `{ "passed": true }` on success.
pub fn test(p: &Project) -> Result<Value> {
    let tools = Tools::resolve_cargo()?;
    let manifest = p.root().join("Cargo.toml");
    if !manifest.is_file() {
        bail!(
            "missing Cargo.toml at {}; cannot run cargo test",
            manifest.display()
        );
    }
    let mut cmd = Command::new(&tools.cargo);
    cmd.arg("test")
        .arg("--manifest-path")
        .arg(&manifest)
        .current_dir(p.root());
    apply_env(&mut cmd, &tools);
    run_status(&mut cmd, "cargo test")
        .with_context(|| format!("cargo test failed for {}", manifest.display()))?;
    Ok(json!({ "passed": true }))
}

struct Tools {
    cargo: PathBuf,
    wasm_bindgen: PathBuf,
    path: OsString,
}

impl Tools {
    fn resolve() -> Result<Self> {
        let tools = Self::resolve_cargo()?;
        check_tool(
            &tools,
            &tools.wasm_bindgen,
            &["--version"],
            "wasm-bindgen",
            BINDGEN_HINT,
        )?;
        Ok(tools)
    }

    fn resolve_cargo() -> Result<Self> {
        let path = cargo_path_env();
        let cargo = tool_from_env("CARGO", "cargo");
        let wasm_bindgen = tool_from_env("WASM_BINDGEN", "wasm-bindgen");
        let tools = Self {
            cargo: PathBuf::from(&cargo),
            wasm_bindgen: PathBuf::from(&wasm_bindgen),
            path,
        };
        check_tool(&tools, &tools.cargo, &["--version"], "cargo", CARGO_HINT)?;
        Ok(tools)
    }
}

struct Metadata {
    target_directory: PathBuf,
    packages: Vec<Package>,
}

struct Package {
    manifest_path: PathBuf,
    targets: Vec<Target>,
}

struct Target {
    name: String,
    crate_types: Vec<String>,
}

fn cargo_metadata(tools: &Tools, cwd: &Path, manifest: &Path) -> Result<Metadata> {
    let mut cmd = Command::new(&tools.cargo);
    cmd.args([
        TOOLCHAIN,
        "metadata",
        "--no-deps",
        "--format-version",
        "1",
        "--manifest-path",
    ])
    .arg(manifest)
    .current_dir(cwd);
    apply_env(&mut cmd, tools);
    let out = run_status(&mut cmd, "cargo metadata")?;
    let text = String::from_utf8(out.stdout).context("cargo metadata stdout utf-8")?;
    parse_metadata(&text).context("parse cargo metadata JSON")
}

fn cargo_build_game(tools: &Tools, cwd: &Path, manifest: &Path) -> Result<()> {
    let mut cmd = Command::new(&tools.cargo);
    cmd.args([
        TOOLCHAIN,
        "build",
        "--release",
        "--target",
        WASM_TARGET,
        "--manifest-path",
    ])
    .arg(manifest)
    .current_dir(cwd);
    apply_env(&mut cmd, tools);
    run_status(&mut cmd, "cargo build (game)").map(|_| ())
}

fn cargo_build_viewer(tools: &Tools, sdk: &Path, manifest: &Path, profile: &str) -> Result<()> {
    let mut cmd = Command::new(&tools.cargo);
    cmd.args([
        TOOLCHAIN,
        "build",
        "--locked",
        "--profile",
        profile,
        "--target",
        WASM_TARGET,
        "-p",
        VIEWER_PACKAGE,
        "--lib",
        "--no-default-features",
        "--manifest-path",
    ])
    .arg(manifest)
    .current_dir(sdk);
    apply_env(&mut cmd, tools);
    run_status(&mut cmd, "cargo build (viewer)").map(|_| ())
}

fn wasm_bindgen(
    tools: &Tools,
    cwd: &Path,
    stage: &Path,
    out_name: &str,
    wasm: &Path,
) -> Result<()> {
    let mut cmd = Command::new(&tools.wasm_bindgen);
    cmd.args(["--target", "web", "--out-dir"])
        .arg(stage)
        .args(["--out-name", out_name])
        .arg(wasm)
        .current_dir(cwd);
    apply_env(&mut cmd, tools);
    run_status(&mut cmd, "wasm-bindgen")
        .map(|_| ())
        .with_context(|| {
            format!(
                "wasm-bindgen failed for {} ({BINDGEN_HINT})",
                wasm.display()
            )
        })
}

fn ensure_wasm_target(tools: &Tools) -> Result<()> {
    let rustup = tool_from_env("RUSTUP", "rustup");
    let mut cmd = Command::new(&rustup);
    cmd.args(["target", "list", "--installed", "--toolchain", "stable"]);
    apply_env(&mut cmd, tools);
    let out = match run_status(&mut cmd, "rustup target list") {
        Ok(out) => out,
        Err(err) => {
            bail!(
                "wasm32 target check failed ({err}); {TARGET_HINT}. \
                 Set RUSTUP if rustup is not on PATH."
            );
        }
    };
    let listed = String::from_utf8_lossy(&out.stdout);
    if listed.lines().any(|line| line.trim() == WASM_TARGET) {
        return Ok(());
    }
    bail!("missing Rust target {WASM_TARGET}. {TARGET_HINT}");
}

fn viewer_profile() -> Result<String> {
    match env::var("ENGINE_VIEWER_PROFILE") {
        Ok(value) => {
            if value == "release" || value == "web-viewer" {
                Ok(value)
            } else {
                bail!("ENGINE_VIEWER_PROFILE must be release or web-viewer");
            }
        }
        Err(_) => Ok("web-viewer".into()),
    }
}

fn find_cdylib(meta: &Metadata, manifest: &Path) -> Result<String> {
    let package = meta
        .packages
        .iter()
        .find(|pkg| same_path(&pkg.manifest_path, manifest))
        .ok_or_else(|| {
            anyhow!(
                "cargo metadata has no package for manifest {}",
                manifest.display()
            )
        })?;
    let target = package
        .targets
        .iter()
        .find(|t| t.crate_types.iter().any(|c| c == "cdylib"))
        .ok_or_else(|| anyhow!("Project must have a Rust cdylib game target"))?;
    Ok(target.name.clone())
}

fn parse_metadata(text: &str) -> Result<Metadata> {
    let value: Value = serde_json::from_str(text)?;
    let target_directory = value
        .get("target_directory")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .ok_or_else(|| anyhow!("metadata missing target_directory"))?;
    let packages = value
        .get("packages")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("metadata missing packages"))?
        .iter()
        .map(parse_package)
        .collect::<Result<Vec<_>>>()?;
    Ok(Metadata {
        target_directory,
        packages,
    })
}

fn parse_package(value: &Value) -> Result<Package> {
    let manifest_path = value
        .get("manifest_path")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .ok_or_else(|| anyhow!("package missing manifest_path"))?;
    let targets = value
        .get("targets")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("package missing targets"))?
        .iter()
        .map(parse_target)
        .collect::<Result<Vec<_>>>()?;
    Ok(Package {
        manifest_path,
        targets,
    })
}

fn parse_target(value: &Value) -> Result<Target> {
    let name = value
        .get("name")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("target missing name"))?
        .to_string();
    let crate_types = value
        .get("crate_types")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("target missing crate_types"))?
        .iter()
        .map(|v| {
            v.as_str()
                .map(str::to_string)
                .ok_or_else(|| anyhow!("crate_types entry must be a string"))
        })
        .collect::<Result<Vec<_>>>()?;
    Ok(Target { name, crate_types })
}

fn wasm_artifact_name(cdylib_name: &str) -> String {
    format!("{}.wasm", cdylib_name.replace('-', "_"))
}

fn same_path(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(left), Ok(right)) => left == right,
        _ => a == b,
    }
}

fn tool_from_env(key: &str, default: &str) -> String {
    env::var(key).unwrap_or_else(|_| default.to_string())
}

fn cargo_path_env() -> OsString {
    let mut entries = Vec::new();
    if let Some(home) = env::var_os("CARGO_HOME")
        .map(PathBuf::from)
        .or_else(|| env::var_os("HOME").map(|h| PathBuf::from(h).join(".cargo")))
    {
        entries.push(home.join("bin"));
    }
    if let Some(existing) = env::var_os("PATH") {
        entries.extend(env::split_paths(&existing));
    }
    env::join_paths(entries).unwrap_or_else(|_| env::var_os("PATH").unwrap_or_default())
}

fn apply_env(cmd: &mut Command, tools: &Tools) {
    cmd.env("PATH", &tools.path);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
}

fn check_tool(tools: &Tools, program: &Path, args: &[&str], label: &str, hint: &str) -> Result<()> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    apply_env(&mut cmd, tools);
    match cmd.output() {
        Ok(out) if out.status.success() => Ok(()),
        Ok(out) => {
            let detail = tail_text(&out.stderr, &out.stdout);
            bail!(
                "{label} at {} exited with status {}{detail}. {hint}",
                program.display(),
                status_code(&out),
            );
        }
        Err(err) => bail!(
            "{label} executable {:?} is missing or not runnable ({err}). {hint}",
            program
        ),
    }
}

fn run_status(cmd: &mut Command, label: &str) -> Result<Output> {
    let out = cmd.output().with_context(|| format!("spawn {label}"))?;
    if out.status.success() {
        return Ok(out);
    }
    let detail = tail_text(&out.stderr, &out.stdout);
    bail!("{label} exited with status {}{detail}", status_code(&out));
}

fn status_code(out: &Output) -> String {
    out.status
        .code()
        .map(|c| c.to_string())
        .unwrap_or_else(|| "signal".into())
}

fn tail_text(stderr: &[u8], stdout: &[u8]) -> String {
    let err = String::from_utf8_lossy(stderr);
    let out = String::from_utf8_lossy(stdout);
    let body = if !err.trim().is_empty() { err } else { out };
    let trimmed = body.trim();
    if trimmed.is_empty() {
        String::new()
    } else {
        let slice = if trimmed.len() > 5000 {
            &trimmed[trimmed.len() - 5000..]
        } else {
            trimmed
        };
        format!("\n{slice}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn wasm_artifact_name_rewrites_hyphens() {
        assert_eq!(wasm_artifact_name("blank-game"), "blank_game.wasm");
        assert_eq!(wasm_artifact_name("game_viewer"), "game_viewer.wasm");
    }

    #[test]
    fn viewer_profile_defaults_and_validates() {
        let key = "ENGINE_VIEWER_PROFILE";
        let previous = env::var_os(key);
        env::remove_var(key);
        assert_eq!(viewer_profile().unwrap(), "web-viewer");
        env::set_var(key, "release");
        assert_eq!(viewer_profile().unwrap(), "release");
        env::set_var(key, "debug");
        assert!(viewer_profile()
            .unwrap_err()
            .to_string()
            .contains("release or web-viewer"));
        match previous {
            Some(value) => env::set_var(key, value),
            None => env::remove_var(key),
        }
    }

    #[test]
    fn find_cdylib_reads_matching_package() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = dir.path().join("Cargo.toml");
        fs::write(&manifest, "[package]\nname=\"demo\"\n").unwrap();
        let meta = parse_metadata(
            &json!({
                "target_directory": dir.path().join("target").to_string_lossy(),
                "packages": [{
                    "manifest_path": manifest.to_string_lossy(),
                    "targets": [
                        {"name": "demo-bin", "crate_types": ["bin"]},
                        {"name": "demo-game", "crate_types": ["cdylib", "rlib"]}
                    ]
                }]
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(find_cdylib(&meta, &manifest).unwrap(), "demo-game");
    }

    #[test]
    fn find_cdylib_requires_cdylib_target() {
        let dir = tempfile::tempdir().unwrap();
        let manifest = dir.path().join("Cargo.toml");
        fs::write(&manifest, "[package]\nname=\"demo\"\n").unwrap();
        let meta = parse_metadata(
            &json!({
                "target_directory": "/tmp/target",
                "packages": [{
                    "manifest_path": manifest.to_string_lossy(),
                    "targets": [{"name": "demo", "crate_types": ["rlib"]}]
                }]
            })
            .to_string(),
        )
        .unwrap();
        let err = find_cdylib(&meta, &manifest).unwrap_err().to_string();
        assert!(err.contains("cdylib"), "{err}");
    }

    #[test]
    fn parse_metadata_rejects_incomplete_json() {
        assert!(parse_metadata("{}").is_err());
        assert!(parse_metadata(r#"{"target_directory":"/t"}"#).is_err());
    }

    #[test]
    fn tail_text_prefers_stderr_and_caps_length() {
        let big = "x".repeat(6000);
        let text = tail_text(big.as_bytes(), b"stdout-only");
        assert!(text.starts_with('\n'));
        assert!(text.len() <= 5001);
        assert_eq!(tail_text(b"", b" out "), "\nout");
        assert_eq!(tail_text(b"", b""), "");
    }
}
