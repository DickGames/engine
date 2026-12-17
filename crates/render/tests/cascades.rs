//! GPU-only cascade coverage checks (CPU planning lives in `cascades` unit tests).
mod common;

use common::{open_renderer, read_rgba};
use engine_render::view_target::ViewTarget;
use engine_render::{Frame, Renderer};
use serde_json::json;

const W: u32 = 96;
const H: u32 = 96;
const NEAR_RADIUS: f32 = 4.;

/// Floor plane + casters with a slanted sun so the projected shadow is on-camera.
fn shadow_scene(shadows: bool) -> Frame {
    serde_json::from_value(json!({
        "camera": {
            "eye": [4.0, 3.5, 5.0],
            "target": [0.0, 0.2, 0.0],
            "fov": 45.0
        },
        "lighting": {
            "direction": [0.7, 0.75, -0.4],
            "intensity": 2.8,
            "ambient": 0.18,
            "shadows": shadows
        },
        "entities": [
            {
                "id": "plane",
                "shape": "box",
                "position": [0.0, 0.0, 0.0],
                "scale": [6.0, 0.08, 6.0],
                "color": [0.82, 0.82, 0.8, 1.0]
            },
            {
                "id": "caster",
                "shape": "box",
                "position": [0.0, 0.7, 0.0],
                "scale": [1.0, 1.4, 1.0],
                "color": [0.9, 0.9, 0.92, 1.0]
            },
            {
                "id": "prop",
                "shape": "box",
                "position": [-1.4, 0.45, 0.6],
                "scale": [0.7, 0.9, 0.7],
                "color": [0.75, 0.78, 0.85, 1.0]
            }
        ]
    }))
    .expect("cascade Frame")
}

fn cascade_tiles(renderer: &Renderer) -> u64 {
    renderer.stats()["shadowCascadeTiles"]
        .as_u64()
        .expect("shadowCascadeTiles")
}

fn draw(renderer: &mut Renderer, target: &mut ViewTarget, frame: &Frame) {
    renderer.set_reflections(false);
    renderer.set_lightmap_enabled(false);
    target
        .render(renderer, frame, 0., None, None)
        .expect("draw");
}

fn darker_pixel_count(shadowed: &[u8], lit: &[u8]) -> usize {
    assert_eq!(shadowed.len(), lit.len());
    shadowed
        .chunks_exact(4)
        .zip(lit.chunks_exact(4))
        .filter(|(s, b)| {
            let sd = s[0] as u16 + s[1] as u16 + s[2] as u16;
            let bd = b[0] as u16 + b[1] as u16 + b[2] as u16;
            sd + 24 < bd
        })
        .count()
}

fn mean_abs_diff(a: &[u8], b: &[u8]) -> f32 {
    assert_eq!(a.len(), b.len());
    let mut sum = 0f32;
    let mut count = 0usize;
    for (x, y) in a.chunks_exact(4).zip(b.chunks_exact(4)) {
        for c in 0..3 {
            sum += (x[c] as f32 - y[c] as f32).abs();
            count += 1;
        }
    }
    sum / count as f32
}

#[test]
#[ignore = "gpu: directional shadow pass with dual atlas tiles"]
fn dual_near_radius_changes_shadow_tile_coverage() {
    let mut renderer = open_renderer(W, H);
    let mut target = ViewTarget::create(&renderer, W, H).expect("target");

    renderer.set_near_shadow_radius(None);
    draw(&mut renderer, &mut target, &shadow_scene(false));
    let off = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        cascade_tiles(&renderer),
        0,
        "shadows off must report zero cascade tiles"
    );

    draw(&mut renderer, &mut target, &shadow_scene(true));
    let single = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        cascade_tiles(&renderer),
        1,
        "default near radius keeps a single shadow atlas tile"
    );
    let single_dark = darker_pixel_count(&single, &off);
    assert!(
        single_dark > 40,
        "directional shadow must darken the plane vs shadows off ({single_dark} darker pixels)"
    );

    renderer.set_near_shadow_radius(Some(NEAR_RADIUS));
    draw(&mut renderer, &mut target, &shadow_scene(true));
    let dual = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        cascade_tiles(&renderer),
        2,
        "positive near radius must enable two atlas tiles after draw"
    );
    let dual_dark = darker_pixel_count(&dual, &off);
    assert!(
        dual_dark > 40,
        "dual-cascade shadows must remain visible on the plane ({dual_dark} darker pixels)"
    );
    assert!(
        mean_abs_diff(&dual, &off) > 2.,
        "dual cascade framebuffer must differ from shadows-off lighting"
    );
}

#[test]
#[ignore = "gpu: disabling near radius restores single-tile shadows"]
fn disabled_near_radius_matches_single_shadow_map() {
    let mut renderer = open_renderer(W, H);
    let mut target = ViewTarget::create(&renderer, W, H).expect("target");
    let frame = shadow_scene(true);

    renderer.set_near_shadow_radius(None);
    draw(&mut renderer, &mut target, &frame);
    let single = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(cascade_tiles(&renderer), 1);

    renderer.set_near_shadow_radius(Some(NEAR_RADIUS));
    draw(&mut renderer, &mut target, &frame);
    assert_eq!(
        cascade_tiles(&renderer),
        2,
        "opt-in near radius must publish two cascade tiles"
    );

    renderer.set_near_shadow_radius(None);
    draw(&mut renderer, &mut target, &frame);
    let restored = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(cascade_tiles(&renderer), 1);
    assert_eq!(
        restored, single,
        "clearing near radius must restore the single-tile shadow framebuffer"
    );

    for (label, bad) in [
        ("zero", Some(0.)),
        ("negative", Some(-2.)),
        ("nan", Some(f32::NAN)),
    ] {
        renderer.set_near_shadow_radius(bad);
        draw(&mut renderer, &mut target, &frame);
        assert_eq!(
            cascade_tiles(&renderer),
            1,
            "invalid near radius ({label}) must fall back to one tile"
        );
        let pixels = read_rgba(&renderer, target.texture(), W, H);
        assert_eq!(
            pixels, single,
            "invalid near radius ({label}) must match single-tile output"
        );
    }
}
