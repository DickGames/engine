#![cfg(all(feature = "native", not(target_arch = "wasm32")))]
use mauri_2d::{
    advanced::{AdvancedFrame, Filter, SpriteOptions},
    advanced_gpu::AdvancedRenderer,
};
use wgpu::*;

#[test]
fn two_pages_top_left_clip_and_reset_on_device() {
    let instance = Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default())).unwrap();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default())).unwrap();
    let format = TextureFormat::Rgba8Unorm;
    let extent = |side| Extent3d {
        width: side,
        height: side,
        depth_or_array_layers: 1,
    };
    let tex = |side| {
        device.create_texture(&TextureDescriptor {
            label: None,
            size: extent(side),
            mip_level_count: 1,
            sample_count: 1,
            dimension: TextureDimension::D2,
            format,
            usage: TextureUsages::COPY_SRC
                | TextureUsages::COPY_DST
                | TextureUsages::TEXTURE_BINDING
                | TextureUsages::RENDER_ATTACHMENT,
            view_formats: &[],
        })
    };
    let page = |color: [u8; 4]| {
        let t = tex(1);
        queue.write_texture(t.as_image_copy(), &color, Default::default(), extent(1));
        t.create_view(&Default::default())
    };
    let (red, green) = (page([255, 0, 0, 255]), page([0, 255, 0, 255]));
    let target = tex(16);
    let mut renderer =
        AdvancedRenderer::new(device.clone(), queue.clone(), format, &[&red, &green]).unwrap();
    let mut frame = AdvancedFrame::new(3);
    frame
        .sprite(
            0.,
            0.,
            16.,
            16.,
            SpriteOptions {
                clip: Some([-2, 1, 10, 3]),
                ..Default::default()
            },
        )
        .unwrap();
    frame
        .sprite(
            8.,
            8.,
            8.,
            8.,
            SpriteOptions {
                page: 1,
                filter: Filter::Linear,
                ..Default::default()
            },
        )
        .unwrap();
    frame
        .sprite(
            0.,
            0.,
            16.,
            16.,
            SpriteOptions {
                clip: Some([20, 2, 15, 20]),
                ..Default::default()
            },
        )
        .unwrap();
    let mut encoder = device.create_command_encoder(&Default::default());
    renderer
        .draw(
            &mut encoder,
            &target.create_view(&Default::default()),
            16,
            16,
            &frame,
        )
        .unwrap();
    let buffer = device.create_buffer(&BufferDescriptor {
        label: None,
        size: 16 * 256,
        usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    encoder.copy_texture_to_buffer(
        target.as_image_copy(),
        TexelCopyBufferInfo {
            buffer: &buffer,
            layout: TexelCopyBufferLayout {
                bytes_per_row: Some(256),
                ..Default::default()
            },
        },
        extent(16),
    );
    queue.submit([encoder.finish()]);
    buffer.slice(..).map_async(MapMode::Read, |r| r.unwrap());
    device.poll(PollType::Wait).unwrap();
    let data = buffer.slice(..).get_mapped_range();
    for y in 0..16 {
        for x in 0..16 {
            let i = y * 256 + x * 4;
            let expected = if x < 8 && (1..4).contains(&y) {
                [255, 0, 0, 255]
            } else if x >= 8 && y >= 8 {
                [0, 255, 0, 255]
            } else {
                [0; 4]
            };
            assert_eq!(data[i..i + 4], expected, "pixel {x},{y}");
        }
    }
}
