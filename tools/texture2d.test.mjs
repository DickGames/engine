import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { compressTexture } from "./texture2d.mjs";

async function rgbaPng(width, height, pixels) {
  const data = Buffer.from(pixels.flat());
  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function readRgba(bytes) {
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

test("lossless webp and png preserve exact transparency", async () => {
  const pixels = [
    [255, 0, 0, 255],
    [0, 255, 0, 128],
    [0, 0, 255, 0],
    [10, 20, 30, 1],
  ];
  const src = await rgbaPng(2, 2, pixels);
  const expected = Buffer.from(pixels.flat());

  for (const format of ["webp", "png"]) {
    const out = await compressTexture(src, {
      format,
      lossless: true,
      quality: 90,
    });
    assert.equal(out.mime, format === "webp" ? "image/webp" : "image/png");
    assert.equal(out.width, 2);
    assert.equal(out.height, 2);
    assert.ok(Buffer.isBuffer(out.data));
    assert.ok(out.data.byteLength > 0);

    const decoded = await readRgba(out.data);
    assert.equal(decoded.width, 2);
    assert.equal(decoded.height, 2);
    assert.deepEqual([...decoded.data], [...expected]);
  }
});

test("defaults to lossless webp and accepts Uint8Array", async () => {
  const src = await rgbaPng(1, 1, [[1, 2, 3, 4]]);
  const out = await compressTexture(new Uint8Array(src));
  assert.equal(out.mime, "image/webp");
  assert.equal(out.width, 1);
  assert.equal(out.height, 1);
  const decoded = await readRgba(out.data);
  assert.deepEqual([...decoded.data], [1, 2, 3, 4]);
});

test("rejects invalid bytes, format, quality and lossless", async () => {
  await assert.rejects(() => compressTexture(null), /Expected image bytes/);
  await assert.rejects(
    () => compressTexture(Buffer.alloc(0)),
    /Expected nonempty image bytes/,
  );
  await assert.rejects(() => compressTexture(Buffer.from("not-an-image")));

  const src = await rgbaPng(1, 1, [[0, 0, 0, 255]]);
  await assert.rejects(
    () => compressTexture(src, { format: "jpeg" }),
    /Expected format webp or png/,
  );
  await assert.rejects(
    () => compressTexture(src, { quality: 0 }),
    /Expected quality 1\.\.100/,
  );
  await assert.rejects(
    () => compressTexture(src, { quality: 101 }),
    /Expected quality 1\.\.100/,
  );
  await assert.rejects(
    () => compressTexture(src, { lossless: "yes" }),
    /Expected lossless boolean/,
  );
});
