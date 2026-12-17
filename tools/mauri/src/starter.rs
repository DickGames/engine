//! List genres or scaffold a starter game from Engine `examples/starters`.
//!
//! Port of `tools/starters.mjs`. Writes raw ES modules (no bundler, no
//! `node_modules`, no code execution). [`crate::common::sdk`] locates the
//! template tree; optional `.d.mts` beside a `.mjs` template is copied when
//! present. Caller holds [`Project::lock`] and clears any pending journal.
//! Browser bundling / capture belongs to `game_2d`.

use crate::common::{sdk, source_path};
use crate::project::Project;
use anyhow::{anyhow, bail, ensure, Context, Result};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

const STARTERS_REL: &str = "examples/starters";
const PAGE_HTML: &str = "page.html";
const SHELL_MJS: &str = "shell.mjs";
const ENTRY_HTML: &str = "index.html";
const SOURCE_HTML: &str = "source.html";
const MAIN_MJS: &str = "main.mjs";

/// Genre families and the twelve named starters (insertion order matches JS).
const FAMILIES: &[(&str, &[&str])] = &[
    ("motion", &["platformer", "racing", "cards", "puzzle"]),
    ("tactics", &["tactical", "rts", "defense", "board"]),
    ("life", &["rpg", "tycoon", "city", "roguelike"]),
];

enum Command<'a> {
    List,
    Create { name: &'a str, out: &'a str },
}

/// `starter` handler: list genres, or create a project subdirectory.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    match parse_args(args)? {
        Command::List => Ok(json!({ "genres": genres_json() })),
        Command::Create { name, out } => create_starter(p, name, out),
    }
}

fn parse_args(args: &Value) -> Result<Command<'_>> {
    let map = match args {
        Value::Null => return Ok(Command::List),
        Value::Object(map) => map,
        _ => bail!("starter arguments must be a JSON object"),
    };
    for key in map.keys() {
        if key != "name" && key != "out" {
            bail!("unsupported argument {key}");
        }
    }
    let name = optional_string(map, "name")?;
    let out = optional_string(map, "out")?;
    match (name, out) {
        (None, None) => Ok(Command::List),
        (Some(name), Some(out)) => Ok(Command::Create { name, out }),
        _ => bail!("Expected both name and out, or neither"),
    }
}

fn optional_string<'a>(map: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if !s.is_empty() => Ok(Some(s.as_str())),
        Some(Value::String(_)) => bail!("Expected non-empty string {key}"),
        Some(_) => bail!("Expected string {key}"),
    }
}

fn genres_json() -> Value {
    let mut genres = Map::new();
    for &(family, names) in FAMILIES {
        let list: Vec<Value> = names
            .iter()
            .map(|n| Value::String((*n).to_owned()))
            .collect();
        genres.insert(family.to_owned(), Value::Array(list));
    }
    Value::Object(genres)
}

fn family_of(name: &str) -> Result<&'static str> {
    for &(family, names) in FAMILIES {
        if names.contains(&name) {
            return Ok(family);
        }
    }
    bail!("Unknown starter {name}")
}

fn create_starter(p: &Project, name: &str, out: &str) -> Result<Value> {
    source_path(out).with_context(|| format!("out path {out}"))?;
    let family = family_of(name)?;
    let starters = starters_dir(p)?;
    check_starter_templates(&starters, family, name)?;

    prepare_out_dir(p, out)?;

    let family_file = format!("{family}.mjs");
    copy_sdk_file(p, &starters, out, &family_file)?;
    copy_optional_dts(p, &starters, out, family)?;
    copy_sdk_file(p, &starters, out, SHELL_MJS)?;
    copy_optional_dts(p, &starters, out, "shell")?;

    let main = main_source(name, family);
    write_new(p, &join_rel(out, MAIN_MJS), main.as_bytes())?;

    let page = read_sdk_file(&starters, PAGE_HTML)?;
    write_new(p, &join_rel(out, SOURCE_HTML), &page)?;
    write_new(p, &join_rel(out, ENTRY_HTML), &page)?;

    Ok(json!({
        "name": name,
        "out": out,
        "entry": ENTRY_HTML,
        "source": MAIN_MJS,
    }))
}

fn starters_dir(p: &Project) -> Result<PathBuf> {
    let root = sdk(p)?;
    let dir = root.join(STARTERS_REL);
    ensure!(
        dir.is_dir(),
        "SDK starter templates missing at {}",
        dir.display()
    );
    Ok(dir)
}

/// Confirm the SDK holds real genre modules and the named export.
fn check_starter_templates(starters: &Path, family: &str, name: &str) -> Result<()> {
    let page = starters.join(PAGE_HTML);
    let shell = starters.join(SHELL_MJS);
    ensure!(page.is_file(), "missing SDK template {}", page.display());
    ensure!(shell.is_file(), "missing SDK template {}", shell.display());

    for &(fam, names) in FAMILIES {
        let path = starters.join(format!("{fam}.mjs"));
        ensure!(
            path.is_file(),
            "missing SDK starter game {}",
            path.display()
        );
        let source =
            fs::read_to_string(&path).with_context(|| format!("read {}", path.display()))?;
        for export_name in names {
            ensure_named_export(&source, export_name)
                .with_context(|| format!("{} in {}", export_name, path.display()))?;
        }
    }

    let family_path = starters.join(format!("{family}.mjs"));
    let family_src = fs::read_to_string(&family_path)
        .with_context(|| format!("read {}", family_path.display()))?;
    ensure_named_export(&family_src, name)?;
    Ok(())
}

fn ensure_named_export(source: &str, name: &str) -> Result<()> {
    let needle = format!("export function {name}");
    for line in source.lines() {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed.strip_prefix(&needle) {
            if rest.is_empty() || rest.starts_with('(') || rest.starts_with(char::is_whitespace) {
                return Ok(());
            }
        }
    }
    bail!("starter export function {name} not found")
}

fn prepare_out_dir(p: &Project, out: &str) -> Result<()> {
    let dest = p.resolve(out)?;
    if dest.exists() {
        bail!("Starter destination already exists: {out}");
    }
    let parent = dest
        .parent()
        .ok_or_else(|| anyhow!("out path has no parent: {out}"))?;
    if parent != p.root() {
        ensure!(
            parent.is_dir(),
            "Starter parent directory does not exist: {out}"
        );
    }
    fs::create_dir(&dest).with_context(|| format!("create {out}"))?;
    Ok(())
}

fn copy_sdk_file(p: &Project, starters: &Path, out: &str, file: &str) -> Result<()> {
    let bytes = read_sdk_file(starters, file)?;
    write_new(p, &join_rel(out, file), &bytes)
}

fn copy_optional_dts(p: &Project, starters: &Path, out: &str, stem: &str) -> Result<()> {
    let file = format!("{stem}.d.mts");
    let path = starters.join(&file);
    if path.is_file() {
        let bytes = fs::read(&path).with_context(|| format!("read {}", path.display()))?;
        write_new(p, &join_rel(out, &file), &bytes)?;
    }
    Ok(())
}

fn read_sdk_file(starters: &Path, file: &str) -> Result<Vec<u8>> {
    let path = starters.join(file);
    fs::read(&path).with_context(|| format!("read SDK template {}", path.display()))
}

fn main_source(name: &str, family: &str) -> String {
    format!(
        "import {{mount}} from './{SHELL_MJS}'\nimport {{{name}}} from './{family}.mjs'\nmount('{name}',{name})\n"
    )
}

fn join_rel(out: &str, file: &str) -> String {
    format!("{out}/{file}")
}

fn write_new(p: &Project, rel: &str, bytes: &[u8]) -> Result<()> {
    source_path(rel)?;
    let abs = p.resolve(rel)?;
    if abs.exists() {
        bail!("Starter destination already exists: {rel}");
    }
    p.write(rel, bytes).with_context(|| format!("write {rel}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::common::sha;
    use serde_json::json;
    use std::collections::BTreeSet;

    fn open_empty() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open project");
        (dir, project)
    }

    #[test]
    fn lists_twelve_starters() {
        let (_dir, p) = open_empty();
        let out = run(&p, &json!({})).expect("list");
        let genres = out["genres"].as_object().expect("genres object");
        assert_eq!(genres.len(), 3);
        let mut names = BTreeSet::new();
        for &(family, expected) in FAMILIES {
            let list = genres[family].as_array().expect(family);
            assert_eq!(list.len(), expected.len());
            for (i, name) in expected.iter().enumerate() {
                assert_eq!(list[i], json!(name));
                names.insert(*name);
            }
        }
        assert_eq!(names.len(), 12);
        assert_eq!(run(&p, &Value::Null).unwrap()["genres"], out["genres"]);
    }

    #[test]
    fn creates_raw_esm_starter_from_sdk() {
        let (dir, p) = open_empty();
        fs::create_dir(dir.path().join("starters")).unwrap();
        let out = run(
            &p,
            &json!({ "name": "platformer", "out": "starters/platformer" }),
        )
        .expect("create");
        assert_eq!(
            out,
            json!({
                "name": "platformer",
                "out": "starters/platformer",
                "entry": "index.html",
                "source": "main.mjs",
            })
        );

        let main = String::from_utf8(p.read("starters/platformer/main.mjs").unwrap()).unwrap();
        assert_eq!(
            main,
            "import {mount} from './shell.mjs'\nimport {platformer} from './motion.mjs'\nmount('platformer',platformer)\n"
        );

        let sdk_starters = sdk(&p).unwrap().join(STARTERS_REL);
        let shell = p.read("starters/platformer/shell.mjs").unwrap();
        let motion = p.read("starters/platformer/motion.mjs").unwrap();
        let page = p.read("starters/platformer/index.html").unwrap();
        let source_html = p.read("starters/platformer/source.html").unwrap();
        assert_eq!(shell, fs::read(sdk_starters.join(SHELL_MJS)).unwrap());
        assert_eq!(motion, fs::read(sdk_starters.join("motion.mjs")).unwrap());
        assert_eq!(page, fs::read(sdk_starters.join(PAGE_HTML)).unwrap());
        assert_eq!(page, source_html);
        assert!(std::str::from_utf8(&page)
            .unwrap()
            .contains("<script type=\"module\" src=\"./main.mjs\"></script>"));
        assert_eq!(
            sha(&shell),
            sha(&fs::read(sdk_starters.join(SHELL_MJS)).unwrap())
        );
        assert!(!dir.path().join("starters/platformer/motion.d.mts").exists());
    }

    #[test]
    fn rejects_unknown_name_and_bad_out() {
        let (dir, p) = open_empty();
        fs::create_dir(dir.path().join("starters")).unwrap();
        let err = run(&p, &json!({ "name": "arcade", "out": "starters/x" }))
            .unwrap_err()
            .to_string();
        assert!(err.contains("Unknown starter"), "{err}");

        let err = run(&p, &json!({ "name": "platformer", "out": "../bad" }))
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("unsafe") || err.contains("reserved") || err.contains("out path"),
            "{err}"
        );

        let err = run(&p, &json!({ "name": "platformer" }))
            .unwrap_err()
            .to_string();
        assert!(err.contains("both name and out"), "{err}");
    }

    #[test]
    fn refuses_existing_destination_and_missing_parent() {
        let (dir, p) = open_empty();
        let err = run(&p, &json!({ "name": "tactical", "out": "missing/tactics" }))
            .unwrap_err()
            .to_string();
        assert!(err.contains("parent"), "{err}");

        fs::create_dir(dir.path().join("starters")).unwrap();
        run(
            &p,
            &json!({ "name": "tactical", "out": "starters/tactics" }),
        )
        .unwrap();
        let err = run(&p, &json!({ "name": "rts", "out": "starters/tactics" }))
            .unwrap_err()
            .to_string();
        assert!(err.contains("already exists"), "{err}");
    }

    #[test]
    fn check_templates_accept_sdk_exports() {
        let (_dir, p) = open_empty();
        let starters = starters_dir(&p).unwrap();
        check_starter_templates(&starters, "life", "rpg").unwrap();
        let src = fs::read_to_string(starters.join("life.mjs")).unwrap();
        assert!(ensure_named_export(&src, "missing").is_err());
    }

    #[test]
    fn copies_dts_when_present() {
        let (_dir, p) = open_empty();
        fs::create_dir(p.root().join("pack")).unwrap();
        let starters = tempfile::tempdir().unwrap();
        fs::write(
            starters.path().join("motion.d.mts"),
            b"export declare function platformer(): unknown;\n",
        )
        .unwrap();
        copy_optional_dts(&p, starters.path(), "pack", "motion").unwrap();
        let dts = p.read("pack/motion.d.mts").unwrap();
        assert!(std::str::from_utf8(&dts).unwrap().contains("platformer"));
        // Absent dts is a no-op.
        copy_optional_dts(&p, starters.path(), "pack", "shell").unwrap();
        assert!(!p.root().join("pack/shell.d.mts").exists());
    }
}
