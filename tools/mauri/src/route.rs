//! Deterministic game route replay via [`crate::browser::call`] (port of `tools/route.mjs`).

use crate::browser::Browser;
use crate::common::{pretty, sha, source_path};
use crate::project::Project;
use anyhow::{ensure, Context, Result};

use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};

const STEP_KEYS: &[&str] = &[
    "ticks",
    "input",
    "walk",
    "checks",
    "distances",
    "capture",
    "district",
    "camera",
    "includeUI",
];
const CHECK_KEYS: &[&str] = &["path", "entity", "equals", "min", "max"];
const DIST_KEYS: &[&str] = &["from", "to", "min", "max"];
const WALK_KEYS: &[&str] = &[
    "actor",
    "pivotY",
    "radius",
    "vertical",
    "path",
    "physics",
    "requireFloor",
];

/// MCP/CLI entry for `game_route`.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let obj = args.as_object().context("expected object arguments")?;
    for key in obj.keys() {
        ensure!(
            matches!(
                key.as_str(),
                "steps" | "renderer" | "width" | "height" | "trace"
            ),
            "unsupported game_route argument {key}"
        );
    }
    let steps = obj.get("steps").context("game_route requires steps")?;
    validate_steps(steps)?;
    let renderer = obj
        .get("renderer")
        .and_then(Value::as_str)
        .unwrap_or("auto");
    let native = renderer == "native";
    if native {
        ensure!(
            obj.get("trace") != Some(&Value::Bool(true)),
            "No native browser traces"
        );
        ensure!(
            !steps_has_distances(steps),
            "Pose distances require a browser"
        );
        ensure!(
            steps
                .as_array()
                .unwrap()
                .iter()
                .all(|s| s.get("district").is_none() && s["includeUI"] != true),
            "Native route requires a single scene without UI"
        );
    }
    for key in ["width", "height"] {
        if let Some(v) = obj.get(key) {
            ensure!(
                v.as_u64().is_some_and(|n| (1..=4096).contains(&n)),
                "Invalid {key}"
            );
        }
    }
    if let Some(v) = obj.get("trace") {
        ensure!(v.is_boolean(), "Expected boolean trace");
    }
    let dir = format!("captures/route-{}", capture_dir_id(steps)?);
    source_path(&dir)?;

    let run_args = json!({
        "renderer": renderer,
        "width": obj.get("width").cloned().unwrap_or(json!(960)),
        "height": obj.get("height").cloned().unwrap_or(json!(540)),
        "trace": obj.get("trace").and_then(Value::as_bool).unwrap_or(!native),
    });

    let outcome = (|| -> Result<Value> {
        let mut browser = if native {
            Driver::Native(Box::new(crate::native::Route::start(p, &run_args)?))
        } else {
            let mut chrome = None;
            crate::browser::call(p, &mut chrome, "game_run", &run_args)?;
            Driver::Web(Box::new(chrome))
        };
        let before = browser.telemetry(true)?;
        let replay = save_rel(p, &dir, "steps.json", &pretty(steps)?)?;
        let inspected = inspect_route(p, &mut browser, steps, &dir)?;
        let mut report = inspected;
        report
            .as_object_mut()
            .context("inspect result must be object")?
            .insert("replay".into(), json!(replay));
        report.as_object_mut().unwrap().insert(
            "options".into(),
            json!({
                "renderer": renderer,
                "width": run_args["width"],
                "height": run_args["height"],
                "trace": run_args["trace"],
            }),
        );
        report["revision"] = if native {
            json!({"source":crate::rust_export::revision(p)?,"mode":"native"})
        } else {
            crate::rust_export::status(p)?
        };
        if let Driver::Native(host) = &browser {
            report["environment"] = json!({"backend":host.backend,"mode":"native-offscreen","arch":std::env::consts::ARCH,"platform":std::env::consts::OS});
        }
        if let Some(after) = browser.telemetry(true)? {
            let memory = json!({"before":before,"after":after});
            report["memory"] = json!({"path":save_rel(p,&dir,"memory.json",&pretty(&memory)?)?,"comparison":compare_memory(&memory["before"],&memory["after"])});
        }
        if run_args["trace"] == true {
            if let Some(timeline) = browser.telemetry(false)? {
                report["timing"] = json!({"path":save_rel(p,&dir,"timeline.json",&pretty(&timeline)?)?,"longestMainSpan":timeline["longestMainSpan"],"dropped":timeline["dropped"]});
            }
        }
        let report_path = save_rel(p, &dir, "report.json", &pretty(&report)?)?;
        report
            .as_object_mut()
            .unwrap()
            .insert("report".into(), json!(report_path));
        Ok(report)
    })();

    outcome
}

fn capture_dir_id(steps: &Value) -> Result<String> {
    let mut bytes = pretty(steps)?;
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .context("system clock before UNIX epoch")?
        .as_nanos();
    bytes.extend_from_slice(&nanos.to_le_bytes());
    Ok(sha(&bytes)[..16].to_string())
}

fn save_rel(p: &Project, dir: &str, name: &str, bytes: &[u8]) -> Result<String> {
    let rel = format!("{dir}/{name}");
    source_path(&rel)?;
    p.write(&rel, bytes)?;
    Ok(rel)
}

fn steps_has_distances(steps: &Value) -> bool {
    steps
        .as_array()
        .is_some_and(|list| list.iter().any(|s| s.get("distances").is_some()))
}

pub fn compare_memory(before: &Value, after: &Value) -> Value {
    fn total(s: &Value) -> u64 {
        s.get("assets")
            .and_then(Value::as_array)
            .map(|assets| {
                assets
                    .iter()
                    .filter_map(|a| a.get("knownBytes").and_then(Value::as_u64))
                    .sum()
            })
            .unwrap_or(0)
    }
    let initial: std::collections::HashSet<_> = before
        .get("assets")
        .and_then(Value::as_array)
        .map(|assets| {
            assets
                .iter()
                .filter_map(|a| a.get("resource").cloned())
                .collect()
        })
        .unwrap_or_default();
    let after_assets = after.get("assets").and_then(Value::as_array);
    let remaining: Vec<_> = after_assets
        .map(|assets| {
            assets
                .iter()
                .filter(|a| a.get("resource").is_some_and(|r| !initial.contains(r)))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let unowned: Vec<_> = after_assets
        .map(|assets| {
            assets
                .iter()
                .filter(|a| {
                    !a.get("builtin").and_then(Value::as_bool).unwrap_or(false)
                        && !a.get("pinned").and_then(Value::as_bool).unwrap_or(false)
                        && a.get("owners")
                            .and_then(Value::as_array)
                            .is_some_and(|o| o.is_empty())
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let instance_before = before
        .get("instanceCacheCpuCapacityBytes")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let instance_after = after
        .get("instanceCacheCpuCapacityBytes")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    json!({
        "modelBytes": total(after),
        "modelDelta": total(after).saturating_sub(total(before)),
        "instanceCacheDelta": instance_after.saturating_sub(instance_before),
        "addedCount": remaining.len(),
        "largestAdded": remaining.into_iter().take(5).collect::<Vec<_>>(),
        "unownedCount": unowned.len(),
        "largestUnowned": unowned.into_iter().take(5).collect::<Vec<_>>(),
    })
}

fn validate_steps(steps: &Value) -> Result<()> {
    let list = steps
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 512)
        .context("Expected 1..512 route steps")?;
    for s in list {
        validate_step(s)?;
    }
    Ok(())
}

fn validate_step(s: &Value) -> Result<()> {
    let map = s.as_object().context("Invalid route step")?;
    for key in map.keys() {
        ensure!(STEP_KEYS.contains(&key.as_str()), "Invalid route step");
    }
    let ticks = s
        .get("ticks")
        .and_then(Value::as_u64)
        .filter(|n| (1..=3600).contains(n))
        .context("Invalid route step")?;
    let _ = ticks;

    if let Some(district) = s.get("district") {
        ensure!(
            district.as_str().is_some_and(|id| !id.is_empty()),
            "Invalid route step"
        );
    }
    if let Some(ui) = s.get("includeUI") {
        ensure!(ui.is_boolean(), "Invalid route step");
    }
    if let Some(cap) = s.get("capture") {
        ensure!(cap.is_boolean(), "Invalid route step");
    }
    if let Some(checks) = s.get("checks") {
        let checks = checks.as_array().context("Invalid route step")?;
        for c in checks {
            validate_check(c)?;
        }
    }
    if let Some(distances) = s.get("distances") {
        let distances = distances.as_array().context("Invalid route step")?;
        for d in distances {
            validate_distance(d)?;
        }
    }
    if let Some(camera) = s.get("camera") {
        validate_camera(camera)?;
    }
    if s.get("walk").is_some() {
        validate_walk(s.get("walk").unwrap())?;
        ensure!(
            !s.as_object().unwrap().contains_key("input"),
            "walk supplies input"
        );
    } else if let Some(input) = s.get("input") {
        normalize_input_value(input)?;
    }
    Ok(())
}

fn validate_check(c: &Value) -> Result<()> {
    let map = c.as_object().context("Invalid route check")?;
    for key in map.keys() {
        ensure!(CHECK_KEYS.contains(&key.as_str()), "Invalid route check");
    }
    let path = c
        .get("path")
        .and_then(Value::as_array)
        .filter(|p| !p.is_empty() && p.iter().all(|k| k.as_str().is_some_and(|s| !s.is_empty())))
        .context("Invalid route check")?;
    let _ = path;
    if let Some(entity) = c.get("entity") {
        ensure!(
            entity.as_str().is_some_and(|s| !s.is_empty()),
            "Invalid route check"
        );
    }
    if c.get("equals").is_some() {
        ensure!(
            !c.as_object().unwrap().contains_key("min")
                && !c.as_object().unwrap().contains_key("max"),
            "Invalid route check"
        );
    } else {
        let has_min = c.get("min").is_some();
        let has_max = c.get("max").is_some();
        ensure!(has_min || has_max, "Invalid route check");
        if let Some(min) = c.get("min") {
            ensure!(
                min.as_f64().is_some_and(|n| n.is_finite()),
                "Invalid route check"
            );
        }
        if let Some(max) = c.get("max") {
            ensure!(
                max.as_f64().is_some_and(|n| n.is_finite()),
                "Invalid route check"
            );
        }
        if let (Some(min), Some(max)) = (
            c.get("min").and_then(Value::as_f64),
            c.get("max").and_then(Value::as_f64),
        ) {
            ensure!(min <= max, "Invalid route check");
        }
    }
    Ok(())
}

fn validate_distance(d: &Value) -> Result<()> {
    let map = d.as_object().context("Invalid route distance")?;
    for key in map.keys() {
        ensure!(DIST_KEYS.contains(&key.as_str()), "Invalid route distance");
    }
    ensure!(
        valid_point(d.get("from")) && valid_point(d.get("to")),
        "Invalid route distance"
    );
    let has_min = d.get("min").is_some();
    let has_max = d.get("max").is_some();
    ensure!(has_min || has_max, "Invalid route distance");
    for key in ["min", "max"] {
        if let Some(v) = d.get(key) {
            let n = v.as_f64().filter(|x| x.is_finite() && *x >= 0.0);
            ensure!(n.is_some(), "Invalid route distance");
        }
    }
    if let (Some(min), Some(max)) = (
        d.get("min").and_then(Value::as_f64),
        d.get("max").and_then(Value::as_f64),
    ) {
        ensure!(min <= max, "Invalid route distance");
    }
    Ok(())
}

fn valid_point(v: Option<&Value>) -> bool {
    let Some(p) = v.and_then(Value::as_object) else {
        return false;
    };
    if !p
        .get("entity")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty())
    {
        return false;
    }
    if !p
        .keys()
        .all(|k| ["entity", "node", "offset"].contains(&k.as_str()))
    {
        return false;
    }
    if let Some(node) = p.get("node") {
        if !node.as_u64().is_some_and(|n| n <= i64::MAX as u64) {
            return false;
        }
    }
    if let Some(offset) = p.get("offset") {
        let Some(arr) = offset.as_array() else {
            return false;
        };
        if arr.len() != 3 || !arr.iter().all(|x| x.as_f64().is_some_and(f64::is_finite)) {
            return false;
        }
    }
    true
}

fn validate_camera(camera: &Value) -> Result<()> {
    if camera.is_null() {
        return Ok(());
    }
    let map = camera.as_object().context("Invalid route camera")?;
    let eye = map
        .get("eye")
        .and_then(Value::as_array)
        .filter(|a| a.len() == 3 && a.iter().all(|v| v.as_f64().is_some_and(f64::is_finite)));
    let target = map
        .get("target")
        .and_then(Value::as_array)
        .filter(|a| a.len() == 3 && a.iter().all(|v| v.as_f64().is_some_and(f64::is_finite)));
    let fov = map.get("fov").and_then(Value::as_f64).unwrap_or(50.0);
    ensure!(eye.is_some() && target.is_some(), "Invalid route camera");
    let eye = eye.unwrap();
    let target = target.unwrap();
    ensure!(!(0..3).all(|i| eye[i] == target[i]), "Invalid route camera");
    ensure!((1.0..179.0).contains(&fov), "Invalid route camera");
    Ok(())
}

fn validate_walk(w: &Value) -> Result<()> {
    let map = w.as_object().context("Expected walk object")?;
    for key in map.keys() {
        ensure!(WALK_KEYS.contains(&key.as_str()), "Expected walk object");
    }
    let actor = w
        .get("actor")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .context("Expected walk object")?;
    let _ = actor;
    let pivot_y = w
        .get("pivotY")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .context("Expected walk object")?;
    let radius = w
        .get("radius")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n > 0.0)
        .context("Expected walk object")?;
    let vertical = w
        .get("vertical")
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite() && *n > 0.0)
        .context("Expected walk object")?;
    let _ = (pivot_y, radius, vertical);
    if let Some(flag) = w.get("requireFloor") {
        ensure!(flag.is_boolean(), "Expected walk object");
    }
    if let Some(flag) = w.get("physics") {
        ensure!(flag.is_boolean(), "Expected walk object");
    }
    let path = w
        .get("path")
        .and_then(Value::as_array)
        .filter(|p| (2..=4096).contains(&p.len()) && p.iter().all(xyz))
        .context("Expected walk object")?;
    for window in path.windows(2) {
        let a = window[0].as_array().unwrap();
        let b = window[1].as_array().unwrap();
        let horiz = hypot2(
            a[0].as_f64().unwrap(),
            a[2].as_f64().unwrap(),
            b[0].as_f64().unwrap(),
            b[2].as_f64().unwrap(),
        );
        let same_y = a[1] == b[1];
        ensure!(
            horiz > 0.0 || same_y,
            "Walking requires horizontal travel between elevations"
        );
    }
    Ok(())
}

fn xyz(v: &Value) -> bool {
    v.as_array()
        .is_some_and(|a| a.len() == 3 && a.iter().all(|n| n.as_f64().is_some_and(f64::is_finite)))
}

fn hypot2(ax: f64, az: f64, bx: f64, bz: f64) -> f64 {
    let dx = ax - bx;
    let dz = az - bz;
    (dx * dx + dz * dz).sqrt()
}

fn normalize_input_value(value: &Value) -> Result<()> {
    let object = value.as_object().context("Expected an action object")?;
    for key in ["x", "z"] {
        if let Some(v) = object.get(key) {
            let n = v.as_f64().context("input bounds")?;
            ensure!(
                n.is_finite() && (-1.0..=1.0).contains(&n),
                "x must be between -1 and 1"
            );
        }
    }
    for key in ["interact", "restart"] {
        if let Some(v) = object.get(key) {
            ensure!(v.is_boolean(), "{key} must be boolean");
        }
    }
    if let Some(commands) = object.get("commands") {
        let list = commands
            .as_array()
            .context("commands must be a list of up to 64 valid UI command names")?;
        ensure!(
            list.len() <= 64,
            "commands must be a list of up to 64 valid UI command names"
        );
        for cmd in list {
            let name = cmd
                .as_str()
                .context("commands must be a list of up to 64 valid UI command names")?;
            ensure!(
                !name.is_empty()
                    && name.len() <= 64
                    && name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
                "commands must be a list of up to 64 valid UI command names"
            );
        }
    }
    Ok(())
}

enum Driver {
    Native(Box<crate::native::Route>),
    Web(Box<Option<Browser>>),
}
impl Driver {
    fn call(&mut self, p: &Project, name: &str, args: &Value) -> Result<Value> {
        match self {
            Self::Native(n) => n.call(name, args),
            Self::Web(w) => crate::browser::call(p, w, name, args),
        }
    }
    fn capture(&mut self, ui: bool) -> Result<Vec<u8>> {
        match self {
            Self::Native(n) => n.capture(),
            Self::Web(w) => w.as_mut().as_mut().context("No browser")?.route_capture(ui),
        }
    }
    fn probe(&mut self, script: &'static str, arg: &Value) -> Result<Value> {
        match self {
            Self::Web(w) => w
                .as_mut()
                .as_mut()
                .context("No browser")?
                .probe(script, arg),
            Self::Native(n) => n.ask(arg.clone()),
        }
    }
    fn telemetry(&mut self, memory: bool) -> Result<Option<Value>> {
        if matches!(self, Self::Native(_)) {
            return Ok(None);
        }
        let data = self.probe("memory=>engine.traceReport?.(memory)??null", &json!(memory))?;
        Ok((!data.is_null()).then_some(data))
    }
}

fn inspect_route(p: &Project, browser: &mut Driver, steps: &Value, dir: &str) -> Result<Value> {
    let list = steps.as_array().unwrap();
    let mut tick: u64 = 0;
    let mut frames = Vec::new();
    let mut walks = Vec::new();
    let mut measurements = Vec::new();
    let mut points = json!({});
    for (i, step) in list.iter().enumerate() {
        for (j, d) in step["distances"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            points[format!("{i}-{j}a")] = d["from"].clone();
            points[format!("{i}-{j}b")] = d["to"].clone();
        }
    }
    if points != json!({}) {
        browser.probe("points=>engine.setPosePoints(points)", &points)?;
    }

    for (index, s) in list.iter().enumerate() {
        let ticks = s.get("ticks").and_then(Value::as_u64).unwrap() as u32;
        if let Some(input) = s.get("input") {
            browser.call(p, "game_input", &json!({ "actions": input }))?;
        } else if !s.as_object().unwrap().contains_key("walk") {
            browser.call(p, "game_input", &json!({ "actions": {} }))?;
        }

        let mut failure: Option<Value> = None;
        let mut state = Value::Null;

        if let Some(id) = s.get("district").and_then(Value::as_str) {
            if let Err(err) = browser.call(p, "game_district", &json!({ "id": id })) {
                failure = Some(json!({ "error": err.to_string() }));
            }
        }
        if failure.is_none() && s.as_object().unwrap().contains_key("camera") {
            let camera = s.get("camera").cloned().unwrap_or(Value::Null);
            if let Err(err) = browser.call(p, "game_camera", &json!({ "camera": camera })) {
                failure = Some(json!({ "error": err.to_string() }));
            }
        }

        if failure.is_none() {
            if let Some(walk) = s.get("walk") {
                let physics = walk["physics"] == true;
                let toggle = |b: &mut Driver, enabled: bool| {
                    b.probe(
                        "a=>engine.setPhysicsDebug(a.enabled)",
                        &json!({"op":"physics","enabled":enabled}),
                    )
                };
                if physics {
                    toggle(browser, true)?;
                }
                let mut result = run_walk(p, browser, walk, ticks, &mut tick)?;
                if physics {
                    if let Err(f) = &mut result {
                        f["failure"]["physics"]=browser.probe("({actor})=>{const hits=engine.physicsDebug()?.sweeps?.filter(h=>h.a===actor)??[];return {count:hits.length,hits:hits.slice(0,16)}}",&json!({"op":"sweeps","actor":walk["actor"]}))?;
                    }
                    toggle(browser, false)?;
                }
                match result {
                    Ok((frame, summary)) => {
                        state = frame;
                        walks.push(walk_entry(index, &summary));
                    }
                    Err(walk_failure) => {
                        state = walk_failure.get("state").cloned().unwrap_or(Value::Null);
                        failure = walk_failure.get("failure").cloned();
                        if let Some(summary) = walk_failure.get("summary") {
                            walks.push(walk_entry(index, summary));
                        }
                    }
                }
            } else {
                match browser.call(p, "game_step", &json!({ "ticks": ticks })) {
                    Ok(frame) => {
                        tick += u64::from(ticks);
                        state = frame;
                    }
                    Err(err) => {
                        failure =
                            Some(json!({ "error": err.to_string(), "lastCompletedTick": tick }));
                    }
                }
            }
        }

        if failure.is_none() {
            for check in s
                .get("checks")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[])
            {
                if let Some(f) = run_check(&state, check) {
                    failure = Some(f);
                    break;
                }
            }
        }

        if failure.is_none() {
            if let Some(checks) = s["distances"].as_array().filter(|d| !d.is_empty()) {
                let positions = browser.probe("()=>engine.posePoints()", &Value::Null)?;
                for (j, d) in checks.iter().enumerate() {
                    let a = &positions[format!("{index}-{j}a")];
                    let b = &positions[format!("{index}-{j}b")];
                    let dist = (xyz(a) && xyz(b)).then(|| {
                        (0..3)
                            .map(|k| (a[k].as_f64().unwrap() - b[k].as_f64().unwrap()).powi(2))
                            .sum::<f64>()
                            .sqrt()
                    });
                    let entry =
                        json!({"index":index,"tick":tick,"check":d,"from":a,"to":b,"actual":dist});
                    measurements.push(entry.clone());
                    if !dist.is_some_and(|v| {
                        v.is_finite()
                            && v >= d["min"].as_f64().unwrap_or(0.)
                            && v <= d["max"].as_f64().unwrap_or(f64::INFINITY)
                    }) {
                        failure = Some(json!({"distance":entry,"missing":dist.is_none()}));
                        break;
                    }
                }
            }
        }
        let should_capture = failure.is_some()
            || s.get("capture").and_then(Value::as_bool).unwrap_or(false)
            || index + 1 == list.len();
        if should_capture {
            let png = browser.capture(s["includeUI"] == true)?;
            let path = save_rel(p, dir, &format!("{index}.png"), &png)?;
            frames.push(json!({ "index": index, "tick": tick, "path": path }));
        }

        if let Some(failure_val) = failure {
            let mut out = json!({
                "passed": false,
                "index": index,
                "tick": tick,
                "failure": failure_val,
                "frames": frames,
            });
            if !walks.is_empty() {
                out["walks"] = Value::Array(walks);
            }
            out["distances"] = json!(measurements);
            return Ok(out);
        }
    }

    let mut out =
        json!({ "distances":measurements,"passed": true, "tick": tick, "frames": frames });
    if !walks.is_empty() {
        out["walks"] = Value::Array(walks);
    }
    Ok(out)
}

fn run_check(state: &Value, check: &Value) -> Option<Value> {
    let path = check.get("path")?.as_array()?;
    let path_keys: Vec<&str> = path.iter().filter_map(|k| k.as_str()).collect();
    if path_keys.len() != path.len() {
        return Some(json!({ "check": check, "missing": true }));
    }
    let actual = resolve_path(
        state,
        check.get("entity").and_then(Value::as_str),
        &path_keys,
    );
    let ok = if check.get("equals").is_some() {
        matches!((actual, check.get("equals")), (Some(a), Some(e)) if a == e)
    } else {
        actual.and_then(Value::as_f64).is_some_and(|n| {
            n.is_finite()
                && n >= check
                    .get("min")
                    .and_then(Value::as_f64)
                    .unwrap_or(f64::NEG_INFINITY)
                && n <= check
                    .get("max")
                    .and_then(Value::as_f64)
                    .unwrap_or(f64::INFINITY)
        })
    };
    if ok {
        None
    } else {
        Some(json!({
            "check": check,
            "actual": actual.cloned().unwrap_or(Value::Null),
            "missing": actual.is_none(),
        }))
    }
}

fn resolve_path<'a>(state: &'a Value, entity: Option<&str>, path: &[&str]) -> Option<&'a Value> {
    let mut actual: &Value = if let Some(id) = entity {
        state
            .get("entities")?
            .as_array()?
            .iter()
            .find(|e| e.get("id").and_then(Value::as_str) == Some(id))?
    } else {
        state
    };
    for key in path {
        actual = if actual.is_array() {
            actual.get(key.parse::<usize>().ok()?)?
        } else {
            actual.get(*key)?
        };
    }
    Some(actual)
}

fn walk_entry(index: usize, summary: &Value) -> Value {
    let mut entry = json!({ "index": index });
    if let Some(obj) = summary.as_object() {
        for (k, v) in obj {
            entry[k] = v.clone();
        }
    }
    entry
}

fn run_walk(
    p: &Project,
    browser: &mut Driver,
    walk: &Value,
    limit: u32,
    tick: &mut u64,
) -> Result<std::result::Result<(Value, Value), Value>> {
    let actor = walk["actor"].as_str().unwrap();
    let pivot_y = walk["pivotY"].as_f64().unwrap();
    let radius = walk["radius"].as_f64().unwrap();
    let vertical = walk["vertical"].as_f64().unwrap();
    let path = walk["path"].as_array().unwrap();
    let mut summary = json!({
        "actor": actor,
        "reached": 0,
        "maxVertical": 0.0,
        "maxLateral": 0.0,
        "samples": [],
    });
    let mut index: usize = 0;
    let mut best = f64::INFINITY;
    let mut last_progress: u32 = 0;
    let inspect = browser.call(p, "game_inspect", &json!({}))?;
    let mut state = inspect.get("frame").cloned().unwrap_or(inspect);

    for step_tick in 0..=limit {
        if walk["requireFloor"] == true
            && browser.probe(
                "({actor})=>engine.characterOnFloor?.(actor)??null",
                &json!({"op":"floor","actor":actor}),
            )? != true
        {
            return Ok(Err(walk_fail(
                &state,
                &summary,
                actor,
                index,
                path,
                "no_floor",
                json!({}),
            )));
        }
        let Some(position) = entity_position(&state, actor) else {
            return Ok(Err(walk_fail(
                &state,
                &summary,
                actor,
                index,
                path,
                "missing_position",
                json!({}),
            )));
        };
        let feet = [position[0], position[1] - pivot_y, position[2]];
        let a = path[index.saturating_sub(1)].as_array().unwrap();
        let b = path[index].as_array().unwrap();
        let ax = a[0].as_f64().unwrap();
        let ay = a[1].as_f64().unwrap();
        let az = a[2].as_f64().unwrap();
        let bx = b[0].as_f64().unwrap();
        let by = b[1].as_f64().unwrap();
        let bz = b[2].as_f64().unwrap();
        let dx = bx - ax;
        let dz = bz - az;
        let den = dx * dx + dz * dz;
        let t = if den == 0.0 {
            0.0
        } else {
            ((feet[0] - ax) * dx + (feet[2] - az) * dz) / den
        }
        .clamp(0.0, 1.0);
        let expected = [ax + t * (bx - ax), ay + t * (by - ay), az + t * (bz - az)];
        let lateral = hypot2(feet[0], feet[2], expected[0], expected[2]);
        let dy = (feet[1] - expected[1]).abs();
        if let Some(obj) = summary.as_object_mut() {
            let max_v = obj["maxVertical"].as_f64().unwrap();
            let max_l = obj["maxLateral"].as_f64().unwrap();
            obj.insert("maxVertical".into(), json!(max_v.max(dy)));
            obj.insert("maxLateral".into(), json!(max_l.max(lateral)));
        }
        if lateral > radius {
            let reason = if index == 0 {
                "wrong_start"
            } else {
                "off_path"
            };
            return Ok(Err(walk_fail(
                &state,
                &summary,
                actor,
                index,
                path,
                reason,
                json!({ "feet": feet, "expected": expected, "lateral": lateral }),
            )));
        }
        if dy > vertical {
            return Ok(Err(walk_fail(
                &state,
                &summary,
                actor,
                index,
                path,
                "height",
                json!({ "feet": feet, "expected": expected, "dy": dy }),
            )));
        }
        while index < path.len() {
            let target = path[index].as_array().unwrap();
            let tx = target[0].as_f64().unwrap();
            let ty = target[1].as_f64().unwrap();
            let tz = target[2].as_f64().unwrap();
            if hypot2(feet[0], feet[2], tx, tz) <= radius && (feet[1] - ty).abs() <= vertical {
                if let Some(obj) = summary.as_object_mut() {
                    obj["reached"] = json!(index + 1);
                    let samples = obj.get_mut("samples").unwrap().as_array_mut().unwrap();
                    samples.push(json!({ "tick": step_tick, "waypoint": index, "feet": feet }));
                }
                index += 1;
                best = f64::INFINITY;
            } else {
                break;
            }
        }
        if index == path.len() {
            return Ok(Ok((state, summary)));
        }
        let target = path[index].as_array().unwrap();
        let remaining = hypot2(
            feet[0],
            feet[2],
            target[0].as_f64().unwrap(),
            target[2].as_f64().unwrap(),
        );
        if remaining < best - 0.001 {
            best = remaining;
            last_progress = step_tick;
        }
        if step_tick >= last_progress + 60 {
            return Ok(Err(walk_fail(
                &state,
                &summary,
                actor,
                index,
                path,
                "stalled",
                json!({ "feet": feet, "remaining": remaining }),
            )));
        }
        if step_tick == limit {
            return Ok(Err(walk_fail(
                &state,
                &summary,
                actor,
                index,
                path,
                "timeout",
                json!({ "feet": feet, "remaining": remaining }),
            )));
        }
        let input = if remaining > 0.0 {
            json!({
                "x": (target[0].as_f64().unwrap() - feet[0]) / remaining,
                "z": (target[2].as_f64().unwrap() - feet[2]) / remaining,
            })
        } else {
            json!({})
        };
        browser.call(p, "game_input", &json!({ "actions": input }))?;
        state = browser.call(p, "game_step", &json!({ "ticks": 1 }))?;
        *tick += 1;
    }
    Ok(Err(walk_fail(
        &state,
        &summary,
        actor,
        index,
        path,
        "timeout",
        json!({}),
    )))
}

fn walk_fail(
    state: &Value,
    summary: &Value,
    actor: &str,
    index: usize,
    path: &[Value],
    reason: &str,
    detail: Value,
) -> Value {
    let target = path.get(index).cloned().unwrap_or(Value::Null);
    let mut failure = json!({
        "reason": reason,
        "actor": actor,
        "waypoint": index,
        "target": target,
    });
    if let (Some(obj), Some(detail_obj)) = (failure.as_object_mut(), detail.as_object()) {
        for (k, v) in detail_obj {
            obj.insert(k.clone(), v.clone());
        }
    }
    json!({ "state": state, "summary": summary, "failure": failure })
}

fn entity_position(frame: &Value, actor: &str) -> Option<[f64; 3]> {
    let pos = frame
        .get("entities")?
        .as_array()?
        .iter()
        .find(|e| e.get("id").and_then(Value::as_str) == Some(actor))?
        .get("position")?
        .as_array()?;
    if pos.len() != 3 {
        return None;
    }
    Some([pos[0].as_f64()?, pos[1].as_f64()?, pos[2].as_f64()?])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::Project;
    use serde_json::json;

    #[test]
    fn validate_steps_bounds() {
        assert!(validate_steps(&json!([])).is_err());
        assert!(validate_steps(&json!([{"ticks": 0}])).is_err());
        assert!(validate_steps(&json!([{"ticks": 1}])).is_ok());
    }

    #[test]
    fn validate_rejects_walk_and_input() {
        let bad = json!([{
            "ticks": 1,
            "input": {"x": 0},
            "walk": {"actor":"p","pivotY":1.0,"radius":0.1,"vertical":0.1,"path":[[0.0,0.0,0.0],[1.0,0.0,0.0]]}
        }]);
        assert!(validate_steps(&bad).is_err());
    }

    #[test]
    fn validate_check_min_max_order() {
        let bad = json!([{"ticks": 1, "checks": [{"path": ["x"], "min": 3, "max": 1}]}]);
        assert!(validate_steps(&bad).is_err());
        assert!(validate_steps(
            &json!([{"ticks": 1, "checks": [{"path": ["x"], "min": 1, "max": 3}]}])
        )
        .is_ok());
    }

    #[test]
    fn validate_camera_eye_target() {
        let bad = json!([{"ticks": 1, "camera": {"eye": [1,2,3], "target": [1,2,3]}}]);
        assert!(validate_steps(&bad).is_err());
    }

    #[test]
    fn resolve_path_and_check() {
        let state =
            json!({ "actor": { "x": 2 }, "entities": [{"id": "p", "position": [1.0, 0.0, 3.0]}] });
        assert!(run_check(&state, &json!({"path": ["actor", "x"], "min": 2, "max": 2})).is_none());
        let fail = run_check(&state, &json!({"path": ["other"], "equals": null})).unwrap();
        assert_eq!(fail["missing"], true);
        assert!(run_check(
            &state,
            &json!({"entity": "p", "path": ["position", "2"], "equals": 3.0})
        )
        .is_none());
    }

    #[test]
    fn compare_memory_port() {
        let result = compare_memory(
            &json!({"assets": [], "instanceCacheCpuCapacityBytes": 10}),
            &json!({
                "assets": [
                    {"resource": 1, "knownBytes": 6, "owners": ["a", "b"]},
                    {"resource": 2, "knownBytes": 3, "owners": [], "pinned": true},
                    {"resource": 3, "knownBytes": 1, "owners": []}
                ],
                "instanceCacheCpuCapacityBytes": 15
            }),
        );
        assert_eq!(result["modelDelta"], 10);
        assert_eq!(result["instanceCacheDelta"], 5);
        assert_eq!(
            result["largestUnowned"].as_array().unwrap()[0]["resource"],
            3
        );
    }

    #[test]
    fn capture_dir_id_stable_length() -> Result<()> {
        let id = capture_dir_id(&json!([{"ticks": 1}]))?;
        assert_eq!(id.len(), 16);
        Ok(())
    }

    #[test]
    fn save_rel_uses_source_path() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = Project::open(dir.path())?;
        let dir = "captures/route-test";
        save_rel(&p, dir, "steps.json", b"[]\n")?;
        assert!(p.resolve("captures/route-test/steps.json")?.is_file());
        Ok(())
    }

    #[test]
    fn native_rejects_incompatible_options_before_launch() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let p = Project::open(dir.path())?;
        for steps in [
            json!([{"ticks":1,"includeUI":true}]),
            json!([{"ticks":1,"distances":[{"from":{"entity":"a"},"to":{"entity":"b"},"min":0}]}]),
        ] {
            let err = run(&p, &json!({"steps":steps,"renderer":"native"}))
                .unwrap_err()
                .to_string();
            assert!(
                err.contains("single scene") || err.contains("distances"),
                "{err}"
            );
        }
        Ok(())
    }
}
