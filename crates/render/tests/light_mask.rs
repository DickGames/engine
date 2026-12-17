//! Per-entity direct lighting receiver masks on [`Renderer`].
mod common;

use common::{open_renderer, read_rgba};
use engine_render::view_target::ViewTarget;
use engine_render::{
    Camera, Entity, Frame, Renderer, DIRECT_LIGHT_RECEIVER_MASK_ALL, DIRECT_LIGHT_RECEIVER_SUN,
};
use engine_render::{Lighting, PointLight};

fn entity(id: &str, position: [f32; 3]) -> Entity {
    Entity {
        id: id.into(),
        lod: None,
        shape: Some("box".into()),
        asset: None,
        position,
        scale: [0.6, 0.6, 0.6],
        rotation: [0., 0., 0., 1.],
        color: [0.85, 0.85, 0.85, 1.],
        visible: true,
        animation: None,
        animation_layers: Vec::new(),
    }
}

fn point_lit_frame() -> Frame {
    Frame {
        camera: Camera {
            eye: [0., 1.2, 2.8],
            target: [0., 0.15, 0.],
            fov: 45.,
            ortho_height: None,
            ortho_min_width: None,
        },
        lighting: Lighting {
            direction: [0.3, 0.9, 0.2],
            intensity: 0.,
            ambient: 0.02,
            shadows: false,
            shadow_bounds: None,
            environment: None,
            points: vec![PointLight {
                position: [0., 1.5, 0.],
                color: [1., 0.95, 0.9],
                intensity: 40.,
                range: 6.,
            }],
        },
        entities: vec![
            entity("lit", [-0.55, 0., 0.]),
            entity("mask", [0.55, 0., 0.]),
        ],
    }
}

fn half_mean_luma(pixels: &[u8], width: u32, height: u32, right_half: bool) -> f32 {
    let w = width as usize;
    let h = height as usize;
    let x0 = if right_half { w / 2 } else { 0 };
    let x1 = if right_half { w } else { w / 2 };
    let mut sum = 0f32;
    let mut count = 0usize;
    for y in h / 4..3 * h / 4 {
        for x in x0..x1 {
            let i = (y * w + x) * 4;
            let r = pixels[i] as f32 / 255.;
            let g = pixels[i + 1] as f32 / 255.;
            let b = pixels[i + 2] as f32 / 255.;
            sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
            count += 1;
        }
    }
    sum / count as f32
}

fn draw(renderer: &mut Renderer, target: &mut ViewTarget, frame: &Frame) {
    renderer.set_reflections(false);
    renderer.set_lightmap_enabled(false);
    target
        .render(renderer, frame, 0., None, None)
        .expect("draw");
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn set_rejects_empty_entity_id() {
    let mut renderer = open_renderer(64, 64);
    let err = renderer
        .set_direct_light_receiver_mask("", DIRECT_LIGHT_RECEIVER_MASK_ALL)
        .expect_err("empty id");
    assert!(err.contains("non-empty"));
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn set_rejects_mask_above_max() {
    let mut renderer = open_renderer(64, 64);
    let bad = DIRECT_LIGHT_RECEIVER_MASK_ALL + 1;
    let err = renderer
        .set_direct_light_receiver_mask("any", bad)
        .expect_err("overflow mask");
    assert!(err.contains("at most"));
    assert!(err.contains(&bad.to_string()));
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn point_mask_darkens_receiver_on_same_renderer() {
    let mut renderer = open_renderer(64, 64);
    let frame = point_lit_frame();
    let mut target = ViewTarget::create(&renderer, 64, 64).expect("target");
    renderer.set_incremental_uploads(true);
    draw(&mut renderer, &mut target, &frame);
    let baseline = read_rgba(&renderer, target.texture(), 64, 64);
    let left0 = half_mean_luma(&baseline, 64, 64, false);
    let right0 = half_mean_luma(&baseline, 64, 64, true);
    assert!(
        (left0 - right0).abs() < 0.08,
        "both receivers lit by default, got {left0} vs {right0}"
    );

    renderer
        .set_direct_light_receiver_mask("mask", 0)
        .expect("block all direct on right");
    draw(&mut renderer, &mut target, &frame);
    let masked = read_rgba(&renderer, target.texture(), 64, 64);
    let right_masked = half_mean_luma(&masked, 64, 64, true);
    let left_masked = half_mean_luma(&masked, 64, 64, false);
    assert!(
        left_masked > right_masked + 0.06,
        "masked entity should receive only ambient"
    );
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn incremental_upload_picks_up_mask_change() {
    let mut renderer = open_renderer(64, 64);
    let frame = point_lit_frame();
    let mut target = ViewTarget::create(&renderer, 64, 64).expect("target");
    renderer.set_incremental_uploads(true);
    draw(&mut renderer, &mut target, &frame);
    let before = read_rgba(&renderer, target.texture(), 64, 64);
    let right_before = half_mean_luma(&before, 64, 64, true);

    renderer
        .set_direct_light_receiver_mask("mask", 0)
        .expect("mask");
    draw(&mut renderer, &mut target, &frame);
    assert!(
        renderer.stats()["instanceUploadBytes"].as_u64().unwrap() > 0,
        "mask change must upload instance data with incremental uploads enabled"
    );
    let after = read_rgba(&renderer, target.texture(), 64, 64);
    let right_after = half_mean_luma(&after, 64, 64, true);
    assert!(
        right_after < right_before * 0.75,
        "incremental path should apply new mask at pixels"
    );
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn clear_and_full_upload_fallback() {
    let mut renderer = open_renderer(64, 64);
    let frame = point_lit_frame();
    let mut target = ViewTarget::create(&renderer, 64, 64).expect("target");

    renderer
        .set_direct_light_receiver_mask("mask", 0)
        .expect("mask");
    renderer.set_incremental_uploads(false);
    draw(&mut renderer, &mut target, &frame);
    let dark = half_mean_luma(
        &read_rgba(&renderer, target.texture(), 64, 64),
        64,
        64,
        true,
    );

    renderer.clear_direct_light_receiver_mask("mask");
    draw(&mut renderer, &mut target, &frame);
    let restored = half_mean_luma(
        &read_rgba(&renderer, target.texture(), 64, 64),
        64,
        64,
        true,
    );
    assert!(
        restored > dark + 0.05,
        "clear override restores full direct lighting"
    );

    renderer.clear_direct_light_receiver_masks();
    draw(&mut renderer, &mut target, &frame);
    assert!(
        renderer.stats()["instanceUploadBytes"].as_u64().unwrap() > 0,
        "full instance upload when incremental uploads disabled"
    );
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn sun_mask_blocks_directional_term() {
    let mut renderer = open_renderer(64, 64);
    let mut frame = point_lit_frame();
    frame.lighting.points.clear();
    frame.lighting.intensity = 4.;
    frame.lighting.ambient = 0.05;
    frame.entities = vec![entity("solo", [0., 0., 0.])];
    // Fill the luminance sampling region with the directly lit front face.
    frame.entities[0].scale = [1.7; 3];
    frame.lighting.direction = [0.15, 0.4, 1.];
    let mut target = ViewTarget::create(&renderer, 32, 32).expect("target");
    renderer.set_reflections(false);
    renderer.set_lightmap_enabled(false);
    target
        .render(&mut renderer, &frame, 0., None, None)
        .expect("draw");
    let lit = half_mean_luma(
        &read_rgba(&renderer, target.texture(), 32, 32),
        32,
        32,
        false,
    );

    renderer
        .set_direct_light_receiver_mask(
            "solo",
            DIRECT_LIGHT_RECEIVER_MASK_ALL & !DIRECT_LIGHT_RECEIVER_SUN,
        )
        .expect("no sun");
    target
        .render(&mut renderer, &frame, 0., None, None)
        .expect("draw");
    let no_sun = half_mean_luma(
        &read_rgba(&renderer, target.texture(), 32, 32),
        32,
        32,
        false,
    );
    assert!(
        lit > no_sun + 0.08,
        "sun bit masks directional contribution: {lit} vs {no_sun}"
    );
}
