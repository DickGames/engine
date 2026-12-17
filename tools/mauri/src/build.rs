//! Build an export from the reachable module graph and the project's expanded scenes.
use crate::{export, manifest::Manifest, modules, preview, project::Project, scene};
use anyhow::{ensure, Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

fn references(value: &Value, used: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            if let Some(Value::String(id)) = map.get("asset") {
                used.insert(id.clone());
            }
            for item in map.values() {
                references(item, used)
            }
        }
        Value::Array(items) => {
            for item in items {
                references(item, used)
            }
        }
        _ => (),
    }
}

pub fn prepare(p: &Project, m: &Manifest, publish: bool) -> Result<Value> {
    let mut data = serde_json::to_value(m)?;
    let mut used = BTreeSet::new();
    let mut count = 0;
    for (id, path) in &m.scenes {
        let doc: Value = serde_json::from_slice(&p.read(path)?).with_context(|| path.clone())?;
        let items = scene::expand(&doc).with_context(|| path.clone())?;
        count += items.len();
        let expanded = Value::Array(items);
        references(&expanded, &mut used);
        data["scenes"][id] = expanded;
    }
    let mut assets = BTreeMap::new();
    let mut content_size = 0;
    for id in &used {
        let path = m
            .assets
            .get(id)
            .with_context(|| format!("unknown asset {id}"))?;
        let bytes = p.read(path)?;
        content_size += bytes.len();
        ensure!(
            content_size <= 128 * 1024 * 1024,
            "assets exceed inline export limit"
        );
        if publish {
            let mime = preview::mime_for(Path::new(path));
            assets.insert(id, format!("data:{mime};base64,{}", STANDARD.encode(bytes)));
        }
    }
    let graph = modules::compile(p, &m.entry)?;
    let mut result =
        json!({"project":m,"nodes":count,"assets":used,"modules":graph.keys().collect::<Vec<_>>()});
    if !publish {
        return Ok(result);
    }
    data["assets"] = json!(assets);
    let entry = if m.entry.ends_with(".ts") {
        format!("{}.js", m.entry)
    } else {
        m.entry.clone()
    };
    ensure!(graph.contains_key(&entry), "missing compiled entry");
    let mut files = graph
        .into_iter()
        .map(|(k, v)| (k, v.into_bytes()))
        .collect::<BTreeMap<_, _>>();
    let title = m
        .title
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let html = format!(
        r#"<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title></head>
<body><canvas id="game" width="{}" height="{}"></canvas><script type="module" src="./mauri-start.mjs"></script></body></html>
"#,
        m.width, m.height
    );
    // JSON stays outside HTML. JSON.parse also preserves literal "__proto__" keys.
    let startup = format!(
        "globalThis.mauriProject=JSON.parse({});\nawait import({});\n",
        json!(data.to_string()),
        json!(format!("./{entry}"))
    );
    ensure!(
        files
            .insert("mauri-start.mjs".into(), startup.into_bytes())
            .is_none(),
        "reserved module name mauri-start.mjs"
    );
    files.insert("index.html".into(), html.into_bytes());
    result["content"] = crate::content::index(p, true)?;
    export::publish(p, &files)?;
    result["dist"] = json!(p.root().join("dist"));
    Ok(result)
}
