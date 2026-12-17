//! Deterministic PNG sprite atlas packer (port of `tools/sprite-atlas.mjs`).
//!
//! Packs project-relative PNG sprites into atlas pages + JSON metadata.
//! Outputs are create-only and applied atomically via [`crate::transaction::commit`].
//! Caller holds [`Project::lock`] and clears any pending journal.

use crate::common::{pretty, sha, source_path};
use crate::project::Project;
use crate::transaction::{self, Change};
use anyhow::{anyhow, bail, Context, Result};
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::{ExtendedColorType, ImageEncoder, ImageFormat, ImageReader, Limits};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::Cursor;

const MAX_ATLAS_SIZE: u32 = 8192;
const MAX_SPRITE_DIM: u32 = 8192;
const MAX_DECODE_ALLOC: u64 = 64 * 1024 * 1024;

/// Pack sprites into atlas pages. Args: `{sprites, out, size?, padding?, extrude?}`.
pub fn run(p: &Project, args: &Value) -> Result<Value> {
    let obj = args
        .as_object()
        .ok_or_else(|| anyhow!("Expected arguments object"))?;

    let sprites_val = obj
        .get("sprites")
        .ok_or_else(|| anyhow!("Expected a non-empty sprites array"))?;
    let sprites = sprites_val
        .as_array()
        .filter(|a| !a.is_empty())
        .ok_or_else(|| anyhow!("Expected a non-empty sprites array"))?;

    let out = obj
        .get("out")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Expected out path"))?;
    let stem = stem_of(out)?;

    let size = int_opt(obj.get("size"), 1024, "atlas size")?;
    if !(1..=MAX_ATLAS_SIZE).contains(&size) {
        bail!("Expected atlas size 1..{MAX_ATLAS_SIZE}");
    }
    let padding = int_opt(obj.get("padding"), 1, "padding")?;
    let extrude = int_opt(obj.get("extrude"), 0, "extrude")?;

    let mut seen = HashSet::new();
    let mut loaded = Vec::with_capacity(sprites.len());
    for entry in sprites {
        let sprite = load_entry(p, entry, extrude, &mut seen)?;
        loaded.push(sprite);
    }

    place(&mut loaded, size, padding)?;

    let meta_rel = format!("{stem}.json");
    source_path(&meta_rel)?;
    let mut page_rels = Vec::with_capacity(page_count(&loaded));
    for i in 0..page_count(&loaded) {
        let rel = format!("{stem}-{i}.png");
        source_path(&rel)?;
        page_rels.push(rel);
    }

    assert_absent(p, &meta_rel)?;
    for rel in &page_rels {
        assert_absent(p, rel)?;
    }

    let mut page_meta = Vec::with_capacity(page_rels.len());
    let mut page_bytes = Vec::with_capacity(page_rels.len());
    for (i, rel) in page_rels.iter().enumerate() {
        let bytes = render_page(&loaded, i, size)?;
        page_meta.push(json!({
            "path": rel,
            "sha256": sha(&bytes),
            "width": size,
            "height": size,
        }));
        page_bytes.push(bytes);
    }

    let frames: Vec<Value> = loaded
        .iter()
        .map(|s| {
            let x = s.x + s.extrude;
            let y = s.y + s.extrude;
            let w = s.content_w;
            let h = s.content_h;
            let size_f = f64::from(size);
            json!({
                "id": s.id,
                "path": s.path,
                "page": s.page,
                "x": x,
                "y": y,
                "w": w,
                "h": h,
                "sourceW": s.source_w,
                "sourceH": s.source_h,
                "offsetX": s.offset_x,
                "offsetY": s.offset_y,
                "pivot": [s.pivot[0], s.pivot[1]],
                "duration": s.duration,
                "uv": [
                    f64::from(x) / size_f,
                    f64::from(y) / size_f,
                    f64::from(w) / size_f,
                    f64::from(h) / size_f,
                ],
            })
        })
        .collect();

    let meta = json!({
        "size": size,
        "padding": padding,
        "extrude": extrude,
        "pages": page_meta,
        "frames": frames,
    });
    let meta_bytes = pretty(&meta)?;

    let mut changes = Vec::with_capacity(page_bytes.len() + 1);
    for (rel, bytes) in page_rels.iter().zip(page_bytes) {
        changes.push(Change {
            path: rel.clone(),
            before: None,
            after: Some(bytes),
        });
    }
    changes.push(Change {
        path: meta_rel,
        before: None,
        after: Some(meta_bytes),
    });
    transaction::commit(p, &changes)?;
    Ok(meta)
}

struct Sprite {
    id: String,
    path: String,
    pivot: [f64; 2],
    duration: Value,
    source_w: u32,
    source_h: u32,
    offset_x: u32,
    offset_y: u32,
    content_w: u32,
    content_h: u32,
    extrude: u32,
    rgba: Vec<u8>,
    pack_w: u32,
    pack_h: u32,
    page: usize,
    x: u32,
    y: u32,
}

struct Shelf {
    x: u32,
    y: u32,
    height: u32,
}

struct Page {
    cursor: u32,
    shelves: Vec<Shelf>,
}

fn stem_of(out: &str) -> Result<String> {
    if out.is_empty() {
        bail!("Expected out path");
    }
    if let Some(stem) = out.strip_suffix(".json") {
        if stem.is_empty() {
            bail!("Expected out path");
        }
        Ok(stem.to_string())
    } else {
        Ok(out.to_string())
    }
}

fn int_opt(value: Option<&Value>, default: u32, label: &str) -> Result<u32> {
    match value {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Number(n)) => {
            let Some(v) = n.as_u64() else {
                bail!("Expected non-negative integer {label}");
            };
            if v > u64::from(u32::MAX) {
                bail!("Expected non-negative integer {label}");
            }
            Ok(v as u32)
        }
        Some(_) => bail!("Expected non-negative integer {label}"),
    }
}

fn normalize_pivot(pivot: Option<&Value>) -> Result<[f64; 2]> {
    match pivot {
        None | Some(Value::Null) => Ok([0.5, 0.5]),
        Some(Value::Array(arr)) if arr.len() == 2 => {
            let x = arr[0]
                .as_f64()
                .filter(|v| v.is_finite())
                .ok_or_else(|| anyhow!("Expected pivot [x, y]"))?;
            let y = arr[1]
                .as_f64()
                .filter(|v| v.is_finite())
                .ok_or_else(|| anyhow!("Expected pivot [x, y]"))?;
            Ok([x, y])
        }
        Some(Value::Object(obj)) => {
            let x = obj
                .get("x")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
                .ok_or_else(|| anyhow!("Expected pivot [x, y]"))?;
            let y = obj
                .get("y")
                .and_then(Value::as_f64)
                .filter(|v| v.is_finite())
                .ok_or_else(|| anyhow!("Expected pivot [x, y]"))?;
            Ok([x, y])
        }
        Some(_) => bail!("Expected pivot [x, y]"),
    }
}

fn load_entry(
    p: &Project,
    entry: &Value,
    extrude: u32,
    seen: &mut HashSet<String>,
) -> Result<Sprite> {
    let obj = entry
        .as_object()
        .ok_or_else(|| anyhow!("Expected sprite id"))?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Expected sprite id"))?
        .to_string();
    if !seen.insert(id.clone()) {
        bail!("Duplicate sprite id {id}");
    }
    let path = obj
        .get("path")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Expected sprite path for {id}"))?
        .to_string();
    source_path(&path)?;
    let _ = p.resolve(&path)?;

    let duration = match obj.get("duration") {
        None | Some(Value::Null) => Value::Null,
        Some(v) => {
            let d = v
                .as_f64()
                .filter(|n| n.is_finite() && *n >= 0.0)
                .ok_or_else(|| anyhow!("Expected non-negative duration for {id}"))?;
            if v.as_u64().is_some() || (d.fract() == 0.0 && d <= u64::MAX as f64) {
                json!(d as u64)
            } else {
                json!(d)
            }
        }
    };
    let pivot = normalize_pivot(obj.get("pivot"))?;

    let bytes = p
        .read(&path)
        .with_context(|| format!("read sprite {path}"))?;
    let (source_w, source_h, pixels) = decode_png_rgba(&bytes, &path)?;

    let (offset_x, offset_y, content_w, content_h, rgba) = trim_alpha(&pixels, source_w, source_h);
    let packed = extrude_raw(&rgba, content_w, content_h, extrude);

    Ok(Sprite {
        id,
        path,
        pivot,
        duration,
        source_w,
        source_h,
        offset_x,
        offset_y,
        content_w,
        content_h,
        extrude,
        rgba: packed.rgba,
        pack_w: packed.w,
        pack_h: packed.h,
        page: 0,
        x: 0,
        y: 0,
    })
}

fn decode_png_rgba(bytes: &[u8], path: &str) -> Result<(u32, u32, Vec<u8>)> {
    let format = image::guess_format(bytes).map_err(|_| anyhow!("Expected PNG sprite: {path}"))?;
    if format != ImageFormat::Png {
        bail!("Expected PNG sprite: {path}");
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SPRITE_DIM);
    limits.max_image_height = Some(MAX_SPRITE_DIM);
    limits.max_alloc = Some(MAX_DECODE_ALLOC);
    let mut reader = ImageReader::with_format(Cursor::new(bytes), ImageFormat::Png);
    reader.limits(limits);
    let img = reader
        .decode()
        .with_context(|| format!("decode PNG sprite: {path}"))?
        .to_rgba8();
    let w = img.width();
    let h = img.height();
    if w == 0 || h == 0 {
        bail!("Invalid sprite dimensions: {path}");
    }
    Ok((w, h, img.into_raw()))
}

fn trim_alpha(pixels: &[u8], source_w: u32, source_h: u32) -> (u32, u32, u32, u32, Vec<u8>) {
    let mut offset_x = source_w;
    let mut offset_y = source_h;
    let mut right: i32 = -1;
    let mut bottom: i32 = -1;
    for y in 0..source_h {
        for x in 0..source_w {
            let a = pixels[(4 * (y * source_w + x) + 3) as usize];
            if a == 0 {
                continue;
            }
            offset_x = offset_x.min(x);
            offset_y = offset_y.min(y);
            right = right.max(x as i32);
            bottom = bottom.max(y as i32);
        }
    }
    if right < 0 {
        offset_x = 0;
        offset_y = 0;
        right = 0;
        bottom = 0;
    }
    let content_w = (right as u32) - offset_x + 1;
    let content_h = (bottom as u32) - offset_y + 1;
    let mut rgba = vec![0u8; (content_w * content_h * 4) as usize];
    for y in 0..content_h {
        let src = 4 * ((offset_y + y) * source_w + offset_x) as usize;
        let dst = (y * content_w * 4) as usize;
        let len = (content_w * 4) as usize;
        rgba[dst..dst + len].copy_from_slice(&pixels[src..src + len]);
    }
    (offset_x, offset_y, content_w, content_h, rgba)
}

struct Packed {
    rgba: Vec<u8>,
    w: u32,
    h: u32,
}

fn extrude_raw(rgba: &[u8], w: u32, h: u32, n: u32) -> Packed {
    if n == 0 {
        return Packed {
            rgba: rgba.to_vec(),
            w,
            h,
        };
    }
    let out_w = w + 2 * n;
    let out_h = h + 2 * n;
    let mut out = vec![0u8; (out_w * out_h * 4) as usize];
    let put = |out: &mut [u8], sx: u32, sy: u32, dx: u32, dy: u32| {
        let i = ((sy * w + sx) * 4) as usize;
        let j = ((dy * out_w + dx) * 4) as usize;
        out[j..j + 4].copy_from_slice(&rgba[i..i + 4]);
    };
    for y in 0..h {
        for x in 0..w {
            put(&mut out, x, y, x + n, y + n);
        }
    }
    for y in 0..h {
        for k in 0..n {
            put(&mut out, 0, y, k, y + n);
            put(&mut out, w - 1, y, out_w - 1 - k, y + n);
        }
    }
    for x in 0..out_w {
        let sx = x.saturating_sub(n).min(w - 1);
        for k in 0..n {
            put(&mut out, sx, 0, x, k);
            put(&mut out, sx, h - 1, x, out_h - 1 - k);
        }
    }
    Packed {
        rgba: out,
        w: out_w,
        h: out_h,
    }
}

fn place(sprites: &mut [Sprite], size: u32, padding: u32) -> Result<()> {
    let mut order: Vec<usize> = (0..sprites.len()).collect();
    order.sort_by(|&a, &b| {
        let sa = &sprites[a];
        let sb = &sprites[b];
        sb.pack_h
            .cmp(&sa.pack_h)
            .then_with(|| sa.id.cmp(&sb.id))
            .then_with(|| a.cmp(&b))
    });

    let mut pages: Vec<Page> = Vec::new();
    for idx in order {
        let pack_w = sprites[idx].pack_w;
        let pack_h = sprites[idx].pack_h;
        let id = sprites[idx].id.clone();
        if pack_w + 2 * padding > size || pack_h + 2 * padding > size {
            bail!("Sprite {id} exceeds atlas size {size} with padding");
        }

        let mut placed = false;
        for (page_i, page) in pages.iter_mut().enumerate() {
            for shelf in page.shelves.iter_mut() {
                if pack_h > shelf.height {
                    continue;
                }
                if shelf.x + pack_w + padding > size {
                    continue;
                }
                sprites[idx].page = page_i;
                sprites[idx].x = shelf.x;
                sprites[idx].y = shelf.y;
                shelf.x += pack_w + padding;
                placed = true;
                break;
            }
            if placed {
                break;
            }
            if page.cursor + pack_h + padding > size {
                continue;
            }
            let shelf = Shelf {
                x: padding,
                y: page.cursor,
                height: pack_h,
            };
            sprites[idx].page = page_i;
            sprites[idx].x = shelf.x;
            sprites[idx].y = shelf.y;
            let mut shelf = shelf;
            shelf.x += pack_w + padding;
            page.cursor += pack_h + padding;
            page.shelves.push(shelf);
            placed = true;
            break;
        }
        if placed {
            continue;
        }

        let page_i = pages.len();
        let mut page = Page {
            cursor: padding,
            shelves: Vec::new(),
        };
        let mut shelf = Shelf {
            x: padding,
            y: page.cursor,
            height: pack_h,
        };
        sprites[idx].page = page_i;
        sprites[idx].x = shelf.x;
        sprites[idx].y = shelf.y;
        shelf.x += pack_w + padding;
        page.cursor += pack_h + padding;
        page.shelves.push(shelf);
        pages.push(page);
    }
    Ok(())
}

fn page_count(sprites: &[Sprite]) -> usize {
    sprites
        .iter()
        .map(|s| s.page)
        .max()
        .map(|p| p + 1)
        .unwrap_or(0)
}

fn render_page(sprites: &[Sprite], page: usize, size: u32) -> Result<Vec<u8>> {
    let mut rgba = vec![0u8; (size as usize) * (size as usize) * 4];
    for s in sprites.iter().filter(|s| s.page == page) {
        blit(&mut rgba, size, &s.rgba, s.pack_w, s.pack_h, s.x, s.y)?;
    }
    encode_png(&rgba, size, size)
}

fn blit(
    dst: &mut [u8],
    size: u32,
    rgba: &[u8],
    pack_w: u32,
    pack_h: u32,
    x: u32,
    y: u32,
) -> Result<()> {
    if x + pack_w > size || y + pack_h > size {
        bail!("sprite placement exceeds atlas page");
    }
    for row in 0..pack_h {
        let src = (row * pack_w * 4) as usize;
        let dst_off = (((y + row) * size + x) * 4) as usize;
        let len = (pack_w * 4) as usize;
        dst[dst_off..dst_off + len].copy_from_slice(&rgba[src..src + len]);
    }
    Ok(())
}

fn encode_png(rgba: &[u8], w: u32, h: u32) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    let encoder =
        PngEncoder::new_with_quality(&mut out, CompressionType::Best, FilterType::NoFilter);
    encoder
        .write_image(rgba, w, h, ExtendedColorType::Rgba8)
        .context("encode atlas PNG")?;
    Ok(out)
}

fn assert_absent(p: &Project, rel: &str) -> Result<()> {
    let abs = p.resolve(rel)?;
    if abs.exists() {
        bail!("Refusing to overwrite existing file {rel}");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{ImageBuffer, Rgba};
    use serde_json::json;

    fn temp_project() -> (tempfile::TempDir, Project) {
        let dir = tempfile::tempdir().expect("tempdir");
        let project = Project::open(dir.path()).expect("open");
        (dir, project)
    }

    fn write_png(p: &Project, rel: &str, w: u32, h: u32, pixels: &[[u8; 4]]) {
        assert_eq!(pixels.len(), (w * h) as usize);
        let img: ImageBuffer<Rgba<u8>, Vec<u8>> =
            ImageBuffer::from_fn(w, h, |x, y| Rgba(pixels[(y * w + x) as usize]));
        let mut out = Vec::new();
        img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
            .unwrap();
        p.write(rel, &out).unwrap();
    }

    fn solid_png(p: &Project, rel: &str, w: u32, h: u32, color: [u8; 4]) {
        let pixels: Vec<[u8; 4]> = vec![color; (w * h) as usize];
        write_png(p, rel, w, h, &pixels);
    }

    #[test]
    fn packs_trimmed_sprites_with_pivot_duration_uv_and_sha() {
        let (_dir, p) = temp_project();
        let _lock = p.lock().unwrap();

        let mut px = Vec::new();
        for y in 0..4u32 {
            for x in 0..4u32 {
                let on = (1..=2).contains(&x) && (1..=2).contains(&y);
                px.push(if on { [255, 0, 0, 255] } else { [0, 0, 0, 0] });
            }
        }
        write_png(&p, "sprites/a.png", 4, 4, &px);
        solid_png(&p, "sprites/b.png", 2, 2, [0, 255, 0, 255]);

        let meta = run(
            &p,
            &json!({
                "sprites": [
                    {"id": "a", "path": "sprites/a.png", "pivot": [0.25, 0.75], "duration": 40},
                    {"id": "b", "path": "sprites/b.png"}
                ],
                "out": "atlas/out",
                "size": 16,
                "padding": 1
            }),
        )
        .unwrap();

        assert_eq!(meta["size"], json!(16));
        assert_eq!(meta["padding"], json!(1));
        assert_eq!(meta["pages"].as_array().unwrap().len(), 1);
        assert_eq!(meta["frames"].as_array().unwrap().len(), 2);

        let a = &meta["frames"][0];
        assert_eq!(a["id"], json!("a"));
        assert_eq!(a["sourceW"], json!(4));
        assert_eq!(a["sourceH"], json!(4));
        assert_eq!(a["w"], json!(2));
        assert_eq!(a["h"], json!(2));
        assert_eq!(a["offsetX"], json!(1));
        assert_eq!(a["offsetY"], json!(1));
        assert_eq!(a["pivot"], json!([0.25, 0.75]));
        assert_eq!(a["duration"], json!(40));
        assert_eq!(a["page"], json!(0));
        let x = a["x"].as_f64().unwrap();
        let y = a["y"].as_f64().unwrap();
        let w = a["w"].as_f64().unwrap();
        let h = a["h"].as_f64().unwrap();
        assert_eq!(a["uv"], json!([x / 16.0, y / 16.0, w / 16.0, h / 16.0]));

        let b = &meta["frames"][1];
        assert_eq!(b["sourceW"], json!(2));
        assert_eq!(b["offsetX"], json!(0));
        assert_eq!(b["duration"], Value::Null);
        assert_eq!(b["pivot"], json!([0.5, 0.5]));

        let page_rel = meta["pages"][0]["path"].as_str().unwrap();
        let page_bytes = p.read(page_rel).unwrap();
        assert_eq!(
            meta["pages"][0]["sha256"].as_str().unwrap(),
            sha(&page_bytes)
        );
        let disk: Value = serde_json::from_slice(&p.read("atlas/out.json").unwrap()).unwrap();
        assert_eq!(disk, meta);
    }

    #[test]
    fn extrusion_multipage_and_deterministic_hashes() {
        let (_dir, p) = temp_project();
        let _lock = p.lock().unwrap();
        for (name, color) in [
            ("a", [255, 0, 0, 255]),
            ("b", [0, 255, 0, 255]),
            ("c", [0, 0, 255, 255]),
        ] {
            solid_png(&p, &format!("sprites/{name}.png"), 3, 3, color);
        }
        let opts = json!({
            "sprites": [
                {"id": "a", "path": "sprites/a.png"},
                {"id": "b", "path": "sprites/b.png"},
                {"id": "c", "path": "sprites/c.png"}
            ],
            "out": "sheet",
            "size": 8,
            "padding": 1,
            "extrude": 1
        });
        let first = run(&p, &opts).unwrap();
        assert!(first["pages"].as_array().unwrap().len() >= 2);
        assert_eq!(first["extrude"], json!(1));
        for frame in first["frames"].as_array().unwrap() {
            assert_eq!(frame["w"], json!(3));
            assert_eq!(frame["h"], json!(3));
        }

        let (_dir2, p2) = temp_project();
        let _lock2 = p2.lock().unwrap();
        for name in ["a", "b", "c"] {
            let bytes = p.read(&format!("sprites/{name}.png")).unwrap();
            p2.write(&format!("sprites/{name}.png"), &bytes).unwrap();
        }
        let second = run(&p2, &opts).unwrap();
        assert_eq!(
            second["pages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|pg| pg["sha256"].clone())
                .collect::<Vec<_>>(),
            first["pages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|pg| pg["sha256"].clone())
                .collect::<Vec<_>>()
        );
        let key = |m: &Value| {
            m["frames"]
                .as_array()
                .unwrap()
                .iter()
                .map(|f| {
                    json!([
                        f["id"].clone(),
                        f["page"].clone(),
                        f["x"].clone(),
                        f["y"].clone(),
                        f["uv"].clone()
                    ])
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(key(&second), key(&first));
    }

    #[test]
    fn rejects_overwrite_escape_duplicates_and_oversize() {
        let (_dir, p) = temp_project();
        let _lock = p.lock().unwrap();
        solid_png(&p, "sprites/a.png", 2, 2, [1, 2, 3, 255]);
        let sprites = json!([{"id": "a", "path": "sprites/a.png"}]);
        run(
            &p,
            &json!({"sprites": sprites, "out": "once", "size": 8, "padding": 1}),
        )
        .unwrap();
        let err = run(
            &p,
            &json!({"sprites": [{"id": "a", "path": "sprites/a.png"}], "out": "once", "size": 8, "padding": 1}),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("overwrite"), "{err}");

        let err = run(
            &p,
            &json!({
                "sprites": [{"id": "a", "path": "../outside.png"}],
                "out": "x"
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(
            err.contains("reserved") || err.contains("unsafe") || err.contains("traversal"),
            "{err}"
        );

        let err = run(
            &p,
            &json!({
                "sprites": [
                    {"id": "a", "path": "sprites/a.png"},
                    {"id": "a", "path": "sprites/a.png"}
                ],
                "out": "dup"
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("Duplicate"), "{err}");

        solid_png(&p, "sprites/big.png", 8, 8, [9, 9, 9, 255]);
        let err = run(
            &p,
            &json!({
                "sprites": [{"id": "big", "path": "sprites/big.png"}],
                "out": "big",
                "size": 8,
                "padding": 1
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("exceeds atlas size"), "{err}");
    }
}
