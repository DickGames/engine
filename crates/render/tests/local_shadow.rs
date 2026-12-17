//! GPU-only local (omnidirectional) point-lamp shadow checks.
mod common;

use common::{open_renderer, read_rgba};
use engine_render::view_target::ViewTarget;
use engine_render::{Frame, Renderer};
use serde_json::json;

const W: u32 = 96;
const H: u32 = 96;
const NEAR_RADIUS: f32 = 4.;

/// Floor plane + offset caster + slanted point lamp; sun contributes no direct light.
fn local_shadow_scene(shadows: bool, with_lamp: bool) -> Frame {
    let mut lighting = json!({
        "direction": [0.55, 0.8, -0.25],
        "intensity": 0.0,
        "ambient": 0.12,
        "shadows": shadows
    });
    if with_lamp {
        lighting["points"] = json!([{
            // Slant above −X/+Z so the caster projects a visible umbra on +X floor.
            "position": [-2.2, 3.1, 1.4],
            "color": [1.0, 0.96, 0.9],
            "intensity": 55.0,
            "range": 10.0
        }]);
    } else {
        lighting["points"] = json!([]);
    }
    serde_json::from_value(json!({
        "camera": {
            // Look at the floor patch where the projected shadow lands.
            "eye": [3.6, 2.8, 3.2],
            "target": [0.9, 0.05, 0.15],
            "fov": 42.0
        },
        "lighting": lighting,
        "entities": [
            {
                "id": "plane",
                "shape": "box",
                "position": [0.0, 0.0, 0.0],
                "scale": [7.0, 0.08, 7.0],
                "color": [0.84, 0.84, 0.8, 1.0]
            },
            {
                "id": "caster",
                "shape": "box",
                "position": [0.15, 0.65, 0.05],
                "scale": [0.85, 1.3, 0.85],
                "color": [0.9, 0.9, 0.92, 1.0]
            }
        ]
    }))
    .expect("local shadow Frame")
}

fn local_faces(renderer: &Renderer) -> u64 {
    renderer.stats()["shadowLocalFaces"]
        .as_u64()
        .expect("shadowLocalFaces")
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
#[ignore = "gpu: opt-in point lamp cubemap shadow darkens the plane"]
fn opt_in_local_point_shadow_darkens_plane() {
    let mut renderer = open_renderer(W, H);
    let mut target = ViewTarget::create(&renderer, W, H).expect("target");
    let frame = local_shadow_scene(true, true);

    renderer.set_local_shadow_light(None);
    draw(&mut renderer, &mut target, &frame);
    let off = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        local_faces(&renderer),
        0,
        "disabled local shadow must report zero faces"
    );

    renderer.set_local_shadow_light(Some(0));
    draw(&mut renderer, &mut target, &frame);
    let on = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        local_faces(&renderer),
        6,
        "selected point lamp must render six shadow faces"
    );
    let dark = darker_pixel_count(&on, &off);
    assert!(
        dark > 40,
        "local point shadow must darken the plane vs local disabled ({dark} darker pixels)"
    );
    assert!(
        mean_abs_diff(&on, &off) > 2.,
        "local shadow framebuffer must differ from unshadowed point lighting"
    );
}

#[test]
#[ignore = "gpu: clearing or invalid local lamp restores unshadowed framebuffer"]
fn local_shadow_restored_on_disable_invalid_missing_shadows_false() {
    let mut renderer = open_renderer(W, H);
    let mut target = ViewTarget::create(&renderer, W, H).expect("target");
    let frame = local_shadow_scene(true, true);

    renderer.set_local_shadow_light(None);
    draw(&mut renderer, &mut target, &frame);
    let baseline = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(local_faces(&renderer), 0);

    renderer.set_local_shadow_light(Some(0));
    draw(&mut renderer, &mut target, &frame);
    assert_eq!(local_faces(&renderer), 6);
    let shadowed = read_rgba(&renderer, target.texture(), W, H);
    assert_ne!(
        shadowed, baseline,
        "enabled local shadow must change the framebuffer"
    );

    renderer.set_local_shadow_light(None);
    draw(&mut renderer, &mut target, &frame);
    let cleared = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(local_faces(&renderer), 0);
    assert_eq!(
        cleared, baseline,
        "disabling local shadow must restore the baseline framebuffer"
    );

    for (label, index) in [
        ("absent index", Some(1usize)),
        ("past max slot", Some(4)),
        ("huge", Some(usize::MAX)),
    ] {
        renderer.set_local_shadow_light(index);
        draw(&mut renderer, &mut target, &frame);
        assert_eq!(
            local_faces(&renderer),
            0,
            "invalid local lamp ({label}) must report zero faces"
        );
        let pixels = read_rgba(&renderer, target.texture(), W, H);
        assert_eq!(
            pixels, baseline,
            "invalid local lamp ({label}) must match disabled output"
        );
    }

    // Missing lamp: selection points at empty `points`.
    let missing = local_shadow_scene(true, false);
    renderer.set_local_shadow_light(Some(0));
    draw(&mut renderer, &mut target, &missing);
    assert_eq!(
        local_faces(&renderer),
        0,
        "missing point lamp must not publish shadow faces"
    );
    let missing_pixels = read_rgba(&renderer, target.texture(), W, H);

    renderer.set_local_shadow_light(None);
    draw(&mut renderer, &mut target, &missing);
    let missing_off = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        missing_pixels, missing_off,
        "missing lamp with selection must match local disabled"
    );

    // Shadows disabled: selection is ignored.
    let no_shadows = local_shadow_scene(false, true);
    renderer.set_local_shadow_light(Some(0));
    draw(&mut renderer, &mut target, &no_shadows);
    assert_eq!(
        local_faces(&renderer),
        0,
        "lighting.shadows false must report zero local faces"
    );
    let shadows_false = read_rgba(&renderer, target.texture(), W, H);

    renderer.set_local_shadow_light(None);
    draw(&mut renderer, &mut target, &no_shadows);
    let shadows_false_off = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        shadows_false, shadows_false_off,
        "shadows false must ignore local lamp selection"
    );
}

#[test]
#[ignore = "gpu: local point shadow coexists with near directional cascade tiles"]
fn local_shadow_with_near_directional_cascade_tiles() {
    let mut renderer = open_renderer(W, H);
    let mut target = ViewTarget::create(&renderer, W, H).expect("target");
    let frame = local_shadow_scene(true, true);

    renderer.set_near_shadow_radius(None);
    renderer.set_local_shadow_light(None);
    draw(&mut renderer, &mut target, &frame);
    let local_off = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(cascade_tiles(&renderer), 1);
    assert_eq!(local_faces(&renderer), 0);

    renderer.set_near_shadow_radius(Some(NEAR_RADIUS));
    renderer.set_local_shadow_light(Some(0));
    draw(&mut renderer, &mut target, &frame);
    let both = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        cascade_tiles(&renderer),
        2,
        "near radius must still publish two directional cascade tiles"
    );
    assert_eq!(
        local_faces(&renderer),
        6,
        "local lamp must still publish six faces beside cascades"
    );
    let dark = darker_pixel_count(&both, &local_off);
    assert!(
        dark > 40,
        "local shadow must remain visible with near directional mode ({dark} darker pixels)"
    );

    renderer.set_local_shadow_light(None);
    draw(&mut renderer, &mut target, &frame);
    assert_eq!(cascade_tiles(&renderer), 2);
    assert_eq!(local_faces(&renderer), 0);
    let cascades_only = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        cascades_only, local_off,
        "clearing local lamp with dual cascades must restore local-off lighting (sun intensity 0)"
    );
}
