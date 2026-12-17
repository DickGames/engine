//! Flat XZ room layout and stacked-floor building routes (port of `tools/layout.mjs`).
//!
//! Pure planning: no project file writes. Caller holds [`Project::lock`] and clears
//! any pending journal. MCP maps `room_layout` → [`room`], `building_layout` →
//! [`building`]; CLI `layout` uses [`run`] (same dispatch as JS `arrange`).

use anyhow::{anyhow, bail, Result};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

#[cfg(test)]
use crate::project::Project;

const MAX_RECORDS: usize = 96;
const MAX_RULE_ITEMS: usize = 64;
const MAX_FLOORS: usize = 32;
const MAX_LINKS: usize = 128;
const MAX_LIMIT: i64 = 5000;
const MAX_GRID_CELLS: i64 = 50_000;
const MAX_REJECTED: usize = 24;
const MAX_STEPS: i64 = 512;
const MAX_ROUTE_FRAMES: usize = 30_000;

/// CLI / shared entry: floors → building, else room (JS `arrange`).
#[cfg(test)]
fn run(_p: &Project, args: &Value) -> Result<Value> {
    if args.get("floors").is_some() {
        building(args)
    } else {
        room(args)
    }
}

/// MCP `room_layout` / JS `arrange`.
pub fn room(args: &Value) -> Result<Value> {
    if args.get("floors").is_some() {
        return building(args);
    }
    arrange_room(args)
}

/// MCP `building_layout` / JS `buildingLayout`.
pub fn building(args: &Value) -> Result<Value> {
    building_layout(args)
}

type V2 = [f64; 2];
type V3 = [f64; 3];
type Rect = [f64; 4];
type NamedPath = (String, Vec<V2>);
type PathList = Vec<NamedPath>;
type PlacedPaths = (Vec<Footprint>, PathList);
type GraphHop = (String, Vec<V3>, f64, Option<String>);
type FloorGraph = HashMap<String, Vec<GraphHop>>;

#[derive(Clone)]
struct Footprint {
    id: String,
    center: V2,
    half: V2,
}

#[derive(Clone)]
struct Waypoint {
    id: String,
    at: V2,
}

#[derive(Clone)]
struct Seat {
    id: String,
    approach: V2,
    position: V3,
    forward: V2,
}

#[derive(Clone)]
struct ItemRule {
    id: String,
    half: V2,
    rule_type: String,
    near: Option<String>,
    fraction: Option<f64>,
    gap: Option<f64>,
    side: Option<String>,
    access: Option<String>,
    seat_height: Option<f64>,
}

struct ItemSearch<'a> {
    items: &'a [(Footprint, Vec<V2>)],
    fixed: &'a [Footprint],
    placed: &'a mut Vec<Footprint>,
    points: &'a [Waypoint],
    bounds: Rect,
    radius: f64,
    limit: usize,
    attempts: &'a mut usize,
    exhausted: &'a mut bool,
    rejected: &'a mut Vec<Value>,
}

struct RuleSearch<'a> {
    items: &'a [ItemRule],
    bounds: Rect,
    radius: f64,
    grid: f64,
    limit: usize,
    fixed: &'a [Footprint],
    points: &'a [Waypoint],
    attempts: &'a mut usize,
    last: &'a mut Option<Value>,
    chosen: &'a mut Vec<(String, V2, V2)>,
    seats: &'a mut Vec<Seat>,
    goal_extra: &'a mut Vec<Waypoint>,
    actors: Option<&'a Value>,
}

fn pair(v: &Value) -> Option<V2> {
    let a = v.as_array()?;
    if a.len() != 2 {
        return None;
    }
    let x = a[0].as_f64()?;
    let z = a[1].as_f64()?;
    if x.is_finite() && z.is_finite() {
        Some([x, z])
    } else {
        None
    }
}

fn as_int(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Some(i)
            } else if let Some(u) = n.as_u64() {
                i64::try_from(u).ok()
            } else if let Some(f) = n.as_f64() {
                if f.is_finite() && f.fract() == 0.0 && f >= i64::MIN as f64 && f <= i64::MAX as f64
                {
                    Some(f as i64)
                } else {
                    None
                }
            } else {
                None
            }
        }
        _ => None,
    }
}

fn finite(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn positive(n: f64) -> bool {
    n.is_finite() && n > 0.0
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && !id.contains('/')
}

fn box_of(center: V2, half: V2, r: f64) -> Rect {
    [
        center[0] - half[0] - r,
        center[1] - half[1] - r,
        center[0] + half[0] + r,
        center[1] + half[1] + r,
    ]
}

fn hits(a: Rect, b: Rect) -> bool {
    a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1]
}

fn inside(a: Rect, b: Rect) -> bool {
    a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]
}

fn uniq_sorted(mut vals: Vec<f64>) -> Vec<f64> {
    vals.sort_by(|a, b| a.partial_cmp(b).expect("finite layout coords"));
    vals.dedup_by(|a, b| *a == *b);
    vals
}

enum RouteResult {
    Paths(PathList),
    Err {
        error: &'static str,
        target: String,
        blocked_by: Vec<String>,
    },
}

fn routes(bounds: Rect, blocks: &[Footprint], points: &[Waypoint], r: f64) -> RouteResult {
    let walls: Vec<Rect> = blocks.iter().map(|b| box_of(b.center, b.half, r)).collect();

    let axis = |i: usize| -> Vec<f64> {
        let mut cuts = vec![bounds[i], bounds[i + 2]];
        for w in &walls {
            cuts.push(w[i]);
            cuts.push(w[i + 2]);
        }
        cuts.sort_by(|a, b| a.partial_cmp(b).expect("finite layout coords"));
        let mut vals: Vec<f64> = points.iter().map(|p| p.at[i]).collect();
        for j in 1..cuts.len() {
            vals.push((cuts[j] + cuts[j - 1]) / 2.0);
        }
        uniq_sorted(vals)
    };

    let xs = axis(0);
    let zs = axis(1);
    let w = xs.len();
    let n_cells = w * zs.len();

    let index = |at: V2| -> Option<usize> {
        let xi = xs.iter().position(|&x| x == at[0])?;
        let zi = zs.iter().position(|&z| z == at[1])?;
        Some(zi * w + xi)
    };
    let pos = |i: usize| -> V2 { [xs[i % w], zs[i / w]] };

    let clear = |a: V2, b: V2| -> bool {
        let edge = [
            a[0].min(b[0]),
            a[1].min(b[1]),
            a[0].max(b[0]),
            a[1].max(b[1]),
        ];
        inside(edge, bounds) && walls.iter().all(|&wall| !hits(edge, wall))
    };

    let Some(start) = index(points[0].at) else {
        return RouteResult::Err {
            error: "unreachable",
            target: points[0].id.clone(),
            blocked_by: Vec::new(),
        };
    };

    let mut queue = Vec::new();
    let mut prev: HashMap<usize, Option<usize>> = HashMap::new();
    if clear(pos(start), pos(start)) {
        queue.push(start);
        prev.insert(start, None);
    }

    let mut n = 0usize;
    while n < queue.len() {
        let i = queue[n];
        n += 1;
        let left = if i % w != 0 { i - 1 } else { usize::MAX };
        let right = if i % w < w - 1 { i + 1 } else { usize::MAX };
        let up = i.checked_sub(w).unwrap_or(usize::MAX);
        let down = i + w;
        for j in [up, down, left, right] {
            if j == usize::MAX || j >= n_cells || prev.contains_key(&j) {
                continue;
            }
            if !clear(pos(i), pos(j)) {
                continue;
            }
            prev.insert(j, Some(i));
            queue.push(j);
        }
    }

    let mut paths = Vec::with_capacity(points.len());
    for p in points {
        let mut i = match index(p.at) {
            Some(i) if prev.contains_key(&i) => i,
            _ => {
                let blocked_by: Vec<String> = blocks
                    .iter()
                    .zip(walls.iter())
                    .filter(|(_, wall)| {
                        let a = points[0].at;
                        let b = p.at;
                        hits([a[0], a[1], a[0], a[1]], **wall)
                            || hits([b[0], b[1], b[0], b[1]], **wall)
                    })
                    .map(|(b, _)| b.id.clone())
                    .collect();
                return RouteResult::Err {
                    error: "unreachable",
                    target: p.id.clone(),
                    blocked_by,
                };
            }
        };
        let mut path: Vec<V2> = Vec::new();
        loop {
            let pt = pos(i);
            if path.len() >= 2 {
                let a = path[path.len() - 2];
                let b = path[path.len() - 1];
                if (a[0] == b[0] && b[0] == pt[0]) || (a[1] == b[1] && b[1] == pt[1]) {
                    path.pop();
                }
            }
            path.push(pt);
            match prev.get(&i).copied().flatten() {
                Some(parent) => i = parent,
                None => break,
            }
        }
        path.reverse();
        paths.push((p.id.clone(), path));
    }
    RouteResult::Paths(paths)
}

fn paths_to_value(paths: &[NamedPath]) -> Value {
    Value::Array(
        paths
            .iter()
            .map(|(id, path)| {
                json!({
                    "id": id,
                    "path": path.iter().map(|p| json!([p[0], p[1]])).collect::<Vec<_>>()
                })
            })
            .collect(),
    )
}

fn route_error_value(error: &str, target: &str, blocked_by: &[String]) -> Value {
    let mut m = Map::new();
    m.insert("error".into(), json!(error));
    m.insert("target".into(), json!(target));
    if !blocked_by.is_empty() {
        m.insert("blockedBy".into(), json!(blocked_by));
    }
    Value::Object(m)
}

fn parse_bounds(v: &Value) -> Result<Rect> {
    let a = v.as_array().filter(|a| a.len() == 4).ok_or_else(|| {
        anyhow!("Expected walking bounds, radius, targets and search limit 1..5000")
    })?;
    let nums: Vec<f64> = a.iter().filter_map(Value::as_f64).collect();
    if nums.len() != 4
        || !nums.iter().all(|n| n.is_finite())
        || nums[0] >= nums[2]
        || nums[1] >= nums[3]
    {
        bail!("Expected walking bounds, radius, targets and search limit 1..5000");
    }
    Ok([nums[0], nums[1], nums[2], nums[3]])
}

fn parse_waypoints(v: Option<&Value>) -> Result<Vec<Waypoint>> {
    let arr = v
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty())
        .ok_or_else(|| {
            anyhow!("Expected walking bounds, radius, targets and search limit 1..5000")
        })?;
    let mut out = Vec::with_capacity(arr.len());
    for p in arr {
        let id = p
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Missing or duplicate id"))?
            .to_string();
        let at = pair(p.get("at").unwrap_or(&Value::Null)).ok_or_else(|| {
            anyhow!("Invalid footprints, targets or candidates (maximum 96 records)")
        })?;
        out.push(Waypoint { id, at });
    }
    Ok(out)
}

fn parse_footprints(
    v: Option<&Value>,
    require_candidates: bool,
) -> Result<Vec<(Footprint, Vec<V2>)>> {
    let arr = match v {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(a)) => a,
        _ => bail!("Invalid footprints, targets or candidates (maximum 96 records)"),
    };
    let mut out = Vec::with_capacity(arr.len());
    for b in arr {
        let id = b
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Missing or duplicate id"))?
            .to_string();
        let half = pair(b.get("half").unwrap_or(&Value::Null))
            .filter(|h| h[0] > 0.0 && h[1] > 0.0)
            .ok_or_else(|| {
                anyhow!("Invalid footprints, targets or candidates (maximum 96 records)")
            })?;
        let candidates = if require_candidates {
            let c = b
                .get("candidates")
                .and_then(Value::as_array)
                .filter(|c| !c.is_empty())
                .ok_or_else(|| {
                    anyhow!("Invalid footprints, targets or candidates (maximum 96 records)")
                })?;
            let mut list = Vec::with_capacity(c.len());
            for p in c {
                list.push(pair(p).ok_or_else(|| {
                    anyhow!("Invalid footprints, targets or candidates (maximum 96 records)")
                })?);
            }
            list
        } else {
            let center = pair(b.get("center").unwrap_or(&Value::Null)).ok_or_else(|| {
                anyhow!("Invalid footprints, targets or candidates (maximum 96 records)")
            })?;
            vec![center]
        };
        let center = candidates[0];
        out.push((Footprint { id, center, half }, candidates));
    }
    Ok(out)
}

fn layout_search(args: &Value) -> Result<Value> {
    let bounds = parse_bounds(args.get("bounds").ok_or_else(|| {
        anyhow!("Expected walking bounds, radius, targets and search limit 1..5000")
    })?)?;
    let radius = finite(args.get("radius"))
        .filter(|&r| r >= 0.0)
        .ok_or_else(|| {
            anyhow!("Expected walking bounds, radius, targets and search limit 1..5000")
        })?;
    let limit = match args.get("limit") {
        None | Some(Value::Null) => 500,
        Some(v) => as_int(v)
            .filter(|&n| (1..=MAX_LIMIT).contains(&n))
            .ok_or_else(|| {
                anyhow!("Expected walking bounds, radius, targets and search limit 1..5000")
            })?,
    } as usize;

    let points = parse_waypoints(args.get("points"))?;
    let fixed_raw = parse_footprints(args.get("fixed"), false)?;
    let items_raw = parse_footprints(args.get("items"), true)?;

    let mut ids = HashSet::new();
    for id in fixed_raw
        .iter()
        .map(|(f, _)| f.id.as_str())
        .chain(items_raw.iter().map(|(f, _)| f.id.as_str()))
        .chain(points.iter().map(|p| p.id.as_str()))
    {
        if !ids.insert(id.to_string()) {
            bail!("Missing or duplicate id");
        }
    }
    if ids.len() > MAX_RECORDS {
        bail!("Invalid footprints, targets or candidates (maximum 96 records)");
    }

    let fixed: Vec<Footprint> = fixed_raw.into_iter().map(|(f, _)| f).collect();
    let items = items_raw;

    let mut rejected = Vec::new();
    let mut placed: Vec<Footprint> = Vec::new();
    let mut attempts = 0usize;
    let mut exhausted = false;

    match routes(bounds, &fixed, &points, radius) {
        RouteResult::Err {
            error,
            target,
            blocked_by,
        } => {
            let mut opens_route = Vec::new();
            if error == "unreachable" {
                for block in &fixed {
                    let without: Vec<Footprint> =
                        fixed.iter().filter(|b| b.id != block.id).cloned().collect();
                    if !matches!(
                        routes(bounds, &without, &points, radius),
                        RouteResult::Err { .. }
                    ) {
                        opens_route.push(block.id.clone());
                    }
                }
            }
            let mut out = route_error_value(error, &target, &blocked_by);
            if let Value::Object(ref mut m) = out {
                m.insert("ok".into(), json!(false));
                m.insert("opensRoute".into(), json!(opens_route));
            }
            Ok(out)
        }
        RouteResult::Paths(base_paths) => {
            let result = {
                let mut search = ItemSearch {
                    items: &items,
                    fixed: &fixed,
                    placed: &mut placed,
                    points: &points,
                    bounds,
                    radius,
                    limit,
                    attempts: &mut attempts,
                    exhausted: &mut exhausted,
                    rejected: &mut rejected,
                };
                search_items(0, &mut search, &base_paths)
            };
            match result {
                Some((placed, paths)) => Ok(json!({
                    "ok": true,
                    "attempts": attempts,
                    "rejected": rejected,
                    "placed": placed.iter().map(|p| json!({
                        "id": p.id,
                        "center": [p.center[0], p.center[1]],
                        "half": [p.half[0], p.half[1]]
                    })).collect::<Vec<_>>(),
                    "paths": paths_to_value(&paths)
                })),
                None => Ok(json!({
                    "ok": false,
                    "attempts": attempts,
                    "rejected": rejected,
                    "error": if exhausted { "limit" } else { "no_candidate_layout" }
                })),
            }
        }
    }
}

fn search_items(i: usize, s: &mut ItemSearch<'_>, paths: &[NamedPath]) -> Option<PlacedPaths> {
    if i == s.items.len() {
        return Some((s.placed.clone(), paths.to_vec()));
    }
    let proto = s.items[i].0.clone();
    let candidates = s.items[i].1.clone();
    for center in candidates {
        if *s.attempts >= s.limit {
            *s.exhausted = true;
            break;
        }
        *s.attempts += 1;
        let item = Footprint {
            id: proto.id.clone(),
            center,
            half: proto.half,
        };
        let rect = box_of(item.center, item.half, 0.0);
        let mut others: Vec<Footprint> = s.fixed.to_vec();
        others.extend(s.placed.iter().cloned());
        let hit = others
            .iter()
            .find(|b| hits(rect, box_of(b.center, b.half, 0.0)));
        let check: std::result::Result<PathList, Value> = if !inside(rect, s.bounds) {
            Err(json!({"error": "outside"}))
        } else if let Some(other) = hit {
            Err(json!({"error": "overlap", "other": other.id}))
        } else {
            let mut with_item = others;
            with_item.push(item.clone());
            match routes(s.bounds, &with_item, s.points, s.radius) {
                RouteResult::Paths(p) => Ok(p),
                RouteResult::Err {
                    error,
                    target,
                    blocked_by,
                } => {
                    let mut e = route_error_value(error, &target, &blocked_by);
                    if error == "unreachable" {
                        if let Value::Object(ref mut m) = e {
                            m.insert("opensRoute".into(), json!([item.id]));
                        }
                    }
                    Err(e)
                }
            }
        };
        match check {
            Ok(next_paths) => {
                s.placed.push(item);
                if let Some(result) = search_items(i + 1, s, &next_paths) {
                    return Some(result);
                }
                s.placed.pop();
                if *s.exhausted {
                    break;
                }
            }
            Err(mut err) => {
                if s.rejected.len() < MAX_REJECTED {
                    if let Value::Object(ref mut m) = err {
                        m.insert("id".into(), json!(proto.id));
                        m.insert("center".into(), json!([center[0], center[1]]));
                    }
                    s.rejected.push(err);
                }
            }
        }
    }
    None
}

fn footprint_json(f: &Footprint) -> Value {
    json!({
        "id": f.id,
        "center": [f.center[0], f.center[1]],
        "half": [f.half[0], f.half[1]]
    })
}

fn build_layout_args(
    bounds: Rect,
    radius: f64,
    limit: usize,
    fixed: &[Footprint],
    points: &[Waypoint],
    extra: &[Waypoint],
    chosen: &[(String, V2, V2)],
) -> Value {
    json!({
        "bounds": [bounds[0], bounds[1], bounds[2], bounds[3]],
        "radius": radius,
        "limit": limit,
        "points": points.iter().chain(extra.iter()).map(|p| json!({
            "id": p.id, "at": [p.at[0], p.at[1]]
        })).collect::<Vec<_>>(),
        "fixed": fixed.iter().map(footprint_json).collect::<Vec<_>>(),
        "items": chosen.iter().map(|(id, half, center)| json!({
            "id": id,
            "half": [half[0], half[1]],
            "candidates": [[center[0], center[1]]]
        })).collect::<Vec<_>>()
    })
}

fn spec_from_parts(bounds: Rect, radius: f64, fixed: &[Footprint]) -> Value {
    json!({
        "bounds": [bounds[0], bounds[1], bounds[2], bounds[3]],
        "radius": radius,
        "fixed": fixed.iter().map(footprint_json).collect::<Vec<_>>()
    })
}

fn find_ref(near: &str, fixed: &[Footprint], chosen: &[(String, V2, V2)]) -> Option<Footprint> {
    fixed.iter().find(|f| f.id == near).cloned().or_else(|| {
        chosen
            .iter()
            .find(|(id, _, _)| id == near)
            .map(|(id, half, center)| Footprint {
                id: id.clone(),
                center: *center,
                half: *half,
            })
    })
}

fn arrange_room(spec: &Value) -> Result<Value> {
    let items = spec.get("items").and_then(Value::as_array);
    let has_rule = items.is_some_and(|arr| arr.iter().any(|i| i.get("rule").is_some()));
    if !has_rule {
        return layout_search(spec);
    }

    let bounds = parse_bounds(
        spec.get("bounds")
            .ok_or_else(|| anyhow!("Invalid room or dimensions"))?,
    )?;
    let [l, t, r, b] = bounds;
    let radius = finite(spec.get("radius"))
        .filter(|&x| x >= 0.0)
        .ok_or_else(|| anyhow!("Invalid room or dimensions"))?;

    let items_arr = items.unwrap();
    if items_arr.len() > MAX_RULE_ITEMS {
        bail!("Invalid room or dimensions");
    }
    for i in items_arr {
        let _half = pair(i.get("half").unwrap_or(&Value::Null))
            .filter(|h| h[0] > 0.0 && h[1] > 0.0)
            .ok_or_else(|| anyhow!("Invalid room or dimensions"))?;
    }

    let grid = match spec.get("grid") {
        None | Some(Value::Null) => 0.25,
        Some(v) => finite(Some(v)).ok_or_else(|| anyhow!("Invalid grid or limit"))?,
    };
    let limit = match spec.get("limit") {
        None | Some(Value::Null) => 500,
        Some(v) => as_int(v).ok_or_else(|| anyhow!("Invalid grid or limit"))?,
    };
    if !grid.is_finite()
        || grid <= 0.0
        || ((r - l) / grid).ceil() as i64 * ((b - t) / grid).ceil() as i64 > MAX_GRID_CELLS
        || l + grid == l
        || t + grid == t
        || !(1..=MAX_LIMIT).contains(&limit)
    {
        bail!("Invalid grid or limit");
    }
    let limit = limit as usize;

    let fixed = parse_footprints(spec.get("fixed"), false)?
        .into_iter()
        .map(|(f, _)| f)
        .collect::<Vec<_>>();
    let points = parse_waypoints(spec.get("points"))?;

    let mut parsed_items = Vec::with_capacity(items_arr.len());
    for i in items_arr {
        let id = i
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Missing or duplicate id"))?
            .to_string();
        let half = pair(i.get("half").unwrap_or(&Value::Null))
            .filter(|h| h[0] > 0.0 && h[1] > 0.0)
            .ok_or_else(|| anyhow!("Invalid room or dimensions"))?;
        let rule = i.get("rule").unwrap_or(&Value::Null);
        let rule_obj = rule.as_object();
        let rule_type = rule_obj
            .and_then(|o| o.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        parsed_items.push(ItemRule {
            id,
            half,
            rule_type,
            near: rule_obj
                .and_then(|o| o.get("near"))
                .and_then(Value::as_str)
                .map(str::to_string),
            fraction: rule_obj
                .and_then(|o| o.get("fraction"))
                .and_then(Value::as_f64),
            gap: rule_obj.and_then(|o| o.get("gap")).and_then(Value::as_f64),
            side: rule_obj
                .and_then(|o| o.get("side"))
                .and_then(Value::as_str)
                .map(str::to_string),
            access: rule_obj
                .and_then(|o| o.get("access"))
                .and_then(Value::as_str)
                .map(str::to_string),
            seat_height: rule_obj
                .and_then(|o| o.get("seatHeight"))
                .and_then(Value::as_f64),
        });
    }

    let mut attempts = 0usize;
    let mut last: Option<Value> = None;
    let mut chosen: Vec<(String, V2, V2)> = Vec::new();
    let mut seats: Vec<Seat> = Vec::new();
    let mut goal_extra: Vec<Waypoint> = Vec::new();
    let actors = spec.get("actors");

    let result = {
        let mut search = RuleSearch {
            items: &parsed_items,
            bounds,
            radius,
            grid,
            limit,
            fixed: &fixed,
            points: &points,
            attempts: &mut attempts,
            last: &mut last,
            chosen: &mut chosen,
            seats: &mut seats,
            goal_extra: &mut goal_extra,
            actors,
        };
        search_rules(0, &mut search)?
    };

    match result {
        Some(mut plan) => {
            if let Value::Object(ref mut m) = plan {
                m.insert("attempts".into(), json!(attempts));
            }
            Ok(plan)
        }
        None => Ok(json!({
            "ok": false,
            "error": if attempts >= limit { "limit" } else { "no_candidate_layout" },
            "attempts": attempts,
            "last": last
        })),
    }
}

fn search_rules(i: usize, s: &mut RuleSearch<'_>) -> Result<Option<Value>> {
    let [l, t, r, b] = s.bounds;
    if i == s.items.len() {
        let args = build_layout_args(
            s.bounds,
            s.radius,
            s.limit,
            s.fixed,
            s.points,
            s.goal_extra,
            s.chosen,
        );
        let result = layout_search(&args)?;
        if result.get("ok") == Some(&json!(true)) {
            let mut plan = result.as_object().cloned().unwrap_or_default();
            plan.insert(
                "points".into(),
                json!(s
                    .points
                    .iter()
                    .chain(s.goal_extra.iter())
                    .map(|p| json!({"id": p.id, "at": [p.at[0], p.at[1]]}))
                    .collect::<Vec<_>>()),
            );
            plan.insert(
                "seats".into(),
                json!(s
                    .seats
                    .iter()
                    .map(|seat| json!({
                        "id": seat.id,
                        "approach": [seat.approach[0], seat.approach[1]],
                        "position": [seat.position[0], seat.position[1], seat.position[2]],
                        "forward": [seat.forward[0], seat.forward[1]]
                    }))
                    .collect::<Vec<_>>()),
            );
            let mut plan_val = Value::Object(plan);
            if let Some(actors) = s.actors {
                match rehearsal(
                    &spec_from_parts(s.bounds, s.radius, s.fixed),
                    &plan_val,
                    actors,
                    1.2,
                ) {
                    Ok(demo) => {
                        if let Value::Object(ref mut m) = plan_val {
                            m.insert("demo".into(), demo);
                        }
                    }
                    Err(e) => {
                        *s.last = Some(json!({"error": e.to_string()}));
                        return Ok(None);
                    }
                }
            }
            return Ok(Some(plan_val));
        }
        *s.last = Some(result);
        return Ok(None);
    }

    let item = s.items[i].clone();
    let ref_fp = match &item.near {
        Some(near) => {
            let found = find_ref(near, s.fixed, s.chosen);
            if found.is_none() {
                bail!("Unknown earlier anchor {near}");
            }
            found
        }
        None => None,
    };

    let mut options: Vec<V2> = Vec::new();
    if item.rule_type == "along" {
        let refr = ref_fp
            .as_ref()
            .ok_or_else(|| anyhow!("Expected anchor, fraction and gap"))?;
        let fraction = item
            .fraction
            .filter(|f| (0.0..=1.0).contains(f))
            .ok_or_else(|| anyhow!("Expected anchor, fraction and gap"))?;
        let gap = item
            .gap
            .filter(|g| *g >= 0.0 && g.is_finite())
            .ok_or_else(|| anyhow!("Expected anchor, fraction and gap"))?;
        let sign = if item.side.as_deref() == Some("north") {
            -1.0
        } else {
            1.0
        };
        options.push([
            refr.center[0] + (2.0 * fraction - 1.0) * refr.half[0],
            refr.center[1] + sign * (refr.half[1] + item.half[1] + gap),
        ]);
    } else if item.rule_type == "free" {
        let [x, z] = ref_fp
            .as_ref()
            .map(|f| f.center)
            .unwrap_or([(l + r) / 2.0, (t + b) / 2.0]);
        let mut a = l + item.half[0];
        while a <= r - item.half[0] {
            let mut c = t + item.half[1];
            while c <= b - item.half[1] {
                options.push([a, c]);
                c += s.grid;
            }
            a += s.grid;
        }
        options.sort_by(|p, q| {
            let cp = (p[0] - x).powi(2) + (p[1] - z).powi(2);
            let cq = (q[0] - x).powi(2) + (q[1] - z).powi(2);
            cp.partial_cmp(&cq).expect("finite free-placement cost")
        });
    } else {
        bail!("Expected free or along");
    }

    for center in options {
        if *s.attempts >= s.limit {
            return Ok(None);
        }
        *s.attempts += 1;
        let sign = if item.side.as_deref() == Some("north") {
            -1.0
        } else {
            1.0
        };
        let at = [
            center[0],
            center[1] + sign * (item.half[1] + s.radius + 0.12),
        ];
        s.chosen.push((item.id.clone(), item.half, center));
        let mut pushed_access = false;
        let mut pushed_seat = false;
        if let Some(access) = &item.access {
            s.goal_extra.push(Waypoint {
                id: access.clone(),
                at,
            });
            pushed_access = true;
        }
        if let Some(seat_height) = item.seat_height {
            if item.access.is_none()
                || item.rule_type != "along"
                || !seat_height.is_finite()
                || seat_height <= 0.0
            {
                bail!("Invalid seat");
            }
            s.seats.push(Seat {
                id: item.id.clone(),
                approach: at,
                position: [center[0], seat_height, center[1]],
                forward: [0.0, -sign],
            });
            pushed_seat = true;
        }
        let check_args = build_layout_args(
            s.bounds,
            s.radius,
            s.limit,
            s.fixed,
            s.points,
            s.goal_extra,
            s.chosen,
        );
        let check = layout_search(&check_args)?;
        if check.get("ok") == Some(&json!(true)) {
            if let Some(result) = search_rules(i + 1, s)? {
                return Ok(Some(result));
            }
        } else {
            *s.last = Some(check);
        }
        s.chosen.pop();
        if pushed_access {
            s.goal_extra.pop();
        }
        if pushed_seat {
            s.seats.pop();
        }
    }
    Ok(None)
}

fn rehearsal(spec: &Value, plan: &Value, assignments: &Value, speed: f64) -> Result<Value> {
    if !(speed > 0.0 && speed.is_finite()) {
        bail!("Invalid speed");
    }
    let bounds = parse_bounds(spec.get("bounds").unwrap_or(&Value::Null))?;
    let radius = finite(spec.get("radius")).ok_or_else(|| anyhow!("Invalid speed"))?;
    let fixed = parse_footprints(spec.get("fixed"), false)?
        .into_iter()
        .map(|(f, _)| f)
        .collect::<Vec<_>>();
    let placed = parse_footprints(plan.get("placed"), false)?
        .into_iter()
        .map(|(f, _)| f)
        .collect::<Vec<_>>();
    let mut blocked = fixed;
    blocked.extend(placed);

    let assigns = assignments
        .as_array()
        .filter(|a| !a.is_empty())
        .ok_or_else(|| anyhow!("Expected distinct actor starts"))?;
    let starts: Vec<&str> = assigns
        .iter()
        .map(|a| {
            a.get("start")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("Expected distinct actor starts"))
        })
        .collect::<Result<Vec<_>>>()?;
    if starts.iter().collect::<HashSet<_>>().len() != starts.len() {
        bail!("Expected distinct actor starts");
    }

    let seats_arr = plan
        .get("seats")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let points_arr = plan
        .get("points")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut taken = HashSet::new();
    let mut tracks = Vec::new();
    for a in assigns {
        let start = a.get("start").and_then(Value::as_str).unwrap();
        let seat = a
            .get("seat")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Expected distinct actor starts"))?;
        if !taken.insert(seat) {
            bail!("Occupied seat {seat}");
        }
        let target = seats_arr
            .iter()
            .find(|s| s.get("id").and_then(Value::as_str) == Some(seat))
            .ok_or_else(|| anyhow!("Missing start or seat"))?;
        let origin = points_arr
            .iter()
            .find(|p| p.get("id").and_then(Value::as_str) == Some(start))
            .ok_or_else(|| anyhow!("Missing start or seat"))?;
        let origin_at = pair(origin.get("at").unwrap_or(&Value::Null))
            .ok_or_else(|| anyhow!("Missing start or seat"))?;
        let approach = pair(target.get("approach").unwrap_or(&Value::Null))
            .ok_or_else(|| anyhow!("Missing start or seat"))?;
        let position = target
            .get("position")
            .and_then(Value::as_array)
            .filter(|p| p.len() == 3)
            .ok_or_else(|| anyhow!("Missing start or seat"))?;
        let pos = [
            position[0].as_f64().unwrap_or(f64::NAN),
            position[1].as_f64().unwrap_or(f64::NAN),
            position[2].as_f64().unwrap_or(f64::NAN),
        ];
        if !pos.iter().all(|n| n.is_finite()) {
            bail!("Missing start or seat");
        }

        let waypoints = [
            Waypoint {
                id: start.to_string(),
                at: origin_at,
            },
            Waypoint {
                id: seat.to_string(),
                at: approach,
            },
        ];
        let path = match routes(bounds, &blocked, &waypoints, radius) {
            RouteResult::Paths(paths) => paths
                .into_iter()
                .nth(1)
                .map(|(_, p)| p)
                .ok_or_else(|| anyhow!("No approach to {seat}"))?,
            RouteResult::Err { .. } => bail!("No approach to {seat}"),
        };
        let mut frames = vec![path[0]];
        for end in path.iter().skip(1) {
            let a = *frames.last().unwrap();
            let n = ((end[0] - a[0]).hypot(end[1] - a[1]) * 30.0 / speed).ceil() as usize;
            if n + frames.len() > MAX_ROUTE_FRAMES {
                bail!("Route too long");
            }
            for k in 1..=n {
                let f = k as f64 / n as f64;
                frames.push([a[0] + (end[0] - a[0]) * f, a[1] + (end[1] - a[1]) * f]);
            }
        }
        let transfer = [
            pos[0].min(approach[0]),
            pos[2].min(approach[1]),
            pos[0].max(approach[0]),
            pos[2].max(approach[1]),
        ];
        if blocked
            .iter()
            .any(|o| o.id != seat && hits(transfer, box_of(o.center, o.half, radius)))
        {
            bail!("Blocked seat transfer");
        }
        tracks.push((start.to_string(), seat.to_string(), frames, approach, pos));
    }

    let duration = tracks.iter().map(|t| t.2.len()).max().unwrap_or(0) + 20;
    let at_fn = |track: &(String, String, Vec<V2>, V2, V3), k: usize| -> V2 {
        if k < track.2.len() {
            track.2[k]
        } else {
            let f = ((k - track.2.len() + 1) as f64 / 20.0).min(1.0);
            let approach = track.3;
            let pos = track.4;
            [
                approach[0] + (pos[0] - approach[0]) * f,
                approach[1] + (pos[2] - approach[1]) * f,
            ]
        }
    };

    let mut minimum: Option<f64> = None;
    for i in 0..tracks.len() {
        for j in 0..i {
            for k in 1..duration {
                let a0 = at_fn(&tracks[i], k - 1);
                let a1 = at_fn(&tracks[i], k);
                let b0 = at_fn(&tracks[j], k - 1);
                let b1 = at_fn(&tracks[j], k);
                let a = [a0[0] - b0[0], a0[1] - b0[1]];
                let v = [a1[0] - b1[0] - a[0], a1[1] - b1[1] - a[1]];
                let denom = v[0] * v[0] + v[1] * v[1];
                let f = if denom == 0.0 {
                    0.0
                } else {
                    (-(a[0] * v[0] + a[1] * v[1]) / denom).clamp(0.0, 1.0)
                };
                let d = (a[0] + f * v[0]).hypot(a[1] + f * v[1]);
                if d < 2.0 * radius {
                    bail!("Actors collide at tick {k}");
                }
                minimum = Some(minimum.map_or(d, |m| m.min(d)));
            }
        }
    }

    Ok(json!({
        "hz": 30,
        "transferTicks": 20,
        "minimum": minimum,
        "tracks": tracks.iter().map(|(start, seat, walk, _, _)| json!({
            "start": start,
            "seat": seat,
            "walk": walk.iter().map(|p| json!([p[0], p[1]])).collect::<Vec<_>>()
        })).collect::<Vec<_>>()
    }))
}

fn path_length(path: &[V3]) -> f64 {
    path.windows(2)
        .map(|w| {
            let dx = w[1][0] - w[0][0];
            let dy = w[1][1] - w[0][1];
            let dz = w[1][2] - w[0][2];
            (dx * dx + dy * dy + dz * dz).sqrt()
        })
        .sum()
}

fn graph_connect(graph: &mut FloorGraph, a: &str, b: &str, path: Vec<V3>, link: Option<String>) {
    let cost = path_length(&path);
    let rev: Vec<V3> = path.iter().rev().copied().collect();
    graph
        .entry(a.to_string())
        .or_default()
        .push((b.to_string(), path, cost, link.clone()));
    graph
        .entry(b.to_string())
        .or_default()
        .push((a.to_string(), rev, cost, link));
}

fn building_layout(args: &Value) -> Result<Value> {
    let floors = args
        .get("floors")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty() && a.len() <= MAX_FLOORS)
        .ok_or_else(|| anyhow!("Expected floors, links and positive actor dimensions"))?;
    let links = args
        .get("links")
        .and_then(Value::as_array)
        .filter(|a| a.len() <= MAX_LINKS)
        .ok_or_else(|| anyhow!("Expected floors, links and positive actor dimensions"))?;
    let radius = finite(args.get("radius"))
        .filter(|&n| positive(n))
        .ok_or_else(|| anyhow!("Expected floors, links and positive actor dimensions"))?;
    let height = finite(args.get("height"))
        .filter(|&n| positive(n))
        .ok_or_else(|| anyhow!("Expected floors, links and positive actor dimensions"))?;
    let max_rise = finite(args.get("maxRise"))
        .filter(|&n| positive(n))
        .ok_or_else(|| anyhow!("Expected floors, links and positive actor dimensions"))?;
    let max_grade = finite(args.get("maxGrade"))
        .filter(|&n| positive(n))
        .ok_or_else(|| anyhow!("Expected floors, links and positive actor dimensions"))?;
    let min_tread = finite(args.get("minTread"))
        .filter(|&n| positive(n))
        .ok_or_else(|| anyhow!("Expected floors, links and positive actor dimensions"))?;
    let start = args
        .get("start")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Unknown building start"))?;

    let mut nodes: HashMap<String, V3> = HashMap::new();
    let mut graph: FloorGraph = HashMap::new();
    let mut plans = Vec::new();
    let mut seen = HashSet::new();
    let mut ordered_nodes = Vec::new();

    for floor in floors {
        let id = floor
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| valid_id(s))
            .ok_or_else(|| {
                anyhow!("Expected unique floor ID, elevation and single-floor geometry")
            })?;
        if seen.contains(id) || floor.get("actors").is_some() || floor.get("floors").is_some() {
            bail!("Expected unique floor ID, elevation and single-floor geometry");
        }
        let y = finite(floor.get("y")).ok_or_else(|| {
            anyhow!("Expected unique floor ID, elevation and single-floor geometry")
        })?;
        seen.insert(id.to_string());

        let mut floor_spec = floor.clone();
        if let Value::Object(ref mut m) = floor_spec {
            m.insert("radius".into(), json!(radius));
            m.remove("id");
            m.remove("y");
            m.remove("actors");
            m.remove("floors");
        }
        let plan = arrange_room(&floor_spec)?;
        if plan.get("ok") != Some(&json!(true)) {
            return Ok(json!({
                "ok": false,
                "error": "floor",
                "floor": id,
                "reason": plan
            }));
        }

        let points_val = plan
            .get("points")
            .cloned()
            .unwrap_or_else(|| floor.get("points").cloned().unwrap_or(json!([])));
        let points = parse_waypoints(Some(&points_val))?;
        for p in &points {
            if !valid_id(&p.id) {
                bail!("Invalid floor waypoint");
            }
            let key = format!("{id}/{}", p.id);
            nodes.insert(key.clone(), [p.at[0], y, p.at[1]]);
            graph.entry(key.clone()).or_default();
            ordered_nodes.push(key);
        }

        let placed = parse_footprints(plan.get("placed"), false)?
            .into_iter()
            .map(|(f, _)| f)
            .collect::<Vec<_>>();
        let floor_fixed = parse_footprints(floor.get("fixed"), false)?
            .into_iter()
            .map(|(f, _)| f)
            .collect::<Vec<_>>();
        let mut blocks = floor_fixed;
        blocks.extend(placed.iter().cloned());

        let floor_bounds = parse_bounds(
            floor
                .get("bounds")
                .ok_or_else(|| anyhow!("Invalid room or dimensions"))?,
        )?;

        for i in 0..points.len().saturating_sub(1) {
            let mut ordered = vec![points[i].clone()];
            ordered.extend(points[i + 1..].iter().cloned());
            ordered.extend(points[..i].iter().cloned());
            if let RouteResult::Paths(paths) = routes(floor_bounds, &blocks, &ordered, radius) {
                let key_i = format!("{id}/{}", points[i].id);
                for p in paths.iter().skip(1).take(points.len() - i - 1) {
                    let key_j = format!("{id}/{}", p.0);
                    let path3: Vec<V3> = p.1.iter().map(|xz| [xz[0], y, xz[1]]).collect();
                    graph_connect(&mut graph, &key_i, &key_j, path3, None);
                }
            }
        }

        let seats = plan
            .get("seats")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let seats_out: Vec<Value> = seats
            .iter()
            .map(|s| {
                let approach =
                    pair(s.get("approach").unwrap_or(&Value::Null)).unwrap_or([0.0, 0.0]);
                let pos = s
                    .get("position")
                    .and_then(Value::as_array)
                    .filter(|p| p.len() == 3);
                let (px, py, pz) = match pos {
                    Some(p) => (
                        p[0].as_f64().unwrap_or(0.0),
                        p[1].as_f64().unwrap_or(0.0),
                        p[2].as_f64().unwrap_or(0.0),
                    ),
                    None => (0.0, 0.0, 0.0),
                };
                json!({
                    "id": s.get("id"),
                    "approach": [approach[0], y, approach[1]],
                    "position": [px, y + py, pz],
                    "forward": s.get("forward")
                })
            })
            .collect();

        plans.push(json!({
            "id": id,
            "y": y,
            "placed": plan.get("placed").cloned().unwrap_or(json!([])),
            "seats": seats_out
        }));
    }

    if !nodes.contains_key(start) {
        bail!("Unknown building start");
    }

    let mut link_ids = HashSet::new();
    for l in links {
        let lid = l
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| valid_id(s))
            .ok_or_else(|| anyhow!("Invalid connector or landing"))?;
        if !link_ids.insert(lid.to_string()) {
            bail!("Invalid connector or landing");
        }
        let from = l
            .get("from")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Invalid connector or landing"))?;
        let to = l
            .get("to")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Invalid connector or landing"))?;
        let a = *nodes
            .get(from)
            .ok_or_else(|| anyhow!("Invalid connector or landing"))?;
        let b = *nodes
            .get(to)
            .ok_or_else(|| anyhow!("Invalid connector or landing"))?;
        if a[1] == b[1] {
            bail!("Invalid connector or landing");
        }
        let width = finite(l.get("width"))
            .filter(|&n| positive(n))
            .ok_or_else(|| anyhow!("Invalid connector or landing"))?;
        let clearance = finite(l.get("clearance"))
            .filter(|&n| positive(n))
            .ok_or_else(|| anyhow!("Invalid connector or landing"))?;

        let fail = |error: &str, actual: f64, required: f64| {
            json!({
                "ok": false,
                "error": error,
                "link": lid,
                "actual": actual,
                "required": required
            })
        };
        if width < 2.0 * radius {
            return Ok(fail("width", width, 2.0 * radius));
        }
        if clearance < height {
            return Ok(fail("clearance", clearance, height));
        }
        let run = (b[0] - a[0]).hypot(b[2] - a[2]);
        let rise = (b[1] - a[1]).abs();
        let mut path = vec![a];
        let kind = l
            .get("kind")
            .and_then(Value::as_str)
            .ok_or_else(|| anyhow!("Expected stairs or ramp"))?;
        if kind == "stairs" {
            let steps = as_int(l.get("steps").unwrap_or(&Value::Null))
                .filter(|&n| (1..=MAX_STEPS).contains(&n))
                .ok_or_else(|| anyhow!("Invalid step count"))?;
            if rise / steps as f64 > max_rise + 1e-9 {
                return Ok(fail("rise", rise / steps as f64, max_rise));
            }
            if run / steps as f64 + 1e-9 < min_tread {
                return Ok(fail("tread", run / steps as f64, min_tread));
            }
            for i in 1..steps {
                let f = i as f64 / steps as f64;
                path.push([
                    a[0] + (b[0] - a[0]) * f,
                    a[1] + (b[1] - a[1]) * f,
                    a[2] + (b[2] - a[2]) * f,
                ]);
            }
        } else if kind == "ramp" {
            if run == 0.0 || rise > max_grade * run + 1e-9 {
                return Ok(fail("ramp_run", run, rise / max_grade));
            }
        } else {
            bail!("Expected stairs or ramp");
        }
        path.push(b);
        graph_connect(&mut graph, from, to, path, Some(lid.to_string()));
    }

    let mut distance: HashMap<String, f64> = HashMap::new();
    distance.insert(start.to_string(), 0.0);
    let mut previous: HashMap<String, (String, Vec<V3>, Option<String>)> = HashMap::new();
    let mut pending: HashSet<String> = HashSet::new();
    pending.insert(start.to_string());

    while !pending.is_empty() {
        let u = pending
            .iter()
            .min_by(|a, b| {
                distance
                    .get(*a)
                    .unwrap()
                    .partial_cmp(distance.get(*b).unwrap())
                    .expect("finite graph distance")
                    .then_with(|| a.cmp(b))
            })
            .cloned()
            .unwrap();
        pending.remove(&u);
        let edges = graph.get(&u).cloned().unwrap_or_default();
        for (to, path, cost, link) in edges {
            let d = distance.get(&u).copied().unwrap_or(f64::INFINITY) + cost;
            if d >= distance.get(&to).copied().unwrap_or(f64::INFINITY) {
                continue;
            }
            distance.insert(to.clone(), d);
            previous.insert(to.clone(), (u.clone(), path, link));
            pending.insert(to);
        }
    }

    let mut paths_out = Vec::new();
    for id in &ordered_nodes {
        if !distance.contains_key(id) {
            return Ok(json!({
                "ok": false,
                "error": "disconnected",
                "target": id
            }));
        }
        let mut edges = Vec::new();
        let mut p = id.clone();
        while p != start {
            let (from, path, link) = previous
                .get(&p)
                .cloned()
                .ok_or_else(|| anyhow!("disconnected path reconstruction for {p}"))?;
            edges.push((from.clone(), path, link));
            p = from;
        }
        edges.reverse();
        let mut path_pts = vec![*nodes.get(start).unwrap()];
        let mut link_ids_out = Vec::new();
        for (_, path, link) in &edges {
            if let Some(l) = link {
                link_ids_out.push(l.clone());
            }
            for pt in path.iter().skip(1) {
                path_pts.push(*pt);
            }
        }
        paths_out.push(json!({
            "id": id,
            "metres": distance[id],
            "links": link_ids_out,
            "path": path_pts.iter().map(|p| json!([p[0], p[1], p[2]])).collect::<Vec<_>>()
        }));
    }

    Ok(json!({
        "ok": true,
        "floors": plans,
        "paths": paths_out
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn room_rejects_overlap_then_finds_detour() {
        let spec = json!({
            "bounds": [0, 0, 4, 4],
            "radius": 0.21,
            "points": [
                {"id": "start", "at": [0, 2]},
                {"id": "end", "at": [4, 2]}
            ],
            "fixed": [{"id": "post", "center": [2, 0.25], "half": [0.1, 0.2]}],
            "items": [{
                "id": "screen",
                "half": [0.01, 1.6],
                "candidates": [[2, 1.6], [2, 2.2], [3, 1.6]]
            }]
        });
        let result = room(&spec).unwrap();
        assert_eq!(result["ok"], json!(true));
        let rejected = result["rejected"].as_array().unwrap();
        assert_eq!(rejected[0]["error"], json!("overlap"));
        assert_eq!(rejected[1]["error"], json!("unreachable"));
        assert_eq!(rejected[1]["opensRoute"], json!(["screen"]));

        let mut blocked = spec.clone();
        blocked["items"] = json!([]);
        blocked["fixed"] = json!([
            {"id": "post", "center": [2, 0.25], "half": [0.1, 0.2]},
            {"id": "chair", "center": [2, 2.2], "half": [0.01, 1.6]}
        ]);
        let blocked = room(&blocked).unwrap();
        let opens = blocked["opensRoute"].as_array().unwrap();
        assert!(opens.iter().any(|v| v == &json!("chair")));

        let path = result["paths"][1]["path"].as_array().unwrap();
        assert!(path.len() > 2);

        let mut limited = spec.clone();
        limited["limit"] = json!(1);
        assert_eq!(room(&limited).unwrap()["error"], json!("limit"));
    }

    #[test]
    fn relative_seats_translate_and_reject_conflicts() {
        fn room_at(x: f64) -> Value {
            json!({
                "bounds": [x - 4.0, -3.0, x + 4.0, 3.0],
                "radius": 0.2,
                "fixed": [],
                "points": [
                    {"id": "a", "at": [x - 1.0, 2.0]},
                    {"id": "b", "at": [x + 1.0, 2.0]}
                ],
                "items": [
                    {"id": "table", "half": [1.0, 0.4], "rule": {"type": "free"}},
                    {"id": "left", "half": [0.2, 0.2], "rule": {
                        "type": "along", "near": "table", "fraction": 0.2, "gap": 0.2,
                        "access": "left-access", "seatHeight": 0.5
                    }},
                    {"id": "right", "half": [0.2, 0.2], "rule": {
                        "type": "along", "near": "table", "fraction": 0.8, "gap": 0.2,
                        "access": "right-access", "seatHeight": 0.5
                    }}
                ],
                "actors": [
                    {"start": "a", "seat": "left"},
                    {"start": "b", "seat": "right"}
                ]
            })
        }
        let spec = room_at(0.0);
        let p = room(&spec).unwrap();
        let q = room(&room_at(10.0)).unwrap();
        assert_eq!(p["ok"], json!(true));
        assert_eq!(q["ok"], json!(true));
        assert!(p["demo"]["minimum"].as_f64().unwrap() >= 0.4);
        let dx = q["seats"][0]["position"][0].as_f64().unwrap()
            - p["seats"][0]["position"][0].as_f64().unwrap();
        assert!((dx - 10.0).abs() < 1e-6);

        let err = rehearsal(
            &spec,
            &p,
            &json!([
                {"start": "a", "seat": "left"},
                {"start": "b", "seat": "left"}
            ]),
            1.2,
        );
        assert!(err.unwrap_err().to_string().contains("Occupied"));

        let mut swapped = p.clone();
        swapped["points"] = json!([
            {"id": "a", "at": p["seats"][1]["approach"].clone()},
            {"id": "b", "at": p["seats"][0]["approach"].clone()}
        ]);
        let collide = rehearsal(
            &spec,
            &swapped,
            &json!([
                {"start": "a", "seat": "left"},
                {"start": "b", "seat": "right"}
            ]),
            1.2,
        );
        assert!(collide.unwrap_err().to_string().contains("collide"));
    }

    #[test]
    fn stacked_floors_route_stairs_and_diagnose() {
        let spec = json!({
            "radius": 0.21, "height": 1.8, "maxRise": 0.2, "maxGrade": 0.25, "minTread": 0.25,
            "start": "ground/door",
            "floors": [
                {"id": "ground", "y": 0, "bounds": [0, 0, 6, 5], "points": [
                    {"id": "door", "at": [0, 2]}, {"id": "landing", "at": [1, 2]}
                ]},
                {"id": "gallery", "y": 2.4, "bounds": [0, 0, 6, 5], "points": [
                    {"id": "landing", "at": [4.6, 2]}, {"id": "window", "at": [0, 2]}
                ], "items": [{"id": "screen", "half": [0.12, 1], "candidates": [[4.6, 2], [2, 2]]}]}
            ],
            "links": [{"id": "flight", "kind": "stairs", "steps": 12, "width": 1, "clearance": 2.1,
                "from": "ground/landing", "to": "gallery/landing"}]
        });
        let result = building(&spec).unwrap();
        assert_eq!(result["ok"], json!(true));
        assert_eq!(
            result["floors"][1]["placed"][0]["center"],
            json!([2.0, 2.0])
        );
        let route = result["paths"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == "gallery/window")
            .unwrap();
        assert_eq!(route["links"], json!(["flight"]));
        assert_eq!(route["path"][0], json!([0.0, 0.0, 2.0]));
        let last = route["path"].as_array().unwrap().last().unwrap();
        assert_eq!(last, &json!([0.0, 2.4, 2.0]));
        assert!(route["path"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| { p[1] == 2.4 && (p[2].as_f64().unwrap() - 2.0).abs() > 1.21 }));

        let mut reverse = spec.clone();
        reverse["start"] = json!("gallery/window");
        let reverse = building(&reverse).unwrap();
        let forward: Vec<_> = route["path"].as_array().unwrap().to_vec();
        let back: Vec<_> = reverse["paths"][0]["path"].as_array().unwrap().to_vec();
        let mut fwd_rev = forward;
        fwd_rev.reverse();
        assert_eq!(back, fwd_rev);

        let mut no_links = spec.clone();
        no_links["links"] = json!([]);
        assert_eq!(building(&no_links).unwrap()["error"], json!("disconnected"));

        for (patch, error) in [
            (json!({"steps": 8}), "rise"),
            (json!({"steps": 16}), "tread"),
            (json!({"width": 0.3}), "width"),
            (json!({"clearance": 1.7}), "clearance"),
            (json!({"kind": "ramp"}), "ramp_run"),
        ] {
            let mut failed = spec.clone();
            let mut link = spec["links"][0].clone();
            if let (Value::Object(ref mut m), Value::Object(p)) = (&mut link, patch) {
                for (k, v) in p {
                    m.insert(k, v);
                }
            }
            failed["links"] = json!([link]);
            let out = building(&failed).unwrap();
            assert_eq!(out["error"], json!(error), "patch error {error}");
            assert_eq!(out["link"], json!("flight"));
        }

        let mut ramp = spec.clone();
        ramp["maxGrade"] = json!(1);
        let mut link = spec["links"][0].clone();
        if let Value::Object(ref mut m) = link {
            m.insert("kind".into(), json!("ramp"));
            m.remove("steps");
        }
        ramp["links"] = json!([link]);
        assert_eq!(building(&ramp).unwrap()["ok"], json!(true));
    }

    #[test]
    fn run_dispatches_floors_to_building() {
        let spec = json!({
            "radius": 0.21, "height": 1.8, "maxRise": 0.2, "maxGrade": 0.25, "minTread": 0.25,
            "start": "ground/door",
            "floors": [
                {"id": "ground", "y": 0, "bounds": [0, 0, 6, 5], "points": [
                    {"id": "door", "at": [0, 2]}, {"id": "landing", "at": [1, 2]}
                ]},
                {"id": "gallery", "y": 2.4, "bounds": [0, 0, 6, 5], "points": [
                    {"id": "landing", "at": [4.6, 2]}, {"id": "window", "at": [0, 2]}
                ], "items": [{"id": "screen", "half": [0.12, 1], "candidates": [[4.6, 2], [2, 2]]}]}
            ],
            "links": [{"id": "flight", "kind": "stairs", "steps": 12, "width": 1, "clearance": 2.1,
                "from": "ground/landing", "to": "gallery/landing"}]
        });
        let dir = tempfile::tempdir().unwrap();
        let p = Project::open(dir.path()).unwrap();
        let out = run(&p, &spec).unwrap();
        assert_eq!(out["ok"], json!(true));
    }
}
