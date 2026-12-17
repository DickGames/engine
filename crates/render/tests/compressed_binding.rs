//! KTX2 overrides during [`Renderer::install_glb_ktx2_overrides`].
use engine_render::asset::Asset;
use engine_render::compressed_texture::{select_format, CompressedFormat, Ktx2Texture};
use engine_render::{upload_material_image, Renderer};
use image::{ImageFormat, Rgba, RgbaImage};
use serde_json::json;
use std::collections::HashMap;
use std::io::Cursor;
use wgpu::{Backends, Instance, InstanceDescriptor};

const KTX2_MAGIC: [u8; 12] = [
    0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A,
];
const HEADER_SIZE: usize = 80;
const LEVEL_ENTRY_SIZE: usize = 24;

const SRGB_CANDIDATES: [CompressedFormat; 3] = [
    CompressedFormat::Bc7RgbaUnormSrgb,
    CompressedFormat::Astc4x4UnormSrgb,
    CompressedFormat::Etc2Rgba8UnormSrgb,
];

fn instance() -> Instance {
    Instance::new(&InstanceDescriptor {
        backends: Backends::PRIMARY,
        ..Default::default()
    })
}

fn png_8x8() -> Vec<u8> {
    let img = RgbaImage::from_pixel(8, 8, Rgba([40, 80, 120, 255]));
    let mut out = Vec::new();
    img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)
        .unwrap();
    out
}

fn push_aligned(bin: &mut Vec<u8>, bytes: &[u8]) -> (usize, usize) {
    while bin.len() % 4 != 0 {
        bin.push(0);
    }
    let offset = bin.len();
    bin.extend_from_slice(bytes);
    (offset, bytes.len())
}

fn build_textured_glb(png: &[u8]) -> Vec<u8> {
    let mut bin = Vec::new();
    let positions: [[f32; 3]; 3] = [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]];
    let (pos_off, pos_len) = push_aligned(&mut bin, bytemuck::cast_slice(&positions));
    let uvs: [[f32; 2]; 3] = [[0., 0.], [1., 0.], [0., 1.]];
    let (uv_off, uv_len) = push_aligned(&mut bin, bytemuck::cast_slice(&uvs));
    let (img_off, img_len) = push_aligned(&mut bin, png);

    let root = json!({
        "asset": { "version": "2.0" },
        "scene": 0,
        "scenes": [{ "nodes": [0] }],
        "nodes": [{ "mesh": 0 }],
        "meshes": [{
            "primitives": [{
                "attributes": { "POSITION": 0, "TEXCOORD_0": 1 },
                "material": 0,
            }]
        }],
        "materials": [{
            "pbrMetallicRoughness": { "baseColorTexture": { "index": 0 } }
        }],
        "textures": [{ "source": 0 }],
        "images": [{ "bufferView": 2, "mimeType": "image/png" }],
        "buffers": [{ "byteLength": 0 }],
        "bufferViews": [
            { "buffer": 0, "byteOffset": pos_off, "byteLength": pos_len },
            { "buffer": 0, "byteOffset": uv_off, "byteLength": uv_len },
            { "buffer": 0, "byteOffset": img_off, "byteLength": img_len },
        ],
        "accessors": [
            { "bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3",
              "min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 0.0] },
            { "bufferView": 1, "componentType": 5126, "count": 3, "type": "VEC2" },
        ],
    });
    let mut json_bytes = serde_json::to_vec(&root).unwrap();
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }
    while bin.len() % 4 != 0 {
        bin.push(0);
    }
    let obj = serde_json::from_slice::<serde_json::Value>(&json_bytes).unwrap();
    let mut root: serde_json::Value = obj;
    root["buffers"][0]["byteLength"] = json!(bin.len());
    json_bytes = serde_json::to_vec(&root).unwrap();
    while json_bytes.len() % 4 != 0 {
        json_bytes.push(b' ');
    }

    let total_len = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let mut glb = Vec::with_capacity(total_len);
    glb.extend_from_slice(b"glTF");
    glb.extend_from_slice(&2u32.to_le_bytes());
    glb.extend_from_slice(&(total_len as u32).to_le_bytes());
    glb.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x4E4F_534Au32.to_le_bytes());
    glb.extend_from_slice(&json_bytes);
    glb.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    glb.extend_from_slice(&0x004E_4942u32.to_le_bytes());
    glb.extend_from_slice(&bin);
    glb
}

fn write_u32(buf: &mut [u8], offset: usize, value: u32) {
    buf[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn write_u64(buf: &mut [u8], offset: usize, value: u64) {
    buf[offset..offset + 8].copy_from_slice(&value.to_le_bytes());
}

fn align_up(value: usize, align: usize) -> usize {
    let rem = value % align;
    if rem == 0 {
        value
    } else {
        value + (align - rem)
    }
}

fn build_ktx2(format: CompressedFormat, width: u32, height: u32, level_count: u32) -> Vec<u8> {
    let level_index_end = HEADER_SIZE + (level_count as usize) * LEVEL_ENTRY_SIZE;
    let mut cursor = level_index_end;
    let alignment = format.block_bytes() as usize;
    let mut mip_entries = vec![(0u64, 0u64); level_count as usize];
    for level in (0..level_count).rev() {
        let layout = format
            .mip_layout(width, height, level)
            .expect("valid mip layout");
        cursor = align_up(cursor, alignment);
        mip_entries[level as usize] = (cursor as u64, layout.byte_size);
        cursor += layout.byte_size as usize;
    }
    let mut out = vec![0u8; cursor];
    out[..12].copy_from_slice(&KTX2_MAGIC);
    write_u32(&mut out, 12, format.vk_format());
    write_u32(&mut out, 16, 1);
    write_u32(&mut out, 20, width);
    write_u32(&mut out, 24, height);
    write_u32(&mut out, 28, 0);
    write_u32(&mut out, 32, 0);
    write_u32(&mut out, 36, 1);
    write_u32(&mut out, 40, level_count);
    write_u32(&mut out, 44, 0);
    for (level, &(offset, length)) in mip_entries.iter().enumerate() {
        let entry = HEADER_SIZE + level * LEVEL_ENTRY_SIZE;
        write_u64(&mut out, entry, offset);
        write_u64(&mut out, entry + 8, length);
        write_u64(&mut out, entry + 16, length);
        out[offset as usize..(offset + length) as usize].fill(0xAA);
    }
    out
}

fn material_texture_bytes(stats: &serde_json::Value, key: &str) -> u64 {
    let models = stats["models"]
        .as_object()
        .expect("resource_stats.models must be a JSON object");
    models[key]["materialTextureBytes"]
        .as_u64()
        .expect("materialTextureBytes")
}

fn models_object(stats: &serde_json::Value) -> &serde_json::Map<String, serde_json::Value> {
    stats["models"]
        .as_object()
        .expect("resource_stats.models must be a JSON object")
}

fn compression_renderer() -> Renderer {
    pollster::block_on(Renderer::with_texture_compression(&instance(), None, 8, 8))
        .expect("GPU adapter/device with texture compression request")
}

fn plain_renderer() -> Renderer {
    pollster::block_on(Renderer::new(&instance(), None, 8, 8))
        .expect("GPU adapter/device")
}

fn pick_supported(renderer: &Renderer) -> Option<CompressedFormat> {
    select_format(renderer.device.features(), &SRGB_CANDIDATES)
}

#[test]
#[ignore = "requires GPU"]
fn rejects_malformed_ktx2_override_before_install() {
    let mut renderer = compression_renderer();
    let Some(chosen) = pick_supported(&renderer) else {
        eprintln!("skip: no supported texture compression on device");
        return;
    };
    let glb = build_textured_glb(&png_8x8());
    let bad = [0u8; 32];
    let variants = [(chosen, bad.as_slice())];
    let mut map = HashMap::new();
    map.insert(0, variants.as_slice());
    let err = renderer
        .install_glb_ktx2_overrides("tex", &glb, Some(&map))
        .expect_err("invalid KTX2 must fail");
    assert!(
        err.contains("KTX2")
            || err.contains("header")
            || err.contains("magic")
            || err.contains("InvalidMagic")
            || err.contains("Truncated"),
        "{err}"
    );
    assert!(
        !models_object(&renderer.resource_stats()).contains_key("tex"),
        "malformed override must not register the model"
    );
}

#[test]
#[ignore = "requires GPU"]
fn failed_replace_preserves_existing_asset_and_stats() {
    let mut renderer = compression_renderer();
    let Some(chosen) = pick_supported(&renderer) else {
        eprintln!("skip: no supported texture compression on device");
        return;
    };
    let glb = build_textured_glb(&png_8x8());
    renderer
        .install_glb("tex", &glb)
        .expect("initial ordinary install");
    let before = renderer.resource_stats();
    assert!(models_object(&before).contains_key("tex"));
    let before_bytes = material_texture_bytes(&before, "tex");

    let bad = [0u8; 32];
    let variants = [(chosen, bad.as_slice())];
    let mut map = HashMap::new();
    map.insert(0, variants.as_slice());
    let err = renderer
        .install_glb_ktx2_overrides("tex", &glb, Some(&map))
        .expect_err("invalid KTX2 replace must fail");
    assert!(
        err.contains("KTX2")
            || err.contains("header")
            || err.contains("magic")
            || err.contains("InvalidMagic")
            || err.contains("Truncated"),
        "{err}"
    );

    let after = renderer.resource_stats();
    assert!(
        models_object(&after).contains_key("tex"),
        "failed replace must keep the installed asset"
    );
    assert_eq!(material_texture_bytes(&after, "tex"), before_bytes);
    assert_eq!(after, before);
}

#[test]
#[ignore = "requires GPU"]
fn rejects_srgb_mismatch_on_override() {
    let mut renderer = compression_renderer();
    let Some(linear) = select_format(
        renderer.device.features(),
        &[
            CompressedFormat::Bc7RgbaUnorm,
            CompressedFormat::Astc4x4Unorm,
            CompressedFormat::Etc2Rgba8Unorm,
        ],
    ) else {
        eprintln!("skip: no supported texture compression on device");
        return;
    };
    let glb = build_textured_glb(&png_8x8());
    let ktx = build_ktx2(linear, 8, 8, 1);
    assert!(Ktx2Texture::parse(&ktx).is_ok());
    let variants = [(linear, ktx.as_slice())];
    let mut map = HashMap::new();
    map.insert(0, variants.as_slice());
    let err = renderer
        .install_glb_ktx2_overrides("tex", &glb, Some(&map))
        .expect_err("linear KTX2 on sRGB base color must fail");
    assert!(
        err.contains("srgb") || err.contains("sRGB") || err.contains("does not match"),
        "{err}"
    );
}

#[test]
#[ignore = "requires GPU"]
fn rejects_declared_format_mismatch_on_override() {
    let mut renderer = compression_renderer();
    let Some(chosen) = pick_supported(&renderer) else {
        eprintln!("skip: no supported texture compression on device");
        return;
    };
    let parsed_format = match chosen {
        CompressedFormat::Bc7RgbaUnormSrgb => CompressedFormat::Bc7RgbaUnorm,
        CompressedFormat::Astc4x4UnormSrgb => CompressedFormat::Astc4x4Unorm,
        CompressedFormat::Etc2Rgba8UnormSrgb => CompressedFormat::Etc2Rgba8Unorm,
        other => other,
    };
    let glb = build_textured_glb(&png_8x8());
    let ktx = build_ktx2(parsed_format, 8, 8, 1);
    // Declare sRGB (feature-compatible) while the file payload is linear.
    let variants = [(chosen, ktx.as_slice())];
    let mut map = HashMap::new();
    map.insert(0, variants.as_slice());
    let err = renderer
        .install_glb_ktx2_overrides("tex", &glb, Some(&map))
        .expect_err("declared format must match parsed KTX2");
    assert!(
        err.contains("does not match declared") || err.contains("does not match"),
        "{err}"
    );
}

#[test]
#[ignore = "requires GPU"]
fn rejects_dimension_mismatch() {
    let renderer = compression_renderer();
    let Some(chosen) = pick_supported(&renderer) else {
        eprintln!("skip: no supported texture compression on device");
        return;
    };
    let asset = Asset::load(&build_textured_glb(&png_8x8())).unwrap();
    let ktx = build_ktx2(chosen, 16, 8, 1);
    let variants = [(chosen, ktx.as_slice())];
    let err = upload_material_image(
        &renderer.device,
        &renderer.queue,
        &asset.images[0],
        true,
        false,
        Some(&variants),
    )
    .expect_err("size mismatch");
    assert!(err.contains("8") && err.contains("16"), "{err}");
}

#[test]
#[ignore = "requires GPU"]
fn gpu_upload_uses_ktx2_when_compression_enabled() {
    let mut renderer = compression_renderer();
    let Some(chosen) = pick_supported(&renderer) else {
        eprintln!("skip: no supported texture compression on device");
        return;
    };

    let glb = build_textured_glb(&png_8x8());
    let ktx = build_ktx2(chosen, 8, 8, 4);
    let variants = [(chosen, ktx.as_slice())];
    let mut map = HashMap::new();
    map.insert(0, variants.as_slice());
    renderer
        .install_glb_ktx2_overrides("comp", &glb, Some(&map))
        .expect("compressed install");

    let stats = renderer.resource_stats();
    let tex_bytes = material_texture_bytes(&stats, "comp");
    assert!(
        tex_bytes < 8 * 8 * 4,
        "expected compressed payload, got {tex_bytes}"
    );
}

#[test]
#[ignore = "requires GPU"]
fn falls_back_to_rgba_without_compression_device() {
    let mut renderer = plain_renderer();
    if renderer.device.features().intersects(
        wgpu::Features::TEXTURE_COMPRESSION_BC
            | wgpu::Features::TEXTURE_COMPRESSION_ETC2
            | wgpu::Features::TEXTURE_COMPRESSION_ASTC,
    ) {
        eprintln!("skip: plain Renderer unexpectedly enabled compression features");
        return;
    }
    let glb = build_textured_glb(&png_8x8());
    renderer
        .install_glb("plain", &glb)
        .expect("ordinary RGBA install");
    let plain_bytes = material_texture_bytes(&renderer.resource_stats(), "plain");
    // Default glTF sampler uses mipmaps; 8x8 RGBA chain is 256+64+16+4 = 340.
    assert_eq!(plain_bytes, 340);

    let ktx = build_ktx2(CompressedFormat::Bc7RgbaUnormSrgb, 8, 8, 1);
    let variants = [(CompressedFormat::Bc7RgbaUnormSrgb, ktx.as_slice())];
    let mut map = HashMap::new();
    map.insert(0, variants.as_slice());
    renderer
        .install_glb_ktx2_overrides("fallback", &glb, Some(&map))
        .expect("fallback to RGBA");
    let fallback_bytes = material_texture_bytes(&renderer.resource_stats(), "fallback");
    assert_eq!(
        fallback_bytes, plain_bytes,
        "unsupported compression must match plain RGBA upload config"
    );
}
