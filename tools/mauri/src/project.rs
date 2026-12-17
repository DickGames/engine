//! Project directory boundary for the standalone Mauri CLI.
//!
//! Paths stay inside a canonical, non-symlink project root. Relative paths are
//! lexical only: absolute, drive, backslash, traversal, and empty segments are
//! rejected. Existing symlink components, including the leaf, are refused;
//! missing tails are allowed so callers can create files.

use anyhow::{anyhow, bail, Context, Result};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

const MAX_READ_BYTES: u64 = 32 * 1024 * 1024;
const CACHE_DIR: &str = ".engine-cache";
const LOCK_FILE: &str = "mauri.lock";

/// Open project root with confined path helpers.
pub struct Project {
    root: PathBuf,
}

/// Explicitly release the kernel lock even if another thread is between
/// fork and exec and momentarily holds a duplicate of the file descriptor.
#[derive(Debug)]
pub struct ProjectLock(File);
impl Drop for ProjectLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

impl Project {
    /// Open an existing canonical directory. The path itself must not be a symlink.
    /// Does not create the root or cache; the CLI owns project creation.
    pub fn open(path: &Path) -> Result<Self> {
        let meta = fs::symlink_metadata(path)
            .with_context(|| format!("project root {}", path.display()))?;
        if meta.file_type().is_symlink() {
            bail!("project root must not be a symlink");
        }
        if !meta.is_dir() {
            bail!("project root must be a directory");
        }
        let root = fs::canonicalize(path)
            .with_context(|| format!("canonicalize project root {}", path.display()))?;
        Ok(Self { root })
    }

    /// Canonical project root.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Resolve a project-relative path without leaving the root.
    ///
    /// Rejects absolute paths, `:`, `\`, `..`, empty segments, and any symlink
    /// component that already exists (including the leaf). Nonexistent tails
    /// are allowed.
    pub fn resolve(&self, rel: &str) -> Result<PathBuf> {
        validate_relative(rel)?;
        let mut path = self.root.clone();
        let mut missing = false;
        for segment in rel.split('/') {
            if segment.is_empty() {
                bail!("empty path segment");
            }
            if segment == ".." {
                bail!("path traversal is not allowed");
            }
            path.push(segment);
            if missing {
                continue;
            }
            match fs::symlink_metadata(&path) {
                Ok(meta) if meta.file_type().is_symlink() => {
                    bail!("symlinks are unsupported: {segment}");
                }
                Ok(_) => {}
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    missing = true;
                }
                Err(err) => {
                    return Err(err).with_context(|| format!("stat {}", path.display()));
                }
            }
        }
        if path == self.root || !path.starts_with(&self.root) {
            bail!("path is outside project");
        }
        Ok(path)
    }

    /// Read a regular file at most 32 MiB.
    pub fn read(&self, rel: &str) -> Result<Vec<u8>> {
        let path = self.resolve(rel)?;
        let mut file = File::open(&path).with_context(|| format!("open {}", path.display()))?;
        let meta = file
            .metadata()
            .with_context(|| format!("metadata {}", path.display()))?;
        if !meta.is_file() {
            bail!("not a regular file: {rel}");
        }
        if meta.len() > MAX_READ_BYTES {
            bail!("file exceeds 32 MiB: {rel}");
        }
        let mut bytes = Vec::new();
        Read::by_ref(&mut file)
            .take(MAX_READ_BYTES + 1)
            .read_to_end(&mut bytes)
            .with_context(|| format!("read {}", path.display()))?;
        if bytes.len() as u64 > MAX_READ_BYTES {
            bail!("file exceeds 32 MiB: {rel}");
        }
        Ok(bytes)
    }

    /// Write bytes via a same-directory tempfile and atomic persist.
    pub fn write(&self, rel: &str, bytes: &[u8]) -> Result<()> {
        let path = self.resolve(rel)?;
        let parent = path
            .parent()
            .ok_or_else(|| anyhow!("path has no parent: {rel}"))?;
        fs::create_dir_all(parent)
            .with_context(|| format!("create directories for {}", path.display()))?;
        let mut tmp = tempfile::NamedTempFile::new_in(parent)
            .with_context(|| format!("tempfile in {}", parent.display()))?;
        tmp.write_all(bytes)
            .with_context(|| format!("write tempfile for {}", path.display()))?;
        tmp.flush()
            .with_context(|| format!("flush tempfile for {}", path.display()))?;
        tmp.persist(&path)
            .map_err(|err| err.error)
            .with_context(|| format!("persist {}", path.display()))?;
        Ok(())
    }

    /// Take an exclusive lock on `.engine-cache/mauri.lock`.
    ///
    /// Creates a safe cache directory when missing. The returned `File` holds
    /// the lock until dropped.
    pub fn lock(&self) -> Result<ProjectLock> {
        self.ensure_cache()?;
        let path = self.resolve(&format!("{CACHE_DIR}/{LOCK_FILE}"))?;
        if let Ok(meta) = fs::symlink_metadata(&path) {
            if meta.file_type().is_symlink() {
                bail!("lock file must not be a symlink");
            }
        }
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(&path)
            .with_context(|| format!("open lock {}", path.display()))?;
        match file.try_lock() {
            Ok(()) => (),
            Err(std::fs::TryLockError::WouldBlock) => bail!("File transaction in progress"),
            Err(std::fs::TryLockError::Error(e)) => return Err(e.into()),
        }
        Ok(ProjectLock(file))
    }

    fn ensure_cache(&self) -> Result<()> {
        let cache = self.root.join(CACHE_DIR);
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
}

fn validate_relative(rel: &str) -> Result<()> {
    if rel.is_empty() {
        bail!("expected a project-relative path");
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
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open project");
        (dir, project)
    }

    #[test]
    fn open_requires_existing_directory() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing");
        assert!(Project::open(&missing).is_err());

        let file_path = dir.path().join("file");
        fs::write(&file_path, b"x").unwrap();
        assert!(Project::open(&file_path).is_err());
    }

    #[test]
    fn open_rejects_symlink_root() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real");
        fs::create_dir(&real).unwrap();
        let link = dir.path().join("link");
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&real, &link).unwrap();
            assert!(Project::open(&link).is_err());
            let project = Project::open(&real).unwrap();
            assert_eq!(project.root(), fs::canonicalize(&real).unwrap());
        }
        #[cfg(not(unix))]
        {
            let _ = (link, real);
        }
    }

    #[test]
    fn resolve_rejects_escape_forms() {
        let (_dir, project) = temp_project();
        assert!(project.resolve("/etc/passwd").is_err());
        assert!(project.resolve("C:/windows").is_err());
        assert!(project.resolve("a\\b").is_err());
        assert!(project.resolve("a/../../etc").is_err());
        assert!(project.resolve("a//b").is_err());
        assert!(project.resolve("a/").is_err());
        assert!(project.resolve("").is_err());
    }

    #[test]
    fn resolve_allows_missing_tail() {
        let (_dir, project) = temp_project();
        let path = project.resolve("docs/new.txt").unwrap();
        assert!(path.ends_with("docs/new.txt") || path.ends_with(r"docs\new.txt"));
        assert!(path.starts_with(project.root()));
        assert!(!path.exists());
    }

    #[test]
    fn resolve_rejects_symlink_components() {
        let (dir, project) = temp_project();
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            let outside_file = outside.path().join("secret");
            fs::write(&outside_file, b"nope").unwrap();

            let leaf_link = dir.path().join("leaf");
            std::os::unix::fs::symlink(&outside_file, &leaf_link).unwrap();
            assert!(project.resolve("leaf").is_err());

            let nested = dir.path().join("nested");
            fs::create_dir(&nested).unwrap();
            let mid_link = nested.join("out");
            std::os::unix::fs::symlink(outside.path(), &mid_link).unwrap();
            assert!(project.resolve("nested/out/secret").is_err());
        }
        #[cfg(not(unix))]
        {
            let _ = (dir, project);
        }
    }

    #[test]
    fn write_and_read_roundtrip() {
        let (_dir, project) = temp_project();
        project.write("notes/hello.txt", b"hello").unwrap();
        assert_eq!(project.read("notes/hello.txt").unwrap(), b"hello");
        project.write("notes/hello.txt", b"world").unwrap();
        assert_eq!(project.read("notes/hello.txt").unwrap(), b"world");
    }

    #[test]
    fn read_rejects_oversized_and_directories() {
        let (dir, project) = temp_project();
        fs::create_dir(dir.path().join("folder")).unwrap();
        assert!(project.read("folder").is_err());

        let big = dir.path().join("big.bin");
        let file = File::create(&big).unwrap();
        file.set_len(MAX_READ_BYTES + 1).unwrap();
        drop(file);
        assert!(project.read("big.bin").is_err());
    }

    #[test]
    fn lock_exclusive_blocks_and_releases_on_drop() {
        let (_dir, project) = temp_project();
        let held = project.lock().expect("first lock");
        let blocked = project.lock();
        assert!(blocked.is_err(), "second exclusive lock must fail");
        drop(held);
        let again = project.lock().expect("lock after drop");
        drop(again);
    }

    #[test]
    fn lock_creates_safe_cache_dir() {
        let (dir, project) = temp_project();
        let _lock = project.lock().unwrap();
        let cache = dir.path().join(CACHE_DIR);
        let meta = fs::symlink_metadata(&cache).unwrap();
        assert!(meta.is_dir());
        assert!(!meta.file_type().is_symlink());
        assert!(cache.join(LOCK_FILE).is_file());
    }

    #[test]
    fn lock_rejects_symlink_cache() {
        let (dir, project) = temp_project();
        #[cfg(unix)]
        {
            let outside = tempfile::tempdir().unwrap();
            std::os::unix::fs::symlink(outside.path(), dir.path().join(CACHE_DIR)).unwrap();
            assert!(project.lock().is_err());
        }
        #[cfg(not(unix))]
        {
            let _ = (dir, project);
        }
    }
}
