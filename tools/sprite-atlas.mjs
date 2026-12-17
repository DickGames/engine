import { createHash } from "node:crypto";
import { mkdir, writeFile, lstat } from "node:fs/promises";
import { dirname } from "node:path";
import sharp from "sharp";
import { projectPath } from "./files.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function assertAbsent(path) {
  try {
    await lstat(path);
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  throw Error("Refusing to overwrite existing file " + path);
}

async function writeNew(path, data) {
  try {
    await writeFile(path, data, { flag: "wx" });
  } catch (e) {
    if (e.code === "EEXIST")
      throw Error("Refusing to overwrite existing file " + path);
    throw e;
  }
}

function stemOf(out) {
  if (typeof out !== "string" || !out) throw Error("Expected out path");
  return out.endsWith(".json") ? out.slice(0, -5) : out;
}

function normalizePivot(pivot) {
  if (pivot == null) return [0.5, 0.5];
  const pair = Array.isArray(pivot)
    ? pivot
    : [pivot.x, pivot.y];
  if (
    pair?.length !== 2 ||
    !pair.every((v) => Number.isFinite(v))
  )
    throw Error("Expected pivot [x, y]");
  return [pair[0], pair[1]];
}

function extrudeRaw(rgba, w, h, n) {
  if (!n) return { rgba, w, h };
  const W = w + 2 * n,
    H = h + 2 * n,
    out = Buffer.alloc(W * H * 4);
  const put = (sx, sy, dx, dy) => {
    const i = (sy * w + sx) * 4,
      j = (dy * W + dx) * 4;
    out[j] = rgba[i];
    out[j + 1] = rgba[i + 1];
    out[j + 2] = rgba[i + 2];
    out[j + 3] = rgba[i + 3];
  };
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) put(x, y, x + n, y + n);
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < n; k++) {
      put(0, y, k, y + n);
      put(w - 1, y, W - 1 - k, y + n);
    }
  }
  for (let x = 0; x < W; x++) {
    const sx = Math.min(w - 1, Math.max(0, x - n));
    for (let k = 0; k < n; k++) {
      put(sx, 0, x, k);
      put(sx, h - 1, x, H - 1 - k);
    }
  }
  return { rgba: out, w: W, h: H };
}

async function loadSprite(abs, { id, path, pivot, duration }, extrude) {
  const base = sharp(abs).ensureAlpha();
  const meta = await base.metadata();
  if (meta.format !== "png") throw Error("Expected PNG sprite: " + path);
  const sourceW = meta.width,
    sourceH = meta.height;
  if (!(sourceW > 0 && sourceH > 0))
    throw Error("Invalid sprite dimensions: " + path);

  // Only alpha determines coverage. Colour-based trim can erase a solid
  // border or an entire small sprite, and grayscale PNGs need explicit RGBA.
  const pixels = await base.toColourspace("srgb").raw().toBuffer();
  let offsetX = sourceW, offsetY = sourceH, right = -1, bottom = -1;
  for (let y = 0; y < sourceH; y++) {
    for (let x = 0; x < sourceW; x++) {
      if (!pixels[4 * (y * sourceW + x) + 3]) continue;
      offsetX = Math.min(offsetX, x);
      offsetY = Math.min(offsetY, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) offsetX = offsetY = right = bottom = 0;
  const cw = right - offsetX + 1, ch = bottom - offsetY + 1;
  const rgba = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    const start = 4 * ((offsetY + y) * sourceW + offsetX);
    pixels.copy(rgba, y * cw * 4, start, start + cw * 4);
  }

  const packed = extrudeRaw(rgba, cw, ch, extrude);
  return {
    id,
    path,
    pivot: normalizePivot(pivot),
    duration: duration == null ? null : duration,
    sourceW,
    sourceH,
    offsetX,
    offsetY,
    contentW: cw,
    contentH: ch,
    extrude,
    rgba: packed.rgba,
    packW: packed.w,
    packH: packed.h,
  };
}

function place(sprites, size, padding) {
  const order = sprites
    .map((s, i) => ({ s, i }))
    .sort(
      (a, b) =>
        b.s.packH - a.s.packH ||
        (a.s.id < b.s.id ? -1 : a.s.id > b.s.id ? 1 : a.i - b.i),
    );
  const pages = [];
  for (const { s } of order) {
    if (s.packW + 2 * padding > size || s.packH + 2 * padding > size)
      throw Error(
        "Sprite " + s.id + " exceeds atlas size " + size + " with padding",
      );
    let placed = false;
    for (const page of pages) {
      for (const shelf of page.shelves) {
        if (s.packH > shelf.height) continue;
        if (shelf.x + s.packW + padding > size) continue;
        s.page = page.index;
        s.x = shelf.x;
        s.y = shelf.y;
        shelf.x += s.packW + padding;
        page.items.push(s);
        placed = true;
        break;
      }
      if (placed) break;
      if (page.cursor + s.packH + padding > size) continue;
      const shelf = {
        x: padding,
        y: page.cursor,
        height: s.packH,
      };
      s.page = page.index;
      s.x = shelf.x;
      s.y = shelf.y;
      shelf.x += s.packW + padding;
      page.cursor += s.packH + padding;
      page.shelves.push(shelf);
      page.items.push(s);
      placed = true;
      break;
    }
    if (placed) continue;
    const page = {
      index: pages.length,
      cursor: padding,
      shelves: [],
      items: [],
    };
    const shelf = { x: padding, y: page.cursor, height: s.packH };
    s.page = page.index;
    s.x = shelf.x;
    s.y = shelf.y;
    shelf.x += s.packW + padding;
    page.cursor += s.packH + padding;
    page.shelves.push(shelf);
    page.items.push(s);
    pages.push(page);
  }
  return pages;
}

async function renderPage(page, size) {
  const composites = page.items.map((s) => ({
    input: s.rgba,
    raw: { width: s.packW, height: s.packH, channels: 4 },
    left: s.x,
    top: s.y,
  }));
  return sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite(composites)
    .png({ compressionLevel: 9, adaptiveFiltering: false })
    .toBuffer();
}

/**
 * Pack project-relative PNG sprites into deterministic atlas pages + JSON.
 * Options: {sprites:[{id,path,pivot?,duration?}], out, size=1024, padding=1, extrude=0}
 */
export async function packAtlas(root, options = {}) {
  const {
    sprites,
    out,
    size = 1024,
    padding = 1,
    extrude = 0,
  } = options;
  if (!Array.isArray(sprites) || !sprites.length)
    throw Error("Expected a non-empty sprites array");
  if (!Number.isInteger(size) || size < 1 || size > 8192)
    throw Error("Expected atlas size 1..8192");
  if (!Number.isInteger(padding) || padding < 0)
    throw Error("Expected non-negative integer padding");
  if (!Number.isInteger(extrude) || extrude < 0)
    throw Error("Expected non-negative integer extrude");

  const stem = stemOf(out);
  const metaRel = stem + ".json";
  const seen = new Set();
  const loaded = [];
  for (const entry of sprites) {
    if (!entry || typeof entry.id !== "string" || !entry.id)
      throw Error("Expected sprite id");
    if (seen.has(entry.id)) throw Error("Duplicate sprite id " + entry.id);
    seen.add(entry.id);
    if (typeof entry.path !== "string" || !entry.path)
      throw Error("Expected sprite path for " + entry.id);
    if (entry.duration != null && !(Number.isFinite(entry.duration) && entry.duration >= 0))
      throw Error("Expected non-negative duration for " + entry.id);
    const abs = await projectPath(root, entry.path);
    loaded.push(await loadSprite(abs, entry, extrude));
  }

  const pages = place(loaded, size, padding);
  const pageRels = pages.map((_, i) => stem + "-" + i + ".png");
  const metaAbs = await projectPath(root, metaRel);
  const pageAbs = [];
  for (const rel of pageRels) pageAbs.push(await projectPath(root, rel));
  await assertAbsent(metaAbs);
  for (const path of pageAbs) await assertAbsent(path);
  await mkdir(dirname(metaAbs), { recursive: true });

  const pageMeta = [];
  for (let i = 0; i < pages.length; i++) {
    const bytes = await renderPage(pages[i], size);
    await writeNew(pageAbs[i], bytes);
    pageMeta.push({
      path: pageRels[i],
      sha256: digest(bytes),
      width: size,
      height: size,
    });
  }

  const frames = loaded.map((s) => {
    const x = s.x + s.extrude;
    const y = s.y + s.extrude;
    const w = s.contentW;
    const h = s.contentH;
    return {
      id: s.id,
      path: s.path,
      page: s.page,
      x,
      y,
      w,
      h,
      sourceW: s.sourceW,
      sourceH: s.sourceH,
      offsetX: s.offsetX,
      offsetY: s.offsetY,
      pivot: s.pivot,
      duration: s.duration,
      uv: [x / size, y / size, w / size, h / size],
    };
  });

  const meta = {
    size,
    padding,
    extrude,
    pages: pageMeta,
    frames,
  };
  await writeNew(metaAbs, JSON.stringify(meta, null, 2) + "\n");
  return meta;
}
