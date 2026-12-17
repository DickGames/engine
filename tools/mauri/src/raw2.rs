//! Small ESM projects share the TS compiler and Chromium driver with project_2d.
use crate::{
    cdp::Chrome,
    common::{pretty, source_path},
    preview::Preview,
    project::Project,
    transaction::{commit, Change},
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;

fn validate(actions: &Value) -> Result<&[Value]> {
    let list = actions.as_array().context("Expected actions array")?;
    ensure!(list.len() <= 512, "Too many actions");
    for item in list {
        ensure!(
            item == &json!({"restart":true})
                || (item.as_object().is_some_and(|o| o.len() == 2)
                    && item["x"].is_number()
                    && item["y"].is_number()),
            "Expected pointer coordinates or restart"
        );
    }
    Ok(list)
}
fn settle(chrome: &mut Chrome) -> Result<()> {
    chrome.eval(
        "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))",
    )?;
    Ok(())
}

pub fn actions(chrome: &mut Chrome, actions: &Value) -> Result<Value> {
    let items = validate(actions)?;
    // Chrome applies viewport and responsive layout changes at a frame boundary.
    settle(chrome)?;
    for item in items {
        if item["restart"] == true {
            if chrome.eval("(async()=>{if(!globalThis.game?.restart)return false;await game.restart();return true})()")?==false {chrome.reload()?;}
        } else {
            let point=chrome.eval(&format!(r#"(({{x,y}})=>{{
                const c=document.getElementById('game')??document.querySelector('canvas'),r=c.getBoundingClientRect()
                if (!r.width||!r.height) throw Error('Canvas not visible')
                return [r.left+Math.max(0,Math.min(r.width-0.01,x/c.width*r.width)),r.top+Math.max(0,Math.min(r.height-0.01,y/c.height*r.height))]
            }})({item})"#))?;
            chrome.click(
                point[0].as_f64().context("invalid x")?,
                point[1].as_f64().context("invalid y")?,
            )?;
        }
        settle(chrome)?;
    }
    chrome.eval("globalThis.game?.state?.() ?? null")
}
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let op = args["op"].as_str().context("Expected op")?;
    ensure!(
        matches!(op, "inspect" | "build" | "run" | "action" | "snapshot"),
        "Unknown game_2d operation"
    );
    let entry = args["entry"].as_str().context("Expected entry")?;
    source_path(entry)?;
    ensure!(
        entry.ends_with(".mjs") || entry.ends_with(".ts"),
        "Expected .mjs or .ts entry"
    );
    ensure!(
        entry
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"./-_".contains(&c)),
        "Unsafe entry name"
    );
    let micro = args
        .get("micro")
        .map(|v| v.as_bool().context("Expected boolean micro"))
        .transpose()?
        .unwrap_or(false);
    let action_list = args.get("actions").cloned().unwrap_or(json!([]));
    validate(&action_list)?;
    let modules = crate::modules::compile(p, entry)?;
    let base = entry.rsplit_once('/').map_or("", |(dir, _)| dir);
    if micro {
        for name in modules.keys() {
            let under = if let Some(web) = name.strip_prefix("web/") {
                matches!(
                    web.strip_prefix("2d/").unwrap_or(web),
                    "tap.mjs" | "canvas.mjs" | "commands.mjs"
                )
            } else if base.is_empty() {
                !name.contains('/')
            } else {
                name.starts_with(&format!("{base}/"))
            };
            ensure!(under, "Outside micro scope: {name}");
        }
    }
    let main = if entry.ends_with(".ts") {
        format!("{entry}.js")
    } else {
        entry.into()
    };
    let tag = format!(r#"<script type="module" src="./{main}"></script>"#);
    let html = if let Some(template) = args.get("template") {
        ensure!(!micro, "Micro builds require default host");
        let path = template.as_str().context("Invalid template")?;
        source_path(path)?;
        let template = String::from_utf8(p.read(path)?)?;
        let dir = path
            .rsplit_once('/')
            .map_or("", |(dir, _)| &path[..dir.len() + 1]);
        let relative = entry
            .strip_prefix(dir)
            .context("Template must contain entry directory")?;
        let expected = format!(r#"<script type="module" src="./{relative}"></script>"#);
        ensure!(template.contains(&expected), "Missing entry tag");
        template.replacen(&expected, &tag, 1)
    } else {
        format!(
            r#"<!doctype html><meta charset="utf-8"><style>body{{margin:0}}canvas{{display:block;touch-action:none}}</style><canvas id="game" width="320" height="180"></canvas>{tag}"#
        )
    };
    let mut report = json!({"op":op,"entry":entry,"micro":micro,"imports":modules.keys().filter(|name|**name!=main).collect::<Vec<_>>(),"actions":action_list,"files":{},"state":null});
    if op == "inspect" {
        return Ok(report);
    }
    let out = args["out"].as_str().context("Expected output directory")?;
    if out != "dist" {
        source_path(out)?;
    }
    let mut files: BTreeMap<String, Vec<u8>> = modules
        .into_iter()
        .map(|(k, v)| (k, v.into_bytes()))
        .collect();
    files.insert("index.html".into(), html.into_bytes());
    report["files"] =
        json!({"html":format!("{out}/index.html"),"report":format!("{out}/report.json")});
    if op != "build" {
        let tmp = tempfile::tempdir()?;
        let stage = Project::open(tmp.path())?;
        crate::export::publish(&stage, &files)?;
        let preview = Preview::start(&stage, 0)?;
        let mut chrome = Chrome::launch(&preview.url)?;
        if args.get("template").is_some() {
            chrome.viewport(1100, 740)?;
        } else {
            chrome.viewport(320, 180)?;
        }
        report["state"] = actions(&mut chrome, &action_list)?;
        if op != "run" {
            files.insert("snapshot.png".into(), chrome.capture()?);
            report["files"]["png"] = json!(format!("{out}/snapshot.png"));
        }
    }
    files.insert("report.json".into(), pretty(&report)?);
    if out == "dist" {
        crate::export::publish(p, &files)?;
    } else {
        let mut changes = vec![];
        for (name, bytes) in files {
            let path = format!("{out}/{name}");
            if p.resolve(&path)?.try_exists()? {
                bail!("Use managed dist for repeated exports, file exists: {path}");
            }
            changes.push(Change {
                path,
                before: None,
                after: Some(bytes),
            });
        }
        commit(p, &changes)?;
    }
    Ok(report)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires local Chrome"]
    fn typed_pointer() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = Project::open(dir.path())?;
        p.write("main.ts",b"let n:number=0;document.querySelector('canvas').onclick=()=>n++;globalThis.game={state:()=>({n})}")?;
        let r = run(
            &p,
            &json!({"op":"action","entry":"main.ts","out":"dist","micro":true,"actions":[{"x":12,"y":20}]}),
        )?;
        assert_eq!(r["state"]["n"], 1);
        ensure!(p.read("dist/snapshot.png")?.starts_with(b"\x89PNG"));
        Ok(())
    }
}
