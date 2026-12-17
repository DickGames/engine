//! Standalone HTML comparison of two `game_route` capture reports.
//!
//! Ports `tools/route-compare.mjs`. Escapes hostile strings, embeds PNG frames
//! as data URLs, and writes under `captures/`. No process spawning.

use crate::common::{pretty, source_path};
use crate::project::Project;
use anyhow::{bail, ensure, Context, Result};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
#[cfg(unix)]
use std::io::Read;

const PNG_MAGIC: [u8; 8] = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/// Build a local HTML comparison. Args: `{before, after, changes?}`.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let obj = args.as_object().context("Expected arguments object")?;
    let before = obj
        .get("before")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("Expected before report path")?;
    let after = obj
        .get("after")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("Expected after report path")?;
    let changes = match obj.get("changes") {
        None => Vec::new(),
        Some(Value::Array(items)) => items.clone(),
        Some(_) => bail!("Expected a list of changes"),
    };

    let a = load_side(p, before)?;
    let b = load_side(p, after)?;
    let same_steps = a.steps == b.steps;

    let mut keys: Vec<String> = a.frames.keys().chain(b.frames.keys()).cloned().collect();
    keys.sort();
    keys.dedup();
    keys.sort_by_key(|x| frame_key_order(x));
    ensure!(!keys.is_empty(), "No captured frames");

    let mut rows = String::new();
    let mut paired = 0usize;
    for k in &keys {
        let left = a.frames.get(k);
        let right = b.frames.get(k);
        let frame = left.or(right).expect("key from union");
        if left.is_some() && right.is_some() {
            paired += 1;
        }
        let index = frame.get("index").and_then(Value::as_i64).unwrap_or(0);
        let tick = frame.get("tick").and_then(Value::as_i64).unwrap_or(0);
        rows.push_str(&format!(
            "<h2>Step {} · tick {}</h2><div>{}{}</div>",
            index + 1,
            tick,
            image_html(p, left, "Before")?,
            image_html(p, right, "After")?,
        ));
    }

    let mut distances = String::new();
    if has_distances(&a.report) || has_distances(&b.report) {
        distances.push_str("<h2>Measured distances (m)</h2><div>");
        for side in [&a, &b] {
            let value = side
                .report
                .get("distances")
                .cloned()
                .unwrap_or_else(|| json!([]));
            distances.push_str("<pre>");
            distances.push_str(&escape_json(&value)?);
            distances.push_str("</pre>");
        }
        distances.push_str("</div>");
    }

    let changes_html = if changes.is_empty() {
        "<p>No change list supplied</p>".to_string()
    } else {
        format!("<pre>{}</pre>", escape_json(&Value::Array(changes))?)
    };

    let details = Value::Array(vec![side_detail(&a)?, side_detail(&b)?]);

    let html = format!(
        r#"<!doctype html><html lang="en"><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
 <meta name="viewport" content="width=device-width,initial-scale=1">
 <title>Route comparison</title><style>
 body{{max-width:1200px;margin:auto;padding:3vw;font:16px/1.5 system-ui;color:#172636;background:#f5f7fa}}
 div{{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}}
 figure{{margin:0}}img{{width:100%}}pre{{white-space:pre-wrap;overflow-wrap:anywhere;background:white;padding:1em}}
 @media(max-width:650px){{div{{grid-template-columns:1fr}}}}
 </style><h1>Route comparison</h1><p>{steps} · {paired} of {total} captures paired by step and tick</p>
 <div>{status_a}{status_b}</div>{rows}
 {distances}
 <h2>Supplied changes</h2>{changes}
 <details><summary>Replay inputs and revisions</summary><pre>{details}</pre></details></html>"#,
        steps = if same_steps {
            "Same replay steps"
        } else {
            "Warning · Replay steps differ"
        },
        paired = paired,
        total = keys.len(),
        status_a = status_html(&a.report, "Before")?,
        status_b = status_html(&b.report, "After")?,
        rows = rows,
        distances = distances,
        changes = changes_html,
        details = escape_json(&details)?,
    );

    let path = format!("captures/comparison-{}.html", random_uuid()?);
    source_path(&path)?;
    p.write(&path, html.as_bytes())?;

    Ok(json!({
        "path": path,
        "sameSteps": same_steps,
        "paired": paired,
        "unpaired": keys.len() - paired,
        "beforePassed": a.report.get("passed").and_then(Value::as_bool).unwrap_or(false),
        "afterPassed": b.report.get("passed").and_then(Value::as_bool).unwrap_or(false),
    }))
}

struct Side {
    report: Value,
    frames: HashMap<String, Value>,
    steps: Value,
}

fn load_side(p: &Project, path: &str) -> Result<Side> {
    ensure!(
        is_route_report_path(path),
        "Expected a game_route report under captures/"
    );
    source_path(path)?;
    let dir = path
        .strip_suffix("report.json")
        .context("Expected a game_route report under captures/")?;
    let report: Value = serde_json::from_slice(&p.read(path)?).context("Invalid route report")?;
    ensure!(
        report.get("passed").and_then(Value::as_bool).is_some(),
        "Invalid route report"
    );
    let frames_val = report
        .get("frames")
        .and_then(Value::as_array)
        .context("Invalid route report")?;
    let replay = report
        .get("replay")
        .and_then(Value::as_str)
        .context("Invalid route report")?;
    ensure!(replay == format!("{dir}steps.json"), "Invalid route report");
    source_path(replay)?;

    let mut frames = HashMap::new();
    for frame in frames_val {
        let index = frame
            .get("index")
            .and_then(as_integer)
            .context("Invalid route frame")?;
        let tick = frame
            .get("tick")
            .and_then(as_integer)
            .context("Invalid route frame")?;
        let frame_path = frame
            .get("path")
            .and_then(Value::as_str)
            .context("Invalid route frame")?;
        ensure!(
            frame_path.starts_with(dir) && is_frame_file(&frame_path[dir.len()..]),
            "Invalid route frame"
        );
        source_path(frame_path)?;
        let key = format!("{index}/{tick}");
        if frames.contains_key(&key) {
            bail!("Invalid route frame");
        }
        frames.insert(key, frame.clone());
    }

    let steps: Value = serde_json::from_slice(&p.read(replay)?).context("Invalid route steps")?;
    Ok(Side {
        report,
        frames,
        steps,
    })
}

fn is_route_report_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("captures/route-") else {
        return false;
    };
    let Some((name, suffix)) = rest.split_once('/') else {
        return false;
    };
    suffix == "report.json"
        && !name.is_empty()
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn is_frame_file(name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".png") else {
        return false;
    };
    !stem.is_empty() && stem.chars().all(|c| c.is_ascii_digit())
}

fn as_integer(value: &Value) -> Option<i64> {
    match value {
        Value::Number(n) => n.as_i64().or_else(|| {
            let f = n.as_f64()?;
            if f.fract() == 0.0 && f >= i64::MIN as f64 && f <= i64::MAX as f64 {
                Some(f as i64)
            } else {
                None
            }
        }),
        _ => None,
    }
}

fn frame_key_order(key: &str) -> (i64, i64) {
    let mut parts = key.splitn(2, '/');
    let a = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let b = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (a, b)
}

fn image_html(p: &Project, frame: Option<&Value>, label: &str) -> Result<String> {
    let Some(frame) = frame else {
        return Ok(format!("<p>{label} · No capture</p>"));
    };
    let path = frame
        .get("path")
        .and_then(Value::as_str)
        .context("Invalid route frame")?;
    source_path(path)?;
    let bytes = p.read(path)?;
    ensure!(bytes.len() >= 8 && bytes[..8] == PNG_MAGIC, "Expected PNG");
    Ok(format!(
        r#"<figure><img alt="{label}" src="data:image/png;base64,{}"><figcaption>{label}</figcaption></figure>"#,
        B64.encode(&bytes)
    ))
}

fn status_html(report: &Value, label: &str) -> Result<String> {
    let passed = report
        .get("passed")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let backend = report
        .get("environment")
        .and_then(|e| e.get("backend"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let tick = js_string(report.get("tick"));
    let mut out = format!(
        "<section><h2>{} · {}</h2><p>{} · tick {}</p>",
        escape(label),
        if passed { "Passed" } else { "Failed" },
        escape(backend),
        escape(&tick),
    );
    if let Some(failure) = report.get("failure").filter(|v| js_boolean(v)) {
        out.push_str("<pre>");
        out.push_str(&escape_json(failure)?);
        out.push_str("</pre>");
    }
    out.push_str("</section>");
    Ok(out)
}

fn side_detail(side: &Side) -> Result<Value> {
    let mut options = match side.report.get("options") {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    };
    let trace = side
        .report
        .get("options")
        .and_then(|o| o.get("trace"))
        .map(js_boolean)
        .unwrap_or(false);
    options.insert("trace".into(), Value::Bool(trace));
    Ok(json!({
        "revision": side.report.get("revision").cloned().unwrap_or(Value::Null),
        "options": Value::Object(options),
        "steps": side.steps.clone(),
    }))
}

fn has_distances(report: &Value) -> bool {
    match report.get("distances") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(false)) => false,
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => false,
        Some(Value::String(s)) if s.is_empty() => false,
        Some(_) => true,
    }
}

fn js_boolean(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Number(n)) => n.to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(c),
        }
    }
    out
}

fn escape_json(value: &Value) -> Result<String> {
    let bytes = pretty(value)?;
    let text = std::str::from_utf8(&bytes).context("pretty JSON must be UTF-8")?;
    Ok(escape(text))
}

fn random_uuid() -> Result<String> {
    let mut bytes = [0u8; 16];
    fill_entropy(&mut bytes)?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    Ok(format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0],
        bytes[1],
        bytes[2],
        bytes[3],
        bytes[4],
        bytes[5],
        bytes[6],
        bytes[7],
        bytes[8],
        bytes[9],
        bytes[10],
        bytes[11],
        bytes[12],
        bytes[13],
        bytes[14],
        bytes[15]
    ))
}

fn fill_entropy(buf: &mut [u8]) -> Result<()> {
    #[cfg(unix)]
    {
        std::fs::File::open("/dev/urandom")
            .context("open /dev/urandom")?
            .read_exact(buf)
            .context("read /dev/urandom")?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        use std::collections::hash_map::RandomState;
        use std::hash::{BuildHasher, Hasher};
        for chunk in buf.chunks_mut(8) {
            let mut hasher = RandomState::new().build_hasher();
            hasher.write_u64(0x636f6d70617265);
            let mixed = hasher.finish().to_le_bytes();
            chunk.copy_from_slice(&mixed[..chunk.len()]);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn open_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let p = Project::open(dir.path()).expect("open");
        (dir, p)
    }

    fn write_report(
        p: &Project,
        name: &str,
        tick: i64,
        image: Option<&str>,
        steps: Value,
    ) -> String {
        let dir = format!("captures/route-{name}/");
        let png = format!("{dir}0.png");
        p.write(&png, &PNG_MAGIC).expect("png");
        let steps_path = format!("{dir}steps.json");
        p.write(&steps_path, &pretty(&steps).unwrap())
            .expect("steps");
        let report_path = format!("{dir}report.json");
        let report = json!({
            "passed": true,
            "tick": tick,
            "replay": steps_path,
            "frames": [{
                "index": 0,
                "tick": tick,
                "path": image.unwrap_or(&png),
            }],
        });
        p.write(&report_path, &pretty(&report).unwrap())
            .expect("report");
        report_path
    }

    #[test]
    fn comparison_keeps_unmatched_ticks_escapes_and_confines_captures() {
        let (_dir, p) = open_project();
        let before = write_report(&p, "first", 10, None, json!([{ "ticks": 10 }]));
        let after = write_report(&p, "second", 20, None, json!([{ "ticks": 20 }]));
        let result = run(
            &p,
            &json!({
                "before": before,
                "after": after,
                "changes": [{ "id": "</pre><script>" }],
            }),
        )
        .expect("compare");
        assert_eq!(result["sameSteps"], false);
        assert_eq!(result["paired"], 0);
        assert_eq!(result["unpaired"], 2);
        let path = result["path"].as_str().unwrap();
        assert!(path.starts_with("captures/comparison-"));
        assert!(path.ends_with(".html"));
        let html = String::from_utf8(p.read(path).unwrap()).unwrap();
        assert!(html.contains("Replay steps differ"));
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;"));

        let bad = write_report(
            &p,
            "bad",
            10,
            Some("captures/route-first/0.png"),
            json!([{ "ticks": 10 }]),
        );
        let err = run(&p, &json!({ "before": before, "after": bad })).unwrap_err();
        assert!(err.to_string().contains("Invalid route frame"), "{err}");

        let err = run(&p, &json!({ "before": before, "after": "../report.json" })).unwrap_err();
        assert!(err.to_string().contains("Expected a game_route"), "{err}");
    }

    #[test]
    fn pairs_matching_steps_and_rejects_non_png() {
        let (_dir, p) = open_project();
        let before = write_report(&p, "alpha", 3, None, json!([{ "ticks": 3 }]));
        let after = write_report(&p, "beta", 3, None, json!([{ "ticks": 3 }]));
        let result = run(&p, &json!({ "before": before, "after": after })).unwrap();
        assert_eq!(result["sameSteps"], true);
        assert_eq!(result["paired"], 1);
        assert_eq!(result["unpaired"], 0);

        p.write("captures/route-alpha/0.png", b"not-a-png").unwrap();
        let err = run(&p, &json!({ "before": before, "after": after })).unwrap_err();
        assert!(err.to_string().contains("Expected PNG"), "{err}");
    }

    #[test]
    fn escape_blocks_markup_in_status_fields() {
        assert_eq!(escape(r#"">&<"#), "&quot;&gt;&amp;&lt;");
        let html = status_html(
            &json!({
                "passed": false,
                "tick": "<img>",
                "environment": { "backend": "<b>" },
                "failure": { "msg": "</pre><script>alert(1)</script>" },
            }),
            "Before",
        )
        .unwrap();
        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;"));
        assert!(html.contains("&lt;img&gt;"));
        assert!(html.contains("&lt;b&gt;"));
    }
}
