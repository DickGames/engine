//! Atomic publish of a complete `dist/` tree from caller-provided file bytes.
//!
//! Stages under `.engine-cache`, swaps into place on success, and rolls back to
//! the previous owned export when the final rename fails. Ownership is tracked
//! by `.mauri-export`, which fingerprints published content. The caller holds
//! the project lock.

use anyhow::{anyhow, bail, Context, Result};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

const DIST: &str = "dist";
const MARKER: &str = ".mauri-export";
const CACHE_DIR: &str = ".engine-cache";
const RECOVERY_NAME: &str = "export-previous";
const MARKER_VERSION: u32 = 1;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct ExportMarker {
    version: u32,
    files: BTreeMap<String, String>,
}

/// Publish `files` as a complete `dist/` directory.
///
/// Keys are paths relative to `dist/` (for example `index.html`). `index.html`
/// is required. Existing nonempty `dist/` must be a prior Mauri export whose
/// on-disk content still matches the ownership marker fingerprint.
pub fn publish(project: &crate::project::Project, files: &BTreeMap<String, Vec<u8>>) -> Result<()> {
    validate_files(files)?;
    ensure_cache(project)?;
    recover_previous(project)?;
    assert_dist_replaceable(project)?;

    let cache = project.resolve(CACHE_DIR)?;
    let stage_dir = tempfile::Builder::new()
        .prefix("export-")
        .tempdir_in(&cache)
        .with_context(|| format!("stage tempfile in {}", cache.display()))?;
    let stage_name = stage_dir
        .path()
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| anyhow!("stage directory name is not utf-8"))?
        .to_string();
    if stage_name.contains('/') || stage_name.contains('\\') || stage_name == ".." {
        bail!("unsafe stage directory name");
    }
    let stage_rel = format!("{CACHE_DIR}/{stage_name}");

    write_stage(project, &stage_rel, files)?;
    write_marker(project, &stage_rel, files)?;

    let stage_path = stage_dir.keep();
    if let Err(err) = swap_into_dist(project, &stage_path) {
        let _ = fs::remove_dir_all(&stage_path);
        return Err(err);
    }
    Ok(())
}

fn validate_files(files: &BTreeMap<String, Vec<u8>>) -> Result<()> {
    if files.is_empty() {
        bail!("export file set must not be empty");
    }
    if !files.contains_key("index.html") {
        bail!("export requires index.html");
    }
    for rel in files.keys() {
        validate_dist_rel(rel)?;
        if rel == MARKER {
            bail!("caller must not supply {MARKER}");
        }
    }
    Ok(())
}

fn validate_dist_rel(rel: &str) -> Result<()> {
    if rel.is_empty() {
        bail!("expected a dist-relative path");
    }
    if rel.contains('\0') {
        bail!("path must not contain NUL");
    }
    if rel.contains(':') {
        bail!("path must not contain ':'");
    }
    if rel.contains('\\') {
        bail!("path must not contain '\\'");
    }
    if rel.starts_with('/') || Path::new(rel).is_absolute() {
        bail!("absolute paths are not allowed");
    }
    for segment in rel.split('/') {
        if segment.is_empty() {
            bail!("empty path segment");
        }
        if segment == "." || segment == ".." {
            bail!("path traversal is not allowed");
        }
    }
    Ok(())
}

fn ensure_cache(project: &crate::project::Project) -> Result<()> {
    let cache = project.root().join(CACHE_DIR);
    match fs::symlink_metadata(&cache) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                bail!("{CACHE_DIR} must not be a symlink");
            }
            if !meta.is_dir() {
                bail!("{CACHE_DIR} must be a directory");
            }
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            fs::create_dir(&cache).with_context(|| format!("create {}", cache.display()))?;
            let meta = fs::symlink_metadata(&cache)
                .with_context(|| format!("verify {}", cache.display()))?;
            if meta.file_type().is_symlink() || !meta.is_dir() {
                bail!("{CACHE_DIR} is not a safe directory");
            }
            Ok(())
        }
        Err(err) => Err(err).with_context(|| format!("stat {}", cache.display())),
    }
}

fn recovery_rel() -> String {
    format!("{CACHE_DIR}/{RECOVERY_NAME}")
}

/// After a crash that renamed `dist` away, restore the known recovery directory.
fn recover_previous(project: &crate::project::Project) -> Result<()> {
    let dist = project.resolve(DIST)?;
    let recovery = project.resolve(&recovery_rel())?;
    if path_exists(&dist)? {
        return Ok(());
    }
    if !path_exists(&recovery)? {
        return Ok(());
    }
    let meta =
        fs::symlink_metadata(&recovery).with_context(|| format!("stat {}", recovery.display()))?;
    if meta.file_type().is_symlink() {
        bail!("recovery path must not be a symlink");
    }
    if !meta.is_dir() {
        bail!("recovery path must be a directory");
    }
    if !is_owned_export(project, &recovery_rel())? {
        bail!("recovery directory is not a Mauri export");
    }
    fs::rename(&recovery, &dist)
        .with_context(|| format!("restore {} -> {}", recovery.display(), dist.display()))?;
    Ok(())
}

fn assert_dist_replaceable(project: &crate::project::Project) -> Result<()> {
    let dist = project.resolve(DIST)?;
    if !path_exists(&dist)? {
        return Ok(());
    }
    let meta = fs::symlink_metadata(&dist).with_context(|| format!("stat {}", dist.display()))?;
    if meta.file_type().is_symlink() {
        bail!("dist must not be a symlink");
    }
    if !meta.is_dir() {
        bail!("dist must be a directory");
    }

    let on_disk = read_tree(project, DIST)?;
    if on_disk.is_empty() {
        return Ok(());
    }

    let marker_rel = format!("{DIST}/{MARKER}");
    let marker_path = project.resolve(&marker_rel)?;
    if !path_exists(&marker_path)? {
        bail!("dist belongs to a different tool; refuse nonempty unowned dist");
    }
    let marker_meta = fs::symlink_metadata(&marker_path)
        .with_context(|| format!("stat {}", marker_path.display()))?;
    if marker_meta.file_type().is_symlink() || !marker_meta.is_file() {
        bail!("dist ownership marker is not a regular file");
    }

    let marker = parse_marker(&project.read(&marker_rel)?)?;
    verify_fingerprint(&on_disk, &marker)?;
    Ok(())
}

fn write_stage(
    project: &crate::project::Project,
    stage_rel: &str,
    files: &BTreeMap<String, Vec<u8>>,
) -> Result<()> {
    for (rel, bytes) in files {
        let path = format!("{stage_rel}/{rel}");
        project
            .write(&path, bytes)
            .with_context(|| format!("stage {rel}"))?;
    }
    Ok(())
}

fn write_marker(
    project: &crate::project::Project,
    stage_rel: &str,
    files: &BTreeMap<String, Vec<u8>>,
) -> Result<()> {
    let marker = ExportMarker {
        version: MARKER_VERSION,
        files: fingerprint(files),
    };
    let bytes = serde_json::to_vec_pretty(&marker).context("serialize export marker")?;
    project.write(&format!("{stage_rel}/{MARKER}"), &bytes)?;
    Ok(())
}

fn swap_into_dist(project: &crate::project::Project, stage_path: &Path) -> Result<()> {
    let dist = project.resolve(DIST)?;
    let recovery = project.resolve(&recovery_rel())?;

    // Leftover recovery after a prior successful swap is safe to clear only when
    // the live dist is still present. Never delete recovery when it is the only copy.
    if path_exists(&recovery)? && path_exists(&dist)? {
        clear_known_recovery(project, &recovery)?;
    }

    let mut moved_previous = false;
    if path_exists(&dist)? {
        fs::rename(&dist, &recovery)
            .with_context(|| format!("park previous dist at {}", recovery.display()))?;
        moved_previous = true;
    }

    match fs::rename(stage_path, &dist) {
        Ok(()) => {
            if moved_previous && path_exists(&recovery)? {
                let _ = fs::remove_dir_all(&recovery);
            }
            Ok(())
        }
        Err(err) => {
            if moved_previous && !path_exists(&dist)? && path_exists(&recovery)? {
                let _ = fs::rename(&recovery, &dist);
            }
            Err(err).with_context(|| format!("activate staged export at {}", dist.display()))
        }
    }
}

fn clear_known_recovery(project: &crate::project::Project, recovery: &Path) -> Result<()> {
    let meta =
        fs::symlink_metadata(recovery).with_context(|| format!("stat {}", recovery.display()))?;
    if meta.file_type().is_symlink() {
        bail!("recovery path must not be a symlink");
    }
    if !meta.is_dir() {
        bail!("recovery path must be a directory");
    }
    let rel = recovery_rel();
    let tree = read_tree(project, &rel)?;
    let marker_rel = format!("{rel}/{MARKER}");
    let has_marker = path_exists(&project.resolve(&marker_rel)?)?;
    // Empty leftover recovery (e.g. parked empty dist) is safe to drop. Owned
    // prior exports are also ours. Anything else in this known path is refused.
    if tree.is_empty() && !has_marker {
        fs::remove_dir_all(recovery)
            .with_context(|| format!("remove empty recovery {}", recovery.display()))?;
        return Ok(());
    }
    if !is_owned_export(project, &rel)? {
        bail!("refusing to remove recovery path that is not a Mauri export");
    }
    fs::remove_dir_all(recovery)
        .with_context(|| format!("remove known recovery {}", recovery.display()))?;
    Ok(())
}

fn fingerprint(files: &BTreeMap<String, Vec<u8>>) -> BTreeMap<String, String> {
    files
        .iter()
        .map(|(path, bytes)| (path.clone(), hash_bytes(bytes)))
        .collect()
}

fn hash_bytes(bytes: &[u8]) -> String {
    BASE64.encode(Sha256::digest(bytes))
}

fn parse_marker(bytes: &[u8]) -> Result<ExportMarker> {
    let marker: ExportMarker =
        serde_json::from_slice(bytes).context("parse .mauri-export marker")?;
    if marker.version != MARKER_VERSION {
        bail!("unsupported .mauri-export version {}", marker.version);
    }
    Ok(marker)
}

fn verify_fingerprint(on_disk: &BTreeMap<String, Vec<u8>>, marker: &ExportMarker) -> Result<()> {
    if on_disk.len() != marker.files.len() {
        bail!("dist content no longer matches .mauri-export fingerprint");
    }
    for (path, expected) in &marker.files {
        let bytes = on_disk
            .get(path)
            .ok_or_else(|| anyhow!("dist missing owned file {path}"))?;
        let actual = hash_bytes(bytes);
        if actual != *expected {
            bail!("dist file was modified: {path}");
        }
    }
    for path in on_disk.keys() {
        if !marker.files.contains_key(path) {
            bail!("dist has a file not listed in .mauri-export: {path}");
        }
    }
    Ok(())
}

fn is_owned_export(project: &crate::project::Project, root_rel: &str) -> Result<bool> {
    let marker_rel = format!("{root_rel}/{MARKER}");
    let marker_path = match project.resolve(&marker_rel) {
        Ok(path) => path,
        Err(_) => return Ok(false),
    };
    if !path_exists(&marker_path)? {
        return Ok(false);
    }
    let meta = match fs::symlink_metadata(&marker_path) {
        Ok(meta) => meta,
        Err(_) => return Ok(false),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Ok(false);
    }
    let bytes = match project.read(&marker_rel) {
        Ok(bytes) => bytes,
        Err(_) => return Ok(false),
    };
    let marker = match parse_marker(&bytes) {
        Ok(marker) => marker,
        Err(_) => return Ok(false),
    };
    let on_disk = match read_tree(project, root_rel) {
        Ok(tree) => tree,
        Err(_) => return Ok(false),
    };
    Ok(verify_fingerprint(&on_disk, &marker).is_ok())
}

/// Read all regular files under `root_rel`, keyed by paths relative to that root.
/// Skips the ownership marker. Refuses symlinks anywhere in the tree.
fn read_tree(
    project: &crate::project::Project,
    root_rel: &str,
) -> Result<BTreeMap<String, Vec<u8>>> {
    let root = project.resolve(root_rel)?;
    let mut out = BTreeMap::new();
    walk_files(project, root_rel, &root, &root, &mut out)?;
    Ok(out)
}

fn walk_files(
    project: &crate::project::Project,
    root_rel: &str,
    root: &Path,
    dir: &Path,
    out: &mut BTreeMap<String, Vec<u8>>,
) -> Result<()> {
    let entries = fs::read_dir(dir).with_context(|| format!("read_dir {}", dir.display()))?;
    for entry in entries {
        let entry = entry.with_context(|| format!("read_dir entry under {}", dir.display()))?;
        let path = entry.path();
        let meta =
            fs::symlink_metadata(&path).with_context(|| format!("stat {}", path.display()))?;
        if meta.file_type().is_symlink() {
            bail!("symlinks are unsupported under {root_rel}");
        }
        if meta.is_dir() {
            walk_files(project, root_rel, root, &path, out)?;
            continue;
        }
        if !meta.is_file() {
            bail!("unsupported file type under {root_rel}: {}", path.display());
        }
        let rel = path
            .strip_prefix(root)
            .with_context(|| format!("strip prefix {}", path.display()))?
            .to_string_lossy()
            .replace('\\', "/");
        if rel == MARKER {
            continue;
        }
        validate_dist_rel(&rel)?;
        let project_rel = format!("{root_rel}/{rel}");
        let bytes = project.read(&project_rel)?;
        out.insert(rel, bytes);
    }
    Ok(())
}

fn path_exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(err) => Err(err).with_context(|| format!("stat {}", path.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Project;
    use std::collections::BTreeMap;
    use std::fs;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open project");
        (dir, project)
    }

    fn sample(html: &str) -> BTreeMap<String, Vec<u8>> {
        let mut files = BTreeMap::new();
        files.insert("index.html".into(), html.as_bytes().to_vec());
        files.insert("app.js".into(), b"console.log(1)\n".to_vec());
        files
    }

    fn read_dist(project: &Project, rel: &str) -> Vec<u8> {
        project
            .read(&format!("dist/{rel}"))
            .expect("read dist file")
    }

    #[test]
    fn publish_and_repeat_replace_owned_dist() {
        let (_dir, project) = temp_project();
        publish(&project, &sample("one")).expect("first publish");
        assert_eq!(read_dist(&project, "index.html"), b"one");
        assert!(project.resolve("dist/.mauri-export").unwrap().is_file());

        publish(&project, &sample("two")).expect("second publish");
        assert_eq!(read_dist(&project, "index.html"), b"two");
        assert!(!project
            .root()
            .join(".engine-cache")
            .join(RECOVERY_NAME)
            .exists());
    }

    #[test]
    fn refuses_nonempty_unowned_dist() {
        let (dir, project) = temp_project();
        fs::create_dir(dir.path().join("dist")).unwrap();
        fs::write(dir.path().join("dist/index.html"), b"hand").unwrap();
        let err = publish(&project, &sample("x")).expect_err("unowned");
        assert!(
            err.to_string().contains("different tool") || err.to_string().contains("unowned"),
            "{err}"
        );
        assert_eq!(
            fs::read(dir.path().join("dist/index.html")).unwrap(),
            b"hand"
        );
    }

    #[test]
    fn refuses_user_added_file() {
        let (dir, project) = temp_project();
        publish(&project, &sample("ok")).unwrap();
        fs::write(dir.path().join("dist/extra.txt"), b"nope").unwrap();
        let err = publish(&project, &sample("next")).expect_err("added file");
        assert!(
            err.to_string().contains("fingerprint")
                || err.to_string().contains("not listed")
                || err.to_string().contains("modified"),
            "{err}"
        );
        assert_eq!(read_dist(&project, "index.html"), b"ok");
        assert_eq!(
            fs::read(dir.path().join("dist/extra.txt")).unwrap(),
            b"nope"
        );
    }

    #[test]
    fn refuses_user_modified_file() {
        let (dir, project) = temp_project();
        publish(&project, &sample("ok")).unwrap();
        fs::write(dir.path().join("dist/index.html"), b"edited").unwrap();
        let err = publish(&project, &sample("next")).expect_err("modified");
        assert!(
            err.to_string().contains("modified") || err.to_string().contains("fingerprint"),
            "{err}"
        );
        assert_eq!(
            fs::read(dir.path().join("dist/index.html")).unwrap(),
            b"edited"
        );
    }

    #[test]
    fn refuses_unsafe_inputs() {
        let (_dir, project) = temp_project();
        let mut missing = BTreeMap::new();
        missing.insert("app.js".into(), b"x".to_vec());
        assert!(publish(&project, &missing).is_err());

        for key in [
            "../escape.html",
            "/abs.html",
            "a\\b.html",
            "a//b.html",
            "a/./b.html",
            ".mauri-export",
            "",
        ] {
            let mut files = sample("x");
            if key.is_empty() {
                files.insert(String::new(), b"x".to_vec());
            } else if key == MARKER {
                files.insert(MARKER.into(), b"{}".to_vec());
            } else {
                files.insert(key.into(), b"x".to_vec());
            }
            assert!(
                publish(&project, &files).is_err(),
                "accepted unsafe key {key:?}"
            );
        }
        assert!(!project.root().join("dist").exists());
    }

    #[test]
    fn rollback_restores_previous_when_activate_fails() {
        let (_dir, project) = temp_project();
        publish(&project, &sample("good")).unwrap();

        let dist = project.resolve("dist").unwrap();
        let stage = tempfile::Builder::new()
            .prefix("export-")
            .tempdir_in(project.root().join(CACHE_DIR))
            .unwrap();
        fs::write(stage.path().join("index.html"), b"bad").unwrap();
        let stage_kept = stage.keep();
        // Park succeeds inside swap; missing stage makes activate fail and roll back.
        fs::remove_dir_all(&stage_kept).unwrap();
        let err = swap_into_dist(&project, &stage_kept).expect_err("missing stage");
        assert!(!err.to_string().is_empty());
        assert!(dist.is_dir());
        assert_eq!(read_dist(&project, "index.html"), b"good");
        assert!(!project
            .root()
            .join(".engine-cache")
            .join(RECOVERY_NAME)
            .exists());
    }

    #[test]
    fn recovers_after_crash_between_park_and_activate() {
        let (dir, project) = temp_project();
        publish(&project, &sample("alive")).unwrap();
        let dist = dir.path().join("dist");
        let recovery = dir.path().join(".engine-cache").join(RECOVERY_NAME);
        fs::rename(&dist, &recovery).unwrap();
        assert!(!dist.exists());

        publish(&project, &sample("fresh")).expect("publish after crash");
        assert_eq!(read_dist(&project, "index.html"), b"fresh");
        assert!(!recovery.exists());
    }

    #[test]
    fn empty_dist_is_replaceable() {
        let (dir, project) = temp_project();
        fs::create_dir(dir.path().join("dist")).unwrap();
        publish(&project, &sample("ok")).unwrap();
        assert_eq!(read_dist(&project, "index.html"), b"ok");
    }

    #[test]
    fn does_not_delete_unknown_cache_dirs() {
        let (dir, project) = temp_project();
        let foreign = dir.path().join(".engine-cache").join("user-keep");
        fs::create_dir_all(&foreign).unwrap();
        fs::write(foreign.join("note.txt"), b"keep").unwrap();
        publish(&project, &sample("ok")).unwrap();
        assert_eq!(fs::read(foreign.join("note.txt")).unwrap(), b"keep");
    }

    #[test]
    #[cfg(unix)]
    fn refuses_symlink_inside_dist() {
        let (dir, project) = temp_project();
        publish(&project, &sample("ok")).unwrap();
        let target = dir.path().join("outside.txt");
        fs::write(&target, b"x").unwrap();
        std::os::unix::fs::symlink(&target, dir.path().join("dist/link.txt")).unwrap();
        // Fingerprint no longer matches because of the extra symlink entry path,
        // or walk refuses the symlink.
        let err = publish(&project, &sample("next")).expect_err("symlink");
        assert!(!err.to_string().is_empty());
    }

    #[test]
    fn nested_assets_roundtrip() {
        let (_dir, project) = temp_project();
        let mut files = sample("nest");
        files.insert("assets/a.bin".into(), b"abc".to_vec());
        publish(&project, &files).unwrap();
        assert_eq!(read_dist(&project, "assets/a.bin"), b"abc");
        publish(&project, &files).unwrap();
    }
}
