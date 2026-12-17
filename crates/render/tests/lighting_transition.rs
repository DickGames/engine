//! GPU evidence: outdoor ↔ indoor indirect light on [`Renderer`] via Environment / PlanarLightmap.
mod common;

use common::{open_renderer, read_rgba};
use engine_embedded::environment::{Environment, IncidentLight, LightZone, PlanarLightmap};
use engine_render::view_target::ViewTarget;
use engine_render::{Camera, Entity, Frame, Lighting, Renderer};

const W: u32 = 64;
const H: u32 = 64;
const MAP_RES: u32 = 4;
const MAP_TEXELS: usize = (MAP_RES * MAP_RES) as usize;

fn entity(id: &str, position: [f32; 3], scale: [f32; 3]) -> Entity {
    Entity {
        id: id.into(),
        lod: None,
        shape: Some("box".into()),
        asset: None,
        position,
        scale,
        rotation: [0., 0., 0., 1.],
        color: [0.9, 0.9, 0.9, 1.],
        visible: true,
        animation: None,
        animation_layers: Vec::new(),
    }
}

fn outdoor_incident() -> IncidentLight {
    IncidentLight {
        sides: None,
        sky: [0.55, 0.6, 0.7],
        ground: [0.22, 0.2, 0.18],
        sun: 1.,
        exposure_ev: 0.,
    }
}

fn indoor_incident() -> IncidentLight {
    IncidentLight {
        sides: None,
        sky: [0.07, 0.06, 0.05],
        ground: [0.04, 0.035, 0.03],
        sun: 0.,
        exposure_ev: 1.5,
    }
}

fn floor_lightmap(rgb: [f32; 3]) -> PlanarLightmap {
    PlanarLightmap {
        receiver: None,
        origin: [-1.25, -0.08, -1.25],
        axis: "y".into(),
        size: [2.5, 2.5],
        thickness: 0.35,
        resolution: MAP_RES,
        pixels: vec![rgb; MAP_TEXELS],
    }
}

fn outdoor_environment() -> Environment {
    Environment {
        reflection: None,
        reflections: vec![],
        lightmap: None,
        lightmaps: vec![],
        contacts: vec![],
        adaptation_seconds: 0.,
        outside: outdoor_incident(),
        zones: vec![],
    }
}

fn indoor_environment(map: PlanarLightmap) -> Environment {
    Environment {
        reflection: None,
        reflections: vec![],
        lightmap: None,
        lightmaps: vec![map],
        contacts: vec![],
        adaptation_seconds: 0.8,
        outside: outdoor_incident(),
        zones: vec![LightZone {
            min: [-2., -0.5, -2.],
            max: [2., 3., 2.],
            fade: 0.4,
            light: indoor_incident(),
        }],
    }
}

fn scene(environment: Environment) -> Frame {
    Frame {
        camera: Camera {
            eye: [0., 2.4, 0.15],
            target: [0., 0., 0.],
            fov: 48.,
            ortho_height: None,
            ortho_min_width: None,
        },
        lighting: Lighting {
            direction: [0.25, 0.95, 0.15],
            intensity: 0.,
            ambient: 0.02,
            shadows: false,
            shadow_bounds: None,
            environment: Some(environment),
            points: vec![],
        },
        entities: vec![
            entity("floor", [0., 0., 0.], [2.2, 0.06, 2.2]),
            entity("prop", [0.35, 0.35, -0.2], [0.35, 0.7, 0.35]),
        ],
    }
}

fn center_means(pixels: &[u8], width: u32, height: u32) -> (f32, f32) {
    let w = width as usize;
    let h = height as usize;
    let mut luma = 0f32;
    let mut red = 0f32;
    let mut count = 0usize;
    for y in h / 4..3 * h / 4 {
        for x in w / 4..3 * w / 4 {
            let i = (y * w + x) * 4;
            let r = pixels[i] as f32 / 255.;
            let g = pixels[i + 1] as f32 / 255.;
            let b = pixels[i + 2] as f32 / 255.;
            luma += 0.2126 * r + 0.7152 * g + 0.0722 * b;
            red += r;
            count += 1;
        }
    }
    (luma / count as f32, red / count as f32)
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

fn lightmap_counters(renderer: &Renderer) -> (u64, u64) {
    let stats = renderer.stats();
    (
        stats["lightmapCount"].as_u64().expect("lightmapCount"),
        stats["lightmapTexels"].as_u64().expect("lightmapTexels"),
    )
}

fn draw(renderer: &mut Renderer, target: &mut ViewTarget, frame: &Frame, time: f32) {
    renderer.set_reflections(false);
    target
        .render(renderer, frame, time, None, None)
        .expect("draw");
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn outdoor_indoor_outdoor_clears_lightmap_and_matches_pixels() {
    let mut renderer = open_renderer(W, H);
    renderer.set_lightmap_enabled(true);
    let mut target = ViewTarget::create(&renderer, W, H).expect("target");

    let outdoor = scene(outdoor_environment());
    draw(&mut renderer, &mut target, &outdoor, 0.);
    let outside_a = read_rgba(&renderer, target.texture(), W, H);
    let (luma_out, red_out) = center_means(&outside_a, W, H);
    assert_eq!(lightmap_counters(&renderer), (0, 0));
    assert!(
        luma_out > 0.02,
        "outdoor indirect light should shade the floor, got luma {luma_out}"
    );

    let indoor = scene(indoor_environment(floor_lightmap([6.0, 0.12, 0.08])));
    draw(&mut renderer, &mut target, &indoor, 0.4);
    let inside = read_rgba(&renderer, target.texture(), W, H);
    let (luma_in, red_in) = center_means(&inside, W, H);
    assert_eq!(
        lightmap_counters(&renderer),
        (1, MAP_TEXELS as u64),
        "indoor PlanarLightmap must upload into Renderer counters"
    );
    assert!(
        red_in > red_out + 0.08,
        "indoor lightmap should raise red vs outdoor ({red_in} vs {red_out})"
    );
    assert!(
        mean_abs_diff(&outside_a, &inside) > 4.,
        "outdoor and indoor frames must differ at the framebuffer"
    );
    assert!(
        luma_in > 0.02,
        "indoor frame should remain visible under lightmap"
    );

    // Return outside on the same target: no stale lightmap counters, exposure, or pixels.
    renderer.reset_exposure();
    draw(&mut renderer, &mut target, &outdoor, 0.8);
    let outside_b = read_rgba(&renderer, target.texture(), W, H);
    let (luma_back, red_back) = center_means(&outside_b, W, H);
    assert_eq!(
        lightmap_counters(&renderer),
        (0, 0),
        "leaving indoor must drop lightmapCount/Texels (no leaked map bytes in stats)"
    );
    assert!(
        (red_back - red_out).abs() < 0.04,
        "outdoor reprise must not keep indoor lightmap tint ({red_back} vs {red_out})"
    );
    assert!(
        (luma_back - luma_out).abs() < 0.05,
        "outdoor reprise must not keep indoor exposure/lighting ({luma_back} vs {luma_out})"
    );
    assert!(
        mean_abs_diff(&outside_a, &outside_b) < 3.,
        "repeat outdoor should match the first outdoor framebuffer"
    );
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn disabling_lightmap_clears_counters_while_environment_remains() {
    let mut renderer = open_renderer(W, H);
    renderer.set_lightmap_enabled(true);
    let mut target = ViewTarget::create(&renderer, W, H).expect("target");
    let indoor = scene(indoor_environment(floor_lightmap([5.0, 0.1, 0.1])));

    draw(&mut renderer, &mut target, &indoor, 0.);
    let lit = read_rgba(&renderer, target.texture(), W, H);
    let (_, red_lit) = center_means(&lit, W, H);
    assert_eq!(lightmap_counters(&renderer), (1, MAP_TEXELS as u64));

    renderer.set_lightmap_enabled(false);
    draw(&mut renderer, &mut target, &indoor, 0.2);
    let dark = read_rgba(&renderer, target.texture(), W, H);
    let (_, red_off) = center_means(&dark, W, H);
    assert_eq!(
        lightmap_counters(&renderer),
        (0, 0),
        "set_lightmap_enabled(false) must clear uploaded map counters"
    );
    assert!(
        red_lit > red_off + 0.06,
        "disabled lightmap must remove planar contribution from pixels"
    );
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn invalid_planar_lightmap_fails_draw() {
    let mut renderer = open_renderer(W, H);
    renderer.set_lightmap_enabled(true);
    let mut target = ViewTarget::create(&renderer, 32, 32).expect("target");

    let mut bad = floor_lightmap([1., 1., 1.]);
    bad.resolution = 1;
    bad.pixels = vec![[1., 1., 1.]];
    let frame = scene(indoor_environment(bad));
    let err = target
        .render(&mut renderer, &frame, 0., None, None)
        .expect_err("invalid planar lightmap");
    let message = err.to_string();
    assert!(
        message.contains("Invalid planar lightmap") || message.contains("lightmap"),
        "unexpected error: {message}"
    );
    assert_eq!(
        lightmap_counters(&renderer),
        (0, 0),
        "failed upload must not publish lightmap counters"
    );
}

#[test]
#[cfg_attr(
    not(target_arch = "wasm32"),
    ignore = "requires hardware graphics adapter"
)]
fn lightmap_budget_exceeded_fails_draw() {
    let mut renderer = open_renderer(W, H);
    renderer.set_lightmap_enabled(true);
    let mut target = ViewTarget::create(&renderer, 32, 32).expect("target");

    let mut env = indoor_environment(floor_lightmap([1., 1., 1.]));
    env.lightmaps = (0..9)
        .map(|_| floor_lightmap([0.5, 0.5, 0.5]))
        .collect();
    let frame = scene(env);
    let err = target
        .render(&mut renderer, &frame, 0., None, None)
        .expect_err("lightmap budget");
    assert!(
        err.to_string().contains("Planar lightmap budget exceeded"),
        "unexpected error: {err}"
    );
}
