import sharp from "sharp";

const MIME = Object.freeze({ webp: "image/webp", png: "image/png" });

/**
 * Offline compressed texture builder. Bytes in, encoded bytes out.
 * Uses sharp from tools; no project paths or CLI wiring here.
 */
export async function compressTexture(
  bytes,
  { format = "webp", lossless = true, quality = 90 } = {},
) {
  if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array))
    throw Error("Expected image bytes");
  if (!bytes.byteLength) throw Error("Expected nonempty image bytes");
  if (!(format in MIME)) throw Error("Expected format webp or png");
  if (typeof lossless !== "boolean") throw Error("Expected lossless boolean");
  if (!Number.isFinite(quality) || quality < 1 || quality > 100)
    throw Error("Expected quality 1..100");

  const input = Buffer.isBuffer(bytes)
    ? bytes
    : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let pipeline = sharp(input, { failOn: "error" })
    .ensureAlpha()
    .toColourspace("srgb");
  pipeline =
    format === "webp"
      ? pipeline.webp({
          lossless,
          exact: true,
          quality: Math.round(quality),
          alphaQuality: 100,
        })
      : pipeline.png({
          compressionLevel: 9,
          adaptiveFiltering: false,
          force: true,
        });

  const { data, info } = await pipeline.toBuffer({ resolveWithObject: true });
  if (!(info.width > 0 && info.height > 0))
    throw Error("Invalid image dimensions");
  return { data, width: info.width, height: info.height, mime: MIME[format] };
}
