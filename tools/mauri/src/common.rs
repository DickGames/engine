//! Operations share the same source boundary, canonical paths and revision format.
use crate::project::Project;
use anyhow::{ensure, Result};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub fn sha(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
pub fn pretty(v: &Value) -> Result<Vec<u8>> {
    let mut bytes = serde_json::to_vec_pretty(v)?;
    bytes.push(b'\n');
    Ok(bytes)
}
pub fn source_path(rel: &str) -> Result<()> {
    ensure!(
        !rel.contains([':', '\\', '\0']) && !Path::new(rel).is_absolute(),
        "unsafe project path: {rel}"
    );
    for segment in rel.split('/') {
        ensure!(
            !segment.is_empty()
                && !segment.starts_with('.')
                && !segment.ends_with([' ', '.'])
                && !["target", "dist", "node_modules"]
                    .iter()
                    .any(|n| segment.eq_ignore_ascii_case(n)),
            "reserved project path: {rel}"
        );
    }
    Ok(())
}

pub fn sdk(_p: &Project) -> Result<PathBuf> {
    let mut search = Vec::new();
    if let Some(path) = std::env::var_os("MAURI_SDK") {
        search.push(PathBuf::from(path));
    } else {
        if let Ok(bin) = std::env::current_exe() {
            search.extend(bin.ancestors().skip(1).map(Path::to_path_buf));
        }
    }
    for base in search {
        if base.join("crates/core/Cargo.toml").is_file() && base.join("web/player.js").is_file() {
            return Ok(base.canonicalize()?);
        }
    }
    anyhow::bail!(
        "Rust project requires Engine sources. Set MAURI_SDK to the absolute Engine checkout path."
    )
}
