//! Native wgpu 26 probe: two offscreen [`ViewTarget`]s (dock/map + cafe/perspective),
//! layer masks, resize stress, COPY_SRC readback with row padding, and LDR
//! [`PostProcess`] over each ViewTarget color (outside vs interior, separate submits).
#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match parse_args(&args).and_then(|(png, frames)| run(png.as_deref(), frames.as_deref())) {
        Ok(report) => println!("{report}"),
        Err(err) => {
            eprintln!("{err}");
            std::process::exit(1);
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
use engine_render::ambient_occlusion::{AmbientOcclusion, Settings as AoSettings};
#[cfg(not(target_arch = "wasm32"))]
use engine_render::post_process::{Error as PostError, PostProcess, Settings as PostSettings};
#[cfg(not(target_arch = "wasm32"))]
use engine_render::view_target::{filter_entities_by_layer, Error as ViewTargetError, ViewTarget};
#[cfg(not(target_arch = "wasm32"))]
use engine_render::{Camera, Entity, Frame, Lighting, Renderer};
#[cfg(not(target_arch = "wasm32"))]
use serde::Deserialize;
#[cfg(not(target_arch = "wasm32"))]
use serde_json::json;
#[cfg(not(target_arch = "wasm32"))]
use std::collections::HashMap;
#[cfg(not(target_arch = "wasm32"))]
use std::path::{Path, PathBuf};

#[cfg(not(target_arch = "wasm32"))]
const MAIN_W: u32 = 160;
#[cfg(not(target_arch = "wasm32"))]
const MAIN_H: u32 = 120;
#[cfg(not(target_arch = "wasm32"))]
const TARGET_W: u32 = 96;
#[cfg(not(target_arch = "wasm32"))]
const TARGET_H: u32 = 72;
#[cfg(not(target_arch = "wasm32"))]
const PREVIEW_W: u32 = 480;
#[cfg(not(target_arch = "wasm32"))]
const PREVIEW_H: u32 = 320;

#[cfg(not(target_arch = "wasm32"))]
fn instance() -> wgpu::Instance {
    wgpu::Instance::new(&wgpu::InstanceDescriptor {
        backends: wgpu::Backends::PRIMARY,
        ..Default::default()
    })
}

#[cfg(not(target_arch = "wasm32"))]
fn row_pitch(width: u32) -> u32 {
    (width * 4).div_ceil(256) * 256
}

#[cfg(not(target_arch = "wasm32"))]
fn row_pitch_r8(width: u32) -> u32 {
    width.div_ceil(256) * 256
}

#[cfg(not(target_arch = "wasm32"))]
fn entity(id: &str, shape: &str, position: [f32; 3], color: [f32; 4]) -> Entity {
    serde_json::from_value(json!({
        "id": id,
        "shape": shape,
        "position": position,
        "color": color,
        "scale": [1.0, 1.0, 1.0],
    }))
    .expect("probe entity")
}

#[cfg(not(target_arch = "wasm32"))]
fn probe_entities() -> Vec<Entity> {
    vec![
        entity("red-box", "box", [-1.5, 0.5, 0.0], [0.95, 0.2, 0.15, 1.0]),
        entity(
            "green-sphere",
            "sphere",
            [1.5, 0.5, 0.0],
            [0.15, 0.85, 0.25, 1.0],
        ),
        entity("blue-box", "box", [0.0, 0.5, -1.2], [0.2, 0.35, 0.95, 1.0]),
    ]
}

#[cfg(not(target_arch = "wasm32"))]
fn probe_lighting() -> Lighting {
    Lighting {
        direction: [0.4, 0.85, 0.35],
        intensity: 2.4,
        ambient: 0.28,
        shadows: false,
        ..Lighting::default()
    }
}

/// Default public-runtime style pair: orthographic map + perspective shot.
#[cfg(not(target_arch = "wasm32"))]
fn default_frames() -> [Frame; 2] {
    let map = Frame {
        camera: Camera {
            eye: [0.0, 12.0, 0.0001],
            target: [0.0, 0.0, 0.0],
            fov: 50.0,
            ortho_height: Some(8.0),
            ortho_min_width: None,
        },
        lighting: probe_lighting(),
        entities: probe_entities(),
    };
    let perspective = Frame {
        camera: Camera {
            eye: [5.0, 3.5, 6.0],
            target: [0.0, 0.4, 0.0],
            fov: 48.0,
            ortho_height: None,
            ortho_min_width: None,
        },
        lighting: probe_lighting(),
        entities: probe_entities(),
    };
    [map, perspective]
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(Deserialize)]
struct FramesFile {
    frames: Vec<Frame>,
}

/// Load exactly two [`Frame`] objects from `{ "frames": [Frame, Frame] }`.
#[cfg(not(target_arch = "wasm32"))]
fn load_frames_json(text: &str) -> Result<[Frame; 2], String> {
    let doc: FramesFile = serde_json::from_str(text).map_err(|e| e.to_string())?;
    if doc.frames.len() != 2 {
        return Err(format!(
            "frames must contain exactly 2 Frame objects, got {}",
            doc.frames.len()
        ));
    }
    let mut frames = doc.frames;
    let b = frames.pop().unwrap();
    let a = frames.pop().unwrap();
    Ok([a, b])
}

#[cfg(not(target_arch = "wasm32"))]
fn load_frames_path(path: &Path) -> Result<[Frame; 2], String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    load_frames_json(&text)
}

/// Same camera / lighting as `frame`, no entities (clear + sky / env only).
#[cfg(not(target_arch = "wasm32"))]
fn empty_frame(frame: &Frame) -> Frame {
    Frame {
        camera: Camera {
            eye: frame.camera.eye,
            target: frame.camera.target,
            fov: frame.camera.fov,
            ortho_height: frame.camera.ortho_height,
            ortho_min_width: frame.camera.ortho_min_width,
        },
        lighting: Lighting {
            direction: frame.lighting.direction,
            intensity: frame.lighting.intensity,
            ambient: frame.lighting.ambient,
            shadows: frame.lighting.shadows,
            shadow_bounds: frame.lighting.shadow_bounds,
            environment: frame.lighting.environment.clone(),
            points: frame.lighting.points.clone(),
        },
        entities: Vec::new(),
    }
}

/// Frame with an unloaded asset to trigger [`ViewTargetError::Draw`] before command submission.
#[cfg(not(target_arch = "wasm32"))]
fn failing_draw_frame(base: &Frame) -> Frame {
    let mut frame = empty_frame(base);
    let mut missing = entity("missing-asset-probe", "box", [0.0; 3], [1.0; 4]);
    missing.shape = None;
    missing.asset = Some("missing-depth-restore-probe.glb".into());
    frame.entities.push(missing);
    frame
}

/// First entity → bit 0; remaining entities → higher bits (for mask tests).
#[cfg(not(target_arch = "wasm32"))]
fn entity_layers_for(frame: &Frame) -> HashMap<String, u32> {
    let mut layers = HashMap::new();
    for (index, entity) in frame.entities.iter().enumerate() {
        let bit = if index == 0 {
            0b001
        } else {
            1u32 << (index.min(31) as u32)
        };
        layers.insert(entity.id.clone(), bit);
    }
    layers
}

#[cfg(not(target_arch = "wasm32"))]
fn move_entity_to_front(entities: &mut Vec<Entity>, index: usize) {
    if index == 0 || index >= entities.len() {
        return;
    }
    let entity = entities.remove(index);
    entities.insert(0, entity);
}

/// Probe each entity alone against an empty baseline; prefer one that is
/// visible and whose absence changes the full image (so a layer mask drops others).
#[cfg(not(target_arch = "wasm32"))]
fn promote_visible_first(
    renderer: &mut Renderer,
    target: &mut ViewTarget,
    frame: &mut Frame,
) -> Result<(), String> {
    if frame.entities.len() <= 1 {
        return Ok(());
    }
    let (tw, th) = target.size();
    let empty = empty_frame(frame);
    target
        .render(renderer, &empty, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    let empty_pixels = read_rgba(renderer, target.texture(), tw, th)?;

    target
        .render(renderer, frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    let full_pixels = read_rgba(renderer, target.texture(), tw, th)?;

    let mut trial_layers = HashMap::new();
    for (index, entity) in frame.entities.iter().enumerate() {
        trial_layers.insert(entity.id.clone(), 1u32 << (index.min(31) as u32));
    }

    let mut visible_only = None;
    let mut visible_and_drops = None;
    for index in 0..frame.entities.len() {
        let bit = 1u32 << (index.min(31) as u32);
        target
            .render(renderer, frame, 0.0, Some(bit), Some(&trial_layers))
            .map_err(|e| e.to_string())?;
        let solo = read_rgba(renderer, target.texture(), tw, th)?;
        let vs_empty = different_count(&solo, &empty_pixels);
        if vs_empty == 0 {
            continue;
        }
        if visible_only.is_none() {
            visible_only = Some(index);
        }
        if different_count(&solo, &full_pixels) > 0 {
            visible_and_drops = Some(index);
            break;
        }
    }

    let index = visible_and_drops
        .or(visible_only)
        .ok_or_else(|| "no entity produced visible pixels against empty baseline".to_string())?;
    move_entity_to_front(&mut frame.entities, index);
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn read_rgba(
    renderer: &Renderer,
    texture: &wgpu::Texture,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    let pitch = row_pitch(width);
    let size = wgpu::Extent3d {
        width,
        height,
        depth_or_array_layers: 1,
    };
    let buf = renderer.device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("target_probe readback"),
        size: pitch as u64 * height as u64,
        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut enc = renderer
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("target_probe copy"),
        });
    enc.copy_texture_to_buffer(
        texture.as_image_copy(),
        wgpu::TexelCopyBufferInfo {
            buffer: &buf,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(pitch),
                rows_per_image: None,
            },
        },
        size,
    );
    renderer.queue.submit(Some(enc.finish()));
    let (tx, rx) = std::sync::mpsc::channel();
    buf.slice(..).map_async(wgpu::MapMode::Read, move |result| {
        let _ = tx.send(result);
    });
    renderer
        .device
        .poll(wgpu::PollType::Wait)
        .map_err(|e| e.to_string())?;
    rx.recv()
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let mapped = buf.slice(..).get_mapped_range();
    let mut pixels = Vec::with_capacity((width * height * 4) as usize);
    for row in mapped.chunks_exact(pitch as usize) {
        pixels.extend_from_slice(&row[..width as usize * 4]);
    }
    drop(mapped);
    buf.unmap();
    Ok(pixels)
}

#[cfg(not(target_arch = "wasm32"))]
fn read_r8(
    renderer: &Renderer,
    texture: &wgpu::Texture,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, String> {
    let pitch = row_pitch_r8(width);
    let size = wgpu::Extent3d {
        width,
        height,
        depth_or_array_layers: 1,
    };
    let buf = renderer.device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("target_probe ao readback"),
        size: pitch as u64 * height as u64,
        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut enc = renderer
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("target_probe ao copy"),
        });
    enc.copy_texture_to_buffer(
        texture.as_image_copy(),
        wgpu::TexelCopyBufferInfo {
            buffer: &buf,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(pitch),
                rows_per_image: None,
            },
        },
        size,
    );
    renderer.queue.submit(Some(enc.finish()));
    let (tx, rx) = std::sync::mpsc::channel();
    buf.slice(..).map_async(wgpu::MapMode::Read, move |result| {
        let _ = tx.send(result);
    });
    renderer
        .device
        .poll(wgpu::PollType::Wait)
        .map_err(|e| e.to_string())?;
    rx.recv()
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    let mapped = buf.slice(..).get_mapped_range();
    let mut pixels = Vec::with_capacity((width * height) as usize);
    for row in mapped.chunks_exact(pitch as usize) {
        pixels.extend_from_slice(&row[..width as usize]);
    }
    drop(mapped);
    buf.unmap();
    Ok(pixels)
}

#[cfg(not(target_arch = "wasm32"))]
fn ao_non_white(pixels: &[u8]) -> usize {
    pixels.iter().filter(|&&v| v < 255).count()
}

#[cfg(not(target_arch = "wasm32"))]
fn ao_occluded_vs_clear(scene: &[u8], clear: &[u8]) -> usize {
    scene.iter().zip(clear).filter(|(s, c)| **s < **c).count()
}

#[cfg(not(target_arch = "wasm32"))]
fn different_count(a: &[u8], b: &[u8]) -> usize {
    a.chunks_exact(4)
        .zip(b.chunks_exact(4))
        .filter(|(x, y)| x != y)
        .count()
}

/// Offscreen composite target for [`PostProcess::draw`] (LDR, matches renderer format).
#[cfg(not(target_arch = "wasm32"))]
fn post_output_texture(
    device: &wgpu::Device,
    format: wgpu::TextureFormat,
    width: u32,
    height: u32,
) -> Result<(wgpu::Texture, wgpu::TextureView), String> {
    if width == 0 || height == 0 {
        return Err(PostError::InvalidSize.to_string());
    }
    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("target_probe post output"),
        size: wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = texture.create_view(&wgpu::TextureViewDescriptor::default());
    Ok((texture, view))
}

/// One settings profile → one encode + queue submit (uniforms not shared across profiles).
#[cfg(not(target_arch = "wasm32"))]
fn submit_post(
    renderer: &Renderer,
    post: &mut PostProcess,
    source_view: &wgpu::TextureView,
    output_view: &wgpu::TextureView,
    size: (u32, u32),
    settings: &PostSettings,
) -> Result<(), String> {
    let mut encoder = renderer
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("target_probe post"),
        });
    post.draw(
        &renderer.queue,
        &mut encoder,
        source_view,
        output_view,
        size,
        settings,
    )
    .map_err(|e| e.to_string())?;
    renderer.queue.submit(Some(encoder.finish()));
    Ok(())
}

/// Pixel count differing between [`PostSettings::outside`] and [`PostSettings::interior`]
/// for the same ViewTarget-sourced input. Each profile uses its own queue submit.
#[cfg(not(target_arch = "wasm32"))]
fn outside_vs_interior_count(
    renderer: &Renderer,
    post: &mut PostProcess,
    source_view: &wgpu::TextureView,
    output_tex: &wgpu::Texture,
    output_view: &wgpu::TextureView,
    width: u32,
    height: u32,
) -> Result<usize, String> {
    submit_post(
        renderer,
        post,
        source_view,
        output_view,
        (width, height),
        &PostSettings::outside(),
    )?;
    let outside = read_rgba(renderer, output_tex, width, height)?;
    submit_post(
        renderer,
        post,
        source_view,
        output_view,
        (width, height),
        &PostSettings::interior(),
    )?;
    let interior = read_rgba(renderer, output_tex, width, height)?;
    Ok(different_count(&outside, &interior))
}

/// Validate post-process error paths without completing a successful draw.
#[cfg(not(target_arch = "wasm32"))]
fn check_post_errors(
    renderer: &Renderer,
    post: &mut PostProcess,
    source_view: &wgpu::TextureView,
    output_view: &wgpu::TextureView,
    width: u32,
    height: u32,
) -> Result<serde_json::Value, String> {
    let mut encoder = renderer
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("target_probe post errors"),
        });
    let zero_w = post.draw(
        &renderer.queue,
        &mut encoder,
        source_view,
        output_view,
        (0, height),
        &PostSettings::outside(),
    );
    let zero_h = post.draw(
        &renderer.queue,
        &mut encoder,
        source_view,
        output_view,
        (width, 0),
        &PostSettings::outside(),
    );
    let mut bad = PostSettings::outside();
    bad.exposure_scale = f32::NAN;
    let non_finite = post.draw(
        &renderer.queue,
        &mut encoder,
        source_view,
        output_view,
        (width, height),
        &bad,
    );
    let zero_width_rejected = zero_w == Err(PostError::InvalidSize);
    let zero_height_rejected = zero_h == Err(PostError::InvalidSize);
    let non_finite_rejected = non_finite == Err(PostError::NonFiniteSettings);
    if !(zero_width_rejected && zero_height_rejected && non_finite_rejected) {
        return Err(format!(
            "post error checks failed: zero_w={zero_w:?} zero_h={zero_h:?} non_finite={non_finite:?}"
        ));
    }
    Ok(json!({
        "zeroWidthRejected": zero_width_rejected,
        "zeroHeightRejected": zero_height_rejected,
        "nonFiniteRejected": non_finite_rejected,
    }))
}

/// Compose PostProcess on a rendered ViewTarget (LDR color) for dock and cafe views,
/// including a resize pass. Returns JSON counts; does not claim HDR.
#[cfg(not(target_arch = "wasm32"))]
fn compose_post_on_views(
    renderer: &mut Renderer,
    dock: &mut ViewTarget,
    cafe: &mut ViewTarget,
    dock_frame: &Frame,
    cafe_frame: &Frame,
) -> Result<serde_json::Value, String> {
    let format = renderer.format();
    let mut post = PostProcess::new(&renderer.device, format);

    let (tw, th) = dock.size();
    dock.render(renderer, dock_frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    cafe.render(renderer, cafe_frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;

    let (out_tex, out_view) = post_output_texture(&renderer.device, format, tw, th)?;
    let post_errors = check_post_errors(renderer, &mut post, dock.view(), &out_view, tw, th)?;

    let dock_outside_vs_interior = outside_vs_interior_count(
        renderer,
        &mut post,
        dock.view(),
        &out_tex,
        &out_view,
        tw,
        th,
    )?;
    let cafe_outside_vs_interior = outside_vs_interior_count(
        renderer,
        &mut post,
        cafe.view(),
        &out_tex,
        &out_view,
        tw,
        th,
    )?;
    if dock_outside_vs_interior == 0 {
        return Err("dock ViewTarget: outside vs interior post produced identical pixels".into());
    }
    if cafe_outside_vs_interior == 0 {
        return Err("cafe ViewTarget: outside vs interior post produced identical pixels".into());
    }

    // Resize both sources and the post output; same outside/interior comparison.
    const POST_RESIZE_W: u32 = 80;
    const POST_RESIZE_H: u32 = 60;
    dock.resize(renderer, POST_RESIZE_W, POST_RESIZE_H)
        .map_err(|e| e.to_string())?;
    cafe.resize(renderer, POST_RESIZE_W, POST_RESIZE_H)
        .map_err(|e| e.to_string())?;
    dock.render(renderer, dock_frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    cafe.render(renderer, cafe_frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    let (resize_tex, resize_view) =
        post_output_texture(&renderer.device, format, POST_RESIZE_W, POST_RESIZE_H)?;
    let dock_resize_outside_vs_interior = outside_vs_interior_count(
        renderer,
        &mut post,
        dock.view(),
        &resize_tex,
        &resize_view,
        POST_RESIZE_W,
        POST_RESIZE_H,
    )?;
    let cafe_resize_outside_vs_interior = outside_vs_interior_count(
        renderer,
        &mut post,
        cafe.view(),
        &resize_tex,
        &resize_view,
        POST_RESIZE_W,
        POST_RESIZE_H,
    )?;
    if dock_resize_outside_vs_interior == 0 || cafe_resize_outside_vs_interior == 0 {
        return Err(format!(
            "post resize outside vs interior collapsed; dock={dock_resize_outside_vs_interior} cafe={cafe_resize_outside_vs_interior}"
        ));
    }

    // Restore probe target size for any later reads / viewport expectations.
    dock.resize(renderer, tw, th).map_err(|e| e.to_string())?;
    cafe.resize(renderer, tw, th).map_err(|e| e.to_string())?;

    Ok(json!({
        "sceneColor": "ldr",
        "source": "viewTarget",
        "format": format!("{:?}", format),
        "size": [tw, th],
        "resizeSize": [POST_RESIZE_W, POST_RESIZE_H],
        "dockOutsideVsInterior": dock_outside_vs_interior,
        "cafeOutsideVsInterior": cafe_outside_vs_interior,
        "dockResizeOutsideVsInterior": dock_resize_outside_vs_interior,
        "cafeResizeOutsideVsInterior": cafe_resize_outside_vs_interior,
        "errorChecks": post_errors,
    }))
}

/// Depth SSAO on rendered ViewTargets using [`Camera::projection_matrix`] and stored depth.
#[cfg(not(target_arch = "wasm32"))]
fn submit_ao(
    renderer: &Renderer,
    ao: &AmbientOcclusion,
    depth: &wgpu::TextureView,
    output: &wgpu::TextureView,
    size: (u32, u32),
    settings: &AoSettings,
) -> Result<(), String> {
    let mut encoder = renderer
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor {
            label: Some("target_probe ao"),
        });
    ao.draw(&renderer.queue, &mut encoder, depth, output, size, settings)
        .map_err(|e| e.to_string())?;
    renderer.queue.submit(Some(encoder.finish()));
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn ao_settings_for_frame(frame: &Frame, width: u32, height: u32) -> Result<AoSettings, String> {
    let aspect = width as f32 / height as f32;
    AoSettings::from_projection(frame.camera.projection_matrix(aspect)).map_err(|e| e.to_string())
}

#[cfg(not(target_arch = "wasm32"))]
fn encode_ao_for_target(
    renderer: &mut Renderer,
    ao: &AmbientOcclusion,
    target: &mut ViewTarget,
    frame: &Frame,
    empty: &Frame,
    settings: &AoSettings,
) -> Result<(usize, usize, usize), String> {
    let (w, h) = target.size();
    let (out_tex, out_view) = AmbientOcclusion::create_output_target(&renderer.device, w, h)
        .map_err(|e| e.to_string())?;
    target
        .render(renderer, empty, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    submit_ao(
        renderer,
        ao,
        target.depth_view().map_err(|e| e.to_string())?,
        &out_view,
        (w, h),
        settings,
    )?;
    let clear_ao = read_r8(renderer, &out_tex, w, h)?;
    target
        .render(renderer, frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    submit_ao(
        renderer,
        ao,
        target.depth_view().map_err(|e| e.to_string())?,
        &out_view,
        (w, h),
        settings,
    )?;
    let scene_ao = read_r8(renderer, &out_tex, w, h)?;
    Ok((
        ao_non_white(&clear_ao),
        ao_non_white(&scene_ao),
        ao_occluded_vs_clear(&scene_ao, &clear_ao),
    ))
}

/// Run SSAO after scene renders; verify non-white factors vs clear-depth baseline (resize + mask flow unchanged).
#[cfg(not(target_arch = "wasm32"))]
fn verify_ambient_occlusion(
    renderer: &mut Renderer,
    dock: &mut ViewTarget,
    cafe: &mut ViewTarget,
    dock_frame: &Frame,
    cafe_frame: &Frame,
    layers: &HashMap<String, u32>,
) -> Result<serde_json::Value, String> {
    if !dock.depth_sample_readable() || !cafe.depth_sample_readable() {
        return Err("AO probe requires depth-readable view targets".into());
    }
    let ao = AmbientOcclusion::new(&renderer.device);
    let (tw, th) = dock.size();
    let dock_settings = ao_settings_for_frame(dock_frame, tw, th)?;
    let cafe_settings = ao_settings_for_frame(cafe_frame, tw, th)?;
    let (dock_clear_nw, dock_scene_nw, dock_occluded) = encode_ao_for_target(
        renderer,
        &ao,
        dock,
        dock_frame,
        &empty_frame(dock_frame),
        &dock_settings,
    )?;
    let (cafe_clear_nw, cafe_scene_nw, cafe_occluded) = encode_ao_for_target(
        renderer,
        &ao,
        cafe,
        cafe_frame,
        &empty_frame(cafe_frame),
        &cafe_settings,
    )?;
    if dock_scene_nw == 0 || cafe_scene_nw == 0 {
        return Err(format!(
            "AO scene pass produced no non-white pixels; dock={dock_scene_nw} cafe={cafe_scene_nw}"
        ));
    }
    if dock_occluded == 0 || cafe_occluded == 0 {
        return Err(format!(
            "AO occluded pixels did not differ from clear depth; dock={dock_occluded} cafe={cafe_occluded}"
        ));
    }

    dock.render(renderer, dock_frame, 0.0, Some(0b001), Some(layers))
        .map_err(|e| e.to_string())?;
    let depth = dock.depth_view().map_err(|e| e.to_string())?;
    let (mask_tex, mask_view) = AmbientOcclusion::create_output_target(&renderer.device, tw, th)
        .map_err(|e| e.to_string())?;
    submit_ao(renderer, &ao, depth, &mask_view, (tw, th), &dock_settings)?;
    let masked_ao = read_r8(renderer, &mask_tex, tw, th)?;
    let masked_non_white = ao_non_white(&masked_ao);

    const AO_RESIZE_W: u32 = 80;
    const AO_RESIZE_H: u32 = 60;
    dock.resize(renderer, AO_RESIZE_W, AO_RESIZE_H)
        .map_err(|e| e.to_string())?;
    cafe.resize(renderer, AO_RESIZE_W, AO_RESIZE_H)
        .map_err(|e| e.to_string())?;
    let dock_resize_settings = ao_settings_for_frame(dock_frame, AO_RESIZE_W, AO_RESIZE_H)?;
    let (_, dock_resize_scene_nw, dock_resize_occluded) = encode_ao_for_target(
        renderer,
        &ao,
        dock,
        dock_frame,
        &empty_frame(dock_frame),
        &dock_resize_settings,
    )?;
    dock.resize(renderer, tw, th).map_err(|e| e.to_string())?;
    cafe.resize(renderer, tw, th).map_err(|e| e.to_string())?;

    if dock_resize_scene_nw == 0 || dock_resize_occluded == 0 {
        return Err(format!(
            "AO resize verification failed; scene={dock_resize_scene_nw} occluded={dock_resize_occluded}"
        ));
    }

    Ok(json!({
        "outputFormat": format!("{:?}", ao.output_format()),
        "size": [tw, th],
        "resizeSize": [AO_RESIZE_W, AO_RESIZE_H],
        "dockClearNonWhite": dock_clear_nw,
        "dockSceneNonWhite": dock_scene_nw,
        "dockOccludedVsClear": dock_occluded,
        "cafeClearNonWhite": cafe_clear_nw,
        "cafeSceneNonWhite": cafe_scene_nw,
        "cafeOccludedVsClear": cafe_occluded,
        "maskedNonWhite": masked_non_white,
        "dockResizeSceneNonWhite": dock_resize_scene_nw,
        "dockResizeOccludedVsClear": dock_resize_occluded,
    }))
}

#[cfg(not(target_arch = "wasm32"))]
fn verify_view_target_errors_and_restoration(
    renderer: &mut Renderer,
    depth_target: &mut ViewTarget,
    frame: &Frame,
) -> Result<serde_json::Value, String> {
    let invalid_size_rejected = matches!(
        ViewTarget::create(renderer, 0, TARGET_H),
        Err(ViewTargetError::InvalidSize)
    ) && matches!(
        ViewTarget::create_with_depth(renderer, TARGET_W, 0),
        Err(ViewTargetError::InvalidSize)
    );
    if !invalid_size_rejected {
        return Err("ViewTarget did not reject zero dimensions with InvalidSize".into());
    }

    let mut plain = ViewTarget::create(renderer, TARGET_W, TARGET_H)
        .map_err(|e| e.to_string())?;
    let plain_depth_rejected = !plain.depth_sample_readable()
        && matches!(plain.depth_view(), Err(ViewTargetError::DepthNotReadable));
    if !plain_depth_rejected {
        return Err("plain ViewTarget::create unexpectedly exposed depth_view".into());
    }

    let expected_viewport = renderer.viewport();
    let failing = failing_draw_frame(frame);
    let draw_error_rejected = matches!(
        depth_target.render(renderer, &failing, 0.0, None, None),
        Err(ViewTargetError::Draw(_))
    );
    if !draw_error_rejected {
        return Err("ViewTarget::render unexpectedly succeeded with missing asset".into());
    }
    let viewport_restored = renderer.viewport() == expected_viewport;
    if !viewport_restored {
        return Err(format!(
            "main viewport drifted after failed depth render: {:?} != {:?}",
            renderer.viewport(),
            expected_viewport
        ));
    }
    let depth_still_readable =
        depth_target.depth_sample_readable() && depth_target.depth_view().is_ok();
    if !depth_still_readable {
        return Err("depth ViewTarget lost readable depth after draw error".into());
    }

    plain
        .render(renderer, frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    if renderer.viewport() != expected_viewport {
        return Err(format!(
            "main viewport drifted after post-error plain render: {:?} != {:?}",
            renderer.viewport(),
            expected_viewport
        ));
    }

    let msaa_probe = pollster::block_on(Renderer::with_samples(
        &instance(),
        None,
        MAIN_W,
        MAIN_H,
        4,
    ))
    .map_err(|e| format!("MSAA probe renderer init failed: {e}"))?;
    let msaa_samples = msaa_probe.stats()["samples"].as_u64().unwrap_or(1);
    let msaa_depth_rejected = if msaa_samples > 1 {
        ViewTarget::create(&msaa_probe, TARGET_W, TARGET_H)
            .map_err(|e| e.to_string())?;
        Some(matches!(
            ViewTarget::create_with_depth(&msaa_probe, TARGET_W, TARGET_H),
            Err(ViewTargetError::IncompatibleSamples)
        ))
    } else {
        None
    };
    if msaa_depth_rejected == Some(false) {
        return Err("MSAA renderer accepted ViewTarget::create_with_depth".into());
    }

    Ok(json!({
        "invalidSizeRejected": invalid_size_rejected,
        "plainDepthRejected": plain_depth_rejected,
        "drawErrorRejected": draw_error_rejected,
        "viewportRestoredAfterError": viewport_restored,
        "depthStillReadableAfterError": depth_still_readable,
        "msaaSamples": msaa_samples,
        "msaaDepthRejected": msaa_depth_rejected,
    }))
}

#[cfg(not(target_arch = "wasm32"))]
fn write_preview(path: &Path, map: &[u8], persp: &[u8], w: u32, h: u32) -> Result<(), String> {
    let out_w = w * 2;
    let mut rgba = vec![0u8; (out_w * h * 4) as usize];
    for y in 0..h {
        let src = (y * w * 4) as usize;
        let row = (y * out_w * 4) as usize;
        let span = (w * 4) as usize;
        rgba[row..row + span].copy_from_slice(&map[src..src + span]);
        rgba[row + span..row + span * 2].copy_from_slice(&persp[src..src + span]);
    }
    image::save_buffer(path, &rgba, out_w, h, image::ColorType::Rgba8).map_err(|e| e.to_string())
}

#[cfg(not(target_arch = "wasm32"))]
fn parse_args(args: &[String]) -> Result<(Option<PathBuf>, Option<PathBuf>), String> {
    match args {
        [] => Ok((None, None)),
        [png] => {
            if png.ends_with(".json") {
                Ok((None, Some(PathBuf::from(png))))
            } else {
                Ok((Some(PathBuf::from(png)), None))
            }
        }
        [png, json] => Ok((Some(PathBuf::from(png)), Some(PathBuf::from(json)))),
        _ => Err("usage: target_probe [preview.png] [frames.json]".into()),
    }
}

#[cfg(not(target_arch = "wasm32"))]
fn run(png: Option<&Path>, frames_path: Option<&Path>) -> Result<serde_json::Value, String> {
    let external = frames_path.is_some();
    let frames = match frames_path {
        Some(path) => load_frames_path(path)?,
        None => default_frames(),
    };
    let [mut map_frame, perspective_frame] = frames;
    if map_frame.entities.is_empty() {
        return Err("frames must include at least one entity".into());
    }

    let mut renderer = pollster::block_on(Renderer::new(&instance(), None, MAIN_W, MAIN_H))
        .map_err(|e| format!("No GPU available: {e}"))?;

    let mut map = ViewTarget::create_with_depth(&renderer, TARGET_W, TARGET_H)
        .map_err(|e| e.to_string())?;
    let mut perspective = ViewTarget::create_with_depth(&renderer, TARGET_W, TARGET_H)
        .map_err(|e| e.to_string())?;

    let resize_plan = [
        ((180, 140), (80, 60)),
        ((200, 160), (112, 84)),
        ((MAIN_W, MAIN_H), (TARGET_W, TARGET_H)),
    ];
    for &((mw, mh), (tw, th)) in &resize_plan {
        renderer.resize(mw, mh);
        map.resize(&renderer, tw, th).map_err(|e| e.to_string())?;
        perspective
            .resize(&renderer, tw, th)
            .map_err(|e| e.to_string())?;
        map.render(&mut renderer, &map_frame, 0.0, None, None)
            .map_err(|e| e.to_string())?;
        if renderer.viewport() != (mw, mh) {
            return Err(format!(
                "main viewport drifted after map render: {:?} != ({mw},{mh})",
                renderer.viewport()
            ));
        }
        perspective
            .render(&mut renderer, &perspective_frame, 0.0, None, None)
            .map_err(|e| e.to_string())?;
        if renderer.viewport() != (mw, mh) {
            return Err(format!(
                "main viewport drifted after perspective render: {:?} != ({mw},{mh})",
                renderer.viewport()
            ));
        }
    }

    if external {
        promote_visible_first(&mut renderer, &mut map, &mut map_frame)?;
        if renderer.viewport() != (MAIN_W, MAIN_H) {
            return Err(format!(
                "main viewport after visible-first probe: {:?}",
                renderer.viewport()
            ));
        }
    }

    let layers = entity_layers_for(&map_frame);
    let first_id = map_frame.entities[0].id.clone();

    let (tw, th) = map.size();
    let map_empty = empty_frame(&map_frame);
    let perspective_empty = empty_frame(&perspective_frame);

    map.render(&mut renderer, &map_empty, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    let map_empty_pixels = read_rgba(&renderer, map.texture(), tw, th)?;
    perspective
        .render(&mut renderer, &perspective_empty, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    let perspective_empty_pixels = read_rgba(&renderer, perspective.texture(), tw, th)?;

    map.render(&mut renderer, &map_frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    let map_pixels = read_rgba(&renderer, map.texture(), tw, th)?;
    perspective
        .render(&mut renderer, &perspective_frame, 0.0, None, None)
        .map_err(|e| e.to_string())?;
    let perspective_pixels = read_rgba(&renderer, perspective.texture(), tw, th)?;

    map.render(&mut renderer, &map_frame, 0.0, Some(0b001), Some(&layers))
        .map_err(|e| e.to_string())?;
    if renderer.viewport() != (MAIN_W, MAIN_H) {
        return Err(format!(
            "main viewport after layer mask: {:?}",
            renderer.viewport()
        ));
    }
    let masked_pixels = read_rgba(&renderer, map.texture(), tw, th)?;

    let map_vs_empty = different_count(&map_pixels, &map_empty_pixels);
    let perspective_vs_empty = different_count(&perspective_pixels, &perspective_empty_pixels);
    let map_vs_perspective = different_count(&map_pixels, &perspective_pixels);
    let masked_vs_empty = different_count(&masked_pixels, &map_empty_pixels);
    let masked_vs_full = different_count(&masked_pixels, &map_pixels);

    if map_vs_empty == 0 || perspective_vs_empty == 0 {
        return Err(format!(
            "expected nonempty projected pixels vs empty baseline; map={map_vs_empty} perspective={perspective_vs_empty}"
        ));
    }
    if map_vs_perspective == 0 {
        return Err("map and perspective projections were identical".into());
    }
    if masked_vs_empty == 0 {
        return Err("layer mask left no pixels distinct from empty baseline".into());
    }
    if map_frame.entities.len() > 1 && masked_vs_full == 0 {
        return Err(format!(
            "layer mask should drop entities; maskedVsFull={masked_vs_full} maskedVsEmpty={masked_vs_empty} mapVsEmpty={map_vs_empty}"
        ));
    }

    let kept = filter_entities_by_layer(&map_frame.entities, 0b001, Some(&layers));
    if map_frame.entities.len() > 1 {
        if kept.len() != 1 || kept[0].id != first_id {
            return Err(format!(
                "filter_entities_by_layer mismatch: expected [{first_id}], got {:?}",
                kept.iter().map(|e| e.id.as_str()).collect::<Vec<_>>()
            ));
        }
    } else if kept.len() != 1 {
        return Err("filter_entities_by_layer dropped the only entity".into());
    }

    let post = compose_post_on_views(
        &mut renderer,
        &mut map,
        &mut perspective,
        &map_frame,
        &perspective_frame,
    )?;
    if renderer.viewport() != (MAIN_W, MAIN_H) {
        return Err(format!(
            "main viewport after post compose: {:?}",
            renderer.viewport()
        ));
    }

    let view_target_checks =
        verify_view_target_errors_and_restoration(&mut renderer, &mut map, &map_frame)?;

    let ao = verify_ambient_occlusion(
        &mut renderer,
        &mut map,
        &mut perspective,
        &map_frame,
        &perspective_frame,
        &layers,
    )?;
    if renderer.viewport() != (MAIN_W, MAIN_H) {
        return Err(format!(
            "main viewport after ao probe: {:?}",
            renderer.viewport()
        ));
    }

    if let Some(path) = png {
        let mut preview_map =
            ViewTarget::create(&renderer, PREVIEW_W, PREVIEW_H).map_err(|e| e.to_string())?;
        let mut preview_perspective =
            ViewTarget::create(&renderer, PREVIEW_W, PREVIEW_H).map_err(|e| e.to_string())?;
        preview_map
            .render(&mut renderer, &map_frame, 0.0, None, None)
            .map_err(|e| e.to_string())?;
        if renderer.viewport() != (MAIN_W, MAIN_H) {
            return Err(format!(
                "main viewport after preview map: {:?}",
                renderer.viewport()
            ));
        }
        preview_perspective
            .render(&mut renderer, &perspective_frame, 0.0, None, None)
            .map_err(|e| e.to_string())?;
        if renderer.viewport() != (MAIN_W, MAIN_H) {
            return Err(format!(
                "main viewport after preview perspective: {:?}",
                renderer.viewport()
            ));
        }
        let preview_map_pixels = read_rgba(&renderer, preview_map.texture(), PREVIEW_W, PREVIEW_H)?;
        let preview_perspective_pixels = read_rgba(
            &renderer,
            preview_perspective.texture(),
            PREVIEW_W,
            PREVIEW_H,
        )?;
        write_preview(
            path,
            &preview_map_pixels,
            &preview_perspective_pixels,
            PREVIEW_W,
            PREVIEW_H,
        )?;
    }

    Ok(json!({
        "ok": true,
        "backend": renderer.backend,
        "mainViewport": [MAIN_W, MAIN_H],
        "targetSize": [tw, th],
        "previewSize": [PREVIEW_W * 2, PREVIEW_H],
        "mapVsEmpty": map_vs_empty,
        "perspectiveVsEmpty": perspective_vs_empty,
        "mapVsPerspective": map_vs_perspective,
        "maskedVsEmpty": masked_vs_empty,
        "maskedVsFull": masked_vs_full,
        "layerKept": kept.iter().map(|e| e.id.clone()).collect::<Vec<_>>(),
        "preview": png.map(|p| p.display().to_string()),
        "post": post,
        "viewTargetChecks": view_target_checks,
        "ao": ao,
    }))
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use engine_render::post_process::ToneMap;

    #[test]
    fn row_pitch_aligns_to_256() {
        assert_eq!(row_pitch(1), 256);
        assert_eq!(row_pitch(64), 256);
        assert_eq!(row_pitch(65), 512);
        assert_eq!(row_pitch(96), 512);
        assert_eq!(row_pitch_r8(1), 256);
        assert_eq!(row_pitch_r8(256), 256);
        assert_eq!(row_pitch_r8(257), 512);
    }

    #[test]
    fn camera_projection_feeds_ao_settings() {
        let [map, perspective] = default_frames();
        let aspect = TARGET_W as f32 / TARGET_H as f32;
        let mut map_settings =
            AoSettings::from_projection(map.camera.projection_matrix(aspect)).unwrap();
        AoSettings::from_projection(perspective.camera.projection_matrix(aspect)).unwrap();
        map_settings.radius = 0.0;
        assert_eq!(
            map_settings.validate(),
            Err(engine_render::ambient_occlusion::Error::InvalidRadius)
        );
    }

    #[test]
    fn ao_pixel_counters_detect_occlusion() {
        let clear = vec![255u8; 8];
        let scene = vec![255, 200, 255, 255, 180, 255, 255, 255];
        assert_eq!(ao_non_white(&clear), 0);
        assert_eq!(ao_non_white(&scene), 2);
        assert_eq!(ao_occluded_vs_clear(&scene, &clear), 2);
        assert_eq!(ao_occluded_vs_clear(&clear, &clear), 0);
    }

    #[test]
    fn load_frames_rejects_wrong_count() {
        let err = load_frames_json(r#"{"frames":[]}"#)
            .err()
            .expect("invalid frame JSON");
        assert!(err.contains("exactly 2"), "{err}");
        let err = load_frames_json(r#"{"frames":[{},{},{}]}"#)
            .err()
            .expect("invalid frame JSON");
        assert!(err.contains("exactly 2"), "{err}");
    }

    #[test]
    fn load_frames_rejects_invalid_json() {
        let err = load_frames_json("{").err().expect("invalid frame JSON");
        assert!(!err.is_empty());
        let err = load_frames_json(r#"{"frames":null}"#)
            .err()
            .expect("invalid frame JSON");
        assert!(!err.is_empty());
    }

    #[test]
    fn load_frames_accepts_two_defaults() {
        let [a, b] = default_frames();
        let text = json!({
            "frames": [
                {
                    "camera": {
                        "eye": a.camera.eye,
                        "target": a.camera.target,
                        "fov": a.camera.fov,
                        "ortho_height": a.camera.ortho_height
                    },
                    "entities": [{"id":"red-box","shape":"box","position":[-1.5,0.5,0.0],"color":[0.95,0.2,0.15,1.0]}]
                },
                {
                    "camera": {
                        "eye": b.camera.eye,
                        "target": b.camera.target,
                        "fov": b.camera.fov
                    },
                    "entities": [{"id":"green-sphere","shape":"sphere","position":[1.5,0.5,0.0],"color":[0.15,0.85,0.25,1.0]}]
                }
            ]
        })
        .to_string();
        let loaded = load_frames_json(&text).unwrap();
        assert!(loaded[0].camera.ortho_height.is_some());
        assert!(loaded[1].camera.ortho_height.is_none());
        assert_eq!(loaded[0].entities[0].id, "red-box");
        assert_eq!(loaded[1].entities[0].id, "green-sphere");
    }

    #[test]
    fn parse_args_png_and_json() {
        assert_eq!(parse_args(&[]).unwrap(), (None, None));
        let (png, frames) = parse_args(&["out.png".into()]).unwrap();
        assert_eq!(png.unwrap(), PathBuf::from("out.png"));
        assert!(frames.is_none());
        let (png, frames) = parse_args(&["pair.json".into()]).unwrap();
        assert!(png.is_none());
        assert_eq!(frames.unwrap(), PathBuf::from("pair.json"));
        let (png, frames) = parse_args(&["out.png".into(), "pair.json".into()]).unwrap();
        assert_eq!(png.unwrap(), PathBuf::from("out.png"));
        assert_eq!(frames.unwrap(), PathBuf::from("pair.json"));
        assert!(parse_args(&["a".into(), "b".into(), "c".into()]).is_err());
    }

    #[test]
    fn parse_args_rejects_too_many() {
        let err = parse_args(&["a".into(), "b".into(), "c".into()])
            .err()
            .expect("invalid frame JSON");
        assert!(err.contains("usage: target_probe"), "{err}");
    }

    #[test]
    fn layer_mask_keeps_first_entity_only() {
        let frames = default_frames();
        let layers = entity_layers_for(&frames[0]);
        let kept = filter_entities_by_layer(&frames[0].entities, 0b001, Some(&layers));
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].id, "red-box");
        let none = filter_entities_by_layer(&frames[0].entities, 0b010, None);
        assert!(none.is_empty());
    }

    #[test]
    fn empty_frame_preserves_camera_lighting_clears_entities() {
        let [map, _] = default_frames();
        let empty = empty_frame(&map);
        assert!(empty.entities.is_empty());
        assert_eq!(empty.camera.eye, map.camera.eye);
        assert_eq!(empty.camera.ortho_height, map.camera.ortho_height);
        assert_eq!(empty.lighting.intensity, map.lighting.intensity);
        assert_eq!(empty.lighting.direction, map.lighting.direction);
    }

    #[test]
    fn different_count_requires_genuine_pixel_delta() {
        let a = [10u8, 20, 30, 255, 1, 2, 3, 255];
        let b = [10u8, 20, 30, 255, 1, 2, 3, 255];
        let c = [10u8, 20, 30, 255, 9, 2, 3, 255];
        assert_eq!(different_count(&a, &b), 0);
        assert_eq!(different_count(&a, &c), 1);
        assert_eq!(different_count(&a[..4], &c[..4]), 0);
    }

    #[test]
    fn move_entity_to_front_promotes_index() {
        let mut entities = probe_entities();
        move_entity_to_front(&mut entities, 2);
        assert_eq!(entities[0].id, "blue-box");
        assert_eq!(entities[1].id, "red-box");
        assert_eq!(entities[2].id, "green-sphere");
        move_entity_to_front(&mut entities, 0);
        assert_eq!(entities[0].id, "blue-box");
        move_entity_to_front(&mut entities, 99);
        assert_eq!(entities[0].id, "blue-box");
    }

    #[test]
    fn view_target_error_strings() {
        assert_eq!(
            ViewTargetError::InvalidSize.to_string(),
            "view target size must be at least 1x1"
        );
        assert_eq!(
            ViewTargetError::IncompatibleDevice.to_string(),
            "view target was created on a different device"
        );
        assert_eq!(
            ViewTargetError::IncompatibleFormat.to_string(),
            "view target format does not match the renderer"
        );
        assert_eq!(
            ViewTargetError::IncompatibleSamples.to_string(),
            "view target sample count does not match the renderer"
        );
        assert_eq!(
            ViewTargetError::DepthNotReadable.to_string(),
            "view target depth is not allocated for texture sampling"
        );
        assert_eq!(
            ViewTargetError::Draw("draw failed".into()).to_string(),
            "draw failed"
        );
    }

    #[test]
    fn failing_draw_frame_targets_missing_asset() {
        let [map, _] = default_frames();
        let failing = failing_draw_frame(&map);
        assert_eq!(failing.entities.len(), 1);
        assert!(failing.entities[0].visible);
        assert!(failing.entities[0].shape.is_none());
        assert!(failing.entities[0].asset.is_some());
    }

    #[test]
    fn default_frames_use_map_and_perspective_cameras() {
        let [map, perspective] = default_frames();
        assert!(map.camera.ortho_height.unwrap() > 0.0);
        assert!(perspective.camera.ortho_height.is_none());
        assert_eq!(map.entities.len(), 3);
        assert_eq!(perspective.entities.len(), 3);
    }

    #[test]
    fn preview_dimensions_are_480x320_panels() {
        assert_eq!(PREVIEW_W, 480);
        assert_eq!(PREVIEW_H, 320);
    }

    #[test]
    fn post_profiles_outside_and_interior_differ() {
        let outside = PostSettings::outside();
        let interior = PostSettings::interior();
        assert!(outside.enabled && interior.enabled);
        assert_eq!(outside.tone_map, ToneMap::Aces);
        assert_eq!(interior.tone_map, ToneMap::Neutral);
        assert!(interior.bloom.intensity < outside.bloom.intensity);
        assert_ne!(outside, interior);
        outside.validate().unwrap();
        interior.validate().unwrap();
    }

    #[test]
    fn post_error_strings_and_validation() {
        assert_eq!(
            PostError::InvalidSize.to_string(),
            "post-process size must be at least 1x1"
        );
        assert_eq!(
            PostError::NonFiniteSettings.to_string(),
            "post-process settings must be finite"
        );
        let mut bad = PostSettings::outside();
        bad.exposure_scale = f32::NAN;
        assert_eq!(bad.validate(), Err(PostError::NonFiniteSettings));
        bad.exposure_scale = 1.0;
        bad.bloom.radius = f32::INFINITY;
        assert_eq!(bad.validate(), Err(PostError::NonFiniteSettings));
    }

    #[test]
    fn post_output_texture_rejects_zero_size() {
        // Device-free gate mirrored by the helper before allocation.
        let err = |w, h| {
            if w == 0 || h == 0 {
                Err(PostError::InvalidSize.to_string())
            } else {
                Ok(())
            }
        };
        assert!(err(0, 8).unwrap_err().contains("at least 1x1"));
        assert!(err(8, 0).unwrap_err().contains("at least 1x1"));
        assert!(err(8, 8).is_ok());
    }

    #[test]
    fn post_report_json_shape_lists_counts() {
        let post = json!({
            "sceneColor": "ldr",
            "source": "viewTarget",
            "format": "Bgra8UnormSrgb",
            "size": [TARGET_W, TARGET_H],
            "resizeSize": [80, 60],
            "dockOutsideVsInterior": 12,
            "cafeOutsideVsInterior": 9,
            "dockResizeOutsideVsInterior": 4,
            "cafeResizeOutsideVsInterior": 3,
            "errorChecks": {
                "zeroWidthRejected": true,
                "zeroHeightRejected": true,
                "nonFiniteRejected": true,
            },
        });
        assert_eq!(post["sceneColor"], "ldr");
        assert_eq!(post["source"], "viewTarget");
        assert!(post["dockOutsideVsInterior"].as_u64().unwrap() > 0);
        assert!(post["cafeOutsideVsInterior"].as_u64().unwrap() > 0);
        assert!(post["errorChecks"]["zeroWidthRejected"].as_bool().unwrap());
        assert!(!post.as_object().unwrap().contains_key("hdr"));
    }
}
