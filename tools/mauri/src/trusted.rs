//! Run only SDK-owned ESM. Project input crosses this boundary as JSON data.
use crate::{cdp::Chrome, preview::Preview, project::Project};
use anyhow::{ensure, Result};
use serde_json::Value;

pub fn evaluate(files: &[(&str, &[u8])], data: &Value, expression: &'static str) -> Result<Value> {
    let root = tempfile::tempdir()?;
    let stage = Project::open(root.path())?;
    stage.write("dist/index.html", b"<!doctype html><meta charset=utf-8>")?;
    stage.write("dist/input.json", &serde_json::to_vec(data)?)?;
    for (name, body) in files {
        stage.write(&format!("dist/{name}"), body)?;
    }
    let preview = Preview::start(&stage, 0)?;
    let mut chrome = Chrome::launch(&preview.url)?;
    chrome.eval(expression)
}

pub fn gameplay(args: &Value) -> Result<Value> {
    ensure!(
        serde_json::to_vec(args)?.len() <= 1_048_576,
        "Expected bounded gameplay data"
    );
    macro_rules! modules { ($($name:literal),*)=>{&[$((concat!($name,".mjs"),include_bytes!(concat!("../../../web/gameplay/",$name,".mjs")).as_slice())),*]} }
    evaluate(
        modules!(
            "author",
            "actions",
            "clock",
            "components",
            "convoy",
            "decisions",
            "economy",
            "inventory",
            "mind",
            "mission",
            "perception",
            "planner",
            "quests",
            "stats"
        ),
        args,
        r#"(async()=>{
    const {gameplay}=await import('/author.mjs')
    const data=await (await fetch('/input.json')).json()
    return gameplay(data,async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),b=>b.toString(16).padStart(2,'0')).join(''))
    })()"#,
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    #[ignore = "requires local Chrome"]
    fn entity_edit_and_stale_revision() -> Result<()> {
        let mut d = json!({"id":"ally","definitions":{"guard":{},"merchant":{}},"entities":{"ally":{"guard":{}}}});
        let old = gameplay(&json!({"op":"entity.inspect","data":d}))?;
        ensure!(old["revision"].as_str().is_some_and(|s| s.len() == 64));
        d["expectedRevision"] = json!("stale");
        ensure!(gameplay(&json!({"op":"entity.patch","data":d}))
            .unwrap_err()
            .to_string()
            .contains("Stale"));
        Ok(())
    }
}
