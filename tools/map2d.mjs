import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { createGrid } from "../web/2d/path.mjs";
import { atomicWrite, projectPath } from "./files.mjs";

const MAX_DIM = 1024;
const MAX_TILE_PX = 256;
const MAX_LAYERS = 64;
const MAX_CELLS = 1_048_576;
const MAX_TILE_ID = 65535;
const MAX_IMAGE = 4096;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function requireTilemapPath(path) {
  if (typeof path !== "string" || !path.endsWith(".tilemap.json") || path.includes("\0"))
    throw Error("Expected a .tilemap.json path");
  return path;
}

function requireInt(n, label, min, max) {
  if (!Number.isInteger(n) || n < min || n > max)
    throw Error(`Expected integer ${label} in ${min}..${max}`);
  return n;
}

function layerOf(map, name) {
  if (typeof name !== "string" || !name)
    throw Error("Expected layer name");
  const layer = map.layers.find((l) => l.name === name);
  if (!layer) throw Error("Unknown layer: " + name);
  return layer;
}

function tileCost(tiles, id) {
  const def = tiles[id] ?? tiles[String(id)];
  if (!def || typeof def !== "object" || Array.isArray(def))
    throw Error("Unknown tile: " + id);
  if (def.solid === true) return 0;
  const cost = def.cost ?? 1;
  if (!Number.isInteger(cost) || cost < 0 || cost > 255)
    throw Error("Invalid tile cost: " + id);
  return cost;
}

function validateMap(map) {
  if (!map || typeof map !== "object" || Array.isArray(map))
    throw Error("Expected tilemap object");
  const width = requireInt(map.width, "width", 1, MAX_DIM);
  const height = requireInt(map.height, "height", 1, MAX_DIM);
  const cells = width * height;
  if (cells > MAX_CELLS) throw Error("Map exceeds " + MAX_CELLS + " cells");
  requireInt(map.tileWidth, "tileWidth", 1, MAX_TILE_PX);
  requireInt(map.tileHeight, "tileHeight", 1, MAX_TILE_PX);
  if (!Array.isArray(map.layers) || !map.layers.length || map.layers.length > MAX_LAYERS)
    throw Error("Expected 1.." + MAX_LAYERS + " layers");
  if (!map.tiles || typeof map.tiles !== "object" || Array.isArray(map.tiles))
    throw Error("Expected tiles object");
  for (const [key, def] of Object.entries(map.tiles)) {
    if (!/^\d+$/.test(key) || Number(key) > MAX_TILE_ID)
      throw Error("Invalid tile id: " + key);
    if (!def || typeof def !== "object" || Array.isArray(def))
      throw Error("Invalid tile definition: " + key);
    if ("solid" in def && typeof def.solid !== "boolean")
      throw Error("Invalid solid for tile " + key);
    if ("cost" in def && (!Number.isInteger(def.cost) || def.cost < 0 || def.cost > 255))
      throw Error("Invalid cost for tile " + key);
    tileCost(map.tiles, Number(key));
  }
  const names = new Set();
  for (const layer of map.layers) {
    if (!layer || typeof layer.name !== "string" || !layer.name)
      throw Error("Layer requires a name");
    if (names.has(layer.name)) throw Error("Duplicate layer: " + layer.name);
    names.add(layer.name);
    if (!Array.isArray(layer.data) || layer.data.length !== cells)
      throw Error("Layer data must have " + cells + " cells: " + layer.name);
    for (const id of layer.data) {
      requireInt(id, "tile id", 0, MAX_TILE_ID);
      tileCost(map.tiles, id);
    }
  }
  return map;
}

async function load(root, path) {
  requireTilemapPath(path);
  const file = await projectPath(root, path);
  const bytes = await readFile(file);
  return { file, bytes, revision: digest(bytes), map: validateMap(JSON.parse(bytes)) };
}

function costsOf(map, layerName) {
  const layer = layerOf(map, layerName);
  const costs = new Uint8Array(map.width * map.height);
  for (let i = 0; i < layer.data.length; i++) costs[i] = tileCost(map.tiles, layer.data[i]);
  return costs;
}

function propertyKey(name, SyntaxKind) {
  if (
    name.kind === SyntaxKind.StringLiteral ||
    name.kind === SyntaxKind.Identifier ||
    name.kind === SyntaxKind.NumericLiteral
  )
    return String(name.text);
  throw Error("Unsupported property name");
}

function uniqueProp(obj, key, SyntaxKind) {
  if (obj.kind !== SyntaxKind.ObjectLiteralExpression) throw Error("Expected object");
  let init;
  for (const p of obj.properties) {
    if (p.kind !== SyntaxKind.PropertyAssignment) continue;
    if (propertyKey(p.name, SyntaxKind) !== key) continue;
    if (init !== undefined) throw Error("Duplicate field: " + key);
    init = p.initializer;
  }
  if (init === undefined) throw Error("Missing field: " + key);
  return init;
}

function isNumericJson(el, SyntaxKind) {
  if (el.kind === SyntaxKind.NumericLiteral) return true;
  return (
    el.kind === SyntaxKind.PrefixUnaryExpression &&
    el.operator === SyntaxKind.MinusToken &&
    el.operand?.kind === SyntaxKind.NumericLiteral
  );
}

async function cellSpan(source, layerIndex, dataIndex) {
  const { parseJsonText, SyntaxKind } = await import("typescript");
  const sf = parseJsonText("map.tilemap.json", source);
  const root = sf.statements[0]?.expression;
  if (!root) throw Error("Expected JSON object");
  const layers = uniqueProp(root, "layers", SyntaxKind);
  if (layers.kind !== SyntaxKind.ArrayLiteralExpression) throw Error("Expected layers array");
  const layerNode = layers.elements[layerIndex];
  if (!layerNode) throw Error("Missing layer element");
  const data = uniqueProp(layerNode, "data", SyntaxKind);
  if (data.kind !== SyntaxKind.ArrayLiteralExpression) throw Error("Expected data array");
  const el = data.elements[dataIndex];
  if (!el) throw Error("Missing data element");
  if (!isNumericJson(el, SyntaxKind)) throw Error("Expected numeric cell");
  return { start: el.getStart(sf), end: el.end };
}

async function writeCell(root, { op, path, layer, index, value, expectedRevision }) {
  if (typeof expectedRevision !== "string" || !/^[a-f0-9]{64}$/.test(expectedRevision))
    throw Error("Expected sha256 expectedRevision");
  requireInt(index, "index", 0, MAX_CELLS - 1);
  requireInt(value, "value", 0, MAX_TILE_ID);
  const doc = await load(root, path);
  if (doc.revision !== expectedRevision)
    throw Error("Revision conflict; current revision: " + doc.revision);
  const target = layerOf(doc.map, layer);
  if (index >= target.data.length) throw Error("index out of range");
  tileCost(doc.map.tiles, value);
  const previous = target.data[index];
  target.data[index] = value;
  validateMap(doc.map);
  const source = doc.bytes.toString("utf8");
  const { start, end } = await cellSpan(source, doc.map.layers.indexOf(target), index);
  const text = source.slice(0, start) + String(value) + source.slice(end);
  const revision = digest(text);
  await atomicWrite(doc.file, text);
  return {
    op: op === "edit" ? "undo" : "edit",
    path,
    layer,
    index,
    value: previous,
    expectedRevision: revision,
    revision,
  };
}

function colorFor(id, solid) {
  if (solid) return [36, 36, 44, 255];
  const h = (id * 47) & 255;
  return [48 + (h % 140), 64 + ((h * 3) % 120), 72 + ((h * 5) % 100), 255];
}

async function render(root, { path, layer, out, from, to }) {
  if (typeof out !== "string" || !out.endsWith(".png"))
    throw Error("Expected out .png path");
  const doc = await load(root, path);
  const { width, height, tileWidth, tileHeight, tiles } = doc.map;
  const pw = width * tileWidth;
  const ph = height * tileHeight;
  if (pw > MAX_IMAGE || ph > MAX_IMAGE)
    throw Error("Snapshot exceeds " + MAX_IMAGE + "px");
  const target = layerOf(doc.map, layer);
  const rgba = Buffer.alloc(pw * ph * 4);
  for (let i = 0; i < target.data.length; i++) {
    const id = target.data[i];
    const def = tiles[id] ?? tiles[String(id)];
    const [r, g, b, a] = colorFor(id, def?.solid === true);
    const x0 = (i % width) * tileWidth;
    const y0 = ((i / width) | 0) * tileHeight;
    for (let y = 0; y < tileHeight; y++) {
      let o = ((y0 + y) * pw + x0) * 4;
      for (let x = 0; x < tileWidth; x++, o += 4) {
        rgba[o] = r;
        rgba[o + 1] = g;
        rgba[o + 2] = b;
        rgba[o + 3] = a;
      }
    }
  }
  if (from !== undefined || to !== undefined) {
    requireInt(from, "from", 0, target.data.length - 1);
    requireInt(to, "to", 0, target.data.length - 1);
    const route = createGrid(width, height).path(from, to, costsOf(doc.map, layer));
    for (const i of route) {
      const x0 = (i % width) * tileWidth;
      const y0 = ((i / width) | 0) * tileHeight;
      for (let y = 0; y < tileHeight; y++) {
        let o = ((y0 + y) * pw + x0) * 4;
        for (let x = 0; x < tileWidth; x++, o += 4) {
          rgba[o] = Math.min(255, rgba[o] + 96);
          rgba[o + 1] = Math.max(0, rgba[o + 1] - 32);
          rgba[o + 2] = Math.max(0, rgba[o + 2] - 32);
        }
      }
    }
  }
  const png = await sharp(rgba, { raw: { width: pw, height: ph, channels: 4 } }).png().toBuffer();
  await atomicWrite(await projectPath(root, out), png);
  return { path, out, revision: doc.revision, width: pw, height: ph };
}

export async function mapOperation(root, args = {}) {
  const { op, path, layer, index, value, expectedRevision, from, to, out } = args;
  if (!["inspect", "edit", "undo", "path", "snapshot"].includes(op))
    throw Error("Unknown op: " + op);
  requireTilemapPath(path);
  if (op === "inspect") {
    const doc = await load(root, path);
    layerOf(doc.map, layer);
    const result = { path, revision: doc.revision, map: doc.map };
    if (index !== undefined) {
      const target = layerOf(doc.map, layer);
      requireInt(index, "index", 0, target.data.length - 1);
      result.index = index;
      result.value = target.data[index];
      result.tile = doc.map.tiles[result.value] ?? doc.map.tiles[String(result.value)];
    }
    return result;
  }
  if (op === "edit" || op === "undo")
    return writeCell(root, { op, path, layer, index, value, expectedRevision });
  if (op === "path") {
    const doc = await load(root, path);
    const cells = doc.map.width * doc.map.height;
    requireInt(from, "from", 0, cells - 1);
    requireInt(to, "to", 0, cells - 1);
    const costs = costsOf(doc.map, layer);
    return {
      path,
      cells: createGrid(doc.map.width, doc.map.height).path(from, to, costs),
      revision: doc.revision,
    };
  }
  return render(root, { path, layer, out, from, to });
}
