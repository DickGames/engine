//! `project.2d.json` schema and ID checks (port of `tools/project2d.mjs`).

use anyhow::{anyhow, bail, Result};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

const PROJECT_REL: &str = "project.2d.json";
const RENDERERS: &[&str] = &["canvas", "webgl2", "webgpu"];
const DIM_MIN: u32 = 1;
const DIM_MAX: u32 = 16384;

/// Authoring manifest root (`project.2d.json`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub version: u32,
    pub id: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub renderer: String,
    pub entry: String,
    pub start: String,
    pub scenes: BTreeMap<String, String>,
    pub assets: BTreeMap<String, String>,
}

/// Lowercase id matching `/^[a-z][a-z0-9_-]*$/` (shared with scenes).
pub fn valid_id(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if c.is_ascii_lowercase() => {}
        _ => return false,
    }
    chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

impl Manifest {
    /// Schema and path rules without touching the filesystem.
    pub fn validate(&self) -> Result<()> {
        if self.version != 1 {
            bail!("project.2d.json version must be 1");
        }
        require_id(&self.id, "project.2d.json id")?;
        if self.title.is_empty() {
            bail!("project.2d.json title must be a non-empty string");
        }
        require_dim(self.width, "project.2d.json width")?;
        require_dim(self.height, "project.2d.json height")?;
        require_rel_path(&self.entry, "project.2d.json entry")?;
        if !(self.entry.ends_with(".mjs") || self.entry.ends_with(".ts")) {
            bail!("project.2d.json entry must end with .mjs or .ts");
        }
        if !RENDERERS.contains(&self.renderer.as_str()) {
            bail!("project.2d.json renderer must be canvas, webgl2, or webgpu");
        }

        let mut paths = Vec::with_capacity(1 + self.scenes.len() + self.assets.len());
        paths.push(self.entry.as_str());

        for (key, value) in &self.scenes {
            require_id(key, "project.2d.json scenes key")?;
            require_rel_path(value, &format!("project.2d.json scenes.{key}"))?;
            paths.push(value.as_str());
        }
        for (key, value) in &self.assets {
            require_id(key, "project.2d.json assets key")?;
            require_rel_path(value, &format!("project.2d.json assets.{key}"))?;
            paths.push(value.as_str());
        }

        require_id(&self.start, "project.2d.json start")?;
        if !self.scenes.contains_key(&self.start) {
            bail!("project.2d.json start must name a scene");
        }

        let mut seen = BTreeSet::new();
        for rel in paths {
            if !seen.insert(rel) {
                bail!("project.2d.json duplicate path: {rel}");
            }
        }
        Ok(())
    }

    /// Read, parse, validate, and confirm every referenced path is a regular file.
    pub fn load(project: &crate::project::Project) -> Result<Self> {
        let bytes = match project.read(PROJECT_REL) {
            Ok(bytes) => bytes,
            Err(err) => {
                if project
                    .resolve(PROJECT_REL)
                    .map(|p| !p.exists())
                    .unwrap_or(false)
                {
                    bail!("Missing project.2d.json");
                }
                return Err(err);
            }
        };
        let manifest: Self = serde_json::from_slice(&bytes).map_err(|e| {
            if e.is_syntax() {
                anyhow!("project.2d.json is not valid JSON")
            } else {
                anyhow!(e)
            }
        })?;
        manifest.validate()?;
        assert_regular_file(project, &manifest.entry)?;
        for rel in manifest.scenes.values() {
            assert_regular_file(project, rel)?;
        }
        for rel in manifest.assets.values() {
            assert_regular_file(project, rel)?;
        }
        Ok(manifest)
    }
}

fn require_id(id: &str, label: &str) -> Result<()> {
    if !valid_id(id) {
        bail!("{label}: expected lowercase id matching /^[a-z][a-z0-9_-]*$/");
    }
    Ok(())
}

fn require_dim(n: u32, label: &str) -> Result<()> {
    if !(DIM_MIN..=DIM_MAX).contains(&n) {
        bail!("{label}: expected integer from 1 to 16384");
    }
    Ok(())
}

fn require_rel_path(path: &str, label: &str) -> Result<()> {
    if path.is_empty() {
        bail!("{label}: expected a project-relative path");
    }
    if Path::new(path).is_absolute()
        || path.contains('\\')
        || path.contains(':')
        || path.contains('\0')
    {
        bail!("{label}: path must be a safe relative path");
    }
    if path == "." || path == ".." || path.starts_with('/') {
        bail!("{label}: path must be a safe relative path");
    }
    for segment in path.split('/') {
        if [".engine-cache", "dist", "node_modules", ".git"]
            .iter()
            .any(|name| segment.eq_ignore_ascii_case(name))
        {
            bail!("{label}: reserved project path");
        }
        if segment == ".." {
            bail!("{label}: path must not contain ..");
        }
        if segment.is_empty() || segment == "." {
            bail!("{label}: path must be a safe relative path");
        }
    }
    Ok(())
}

fn assert_regular_file(project: &crate::project::Project, rel: &str) -> Result<()> {
    let abs = project.resolve(rel)?;
    let meta = std::fs::symlink_metadata(&abs).map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            anyhow!("Missing file: {rel}")
        } else {
            anyhow!(e).context(format!("stat {rel}"))
        }
    })?;
    if meta.file_type().is_symlink() {
        bail!("Symlinks are unsupported: {rel}");
    }
    if !meta.is_file() {
        bail!("Expected a regular file: {rel}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Project;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::symlink;
    use std::path::Path;
    use tempfile::tempdir;

    fn sample() -> Manifest {
        Manifest {
            version: 1,
            id: "harbor".into(),
            title: "Harbor".into(),
            width: 640,
            height: 360,
            entry: "main.mjs".into(),
            renderer: "canvas".into(),
            scenes: BTreeMap::from([("port".into(), "port.scene.json".into())]),
            start: "port".into(),
            assets: BTreeMap::from([("hero".into(), "hero.png".into())]),
        }
    }

    fn sample_json(extra: &str) -> String {
        let mut body = r#"{
  "version": 1,
  "id": "harbor",
  "title": "Harbor",
  "width": 640,
  "height": 360,
  "entry": "main.mjs",
  "renderer": "canvas",
  "scenes": { "port": "port.scene.json" },
  "start": "port",
  "assets": { "hero": "hero.png" }
}"#
        .to_string();
        if !extra.is_empty() {
            body.insert_str(body.rfind('}').unwrap(), &format!(",{extra}"));
        }
        body
    }

    fn write_fixture(root: &Path, doc: &str) {
        fs::write(root.join(PROJECT_REL), doc).unwrap();
        fs::write(root.join("main.mjs"), "export {};\n").unwrap();
        fs::write(root.join("port.scene.json"), "{}\n").unwrap();
        fs::write(root.join("hero.png"), "png\n").unwrap();
    }

    #[test]
    fn valid_id_matches_js_contract() {
        assert!(valid_id("harbor"));
        assert!(valid_id("a"));
        assert!(valid_id("port_1"));
        assert!(valid_id("scene-2"));
        assert!(!valid_id(""));
        assert!(!valid_id("Harbor"));
        assert!(!valid_id("9bad"));
        assert!(!valid_id("_x"));
        assert!(!valid_id("a.b"));
    }

    #[test]
    fn validate_accepts_authoring_contract() {
        let mut doc = sample();
        doc.entry = "src/game.ts".into();
        doc.renderer = "webgl2".into();
        doc.validate().unwrap();
    }

    #[test]
    fn validate_rejects_invalid_fields() {
        let mut doc = sample();
        doc.version = 2;
        assert!(doc
            .validate()
            .unwrap_err()
            .to_string()
            .contains("version must be 1"));

        doc = sample();
        doc.id = "Harbor".into();
        assert!(doc
            .validate()
            .unwrap_err()
            .to_string()
            .contains("project.2d.json id"));

        doc = sample();
        doc.width = 0;
        assert!(doc.validate().unwrap_err().to_string().contains("width"));

        doc = sample();
        doc.height = 20000;
        assert!(doc.validate().unwrap_err().to_string().contains("height"));

        doc = sample();
        doc.entry = "main.js".into();
        assert!(doc
            .validate()
            .unwrap_err()
            .to_string()
            .contains(".mjs or .ts"));

        doc = sample();
        doc.renderer = "webgl".into();
        assert!(doc.validate().unwrap_err().to_string().contains("renderer"));

        doc = sample();
        doc.scenes = BTreeMap::from([("badKey".into(), "a.json".into())]);
        assert!(doc
            .validate()
            .unwrap_err()
            .to_string()
            .contains("scenes key"));

        doc = sample();
        doc.assets = BTreeMap::from([("9bad".into(), "a.png".into())]);
        assert!(doc
            .validate()
            .unwrap_err()
            .to_string()
            .contains("assets key"));

        doc = sample();
        doc.entry = "../evil.mjs".into();
        assert!(doc
            .validate()
            .unwrap_err()
            .to_string()
            .contains("must not contain .."));

        doc = sample();
        doc.start = "missing".into();
        assert!(doc
            .validate()
            .unwrap_err()
            .to_string()
            .contains("start must name a scene"));

        doc = sample();
        doc.assets = BTreeMap::from([("hero".into(), "main.mjs".into())]);
        assert!(doc
            .validate()
            .unwrap_err()
            .to_string()
            .contains("duplicate path"));
    }

    #[test]
    fn deserialize_rejects_unknown_keys() {
        let err = serde_json::from_str::<Manifest>(&sample_json(r#""extra":true"#))
            .unwrap_err()
            .to_string();
        assert!(err.contains("unknown field") || err.contains("extra"));
    }

    #[test]
    fn load_reads_valid_project_and_ts_entry() {
        let dir = tempdir().unwrap();
        write_fixture(dir.path(), &sample_json(""));
        let project = Project::open(dir.path()).unwrap();
        assert_eq!(Manifest::load(&project).unwrap(), sample());

        fs::write(dir.path().join("alt.ts"), "export {};\n").unwrap();
        let mut ts = sample();
        ts.entry = "alt.ts".into();
        ts.renderer = "webgpu".into();
        ts.assets.clear();
        fs::write(
            dir.path().join(PROJECT_REL),
            serde_json::to_string(&serde_json::json!({
                "version": 1,
                "id": "harbor",
                "title": "Harbor",
                "width": 640,
                "height": 360,
                "entry": "alt.ts",
                "renderer": "webgpu",
                "scenes": { "port": "port.scene.json" },
                "start": "port",
                "assets": {}
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(Manifest::load(&project).unwrap(), ts);
    }

    #[test]
    fn load_rejects_missing_referenced_file_and_manifest() {
        let dir = tempdir().unwrap();
        write_fixture(dir.path(), &sample_json(""));
        fs::remove_file(dir.path().join("port.scene.json")).unwrap();
        let project = Project::open(dir.path()).unwrap();
        let err = Manifest::load(&project).unwrap_err().to_string();
        assert!(err.contains("Missing file: port.scene.json"));

        let dir2 = tempdir().unwrap();
        let project2 = Project::open(dir2.path()).unwrap();
        let err2 = Manifest::load(&project2).unwrap_err().to_string();
        assert!(err2.contains("Missing project.2d.json"));
    }

    #[test]
    #[cfg(unix)]
    fn load_rejects_symlinks_and_escape_paths() {
        let dir = tempdir().unwrap();
        write_fixture(dir.path(), &sample_json(""));
        let outside = tempdir().unwrap();
        fs::write(outside.path().join("secret.txt"), "secret\n").unwrap();
        symlink(
            outside.path().join("secret.txt"),
            dir.path().join("leak.png"),
        )
        .unwrap();
        fs::write(
            dir.path().join(PROJECT_REL),
            serde_json::to_string(&serde_json::json!({
                "version": 1,
                "id": "harbor",
                "title": "Harbor",
                "width": 640,
                "height": 360,
                "entry": "main.mjs",
                "renderer": "canvas",
                "scenes": { "port": "port.scene.json" },
                "start": "port",
                "assets": { "hero": "leak.png" }
            }))
            .unwrap(),
        )
        .unwrap();
        let project = Project::open(dir.path()).unwrap();
        let err = Manifest::load(&project).unwrap_err().to_string();
        assert!(
            err.contains("Symlinks are unsupported") || err.contains("symlink"),
            "{err}"
        );

        fs::write(
            dir.path().join(PROJECT_REL),
            serde_json::to_string(&serde_json::json!({
                "version": 1,
                "id": "harbor",
                "title": "Harbor",
                "width": 640,
                "height": 360,
                "entry": "../main.mjs",
                "renderer": "canvas",
                "scenes": { "port": "port.scene.json" },
                "start": "port",
                "assets": { "hero": "hero.png" }
            }))
            .unwrap(),
        )
        .unwrap();
        let err2 = Manifest::load(&project).unwrap_err().to_string();
        assert!(err2.contains("must not contain .."));
    }
}

#[test]
fn protects_reserved_project_data() {
    for path in [
        ".engine-cache/mauri.lock",
        "DIST/index.html",
        "src/.git/config",
        "node_modules/p.mjs",
    ] {
        assert!(require_rel_path(path, "file").is_err());
    }
}
