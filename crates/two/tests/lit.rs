#![cfg(all(feature = "native", not(target_arch = "wasm32")))]

use mauri_2d::lit::{pack_lights, LightSpec, LitPass};
use wgpu::*;

fn uv_pixel_center(x: u32, y: u32, side: u32) -> (f32, f32) {
    (
        (x as f32 + 0.5) / side as f32,
        (y as f32 + 0.5) / side as f32,
    )
}

fn light_contribution(uv: (f32, f32), center: (f32, f32), radius: f32, power: f32) -> f32 {
    let d = ((uv.0 - center.0).powi(2) + (uv.1 - center.1).powi(2)).sqrt();
    let t = (1. - d / radius).clamp(0., 1.);
    t * t * power
}

fn expected_rgba(ambient: [f32; 3], uv: (f32, f32), light: (f32, f32, f32, f32)) -> [u8; 4] {
    let sum = light_contribution(uv, (light.0, light.1), light.2, light.3);
    let to_u8 = |c: f32| (c.clamp(0., 1.) * 255.).round() as u8;
    [
        to_u8(ambient[0] + sum),
        to_u8(ambient[1] + sum),
        to_u8(ambient[2] + sum),
        255,
    ]
}

fn assert_within_1_byte(got: [u8; 4], expected: [u8; 4], label: &str) {
    for i in 0..3 {
        let d = (got[i] as i32 - expected[i] as i32).abs();
        assert!(
            d <= 1,
            "{label} channel {i}: got {}, expected {}",
            got[i],
            expected[i]
        );
    }
    assert_eq!(got[3], expected[3], "{label} alpha");
}

#[test]
fn lit_pass_readback_center_and_far_pixel() {
    const SIDE: u32 = 16;
    let instance = Instance::default();
    let adapter = pollster::block_on(instance.request_adapter(&Default::default())).unwrap();
    let (device, queue) = pollster::block_on(adapter.request_device(&Default::default())).unwrap();
    let format = TextureFormat::Rgba8Unorm;

    let extent = Extent3d {
        width: SIDE,
        height: SIDE,
        depth_or_array_layers: 1,
    };

    let white = [255u8; SIDE as usize * SIDE as usize * 4];
    let input_tex = device.create_texture(&TextureDescriptor {
        label: None,
        size: extent,
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format,
        usage: TextureUsages::COPY_DST | TextureUsages::TEXTURE_BINDING,
        view_formats: &[],
    });
    queue.write_texture(
        input_tex.as_image_copy(),
        &white,
        wgpu::TexelCopyBufferLayout {
            bytes_per_row: Some(64),
            ..Default::default()
        },
        extent,
    );

    let output_tex = device.create_texture(&TextureDescriptor {
        label: None,
        size: extent,
        mip_level_count: 1,
        sample_count: 1,
        dimension: TextureDimension::D2,
        format,
        usage: TextureUsages::COPY_SRC | TextureUsages::RENDER_ATTACHMENT,
        view_formats: &[],
    });

    let ambient = [0.1, 0.2, 0.3];
    let light_uv = [0.28125_f32, 0.28125];
    let packed = pack_lights(
        ambient,
        &[LightSpec {
            x: light_uv[0],
            y: light_uv[1],
            radius: 0.3,
            power: 0.5,
        }],
    )
    .unwrap();

    let lit = LitPass::new(device.clone(), queue.clone(), format).unwrap();
    let mut encoder = device.create_command_encoder(&Default::default());
    lit.draw(
        &mut encoder,
        &input_tex.create_view(&Default::default()),
        &output_tex.create_view(&Default::default()),
        &packed,
    )
    .unwrap();

    let row_bytes = 256u32;
    let buffer = device.create_buffer(&BufferDescriptor {
        label: None,
        size: row_bytes as u64 * SIDE as u64,
        usage: BufferUsages::COPY_DST | BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    encoder.copy_texture_to_buffer(
        output_tex.as_image_copy(),
        TexelCopyBufferInfo {
            buffer: &buffer,
            layout: TexelCopyBufferLayout {
                bytes_per_row: Some(row_bytes),
                ..Default::default()
            },
        },
        extent,
    );
    queue.submit([encoder.finish()]);
    buffer.slice(..).map_async(MapMode::Read, |r| r.unwrap());
    device.poll(PollType::Wait).unwrap();
    let data = buffer.slice(..).get_mapped_range();

    let light = (light_uv[0], light_uv[1], 0.3_f32, 0.5_f32);
    let center_px = (4u32, 4u32);
    let far_px = (15u32, 15u32);
    for (px, py, name) in [
        (center_px.0, center_px.1, "center"),
        (far_px.0, far_px.1, "far"),
    ] {
        let i = py as usize * row_bytes as usize + px as usize * 4;
        let got = [data[i], data[i + 1], data[i + 2], data[i + 3]];
        let uv = uv_pixel_center(px, py, SIDE);
        let want = expected_rgba(ambient, uv, light);
        assert_within_1_byte(got, want, name);
    }
}
