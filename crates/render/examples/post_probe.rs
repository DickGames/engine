//! Real GPU consumer probe for `engine_render::post_process::{PostProcess, Settings}`.
//!
//! Renders a small offscreen synthetic HDR bright pattern through `disabled`,
//! `outside`, and `interior` profiles, reads back pixels before and after each
//! pass, asserts distinct GPU behavior, and emits a JSON report.

use engine_render::post_process::{
    bind_group_layout_entries, Error as PostError, PostProcess, Settings, BIND_GROUP_ENTRY_COUNT,
    PARAMS_BYTES, SHADER,
};
use serde::Serialize;
use std::fmt;
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::mpsc;

const WIDTH: u32 = 64;
const HEIGHT: u32 = 64;
const INPUT_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba16Float;
const OUTPUT_FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8UnormSrgb;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Region {
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
}

const MIDTONE_REGION: Region = Region {
    x0: 4,
    y0: 4,
    x1: 10,
    y1: 10,
};
const HALO_REGION: Region = Region {
    x0: 21,
    y0: 26,
    x1: 23,
    y1: 38,
};
const CORE_REGION: Region = Region {
    x0: 28,
    y0: 28,
    x1: 36,
    y1: 36,
};

#[derive(Debug, PartialEq, Eq)]
enum ProbeError {
    InvalidArgs(String),
    LayoutMismatch(String),
    HardwareUnavailable(String),
    DeviceRequest(String),
    GpuValidation(String),
    Readback(String),
    PostProcess(String),
    Assertion(String),
    Io(String),
}

impl fmt::Display for ProbeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgs(msg) => write!(f, "invalid arguments: {msg}"),
            Self::LayoutMismatch(msg) => write!(f, "post-process layout mismatch: {msg}"),
            Self::HardwareUnavailable(msg) => write!(f, "hardware GPU unavailable: {msg}"),
            Self::DeviceRequest(msg) => write!(f, "GPU device request failed: {msg}"),
            Self::GpuValidation(msg) => write!(f, "GPU validation error: {msg}"),
            Self::Readback(msg) => write!(f, "GPU readback failed: {msg}"),
            Self::PostProcess(msg) => write!(f, "post-process draw failed: {msg}"),
            Self::Assertion(msg) => write!(f, "probe assertion failed: {msg}"),
            Self::Io(msg) => write!(f, "failed to write JSON report: {msg}"),
        }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct LayoutSummary {
    params_bytes: u64,
    bind_group_entries: usize,
    entry_points_verified: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
struct ErrorChecks {
    zero_width_rejected: bool,
    zero_height_rejected: bool,
    non_finite_rejected: bool,
}

#[derive(Debug, Clone, Serialize)]
struct ProfileMetrics {
    name: String,
    mean_rgb: [f64; 3],
    halo_mean_luma: f64,
    midtone_mean_rgb: [f64; 3],
    midtone_mean_luma: f64,
    core_mean_rgb: [f64; 3],
    core_mean_luma: f64,
}

#[derive(Debug, Clone, Serialize)]
struct FrameDiff {
    changed_pixels: usize,
    mean_abs_channel_diff: f64,
    max_channel_diff: u8,
}

#[derive(Debug, Clone, Serialize)]
struct DiffSummary {
    before_vs_disabled: FrameDiff,
    disabled_vs_outside: FrameDiff,
    disabled_vs_interior: FrameDiff,
    outside_vs_interior: FrameDiff,
}

#[derive(Debug, Clone, Serialize)]
struct ProbeReport {
    status: &'static str,
    adapter_name: String,
    backend: String,
    device_type: String,
    width: u32,
    height: u32,
    input_format: String,
    output_format: String,
    layout_verified: LayoutSummary,
    error_checks: ErrorChecks,
    before: ProfileMetrics,
    disabled: ProfileMetrics,
    outside: ProfileMetrics,
    interior: ProfileMetrics,
    diffs: DiffSummary,
}

fn parse_output_path<I>(args: I) -> Result<Option<PathBuf>, ProbeError>
where
    I: IntoIterator<Item = String>,
{
    let items: Vec<String> = args.into_iter().collect();
    match items.as_slice() {
        [] => Ok(None),
        [flag, path] if flag == "--out" && !path.is_empty() => Ok(Some(PathBuf::from(path))),
        _ => Err(ProbeError::InvalidArgs(
            "expected no arguments or `--out <PATH>`".into(),
        )),
    }
}

fn verify_parameter_layout() -> Result<LayoutSummary, ProbeError> {
    if PARAMS_BYTES != 64 {
        return Err(ProbeError::LayoutMismatch(format!(
            "expected PARAMS_BYTES == 64, got {PARAMS_BYTES}"
        )));
    }
    let entries = bind_group_layout_entries();
    if entries.len() != BIND_GROUP_ENTRY_COUNT || entries.len() != 4 {
        return Err(ProbeError::LayoutMismatch(format!(
            "expected 4 bind group entries, got {}",
            entries.len()
        )));
    }
    let expected_bindings = [0, 1, 2, 3];
    for (entry, expected) in entries.iter().zip(expected_bindings) {
        if entry.binding != expected || entry.visibility != wgpu::ShaderStages::FRAGMENT {
            return Err(ProbeError::LayoutMismatch(format!(
                "binding {expected} metadata mismatch"
            )));
        }
    }
    match entries[0].ty {
        wgpu::BindingType::Buffer {
            ty: wgpu::BufferBindingType::Uniform,
            has_dynamic_offset: false,
            min_binding_size: Some(size),
        } if size.get() == PARAMS_BYTES => {}
        _ => {
            return Err(ProbeError::LayoutMismatch(
                "binding 0 must be a 64-byte uniform buffer".into(),
            ));
        }
    }
    for idx in [1usize, 3usize] {
        if !matches!(
            entries[idx].ty,
            wgpu::BindingType::Texture {
                sample_type: wgpu::TextureSampleType::Float { filterable: true },
                view_dimension: wgpu::TextureViewDimension::D2,
                multisampled: false,
            }
        ) {
            return Err(ProbeError::LayoutMismatch(format!(
                "binding {idx} must be a filterable 2D float texture"
            )));
        }
    }
    if !matches!(
        entries[2].ty,
        wgpu::BindingType::Sampler(wgpu::SamplerBindingType::Filtering)
    ) {
        return Err(ProbeError::LayoutMismatch(
            "binding 2 must be a filtering sampler".into(),
        ));
    }

    for decl in [
        "general: vec4<f32>",
        "bloom: vec4<f32>",
        "fxaa: vec4<f32>",
        "texel: vec4<f32>",
        "@group(0) @binding(0) var<uniform> params: Params;",
        "@group(0) @binding(1) var src_tex: texture_2d<f32>;",
        "@group(0) @binding(2) var samp: sampler;",
        "@group(0) @binding(3) var bloom_tex: texture_2d<f32>;",
    ] {
        if !SHADER.contains(decl) {
            return Err(ProbeError::LayoutMismatch(format!(
                "shader missing declaration `{decl}`"
            )));
        }
    }

    let entry_points = [
        "vs_fullscreen",
        "fs_bloom_bright",
        "fs_bloom_blur_h",
        "fs_bloom_blur_v",
        "fs_composite",
    ];
    for name in entry_points {
        if !SHADER.contains(&format!("fn {name}")) {
            return Err(ProbeError::LayoutMismatch(format!(
                "shader missing entry point `{name}`"
            )));
        }
    }

    Ok(LayoutSummary {
        params_bytes: PARAMS_BYTES,
        bind_group_entries: entries.len(),
        entry_points_verified: entry_points.len(),
    })
}

fn f32_to_f16(value: f32) -> u16 {
    let bits = value.to_bits();
    let sign = ((bits >> 16) & 0x8000) as u16;
    let exp = ((bits >> 23) & 0xff) as i32;
    let frac = bits & 0x007f_ffff;
    if exp == 0xff {
        if frac == 0 {
            return sign | 0x7c00;
        }
        return sign | 0x7e00 | ((frac >> 13) as u16);
    }
    let half_exp = exp - 127 + 15;
    if half_exp >= 31 {
        return sign | 0x7c00;
    }
    if half_exp <= 0 {
        if half_exp < -10 {
            return sign;
        }
        let mantissa = (frac | 0x0080_0000) >> (14 - half_exp);
        return sign | (mantissa as u16);
    }
    sign | ((half_exp as u16) << 10) | ((frac >> 13) as u16)
}

/// Synthetic HDR test pattern:
/// - dark background (0, 0, 0) around the bright core so bloom halo is isolated,
/// - mid-tone swatch at top-left (0.5, 0.375, 0.25) far from bloom footprint,
/// - bright HDR core at center (4.0, 3.0, 2.0) to drive bloom & tone mapping,
/// - diagonal high-contrast edge at bottom-right to exercise FXAA.
fn build_synthetic_hdr_pattern(width: u32, height: u32) -> Vec<[u16; 4]> {
    let mut pixels = Vec::with_capacity((width * height) as usize);
    for y in 0..height {
        for x in 0..width {
            let rgba = if (24..40).contains(&x) && (24..40).contains(&y) {
                [4.0, 3.0, 2.0, 1.0]
            } else if (2..12).contains(&x) && (2..12).contains(&y) {
                [0.5, 0.375, 0.25, 1.0]
            } else if (44..60).contains(&x) && (44..60).contains(&y) && x + y >= 104 {
                [1.0, 1.0, 1.0, 1.0]
            } else {
                [0.0, 0.0, 0.0, 1.0]
            };
            pixels.push([
                f32_to_f16(rgba[0]),
                f32_to_f16(rgba[1]),
                f32_to_f16(rgba[2]),
                f32_to_f16(rgba[3]),
            ]);
        }
    }
    pixels
}

fn region_mean_rgb(
    rgba: &[u8],
    width: u32,
    height: u32,
    region: Region,
) -> Result<[f64; 3], ProbeError> {
    let expected = (width * height * 4) as usize;
    if rgba.len() != expected {
        return Err(ProbeError::Assertion(format!(
            "buffer length {} != expected {expected}",
            rgba.len()
        )));
    }
    if region.x0 >= region.x1
        || region.y0 >= region.y1
        || region.x1 > width
        || region.y1 > height
    {
        return Err(ProbeError::Assertion(format!(
            "invalid region {:?} for {}x{}",
            region, width, height
        )));
    }
    let mut sums = [0.0f64; 3];
    let mut count = 0u64;
    for y in region.y0..region.y1 {
        for x in region.x0..region.x1 {
            let base = ((y * width + x) * 4) as usize;
            sums[0] += f64::from(rgba[base]);
            sums[1] += f64::from(rgba[base + 1]);
            sums[2] += f64::from(rgba[base + 2]);
            count += 1;
        }
    }
    let denom = count as f64;
    Ok([sums[0] / denom, sums[1] / denom, sums[2] / denom])
}

fn luma_rgb(rgb: [f64; 3]) -> f64 {
    0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]
}

fn compute_profile_metrics(
    name: &str,
    rgba: &[u8],
    width: u32,
    height: u32,
) -> Result<ProfileMetrics, ProbeError> {
    let full = Region {
        x0: 0,
        y0: 0,
        x1: width,
        y1: height,
    };
    let mean_rgb = region_mean_rgb(rgba, width, height, full)?;
    let halo_rgb = region_mean_rgb(rgba, width, height, HALO_REGION)?;
    let midtone_mean_rgb = region_mean_rgb(rgba, width, height, MIDTONE_REGION)?;
    let core_mean_rgb = region_mean_rgb(rgba, width, height, CORE_REGION)?;
    Ok(ProfileMetrics {
        name: name.to_string(),
        mean_rgb,
        halo_mean_luma: luma_rgb(halo_rgb),
        midtone_mean_rgb,
        midtone_mean_luma: luma_rgb(midtone_mean_rgb),
        core_mean_rgb,
        core_mean_luma: luma_rgb(core_mean_rgb),
    })
}

fn compute_frame_diff(a: &[u8], b: &[u8]) -> Result<FrameDiff, ProbeError> {
    if a.len() != b.len() || a.len() % 4 != 0 {
        return Err(ProbeError::Assertion(format!(
            "cannot diff buffers of lengths {} and {}",
            a.len(),
            b.len()
        )));
    }
    let mut changed_pixels = 0usize;
    let mut abs_sum = 0u64;
    let mut max_channel_diff = 0u8;
    for (pa, pb) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        let mut pixel_changed = false;
        for c in 0..3 {
            let d = pa[c].abs_diff(pb[c]);
            abs_sum += u64::from(d);
            if d > max_channel_diff {
                max_channel_diff = d;
            }
            if d > 0 {
                pixel_changed = true;
            }
        }
        if pixel_changed {
            changed_pixels += 1;
        }
    }
    let channels = (a.len() / 4) * 3;
    let mean_abs_channel_diff = if channels == 0 {
        0.0
    } else {
        abs_sum as f64 / channels as f64
    };
    Ok(FrameDiff {
        changed_pixels,
        mean_abs_channel_diff,
        max_channel_diff,
    })
}

fn assert_distinct_behavior(
    before: &ProfileMetrics,
    disabled: &ProfileMetrics,
    outside: &ProfileMetrics,
    interior: &ProfileMetrics,
    diffs: &DiffSummary,
) -> Result<(), ProbeError> {
    if diffs.before_vs_disabled.changed_pixels == 0 {
        return Err(ProbeError::Assertion(
            "disabled output did not change from initial output buffer".into(),
        ));
    }
    if diffs.disabled_vs_outside.changed_pixels == 0
        || diffs.disabled_vs_outside.max_channel_diff < 10
    {
        return Err(ProbeError::Assertion(
            "outside profile did not produce distinct pixels vs disabled".into(),
        ));
    }
    if diffs.disabled_vs_interior.changed_pixels == 0
        || diffs.disabled_vs_interior.max_channel_diff < 4
    {
        return Err(ProbeError::Assertion(
            "interior profile did not produce distinct pixels vs disabled".into(),
        ));
    }
    if diffs.outside_vs_interior.changed_pixels == 0
        || diffs.outside_vs_interior.max_channel_diff < 10
    {
        return Err(ProbeError::Assertion(
            "outside and interior profiles did not produce distinct pixels".into(),
        ));
    }
    if before.halo_mean_luma <= 0.0 {
        return Err(ProbeError::Assertion(
            "sentinel before-pass output must be non-zero".into(),
        ));
    }
    if disabled.halo_mean_luma > 0.5 {
        return Err(ProbeError::Assertion(format!(
            "disabled profile should have no bloom halo, got {:.2}",
            disabled.halo_mean_luma
        )));
    }
    if interior.halo_mean_luma <= 10.0 {
        return Err(ProbeError::Assertion(format!(
            "interior profile bloom halo too weak: {:.2}",
            interior.halo_mean_luma
        )));
    }
    if outside.halo_mean_luma <= interior.halo_mean_luma + 10.0 {
        return Err(ProbeError::Assertion(format!(
            "expected outside bloom halo ({:.2}) > interior bloom halo ({:.2})",
            outside.halo_mean_luma, interior.halo_mean_luma
        )));
    }
    if outside.midtone_mean_luma <= disabled.midtone_mean_luma + 5.0 {
        return Err(ProbeError::Assertion(format!(
            "expected ACES outside midtone ({:.2}) > disabled ({:.2})",
            outside.midtone_mean_luma, disabled.midtone_mean_luma
        )));
    }
    if outside.midtone_mean_luma <= interior.midtone_mean_luma + 10.0 {
        return Err(ProbeError::Assertion(format!(
            "expected ACES outside midtone ({:.2}) > Neutral interior ({:.2})",
            outside.midtone_mean_luma, interior.midtone_mean_luma
        )));
    }
    if disabled.core_mean_luma < 254.0 {
        return Err(ProbeError::Assertion(format!(
            "expected disabled HDR core saturated near 255, got {:.2}",
            disabled.core_mean_luma
        )));
    }
    Ok(())
}

async fn request_hardware_device(
) -> Result<(wgpu::AdapterInfo, wgpu::Device, wgpu::Queue), ProbeError> {
    let instance = wgpu::Instance::new(&wgpu::InstanceDescriptor {
        backends: wgpu::Backends::PRIMARY,
        ..Default::default()
    });
    let adapter = instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            compatible_surface: None,
            force_fallback_adapter: false,
        })
        .await
        .map_err(|e| ProbeError::HardwareUnavailable(e.to_string()))?;
    let info = adapter.get_info();
    if info.device_type == wgpu::DeviceType::Cpu {
        return Err(ProbeError::HardwareUnavailable(format!(
            "refusing software fallback adapter `{}` ({:?})",
            info.name, info.backend
        )));
    }
    let (device, queue) = adapter
        .request_device(&wgpu::DeviceDescriptor {
            label: Some("post_probe"),
            required_features: wgpu::Features::empty(),
            required_limits: wgpu::Limits::downlevel_webgl2_defaults()
                .using_resolution(adapter.limits()),
            ..Default::default()
        })
        .await
        .map_err(|e| ProbeError::DeviceRequest(e.to_string()))?;
    Ok((info, device, queue))
}

fn readback_rgba8(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    texture: &wgpu::Texture,
    width: u32,
    height: u32,
) -> Result<Vec<u8>, ProbeError> {
    let row_bytes = width * 4;
    let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
    let pitch = row_bytes.div_ceil(align) * align;
    let buffer = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("post_probe readback"),
        size: u64::from(pitch) * u64::from(height),
        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("post_probe readback"),
    });
    encoder.copy_texture_to_buffer(
        texture.as_image_copy(),
        wgpu::TexelCopyBufferInfo {
            buffer: &buffer,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(pitch),
                rows_per_image: None,
            },
        },
        wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
    );
    queue.submit(Some(encoder.finish()));

    let (tx, rx) = mpsc::channel();
    buffer.slice(..).map_async(wgpu::MapMode::Read, move |res| {
        let _ = tx.send(res);
    });
    device
        .poll(wgpu::PollType::Wait)
        .map_err(|e| ProbeError::Readback(e.to_string()))?;
    rx.recv()
        .map_err(|e| ProbeError::Readback(e.to_string()))?
        .map_err(|e| ProbeError::Readback(e.to_string()))?;

    let mapped = buffer.slice(..).get_mapped_range();
    let mut out = Vec::with_capacity((row_bytes * height) as usize);
    for row in mapped.chunks_exact(pitch as usize) {
        out.extend_from_slice(&row[..row_bytes as usize]);
    }
    drop(mapped);
    buffer.unmap();
    Ok(out)
}

fn clear_output_sentinel(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    view: &wgpu::TextureView,
) {
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("post_probe sentinel clear"),
    });
    {
        let _pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("post_probe sentinel"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color {
                        r: 0.05,
                        g: 0.05,
                        b: 0.05,
                        a: 1.0,
                    }),
                    store: wgpu::StoreOp::Store,
                },
            })],
            depth_stencil_attachment: None,
            timestamp_writes: None,
            occlusion_query_set: None,
        });
    }
    queue.submit(Some(encoder.finish()));
}

fn run_profile_pass(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    post: &mut PostProcess,
    input_view: &wgpu::TextureView,
    output_tex: &wgpu::Texture,
    output_view: &wgpu::TextureView,
    settings: &Settings,
) -> Result<Vec<u8>, ProbeError> {
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("post_probe pass"),
    });
    post.draw(
        queue,
        &mut encoder,
        input_view,
        output_view,
        (WIDTH, HEIGHT),
        settings,
    )
    .map_err(|e| ProbeError::PostProcess(e.to_string()))?;
    queue.submit(Some(encoder.finish()));
    readback_rgba8(device, queue, output_tex, WIDTH, HEIGHT)
}

fn run_error_checks(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    post: &mut PostProcess,
    input_view: &wgpu::TextureView,
    output_view: &wgpu::TextureView,
) -> Result<ErrorChecks, ProbeError> {
    let mut encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor {
        label: Some("post_probe error checks"),
    });
    let zero_w = post.draw(
        queue,
        &mut encoder,
        input_view,
        output_view,
        (0, HEIGHT),
        &Settings::outside(),
    );
    let zero_h = post.draw(
        queue,
        &mut encoder,
        input_view,
        output_view,
        (WIDTH, 0),
        &Settings::outside(),
    );
    let mut bad = Settings::outside();
    bad.exposure_scale = f32::NAN;
    let non_finite = post.draw(
        queue,
        &mut encoder,
        input_view,
        output_view,
        (WIDTH, HEIGHT),
        &bad,
    );
    let checks = ErrorChecks {
        zero_width_rejected: zero_w == Err(PostError::InvalidSize),
        zero_height_rejected: zero_h == Err(PostError::InvalidSize),
        non_finite_rejected: non_finite == Err(PostError::NonFiniteSettings),
    };
    if !(checks.zero_width_rejected && checks.zero_height_rejected && checks.non_finite_rejected) {
        return Err(ProbeError::Assertion(format!(
            "unexpected error check results: {:?}",
            checks
        )));
    }
    Ok(checks)
}

async fn run_probe() -> Result<ProbeReport, ProbeError> {
    let layout_verified = verify_parameter_layout()?;
    let (info, device, queue) = request_hardware_device().await?;

    device.push_error_scope(wgpu::ErrorFilter::Validation);

    let size = wgpu::Extent3d {
        width: WIDTH,
        height: HEIGHT,
        depth_or_array_layers: 1,
    };
    let input_tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("post_probe synthetic hdr input"),
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: INPUT_FORMAT,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    let pattern = build_synthetic_hdr_pattern(WIDTH, HEIGHT);
    queue.write_texture(
        wgpu::TexelCopyTextureInfo {
            texture: &input_tex,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        bytemuck::cast_slice(&pattern),
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(WIDTH * 8),
            rows_per_image: Some(HEIGHT),
        },
        size,
    );
    let input_view = input_tex.create_view(&wgpu::TextureViewDescriptor::default());

    let output_tex = device.create_texture(&wgpu::TextureDescriptor {
        label: Some("post_probe output"),
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format: OUTPUT_FORMAT,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let output_view = output_tex.create_view(&wgpu::TextureViewDescriptor::default());

    let mut post = PostProcess::new(&device, OUTPUT_FORMAT);
    if post.format() != OUTPUT_FORMAT {
        return Err(ProbeError::Assertion(format!(
            "PostProcess format {:?} != expected {:?}",
            post.format(),
            OUTPUT_FORMAT
        )));
    }

    let error_checks = run_error_checks(&device, &queue, &mut post, &input_view, &output_view)?;

    clear_output_sentinel(&device, &queue, &output_view);
    let before_px = readback_rgba8(&device, &queue, &output_tex, WIDTH, HEIGHT)?;

    let disabled_px = run_profile_pass(
        &device,
        &queue,
        &mut post,
        &input_view,
        &output_tex,
        &output_view,
        &Settings::default(),
    )?;
    let outside_px = run_profile_pass(
        &device,
        &queue,
        &mut post,
        &input_view,
        &output_tex,
        &output_view,
        &Settings::outside(),
    )?;
    let interior_px = run_profile_pass(
        &device,
        &queue,
        &mut post,
        &input_view,
        &output_tex,
        &output_view,
        &Settings::interior(),
    )?;

    if let Some(err) = device.pop_error_scope().await {
        return Err(ProbeError::GpuValidation(err.to_string()));
    }

    let before = compute_profile_metrics("before", &before_px, WIDTH, HEIGHT)?;
    let disabled = compute_profile_metrics("disabled", &disabled_px, WIDTH, HEIGHT)?;
    let outside = compute_profile_metrics("outside", &outside_px, WIDTH, HEIGHT)?;
    let interior = compute_profile_metrics("interior", &interior_px, WIDTH, HEIGHT)?;

    let diffs = DiffSummary {
        before_vs_disabled: compute_frame_diff(&before_px, &disabled_px)?,
        disabled_vs_outside: compute_frame_diff(&disabled_px, &outside_px)?,
        disabled_vs_interior: compute_frame_diff(&disabled_px, &interior_px)?,
        outside_vs_interior: compute_frame_diff(&outside_px, &interior_px)?,
    };

    assert_distinct_behavior(&before, &disabled, &outside, &interior, &diffs)?;

    Ok(ProbeReport {
        status: "ok",
        adapter_name: info.name,
        backend: format!("{:?}", info.backend),
        device_type: format!("{:?}", info.device_type),
        width: WIDTH,
        height: HEIGHT,
        input_format: format!("{INPUT_FORMAT:?}"),
        output_format: format!("{OUTPUT_FORMAT:?}"),
        layout_verified,
        error_checks,
        before,
        disabled,
        outside,
        interior,
        diffs,
    })
}

fn main() -> ExitCode {
    let out_path = match parse_output_path(std::env::args().skip(1)) {
        Ok(path) => path,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::FAILURE;
        }
    };
    let report = match pollster::block_on(run_probe()) {
        Ok(report) => report,
        Err(err) => {
            eprintln!("{err}");
            return ExitCode::FAILURE;
        }
    };
    let json = match serde_json::to_string_pretty(&report) {
        Ok(json) => json,
        Err(err) => {
            eprintln!("failed to serialize probe report: {err}");
            return ExitCode::FAILURE;
        }
    };
    if let Some(path) = out_path {
        if let Err(err) = std::fs::write(&path, format!("{json}\n")) {
            eprintln!("{}", ProbeError::Io(format!("{}: {err}", path.display())));
            return ExitCode::FAILURE;
        }
    }
    println!("{json}");
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parameter_layout_verification_succeeds() {
        let summary = verify_parameter_layout().expect("layout must match post_process");
        assert_eq!(summary.params_bytes, 64);
        assert_eq!(summary.bind_group_entries, 4);
        assert_eq!(summary.entry_points_verified, 5);
    }

    #[test]
    fn f32_to_f16_encodes_exact_values_and_specials() {
        assert_eq!(f32_to_f16(0.0), 0x0000);
        assert_eq!(f32_to_f16(0.25), 0x3400);
        assert_eq!(f32_to_f16(0.375), 0x3600);
        assert_eq!(f32_to_f16(0.5), 0x3800);
        assert_eq!(f32_to_f16(1.0), 0x3c00);
        assert_eq!(f32_to_f16(2.0), 0x4000);
        assert_eq!(f32_to_f16(3.0), 0x4200);
        assert_eq!(f32_to_f16(4.0), 0x4400);
        assert_eq!(f32_to_f16(f32::INFINITY), 0x7c00);
        assert_eq!(f32_to_f16(f32::NEG_INFINITY), 0xfc00);
        assert_ne!(f32_to_f16(f32::NAN) & 0x03ff, 0);
    }

    #[test]
    fn synthetic_pattern_places_core_midtone_and_dark_halo() {
        let pattern = build_synthetic_hdr_pattern(WIDTH, HEIGHT);
        assert_eq!(pattern.len(), (WIDTH * HEIGHT) as usize);
        let at = |x: u32, y: u32| pattern[(y * WIDTH + x) as usize];
        assert_eq!(at(32, 32), [0x4400, 0x4200, 0x4000, 0x3c00]);
        assert_eq!(at(6, 6), [0x3800, 0x3600, 0x3400, 0x3c00]);
        assert_eq!(at(22, 32), [0x0000, 0x0000, 0x0000, 0x3c00]);
    }

    #[test]
    fn frame_diff_and_region_metrics_handle_errors() {
        let a = vec![10u8; 16];
        let b = vec![20u8; 16];
        let diff = compute_frame_diff(&a, &b).unwrap();
        assert_eq!(diff.changed_pixels, 4);
        assert_eq!(diff.max_channel_diff, 10);
        assert!((diff.mean_abs_channel_diff - 10.0).abs() < 1e-6);

        assert!(matches!(
            compute_frame_diff(&a, &[0u8; 8]),
            Err(ProbeError::Assertion(_))
        ));
        assert!(matches!(
            region_mean_rgb(&a, 2, 2, Region { x0: 2, y0: 0, x1: 2, y1: 1 }),
            Err(ProbeError::Assertion(_))
        ));
        assert!(matches!(
            region_mean_rgb(&[0u8; 4], 2, 2, Region { x0: 0, y0: 0, x1: 1, y1: 1 }),
            Err(ProbeError::Assertion(_))
        ));
    }

    #[test]
    fn parse_output_path_validates_cli() {
        assert_eq!(parse_output_path(Vec::<String>::new()).unwrap(), None);
        assert_eq!(
            parse_output_path(vec!["--out".into(), "report.json".into()]).unwrap(),
            Some(PathBuf::from("report.json"))
        );
        assert!(matches!(
            parse_output_path(vec!["--out".into()]),
            Err(ProbeError::InvalidArgs(_))
        ));
        assert!(matches!(
            parse_output_path(vec!["--bad".into(), "x".into()]),
            Err(ProbeError::InvalidArgs(_))
        ));
    }

    #[test]
    fn distinct_behavior_rejects_identical_profiles() {
        let sample = ProfileMetrics {
            name: "same".into(),
            mean_rgb: [50.0, 50.0, 50.0],
            halo_mean_luma: 50.0,
            midtone_mean_rgb: [150.0, 150.0, 150.0],
            midtone_mean_luma: 150.0,
            core_mean_rgb: [255.0, 255.0, 255.0],
            core_mean_luma: 255.0,
        };
        let zero = FrameDiff {
            changed_pixels: 0,
            mean_abs_channel_diff: 0.0,
            max_channel_diff: 0,
        };
        let diffs = DiffSummary {
            before_vs_disabled: zero.clone(),
            disabled_vs_outside: zero.clone(),
            disabled_vs_interior: zero.clone(),
            outside_vs_interior: zero,
        };
        assert!(matches!(
            assert_distinct_behavior(&sample, &sample, &sample, &sample, &diffs),
            Err(ProbeError::Assertion(_))
        ));
    }

    #[test]
    fn probe_error_display_covers_all_variants() {
        for err in [
            ProbeError::InvalidArgs("a".into()),
            ProbeError::LayoutMismatch("b".into()),
            ProbeError::HardwareUnavailable("c".into()),
            ProbeError::DeviceRequest("d".into()),
            ProbeError::GpuValidation("e".into()),
            ProbeError::Readback("f".into()),
            ProbeError::PostProcess("g".into()),
            ProbeError::Assertion("h".into()),
            ProbeError::Io("i".into()),
        ] {
            assert!(!err.to_string().is_empty());
        }
    }
}
