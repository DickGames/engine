// Render authored panels on a real GPU without starting a game or a window.
#[cfg(target_arch = "wasm32")]
fn main() {}
#[cfg(not(target_arch = "wasm32"))]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use engine_ui::{egui, Layout, Painter};
    use wgpu::*;
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.len() != 5 {
        return Err("usage: ui_snapshot ui.json state.json width height output.png".into());
    }
    let width: u32 = args[2].parse()?;
    let height: u32 = args[3].parse()?;
    if !(1..=4096).contains(&width) || !(1..=4096).contains(&height) {
        return Err("size outside 1..4096".into());
    }
    let layout = Layout::parse(&std::fs::read(&args[0])?)?;
    let state = serde_json::from_slice(&std::fs::read(&args[1])?)?;
    let instance = Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default()))?;
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default()))?;
    let size = Extent3d {
        width,
        height,
        depth_or_array_layers: 1,
    };
    let format = TextureFormat::Rgba8UnormSrgb;
    let tex = device.create_texture(&TextureDescriptor {
        label: None,
        size,
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format,
        usage: TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC,
        view_formats: &[],
    });
    let view = tex.create_view(&Default::default());
    let ctx = egui::Context::default();
    layout.configure(&ctx);
    let mut painter = Painter::new(&device, format);
    // Areas need a sizing pass. Clear before every pass so no previous frame bleeds through.
    for i in 0..4 {
        let raw = egui::RawInput {
            screen_rect: Some(egui::Rect::from_min_size(
                egui::Pos2::ZERO,
                egui::vec2(width as f32, height as f32),
            )),
            time: Some(i as f64),
            ..Default::default()
        };
        let output = ctx.run(raw, |ctx| {
            layout.show(ctx, &state);
        });
        let mut enc = device.create_command_encoder(&Default::default());
        drop(enc.begin_render_pass(&RenderPassDescriptor {
            color_attachments: &[Some(RenderPassColorAttachment {
                view: &view,
                depth_slice: None,
                resolve_target: None,
                ops: Operations {
                    load: LoadOp::Clear(Color {
                        r: 0.065,
                        g: 0.10,
                        b: 0.14,
                        a: 1.,
                    }),
                    store: StoreOp::Store,
                },
            })],
            ..Default::default()
        }));
        queue.submit(Some(enc.finish()));
        painter.paint(&ctx, output, &device, &queue, &view, [width, height])?;
    }
    let pitch = (width * 4).div_ceil(256) * 256;
    let buf = device.create_buffer(&BufferDescriptor {
        label: None,
        size: pitch as u64 * height as u64,
        usage: BufferUsages::MAP_READ | BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let mut enc = device.create_command_encoder(&Default::default());
    enc.copy_texture_to_buffer(
        tex.as_image_copy(),
        TexelCopyBufferInfo {
            buffer: &buf,
            layout: TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(pitch),
                rows_per_image: None,
            },
        },
        size,
    );
    queue.submit(Some(enc.finish()));
    let (tx, rx) = std::sync::mpsc::channel();
    buf.slice(..).map_async(MapMode::Read, move |result| {
        let _ = tx.send(result);
    });
    device.poll(PollType::Wait)?;
    rx.recv()??;
    let bytes = buf.slice(..).get_mapped_range();
    let pixels: Vec<u8> = bytes
        .chunks_exact(pitch as usize)
        .flat_map(|row| row[..width as usize * 4].iter().copied())
        .collect();
    image::save_buffer(&args[4], &pixels, width, height, image::ColorType::Rgba8)?;
    println!(
        "{:?} {width}x{height} {}",
        adapter.get_info().backend,
        args[4]
    );
    Ok(())
}
