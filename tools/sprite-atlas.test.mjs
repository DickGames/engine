import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { packAtlas } from "./sprite-atlas.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "atlas-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "sprites"), { recursive: true });
  return root;
}

async function png(path, width, height, pixels) {
  // pixels: array of [r,g,b,a] row-major, or a solid {r,g,b,a}
  let data;
  if (Array.isArray(pixels)) {
    data = Buffer.from(pixels.flat());
  } else {
    const { r = 0, g = 0, b = 0, a = 255 } = pixels ?? {};
    data = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = r;
      data[i * 4 + 1] = g;
      data[i * 4 + 2] = b;
      data[i * 4 + 3] = a;
    }
  }
  await sharp(data, { raw: { width, height, channels: 4 } })
    .png()
    .toFile(path);
}

test("packs trimmed sprites with pivot, duration, uv and sha256 pages", async (t) => {
  const root = await fixture(t);
  // 4×4 with a transparent border and a 2×2 opaque centre.
  const px = [];
  for (let y = 0; y < 4; y++)
    for (let x = 0; x < 4; x++) {
      const on = x >= 1 && x <= 2 && y >= 1 && y <= 2;
      px.push(on ? [255, 0, 0, 255] : [0, 0, 0, 0]);
    }
  await png(join(root, "sprites/a.png"), 4, 4, px);
  await png(join(root, "sprites/b.png"), 2, 2, { r: 0, g: 255, b: 0, a: 255 });

  const meta = await packAtlas(root, {
    sprites: [
      { id: "a", path: "sprites/a.png", pivot: [0.25, 0.75], duration: 40 },
      { id: "b", path: "sprites/b.png" },
    ],
    out: "atlas/out",
    size: 16,
    padding: 1,
  });

  assert.equal(meta.size, 16);
  assert.equal(meta.padding, 1);
  assert.equal(meta.pages.length, 1);
  assert.equal(meta.frames.length, 2);

  const a = meta.frames[0];
  assert.equal(a.id, "a");
  assert.equal(a.sourceW, 4);
  assert.equal(a.sourceH, 4);
  assert.equal(a.w, 2);
  assert.equal(a.h, 2);
  assert.equal(a.offsetX, 1);
  assert.equal(a.offsetY, 1);
  assert.deepEqual(a.pivot, [0.25, 0.75]);
  assert.equal(a.duration, 40);
  assert.equal(a.page, 0);
  assert.deepEqual(a.uv, [a.x / 16, a.y / 16, a.w / 16, a.h / 16]);

  const b = meta.frames[1];
  assert.equal(b.sourceW, 2);
  assert.equal(b.offsetX, 0);
  assert.equal(b.duration, null);
  assert.deepEqual(b.pivot, [0.5, 0.5]);

  const pageBytes = await readFile(join(root, meta.pages[0].path));
  assert.equal(
    meta.pages[0].sha256,
    createHash("sha256").update(pageBytes).digest("hex"),
  );
  const disk = JSON.parse(await readFile(join(root, "atlas/out.json"), "utf8"));
  assert.deepEqual(disk, meta);
});

test("extrusion, multipage packing and deterministic hashes", async (t) => {
  const root = await fixture(t);
  for (const [name, color] of [
    ["a", { r: 255, g: 0, b: 0, a: 255 }],
    ["b", { r: 0, g: 255, b: 0, a: 255 }],
    ["c", { r: 0, g: 0, b: 255, a: 255 }],
  ])
    await png(join(root, "sprites/" + name + ".png"), 3, 3, color);

  const opts = {
    sprites: [
      { id: "a", path: "sprites/a.png" },
      { id: "b", path: "sprites/b.png" },
      { id: "c", path: "sprites/c.png" },
    ],
    out: "sheet",
    size: 8,
    padding: 1,
    extrude: 1,
  };
  const first = await packAtlas(root, opts);
  assert.ok(first.pages.length >= 2);
  assert.equal(first.extrude, 1);
  for (const frame of first.frames) {
    assert.equal(frame.w, 3);
    assert.equal(frame.h, 3);
  }

  const root2 = await fixture(t);
  await mkdir(join(root2, "sprites"), { recursive: true });
  for (const name of ["a", "b", "c"])
    await writeFile(
      join(root2, "sprites/" + name + ".png"),
      await readFile(join(root, "sprites/" + name + ".png")),
    );
  const second = await packAtlas(root2, opts);
  assert.deepEqual(
    second.pages.map((p) => p.sha256),
    first.pages.map((p) => p.sha256),
  );
  assert.deepEqual(
    second.frames.map((f) => [f.id, f.page, f.x, f.y, f.uv]),
    first.frames.map((f) => [f.id, f.page, f.x, f.y, f.uv]),
  );
});

test("rejects overwrite, escape paths, duplicates and oversize sprites", async (t) => {
  const root = await fixture(t);
  await png(join(root, "sprites/a.png"), 2, 2, { r: 1, g: 2, b: 3, a: 255 });
  const sprites = [{ id: "a", path: "sprites/a.png" }];
  await packAtlas(root, { sprites, out: "once", size: 8, padding: 1 });
  await assert.rejects(
    packAtlas(root, { sprites, out: "once", size: 8, padding: 1 }),
    /overwrite/,
  );
  await assert.rejects(
    packAtlas(root, {
      sprites: [{ id: "a", path: "../outside.png" }],
      out: "x",
    }),
    /outside project|project-relative/,
  );
  await assert.rejects(
    packAtlas(root, {
      sprites: [
        { id: "a", path: "sprites/a.png" },
        { id: "a", path: "sprites/a.png" },
      ],
      out: "dup",
    }),
    /Duplicate/,
  );
  await png(join(root, "sprites/big.png"), 8, 8, { r: 9, g: 9, b: 9, a: 255 });
  await assert.rejects(
    packAtlas(root, {
      sprites: [{ id: "big", path: "sprites/big.png" }],
      out: "big",
      size: 8,
      padding: 1,
    }),
    /exceeds atlas size/,
  );
});
