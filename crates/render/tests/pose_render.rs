//! [`Renderer::draw_with_pose_graphs`] validation and draw compatibility.
mod common;

use common::{open_renderer, read_rgba};
use engine_render::asset::pose_graph::{PoseGraph, PoseNode};
use engine_render::asset::Asset;
use engine_render::view_target::ViewTarget;
use engine_render::{Camera, Entity, Frame, Renderer};
use std::collections::HashMap;

const SURVEYOR: &[u8] = include_bytes!("../../../examples/switchpost/assets/surveyor.glb");
const W: u32 = 32;
const H: u32 = 32;
const POSE_TIME: f32 = 0.25;

fn entity(id: &str, asset: Option<&str>, shape: Option<&str>, animation: Option<&str>) -> Entity {
    Entity {
        id: id.into(),
        lod: None,
        shape: shape.map(str::to_owned),
        asset: asset.map(str::to_owned),
        position: [0., 0., 0.],
        scale: [1., 1., 1.],
        rotation: [0., 0., 0., 1.],
        color: [1., 1., 1., 1.],
        visible: true,
        animation: animation.map(str::to_owned),
        animation_layers: Vec::new(),
    }
}

fn surveyor_frame(id: &str) -> Frame {
    Frame {
        camera: Camera::default(),
        lighting: Default::default(),
        entities: vec![entity(id, Some("surveyor"), None, Some("Wave"))],
    }
}

fn zone_frame(id: &str, eye: [f32; 3]) -> Frame {
    Frame {
        camera: Camera {
            eye,
            target: [0., 0.5, 0.],
            fov: 50.,
            ortho_height: None,
            ortho_min_width: None,
        },
        lighting: Default::default(),
        entities: vec![entity(id, Some("surveyor"), None, Some("Wave"))],
    }
}

fn draw_frame(renderer: &mut Renderer, frame: &Frame) {
    let mut target = ViewTarget::create(renderer, 8, 8).expect("target");
    target
        .render(renderer, frame, 0., None, None)
        .expect("draw");
}

fn wave_graph() -> PoseGraph {
    PoseGraph::new(
        vec![PoseNode::Clip {
            clip: "Wave".into(),
            time: 0.2,
            looping: true,
        }],
        0,
    )
}

fn different_count(a: &[u8], b: &[u8]) -> usize {
    a.iter().zip(b).filter(|(x, y)| x != y).count()
}

fn models_object(stats: &serde_json::Value) -> &serde_json::Map<String, serde_json::Value> {
    stats["models"]
        .as_object()
        .expect("resource_stats.models must be a JSON object")
}

fn draw_pose(
    renderer: &mut Renderer,
    target: &ViewTarget,
    frame: &Frame,
    maps: &HashMap<&str, &PoseGraph>,
) {
    renderer
        .draw_with_pose_graphs(target.view(), frame, POSE_TIME, Some(maps))
        .expect("pose draw");
}

#[test]
#[cfg_attr(not(target_arch = "wasm32"), ignore = "requires hardware graphics adapter")]
fn validate_rejects_unknown_entity_id() {
    let renderer = open_renderer(W, H);
    let frame = surveyor_frame("hero");
    let graph = wave_graph();
    let mut maps = HashMap::new();
    maps.insert("nobody", &graph);
    let err = renderer
        .validate_pose_graphs(&frame, &maps)
        .expect_err("unknown entity");
    assert!(err.contains("unknown entity") && err.contains("nobody"));
}

#[test]
#[cfg_attr(not(target_arch = "wasm32"), ignore = "requires hardware graphics adapter")]
fn validate_rejects_unloaded_skinned_model() {
    let renderer = open_renderer(W, H);
    let frame = surveyor_frame("hero");
    let graph = wave_graph();
    let maps = HashMap::from([("hero", &graph)]);
    let err = renderer
        .validate_pose_graphs(&frame, &maps)
        .expect_err("model not loaded");
    assert!(err.contains("not loaded"));
}

#[test]
#[cfg_attr(not(target_arch = "wasm32"), ignore = "requires hardware graphics adapter")]
fn validate_rejects_rigid_primitive_override() {
    let mut renderer = open_renderer(W, H);
    let frame = Frame {
        camera: Camera::default(),
        lighting: Default::default(),
        entities: vec![entity("crate", None, Some("box"), None)],
    };
    let graph = wave_graph();
    let maps = HashMap::from([("crate", &graph)]);
    draw_frame(&mut renderer, &frame);
    let err = renderer
        .validate_pose_graphs(&frame, &maps)
        .expect_err("rigid model");
    assert!(err.contains("skinned model"));
}

#[test]
#[cfg_attr(not(target_arch = "wasm32"), ignore = "requires hardware graphics adapter")]
fn validate_rejects_invalid_pose_graph() {
    let mut renderer = open_renderer(W, H);
    renderer
        .install_glb("surveyor", SURVEYOR)
        .expect("install surveyor");
    let frame = surveyor_frame("hero");
    let bad = PoseGraph::new(
        vec![PoseNode::Clip {
            clip: "missing_clip".into(),
            time: 0.,
            looping: true,
        }],
        0,
    );
    let maps = HashMap::from([("hero", &bad)]);
    let err = renderer
        .validate_pose_graphs(&frame, &maps)
        .expect_err("invalid graph");
    assert!(err.contains("clip") || err.contains("Missing"));
}

#[test]
#[cfg_attr(not(target_arch = "wasm32"), ignore = "requires hardware graphics adapter")]
fn draw_without_pose_maps_matches_ordinary_draw() {
    let mut renderer = open_renderer(W, H);
    renderer
        .install_glb("surveyor", SURVEYOR)
        .expect("install surveyor");
    let frame = surveyor_frame("hero");
    let mut target = ViewTarget::create(&renderer, 32, 32).expect("target");
    target
        .render(&mut renderer, &frame, 0.25, None, None)
        .expect("plain draw");
    let plain = renderer.stats()["visibleInstances"].as_u64().unwrap();
    target
        .render(&mut renderer, &frame, 0.25, None, None)
        .expect("second plain draw");
    assert_eq!(renderer.stats()["visibleInstances"].as_u64().unwrap(), plain);
}

#[test]
#[cfg_attr(not(target_arch = "wasm32"), ignore = "requires hardware graphics adapter")]
fn draw_with_pose_graph_smoke() {
    let mut renderer = open_renderer(W, H);
    renderer
        .install_glb("surveyor", SURVEYOR)
        .expect("install surveyor");
    let frame = surveyor_frame("hero");
    let graph = wave_graph();
    let asset = Asset::load(SURVEYOR).expect("parse surveyor");
    graph
        .validate(&asset.skeleton)
        .expect("fixture graph matches skeleton");
    let maps = HashMap::from([("hero", &graph)]);
    let target = ViewTarget::create(&renderer, 32, 32).expect("target");
    renderer
        .draw_with_pose_graphs(target.view(), &frame, 0.25, Some(&maps))
        .expect("pose override draw");
    assert!(
        renderer.stats()["visibleInstances"].as_u64().unwrap() > 0,
        "expected skinned instance"
    );
}

/// Same-id live GLB reload: app-owned pose graph/time via `draw_with_pose_graphs`,
/// two zone cameras, malformed replace rejected without mutating the prior model,
/// then valid replace, unload, and `resource_stats` cleanup.
#[test]
#[cfg_attr(not(target_arch = "wasm32"), ignore = "requires hardware graphics adapter")]
fn live_reload_same_id_retains_pose_across_zone_cameras() {
    let mut renderer = open_renderer(W, H);
    renderer
        .install_glb("surveyor", SURVEYOR)
        .expect("valid install");
    let before_install = renderer.resource_stats();
    assert!(models_object(&before_install).contains_key("surveyor"));
    let skin_joints = before_install["models"]["surveyor"]["skinJoints"]
        .as_u64()
        .expect("skinJoints");
    assert!(skin_joints > 0, "surveyor fixture must be skinned");

    let graph = wave_graph();
    let asset = Asset::load(SURVEYOR).expect("parse surveyor");
    graph
        .validate(&asset.skeleton)
        .expect("fixture graph matches skeleton");
    let maps = HashMap::from([("hero", &graph)]);

    let target = ViewTarget::create(&renderer, W, H).expect("target");
    let dock = zone_frame("hero", [0., 5., 9.]);
    let yard = zone_frame("hero", [9., 5., 0.]);

    draw_pose(&mut renderer, &target, &dock, &maps);
    assert!(
        renderer.stats()["visibleInstances"].as_u64().unwrap() > 0,
        "dock zone must draw skinned instance"
    );
    let dock_pixels = read_rgba(&renderer, target.texture(), W, H);

    draw_pose(&mut renderer, &target, &yard, &maps);
    let yard_pixels = read_rgba(&renderer, target.texture(), W, H);
    assert!(
        different_count(&dock_pixels, &yard_pixels) > 0,
        "zone transition cameras must produce distinct pixels"
    );

    draw_pose(&mut renderer, &target, &dock, &maps);
    let baseline = read_rgba(&renderer, target.texture(), W, H);
    let stats_before_reject = renderer.resource_stats();

    let err = renderer
        .install_glb("surveyor", b"not-a-glb")
        .expect_err("malformed same-id replace must fail");
    assert!(
        !err.is_empty(),
        "malformed install must surface a real error"
    );

    let stats_after_reject = renderer.resource_stats();
    assert_eq!(
        stats_after_reject, stats_before_reject,
        "rejected replace must leave resource_stats unchanged"
    );
    assert_eq!(
        stats_after_reject["models"]["surveyor"]["skinJoints"]
            .as_u64()
            .unwrap(),
        skin_joints
    );

    draw_pose(&mut renderer, &target, &dock, &maps);
    let after_reject = read_rgba(&renderer, target.texture(), W, H);
    assert_eq!(
        different_count(&baseline, &after_reject),
        0,
        "rejected replace must leave prior scene pose pixels unchanged"
    );
    assert!(
        renderer.stats()["visibleInstances"].as_u64().unwrap() > 0,
        "next draw after rejection must still skin the prior model"
    );

    renderer
        .install_glb("surveyor", SURVEYOR)
        .expect("valid same-id replacement");
    // Application still supplies the same pose graph and draw time.
    draw_pose(&mut renderer, &target, &dock, &maps);
    draw_pose(&mut renderer, &target, &yard, &maps);
    assert!(
        renderer.stats()["visibleInstances"].as_u64().unwrap() > 0,
        "pose graph draw must work after valid reload"
    );

    renderer.unload_glb("surveyor");
    let cleaned = renderer.resource_stats();
    assert!(
        !models_object(&cleaned).contains_key("surveyor"),
        "unload must drop surveyor from resource_stats"
    );
}
