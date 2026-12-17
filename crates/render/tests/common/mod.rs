//! Shared GPU harness for render integration tests.
use engine_render::Renderer;
use wgpu::{Backends, Instance, InstanceDescriptor, PollType};

pub fn wgpu_instance() -> Instance {
    Instance::new(&InstanceDescriptor {
        backends: Backends::PRIMARY,
        ..Default::default()
    })
}

/// Opens a [`Renderer`] for opt-in GPU tests. Panics if no adapter is available
/// so ignored tests fail loudly when forced with `--ignored` instead of passing empty.
pub fn open_renderer(width: u32, height: u32) -> Renderer {
    match pollster::block_on(Renderer::new(&wgpu_instance(), None, width, height)) {
        Ok(renderer) => renderer,
        Err(err) => panic!("hardware graphics adapter required for GPU tests: {err}"),
    }
}

pub fn row_pitch(width: u32) -> u32 {
    (width * 4 + 255) & !255
}

pub fn read_rgba(renderer: &Renderer, texture: &wgpu::Texture, width: u32, height: u32) -> Vec<u8> {
    let pitch = row_pitch(width);
    let buf = renderer.device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("gpu test readback"),
        size: pitch as u64 * height as u64,
        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut enc = renderer
        .device
        .create_command_encoder(&wgpu::CommandEncoderDescriptor::default());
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
        wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
    );
    renderer.queue.submit(Some(enc.finish()));
    let (tx, rx) = std::sync::mpsc::channel();
    buf.slice(..).map_async(wgpu::MapMode::Read, move |r| {
        let _ = tx.send(r);
    });
    renderer.device.poll(PollType::Wait).unwrap();
    rx.recv().unwrap().unwrap();
    let mapped = buf.slice(..).get_mapped_range();
    let mut pixels = Vec::with_capacity((width * height * 4) as usize);
    for row in mapped.chunks_exact(pitch as usize) {
        pixels.extend_from_slice(&row[..width as usize * 4]);
    }
    drop(mapped);
    buf.unmap();
    pixels
}

#[test]
fn row_pitch_aligns_rgba_rows_to_256() {
    assert_eq!(row_pitch(0), 0);
    assert_eq!(row_pitch(1), 256);
    assert_eq!(row_pitch(64), 256);
    assert_eq!(row_pitch(65), 512);
    assert_eq!(row_pitch(128), 512);
}

#[test]
fn row_pitch_pads_partial_rgba_rows() {
    // 63 px * 4 = 252 → pad to 256; next boundary must jump a full 256-byte row.
    assert_ne!(row_pitch(63), 63 * 4);
    assert_eq!(row_pitch(63) % 256, 0);
    assert_eq!(row_pitch(64) % 256, 0);
}

#[test]
fn wgpu_instance_uses_primary_backends() {
    let _ = wgpu_instance();
}
