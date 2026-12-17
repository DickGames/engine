//! Revision-checked tilemap inspect, edit, path, and snapshot (port of `tools/map2d.mjs`).

use anyhow::{anyhow, bail, Context, Result};
use image::{ImageBuffer, Rgba};
use serde_json::{json, Map, Value};
use std::io::Cursor;

use crate::common::{sha, source_path};
use crate::project::Project;

const MAX_DIM: u64 = 1024;
const MAX_TILE_PX: u64 = 256;
const MAX_LAYERS: usize = 64;
const MAX_CELLS: u64 = 1_048_576;
const MAX_TILE_ID: u64 = 65535;
const MAX_IMAGE: u64 = 4096;
const UNREACHABLE: u32 = u32::MAX;

struct Loaded {
    revision: String,
    text: String,
    map: Value,
}

/// Tilemap handler. Caller holds [`Project::lock`] and clears any pending journal.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let obj = args
        .as_object()
        .ok_or_else(|| anyhow!("expected object arguments"))?;
    let op = obj
        .get("op")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("missing op"))?;
    let path = obj
        .get("path")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("missing path"))?;
    require_tilemap_path(path)?;
    source_path(path)?;
    if let Some(rev) = obj.get("revision") {
        if op != "edit" && op != "undo" {
            bail!("revision requires edit or undo");
        }
        let expected = require_revision(obj.get("expectedRevision"))?;
        if rev.as_str() != Some(expected) {
            bail!("revision must equal expectedRevision");
        }
    }

    match op {
        "inspect" => op_inspect(p, path, obj),
        "edit" | "undo" => op_write_cell(p, op, path, obj),
        "path" => op_path(p, path, obj),
        "snapshot" => op_snapshot(p, path, obj),
        _ => bail!("Unknown op: {op}"),
    }
}

fn require_tilemap_path(path: &str) -> Result<()> {
    if !path.ends_with(".tilemap.json") || path.contains('\0') {
        bail!("Expected a .tilemap.json path");
    }
    Ok(())
}

fn require_int(v: &Value, label: &str, min: i64, max: i64) -> Result<i64> {
    let n = match v {
        Value::Number(num) if num.is_i64() => num.as_i64(),
        Value::Number(num) if num.is_u64() => num.as_u64().map(|u| u as i64),
        _ => None,
    }
    .filter(|&n| n >= min && n <= max)
    .ok_or_else(|| anyhow!("Expected integer {label} in {min}..{max}"))?;
    Ok(n)
}

fn require_revision(v: Option<&Value>) -> Result<&str> {
    let rev = v
        .and_then(Value::as_str)
        .filter(|s| s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
        .ok_or_else(|| anyhow!("Expected sha256 expectedRevision"))?;
    Ok(rev)
}

fn load(p: &Project, rel: &str) -> Result<Loaded> {
    let bytes = p.read(rel)?;
    let revision = sha(&bytes);
    let text = String::from_utf8(bytes).with_context(|| format!("{rel} must be valid UTF-8"))?;
    let map: Value =
        serde_json::from_str(&text).with_context(|| format!("{rel} is not valid JSON"))?;
    validate_map(&map)?;
    Ok(Loaded {
        revision,
        text,
        map,
    })
}

fn tile_entry(tiles: &Value, id: u64) -> Result<&Value> {
    let obj = tiles
        .as_object()
        .ok_or_else(|| anyhow!("Expected tiles object"))?;
    let key = id.to_string();
    obj.get(&key)
        .or_else(|| obj.get(&format!("{id}")))
        .ok_or_else(|| anyhow!("Unknown tile: {id}"))
}

fn tile_cost(tiles: &Value, id: u64) -> Result<u8> {
    let def = tile_entry(tiles, id)?;
    if def.get("solid").and_then(Value::as_bool) == Some(true) {
        return Ok(0);
    }
    let cost = match def.get("cost") {
        None => 1,
        Some(v) => {
            let c = require_int(v, "cost", 0, 255)?;
            c as u8
        }
    };
    Ok(cost)
}

fn validate_map(map: &Value) -> Result<()> {
    let obj = map
        .as_object()
        .ok_or_else(|| anyhow!("Expected tilemap object"))?;
    let width = require_int(
        obj.get("width").ok_or_else(|| anyhow!("Missing width"))?,
        "width",
        1,
        MAX_DIM as i64,
    )? as u64;
    let height = require_int(
        obj.get("height").ok_or_else(|| anyhow!("Missing height"))?,
        "height",
        1,
        MAX_DIM as i64,
    )? as u64;
    let cells = width
        .checked_mul(height)
        .ok_or_else(|| anyhow!("Map exceeds {MAX_CELLS} cells"))?;
    if cells > MAX_CELLS {
        bail!("Map exceeds {MAX_CELLS} cells");
    }
    let cells_usize =
        usize::try_from(cells).map_err(|_| anyhow!("Map exceeds {MAX_CELLS} cells"))?;
    require_int(
        obj.get("tileWidth")
            .ok_or_else(|| anyhow!("Missing tileWidth"))?,
        "tileWidth",
        1,
        MAX_TILE_PX as i64,
    )?;
    require_int(
        obj.get("tileHeight")
            .ok_or_else(|| anyhow!("Missing tileHeight"))?,
        "tileHeight",
        1,
        MAX_TILE_PX as i64,
    )?;
    let layers = obj
        .get("layers")
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty() && a.len() <= MAX_LAYERS)
        .ok_or_else(|| anyhow!("Expected 1..{MAX_LAYERS} layers"))?;
    let tiles = obj
        .get("tiles")
        .ok_or_else(|| anyhow!("Expected tiles object"))?;
    if !tiles.is_object() {
        bail!("Expected tiles object");
    }
    if let Some(tiles_obj) = tiles.as_object() {
        for (key, def) in tiles_obj {
            if !key.chars().all(|c| c.is_ascii_digit())
                || key
                    .parse::<u64>()
                    .ok()
                    .filter(|&id| id <= MAX_TILE_ID)
                    .is_none()
            {
                bail!("Invalid tile id: {key}");
            }
            if !def.is_object() {
                bail!("Invalid tile definition: {key}");
            }
            let def_obj = def
                .as_object()
                .ok_or_else(|| anyhow!("Invalid tile definition: {key}"))?;
            if let Some(s) = def_obj.get("solid") {
                if !s.is_boolean() {
                    bail!("Invalid solid for tile {key}");
                }
            }
            if let Some(c) = def_obj.get("cost") {
                require_int(c, "cost", 0, 255)
                    .with_context(|| format!("Invalid cost for tile {key}"))?;
            }
            let id: u64 = key.parse().unwrap();
            tile_cost(tiles, id)?;
        }
    }
    let mut names = std::collections::HashSet::new();
    for layer in layers {
        let layer_obj = layer
            .as_object()
            .ok_or_else(|| anyhow!("Layer requires a name"))?;
        let name = layer_obj
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| anyhow!("Layer requires a name"))?;
        if !names.insert(name.to_string()) {
            bail!("Duplicate layer: {name}");
        }
        let data = layer_obj
            .get("data")
            .and_then(Value::as_array)
            .filter(|d| d.len() == cells_usize)
            .ok_or_else(|| anyhow!("Layer data must have {cells_usize} cells: {name}"))?;
        for id in data {
            let tid = require_int(id, "tile id", 0, MAX_TILE_ID as i64)? as u64;
            tile_cost(tiles, tid)?;
        }
    }
    Ok(())
}

fn layer_of<'a>(map: &'a Value, name: &str) -> Result<&'a Map<String, Value>> {
    if name.is_empty() {
        bail!("Expected layer name");
    }
    let layers = map
        .get("layers")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Expected layers"))?;
    for layer in layers {
        if layer.get("name").and_then(Value::as_str) == Some(name) {
            return layer
                .as_object()
                .ok_or_else(|| anyhow!("Invalid layer: {name}"));
        }
    }
    bail!("Unknown layer: {name}");
}

fn layer_index(map: &Value, name: &str) -> Result<usize> {
    let layers = map
        .get("layers")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Expected layers"))?;
    for (i, layer) in layers.iter().enumerate() {
        if layer.get("name").and_then(Value::as_str) == Some(name) {
            return Ok(i);
        }
    }
    bail!("Unknown layer: {name}");
}

fn costs_of(map: &Value, layer_name: &str) -> Result<Vec<u8>> {
    let layer = layer_of(map, layer_name)?;
    let width = map.get("width").and_then(Value::as_u64).unwrap_or(0) as usize;
    let height = map.get("height").and_then(Value::as_u64).unwrap_or(0) as usize;
    let cells = width * height;
    let data = layer
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Layer missing data"))?;
    let tiles = map.get("tiles").ok_or_else(|| anyhow!("Expected tiles"))?;
    let mut costs = Vec::with_capacity(cells);
    for id in data {
        let tid = require_int(id, "tile id", 0, MAX_TILE_ID as i64)? as u64;
        costs.push(tile_cost(tiles, tid)?);
    }
    Ok(costs)
}

fn op_inspect(p: &Project, path: &str, obj: &Map<String, Value>) -> Result<Value> {
    let layer = obj
        .get("layer")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Expected layer name"))?;
    let doc = load(p, path)?;
    layer_of(&doc.map, layer)?;
    let mut result = json!({
        "path": path,
        "revision": doc.revision,
        "map": doc.map,
    });
    if let Some(index_v) = obj.get("index") {
        let target = layer_of(&doc.map, layer)?;
        let data = target
            .get("data")
            .and_then(Value::as_array)
            .ok_or_else(|| anyhow!("Layer missing data"))?;
        let index =
            require_int(index_v, "index", 0, (data.len() as i64).saturating_sub(1))? as usize;
        let value = require_int(&data[index], "tile id", 0, MAX_TILE_ID as i64)? as u64;
        let tile = tile_entry(doc.map.get("tiles").unwrap(), value)?.clone();
        if let Some(obj) = result.as_object_mut() {
            obj.insert("index".into(), json!(index));
            obj.insert("value".into(), json!(value));
            obj.insert("tile".into(), tile);
        }
    }
    Ok(result)
}

fn op_write_cell(p: &Project, op: &str, path: &str, obj: &Map<String, Value>) -> Result<Value> {
    let expected = require_revision(obj.get("expectedRevision"))?;
    let layer = obj
        .get("layer")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Expected layer name"))?;
    let index_v = obj.get("index").ok_or_else(|| anyhow!("Expected index"))?;
    let value_v = obj.get("value").ok_or_else(|| anyhow!("Expected value"))?;
    let index = require_int(index_v, "index", 0, (MAX_CELLS - 1) as i64)? as usize;
    let value = require_int(value_v, "value", 0, MAX_TILE_ID as i64)? as u64;

    let doc = load(p, path)?;
    if doc.revision != expected {
        bail!("Revision conflict; current revision: {}", doc.revision);
    }
    let layer_idx = layer_index(&doc.map, layer)?;
    let target = layer_of(&doc.map, layer)?;
    let data = target
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Layer missing data"))?;
    if index >= data.len() {
        bail!("index out of range");
    }
    tile_cost(doc.map.get("tiles").unwrap(), value)?;
    let previous = require_int(&data[index], "tile id", 0, MAX_TILE_ID as i64)? as u64;

    let (start, end) = cell_span(&doc.text, layer_idx, index)?;
    let mut text = String::with_capacity(doc.text.len() + 8);
    text.push_str(&doc.text[..start]);
    text.push_str(&value.to_string());
    text.push_str(&doc.text[end..]);

    let revision = sha(text.as_bytes());
    p.write(path, text.as_bytes())?;

    let inverse_op = if op == "edit" { "undo" } else { "edit" };
    Ok(json!({
        "op": inverse_op,
        "path": path,
        "layer": layer,
        "index": index,
        "value": previous,
        "expectedRevision": revision,
        "revision": revision,
    }))
}

fn op_path(p: &Project, path: &str, obj: &Map<String, Value>) -> Result<Value> {
    let layer = obj
        .get("layer")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Expected layer name"))?;
    let from = require_int(
        obj.get("from").ok_or_else(|| anyhow!("Expected from"))?,
        "from",
        0,
        (MAX_CELLS - 1) as i64,
    )? as usize;
    let to = require_int(
        obj.get("to").ok_or_else(|| anyhow!("Expected to"))?,
        "to",
        0,
        (MAX_CELLS - 1) as i64,
    )? as usize;
    let doc = load(p, path)?;
    let width = doc.map.get("width").and_then(Value::as_u64).unwrap_or(0) as usize;
    let height = doc.map.get("height").and_then(Value::as_u64).unwrap_or(0) as usize;
    let cells = width * height;
    if from >= cells || to >= cells {
        bail!("from or to out of range");
    }
    let costs = costs_of(&doc.map, layer)?;
    let route = grid_path(width, height, from, to, &costs);
    Ok(json!({
        "path": path,
        "cells": route,
        "revision": doc.revision,
    }))
}

fn op_snapshot(p: &Project, path: &str, obj: &Map<String, Value>) -> Result<Value> {
    let layer = obj
        .get("layer")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Expected layer name"))?;
    let out = obj
        .get("out")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow!("Expected out .png path"))?;
    if !out.ends_with(".png") {
        bail!("Expected out .png path");
    }
    source_path(out)?;

    let doc = load(p, path)?;
    let width = doc.map.get("width").and_then(Value::as_u64).unwrap_or(0) as usize;
    let height = doc.map.get("height").and_then(Value::as_u64).unwrap_or(0) as usize;
    let tile_w = doc
        .map
        .get("tileWidth")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;
    let tile_h = doc
        .map
        .get("tileHeight")
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;
    let pw = width
        .checked_mul(tile_w)
        .ok_or_else(|| anyhow!("Snapshot too large"))?;
    let ph = height
        .checked_mul(tile_h)
        .ok_or_else(|| anyhow!("Snapshot too large"))?;
    if pw as u64 > MAX_IMAGE || ph as u64 > MAX_IMAGE {
        bail!("Snapshot exceeds {MAX_IMAGE}px");
    }
    let target = layer_of(&doc.map, layer)?;
    let data = target
        .get("data")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Layer missing data"))?;
    let tiles = doc.map.get("tiles").unwrap();

    let mut rgba = vec![0u8; pw * ph * 4];
    for (i, id_v) in data.iter().enumerate() {
        let id = require_int(id_v, "tile id", 0, MAX_TILE_ID as i64)? as u64;
        let solid = tile_entry(tiles, id)
            .ok()
            .and_then(|d| d.get("solid"))
            .and_then(Value::as_bool)
            == Some(true);
        let [r, g, b, a] = color_for(id, solid);
        let x0 = (i % width) * tile_w;
        let y0 = (i / width) * tile_h;
        for y in 0..tile_h {
            let row = (y0 + y) * pw;
            let mut o = (row + x0) * 4;
            for _ in 0..tile_w {
                rgba[o] = r;
                rgba[o + 1] = g;
                rgba[o + 2] = b;
                rgba[o + 3] = a;
                o += 4;
            }
        }
    }

    let from = obj.get("from");
    let to = obj.get("to");
    if from.is_some() || to.is_some() {
        let from_i = require_int(
            from.ok_or_else(|| anyhow!("Expected from"))?,
            "from",
            0,
            (data.len() as i64).saturating_sub(1),
        )? as usize;
        let to_i = require_int(
            to.ok_or_else(|| anyhow!("Expected to"))?,
            "to",
            0,
            (data.len() as i64).saturating_sub(1),
        )? as usize;
        let costs = costs_of(&doc.map, layer)?;
        let route = grid_path(width, height, from_i, to_i, &costs);
        for i in route {
            let x0 = (i % width) * tile_w;
            let y0 = (i / width) * tile_h;
            for y in 0..tile_h {
                let row = (y0 + y) * pw;
                let mut o = (row + x0) * 4;
                for _ in 0..tile_w {
                    rgba[o] = rgba[o].saturating_add(96);
                    rgba[o + 1] = rgba[o + 1].saturating_sub(32);
                    rgba[o + 2] = rgba[o + 2].saturating_sub(32);
                    o += 4;
                }
            }
        }
    }

    let img: ImageBuffer<Rgba<u8>, Vec<u8>> = ImageBuffer::from_raw(pw as u32, ph as u32, rgba)
        .ok_or_else(|| anyhow!("invalid image buffer"))?;
    let mut png = Vec::new();
    img.write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
        .context("encode png")?;
    p.write(out, &png)?;

    Ok(json!({
        "path": path,
        "out": out,
        "revision": doc.revision,
        "width": pw,
        "height": ph,
    }))
}

fn color_for(id: u64, solid: bool) -> [u8; 4] {
    if solid {
        return [36, 36, 44, 255];
    }
    let h = ((id * 47) & 255) as u8;
    [
        48 + (h % 140),
        64 + ((h as u16 * 3) % 120) as u8,
        72 + ((h as u16 * 5) % 100) as u8,
        255,
    ]
}

fn grid_path(width: usize, height: usize, from: usize, to: usize, costs: &[u8]) -> Vec<usize> {
    let cells = width * height;
    if costs.len() != cells || from >= cells || to >= cells {
        return Vec::new();
    }
    if from == to {
        return if costs[from] == 0 {
            Vec::new()
        } else {
            vec![from]
        };
    }
    let mut dist = vec![UNREACHABLE; cells];
    let mut parent = vec![-1isize; cells];
    let mut settled = vec![0u8; cells];
    let mut open = vec![0u8; cells];

    if !astar(
        (width, height),
        (from, to),
        costs,
        &mut dist,
        &mut parent,
        &mut settled,
        &mut open,
    ) {
        return Vec::new();
    }
    rebuild_path(from, to, &dist, &parent)
}

fn astar(
    (width, height): (usize, usize),
    (from, to): (usize, usize),
    costs: &[u8],
    dist: &mut [u32],
    parent: &mut [isize],
    settled: &mut [u8],
    open: &mut [u8],
) -> bool {
    let cells = width * height;
    dist.fill(UNREACHABLE);
    settled.fill(0);
    open.fill(0);
    if costs[from] == 0 {
        return false;
    }
    let tx = to % width;
    let ty = to / width;
    let heur = |i: usize| {
        let x = i % width;
        let y = i / width;
        (x.abs_diff(tx) + y.abs_diff(ty)) as u32
    };
    dist[from] = 0;
    parent[from] = from as isize;
    open[from] = 1;
    for _ in 0..cells {
        let mut best_i = None::<usize>;
        let mut best_f = UNREACHABLE;
        for i in 0..cells {
            if open[i] == 0 || settled[i] != 0 {
                continue;
            }
            let g = dist[i];
            let f = g.saturating_add(heur(i));
            if f < best_f || (f == best_f && best_i.is_none_or(|b| i < b)) {
                best_f = f;
                best_i = Some(i);
            }
        }
        let Some(best_i) = best_i else {
            return false;
        };
        open[best_i] = 0;
        settled[best_i] = 1;
        if best_i == to {
            return true;
        }
        let best_d = dist[best_i];
        neighbors(width, height, best_i, |n| {
            let enter = costs[n];
            if enter == 0 {
                return;
            }
            let nd = best_d.wrapping_add(u32::from(enter));
            if nd < best_d {
                return;
            }
            if nd < dist[n] {
                dist[n] = nd;
                parent[n] = best_i as isize;
                open[n] = 1;
            }
        });
    }
    settled[to] != 0
}

fn neighbors(width: usize, height: usize, i: usize, mut visit: impl FnMut(usize)) {
    let x = i % width;
    let y = i / width;
    if y > 0 {
        visit(i - width);
    }
    if x > 0 {
        visit(i - 1);
    }
    if x + 1 < width {
        visit(i + 1);
    }
    if y + 1 < height {
        visit(i + width);
    }
}

fn rebuild_path(from: usize, to: usize, dist: &[u32], parent: &[isize]) -> Vec<usize> {
    if dist[to] == UNREACHABLE {
        return Vec::new();
    }
    let mut out = vec![to];
    let mut cur = to;
    while cur != from {
        cur = parent[cur] as usize;
        out.push(cur);
    }
    out.reverse();
    out
}

fn cell_span(source: &str, layer_index: usize, data_index: usize) -> Result<(usize, usize)> {
    let mut p = JsonParser::new(source);
    p.skip_ws();
    p.expect_byte(b'{')?;
    let layers_start = p.unique_member_value(b"layers")?;
    p.pos = layers_start;
    p.skip_ws();
    p.expect_byte(b'[')?;
    for _ in 0..layer_index {
        p.skip_value()?;
        p.skip_ws();
        if p.peek_byte() == Some(b',') {
            p.bump();
            p.skip_ws();
        }
    }
    let data_start = p.object_member_value(b"data")?;
    p.pos = data_start;
    p.skip_ws();
    p.expect_byte(b'[')?;
    for _ in 0..data_index {
        p.skip_value()?;
        p.skip_ws();
        if p.peek_byte() == Some(b',') {
            p.bump();
            p.skip_ws();
        }
    }
    p.skip_ws();
    p.parse_number_span()
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(source: &'a str) -> Self {
        Self {
            bytes: source.as_bytes(),
            pos: 0,
        }
    }

    fn bump(&mut self) {
        if self.pos < self.bytes.len() {
            self.pos += 1;
        }
    }

    fn peek_byte(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn expect_byte(&mut self, b: u8) -> Result<()> {
        if self.peek_byte() == Some(b) {
            self.bump();
            Ok(())
        } else {
            bail!("Expected JSON token");
        }
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek_byte() {
            if b.is_ascii_whitespace() {
                self.bump();
            } else {
                break;
            }
        }
    }

    fn unique_member_value(&mut self, key: &[u8]) -> Result<usize> {
        self.member_value(key, true)
    }

    fn object_member_value(&mut self, key: &[u8]) -> Result<usize> {
        self.skip_ws();
        self.expect_byte(b'{')?;
        self.member_value(key, false)
    }

    fn member_value(&mut self, key: &[u8], close_object: bool) -> Result<usize> {
        self.skip_ws();
        let mut found_start = None;
        while self.peek_byte().is_some_and(|b| b != b'}') {
            self.skip_ws();
            let name = self.parse_string()?;
            self.skip_ws();
            self.expect_byte(b':')?;
            self.skip_ws();
            if name.as_bytes() == key {
                if found_start.is_some() {
                    let label = std::str::from_utf8(key).unwrap_or("field");
                    bail!("Duplicate field: {label}");
                }
                found_start = Some(self.pos);
            }
            self.skip_value()?;
            self.skip_ws();
            if self.peek_byte() == Some(b',') {
                self.bump();
            }
        }
        if close_object {
            self.skip_ws();
            self.expect_byte(b'}')?;
        }
        found_start.ok_or_else(|| {
            let label = std::str::from_utf8(key).unwrap_or("field");
            anyhow!("Missing field: {label}")
        })
    }

    fn parse_string(&mut self) -> Result<String> {
        self.expect_byte(b'"')?;
        let start = self.pos;
        while let Some(b) = self.peek_byte() {
            if b == b'"' {
                let end = self.pos;
                self.bump();
                return String::from_utf8(self.bytes[start..end].to_vec())
                    .context("invalid string");
            }
            if b == b'\\' {
                bail!("Unsupported escape in key");
            }
            self.bump();
        }
        bail!("Unterminated string");
    }

    fn parse_number_span(&mut self) -> Result<(usize, usize)> {
        let start = self.pos;
        if self.peek_byte() == Some(b'-') {
            self.bump();
        }
        let mut digits = false;
        while self.peek_byte().is_some_and(|b| b.is_ascii_digit()) {
            digits = true;
            self.bump();
        }
        if !digits {
            bail!("Expected numeric cell");
        }
        if self.peek_byte() == Some(b'.') {
            bail!("Expected integer cell");
        }
        Ok((start, self.pos))
    }

    fn skip_value(&mut self) -> Result<()> {
        self.skip_ws();
        match self.peek_byte() {
            Some(b'"') => {
                self.bump();
                while let Some(b) = self.peek_byte() {
                    if b == b'"' {
                        self.bump();
                        break;
                    }
                    if b == b'\\' {
                        self.bump();
                        if self.peek_byte().is_some() {
                            self.bump();
                        }
                        continue;
                    }
                    self.bump();
                }
            }
            Some(b'{') => {
                self.bump();
                self.skip_ws();
                while self.peek_byte().is_some_and(|b| b != b'}') {
                    self.skip_ws();
                    self.parse_string()?;
                    self.skip_ws();
                    self.expect_byte(b':')?;
                    self.skip_ws();
                    self.skip_value()?;
                    self.skip_ws();
                    if self.peek_byte() == Some(b',') {
                        self.bump();
                    }
                }
                self.skip_ws();
                self.expect_byte(b'}')?;
            }
            Some(b'[') => {
                self.bump();
                self.skip_ws();
                while self.peek_byte().is_some_and(|b| b != b']') {
                    self.skip_value()?;
                    self.skip_ws();
                    if self.peek_byte() == Some(b',') {
                        self.bump();
                        self.skip_ws();
                    }
                }
                self.expect_byte(b']')?;
            }
            Some(b't') => {
                for c in b"true" {
                    self.expect_byte(*c)?;
                }
            }
            Some(b'f') => {
                for c in b"false" {
                    self.expect_byte(*c)?;
                }
            }
            Some(b'n') => {
                for c in b"null" {
                    self.expect_byte(*c)?;
                }
            }
            Some(b'-') | Some(b'0'..=b'9') => {
                let _ = self.parse_number_span()?;
            }
            _ => bail!("Expected JSON value"),
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn sample(extra: Value) -> Value {
        let mut base = json!({
            "width": 4,
            "height": 3,
            "tileWidth": 2,
            "tileHeight": 2,
            "layers": [{
                "name": "ground",
                "data": [
                    0, 0, 0, 1,
                    0, 1, 0, 0,
                    0, 0, 0, 0
                ]
            }],
            "tiles": { "0": { "cost": 1 }, "1": { "solid": true } }
        });
        if let (Some(b), Some(o)) = (extra.as_object(), base.as_object_mut()) {
            for (k, v) in b {
                o.insert(k.clone(), v.clone());
            }
        }
        base
    }

    fn temp_project_with_map() -> (tempfile::TempDir, Project, String, String) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        fs::create_dir_all(dir.path().join("maps")).unwrap();
        let path = "maps/isle.tilemap.json";
        let text = format!("{}\n", serde_json::to_string(&sample(json!({}))).unwrap());
        project.write(path, text.as_bytes()).unwrap();
        let revision = sha(text.as_bytes());
        (dir, project, path.to_string(), revision)
    }

    #[test]
    fn inspect_validates_and_reports_cell() {
        let (_dir, p, path, revision) = temp_project_with_map();
        let full = run(&p, &json!({"op":"inspect","path":path,"layer":"ground"})).unwrap();
        assert_eq!(full["revision"], revision);
        assert_eq!(full["map"]["width"], 4);
        let cell = run(
            &p,
            &json!({"op":"inspect","path":path,"layer":"ground","index":5}),
        )
        .unwrap();
        assert_eq!(cell["value"], 1);
        assert_eq!(cell["tile"], json!({"solid": true}));
        assert!(run(&p, &json!({"op":"inspect","path":path,"layer":"missing"}),).is_err());
    }

    #[test]
    fn edit_undo_round_trip() {
        let (_dir, p, path, revision) = temp_project_with_map();
        let text = String::from_utf8(p.read(&path).unwrap()).unwrap();
        let inverse = run(
            &p,
            &json!({
                "op":"edit","path":path,"layer":"ground","index":0,"value":1,"expectedRevision":revision
            }),
        )
        .unwrap();
        assert_eq!(inverse["op"], "undo");
        assert_eq!(inverse["value"], 0);
        assert_eq!(inverse["index"], 0);
        let changed = String::from_utf8(p.read(&path).unwrap()).unwrap();
        assert_eq!(sha(changed.as_bytes()), inverse["expectedRevision"]);
        assert_ne!(changed, text);
        assert!(run(
            &p,
            &json!({
                "op":"edit","path":path,"layer":"ground","index":1,"value":1,"expectedRevision":revision
            }),
        )
        .is_err());
        let redo = run(&p, &inverse).unwrap();
        assert_eq!(redo["op"], "edit");
        assert_eq!(redo["value"], 1);
        assert_eq!(String::from_utf8(p.read(&path).unwrap()).unwrap(), text);
        assert_eq!(redo["revision"], revision);
    }

    #[test]
    fn path_respects_costs() {
        let (_dir, p, path, _rev) = temp_project_with_map();
        let open = run(
            &p,
            &json!({"op":"path","path":path,"layer":"ground","from":0,"to":7}),
        )
        .unwrap();
        assert_eq!(open["cells"], json!([0, 1, 2, 6, 7]));
        let blocked = run(
            &p,
            &json!({"op":"path","path":path,"layer":"ground","from":0,"to":5}),
        )
        .unwrap();
        assert_eq!(blocked["cells"], json!([]));
        let wall = run(
            &p,
            &json!({"op":"path","path":path,"layer":"ground","from":0,"to":3}),
        )
        .unwrap();
        assert_eq!(wall["cells"], json!([]));
    }

    #[test]
    fn snapshot_writes_png() {
        let (_dir, p, path, _rev) = temp_project_with_map();
        let out = "captures/map.png";
        let plain = run(
            &p,
            &json!({"op":"snapshot","path":path,"layer":"ground","out":out}),
        )
        .unwrap();
        assert_eq!(plain["out"], out);
        assert_eq!(plain["width"], 8);
        assert_eq!(plain["height"], 6);
        let bytes = p.read(out).unwrap();
        assert_eq!(
            &bytes[..8],
            &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
        );
        let marked_out = "captures/route.png";
        run(
            &p,
            &json!({
                "op":"snapshot","path":path,"layer":"ground","out":marked_out,"from":0,"to":2
            }),
        )
        .unwrap();
        let overlay = p.read(marked_out).unwrap();
        assert_ne!(overlay, bytes);
    }

    #[test]
    fn rejects_bad_tile_and_path() {
        let (_dir, p, path, revision) = temp_project_with_map();
        assert!(run(
            &p,
            &json!({"op":"inspect","path":"scene.json","layer":"ground"}),
        )
        .is_err());
        assert!(run(
            &p,
            &json!({
                "op":"edit","path":path,"layer":"ground","index":0,"value":9,"expectedRevision":revision
            }),
        )
        .is_err());
    }

    #[test]
    fn rejects_revision_mismatch() {
        let (_dir, p, path, revision) = temp_project_with_map();
        let other = "0".repeat(64);
        let err = run(
            &p,
            &json!({
                "op":"edit","path":path,"layer":"ground","index":0,"value":1,
                "expectedRevision":revision,"revision":other
            }),
        )
        .unwrap_err();
        assert!(format!("{err:#}").contains("revision must equal expectedRevision"));
        assert!(run(
            &p,
            &json!({
                "op":"inspect","path":path,"layer":"ground","revision":revision
            }),
        )
        .is_err());
    }

    #[test]
    fn inverse_passes_dispatch_and_catalog() {
        let (_dir, p, path, revision) = temp_project_with_map();
        let tools = crate::operations::tools();
        let schema = tools
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == "tile_map")
            .expect("tile_map in catalog");
        assert_eq!(
            schema["inputSchema"]["properties"]["revision"],
            json!({"type": "string"})
        );
        let inverse = crate::operations::dispatch(
            &p,
            "tile_map",
            json!({
                "op":"edit","path":path,"layer":"ground","index":0,"value":1,
                "expectedRevision":revision
            }),
        )
        .unwrap();
        assert_eq!(inverse["op"], "undo");
        assert_eq!(inverse["revision"], inverse["expectedRevision"]);
        let mut state = crate::operations::Session::default();
        let redo = crate::operations::session(&p, &mut state, "tile_map", inverse).unwrap();
        assert_eq!(redo["op"], "edit");
        assert_eq!(redo["value"], 1);
        let text = String::from_utf8(p.read(&path).unwrap()).unwrap();
        assert_eq!(sha(text.as_bytes()), revision);
    }

    #[test]
    fn duplicate_layers_field_rejects_edit() {
        let dir = tempfile::tempdir().unwrap();
        let p = Project::open(dir.path()).unwrap();
        fs::create_dir_all(dir.path().join("maps")).unwrap();
        let path = "maps/isle.tilemap.json";
        let layers = sample(json!({}))["layers"].clone();
        let inner = serde_json::to_string(&sample(json!({}))).unwrap();
        let dup = inner.replacen(
            "\"layers\":",
            &format!(
                "\"layers\":{},\"layers\":",
                serde_json::to_string(&layers).unwrap()
            ),
            1,
        );
        p.write(path, dup.as_bytes()).unwrap();
        let revision = sha(dup.as_bytes());
        let err = run(
            &p,
            &json!({
                "op":"edit","path":path,"layer":"ground","index":0,"value":1,"expectedRevision":revision
            }),
        )
        .unwrap_err();
        assert!(format!("{err:#}").contains("Duplicate field"));
    }

    #[test]
    fn cell_span_finds_index_in_formatted_json() {
        let text = "{\n  \"layers\": [\n    {\n      \"name\": \"ground\",\n      \"data\": [\n        0, 0, 0, 1\n      ]\n    }\n  ]\n}\n";
        let (s, e) = cell_span(text, 0, 3).unwrap();
        assert_eq!(&text[s..e], "1");
    }
}
