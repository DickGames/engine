//! Offscreen GPU probe: zone-trip `frames` from a capture file, skinned guard via
//! [`Renderer::draw_with_pose_graphs`] (SURVEYOR replaces primitive guard meshes only).

#[cfg(not(target_arch = "wasm32"))]
mod trip;

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
#[path = "../tests/common/mod.rs"]
mod common;

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    probe::main();
}

#[cfg(not(target_arch = "wasm32"))]
mod probe {
    pub(super) fn main() {
        let args: Vec<String> = std::env::args().skip(1).collect();
        match trip_path(&args).and_then(|p| run(&p)) {
            Ok(report) => println!("{report}"),
            Err(err) => {
                eprintln!("{err}");
                std::process::exit(1);
            }
        }
    }

    use super::common::{open_renderer, read_rgba};
    use super::trip::*;
    use engine_render::asset::pose_graph::{PoseGraph, PoseNode};
    use engine_render::asset::Asset;
    use engine_render::view_target::ViewTarget;
    #[cfg(test)]
    use engine_render::Entity;
    use engine_render::{Frame, Renderer};
    use serde_json::json;
    use std::collections::HashMap;
    use std::path::Path;
    #[cfg(test)]
    use std::path::PathBuf;

    const SURVEYOR: &[u8] = include_bytes!("../../../examples/switchpost/assets/surveyor.glb");
    const GLB_KEY: &str = "surveyor";
    const W: u32 = 512;
    const H: u32 = 384;

    fn guard_primitive_part(id: &str) -> bool {
        matches!(
            id,
            "dock/torso"
                | "dock/head"
                | "dock/cap"
                | "dock/cap_brim"
                | "dock/legs"
                | "dock/arm_l"
                | "dock/arm_r"
                | "dock/eye_0"
                | "dock/eye_1"
        )
    }

    /// Hide bootstrap guard primitives; keep cup subtree and zone scenery unchanged.
    fn skin_guard_frame(frame: Frame) -> Result<Frame, String> {
        let mut out = frame;
        let mut saw_guard = false;
        for entity in &mut out.entities {
            if guard_primitive_part(&entity.id) {
                entity.visible = false;
            } else if entity.id == GUARD_ID {
                entity.shape = None;
                entity.asset = Some(GLB_KEY.into());
                entity.animation = Some("Wave".into());
                saw_guard = true;
            }
        }
        if !saw_guard {
            return Err(format!("missing {GUARD_ID} for skin substitution"));
        }
        Ok(out)
    }

    fn wave_graph(time: f32) -> PoseGraph {
        PoseGraph::new(
            vec![PoseNode::Clip {
                clip: "Wave".into(),
                time,
                looping: true,
            }],
            0,
        )
    }

    fn different_count(a: &[u8], b: &[u8]) -> usize {
        a.iter().zip(b).filter(|(x, y)| x != y).count()
    }

    fn draw_pose(
        renderer: &mut Renderer,
        target: &ViewTarget,
        frame: &Frame,
        time: f32,
        maps: &HashMap<&str, &PoseGraph>,
    ) -> Result<(), String> {
        renderer
            .draw_with_pose_graphs(target.view(), frame, time, Some(maps))
            .map_err(|e| e.to_string())
    }

    fn run(path: &Path) -> Result<String, String> {
        let [dock_src, cafe_src] = load_trip_path(path)?;
        let dock_pos = guard_world_position(&dock_src)?;
        let cafe_pos = guard_world_position(&cafe_src)?;
        if dock_pos == cafe_pos {
            return Err("dock and cafe stops must place guard at different positions".into());
        }

        let dock = skin_guard_frame(dock_src)?;
        let cafe = skin_guard_frame(cafe_src)?;

        let mut renderer = open_renderer(W, H);
        renderer
            .install_glb(GLB_KEY, SURVEYOR)
            .map_err(|e| e.to_string())?;
        let skin_joints = renderer.resource_stats()["models"][GLB_KEY]["skinJoints"]
            .as_u64()
            .unwrap_or(0);
        if skin_joints == 0 {
            return Err("surveyor fixture must be skinned".into());
        }

        let graph = wave_graph(0.25);
        let asset = Asset::load(SURVEYOR).map_err(|e| e.to_string())?;
        let sk = &asset.skeleton;
        graph.validate(sk).map_err(|e| e.to_string())?;

        let maps = HashMap::from([(GUARD_ID, &graph)]);
        let target = ViewTarget::create(&renderer, W, H).map_err(|e| e.to_string())?;

        draw_pose(&mut renderer, &target, &dock, 0.25, &maps)?;
        let dock_early = read_rgba(&renderer, target.texture(), W, H);
        if renderer.stats()["visibleInstances"].as_u64().unwrap_or(0) == 0 {
            return Err("dock stop produced no visible instances".into());
        }

        draw_pose(
            &mut renderer,
            &target,
            &dock,
            0.25,
            &HashMap::from([(GUARD_ID, &wave_graph(0.0))]),
        )?;
        let dock_t0 = read_rgba(&renderer, target.texture(), W, H);
        draw_pose(
            &mut renderer,
            &target,
            &dock,
            0.25,
            &HashMap::from([(GUARD_ID, &wave_graph(0.5))]),
        )?;
        let dock_anim_diff =
            different_count(&dock_t0, &read_rgba(&renderer, target.texture(), W, H));
        if dock_anim_diff == 0 {
            return Err("Wave pose time must change dock pixels".into());
        }

        draw_pose(&mut renderer, &target, &dock, 0.25, &maps)?;
        let dock_pixels = read_rgba(&renderer, target.texture(), W, H);

        draw_pose(&mut renderer, &target, &cafe, 0.25, &maps)?;
        let cafe_pixels = read_rgba(&renderer, target.texture(), W, H);
        let dock_vs_cafe = different_count(&dock_pixels, &cafe_pixels);
        if dock_vs_cafe == 0 {
            return Err("dock and cafe zone cameras must differ".into());
        }

        let stats_before_reject = renderer.resource_stats();
        let reject = renderer
            .install_glb(GLB_KEY, b"not-a-glb")
            .expect_err("malformed same-id replace");
        if reject.is_empty() {
            return Err("malformed same-id replace must surface an error".into());
        }
        if renderer.resource_stats() != stats_before_reject {
            return Err("malformed GLB replace must not change resource_stats".into());
        }
        draw_pose(&mut renderer, &target, &cafe, 0.25, &maps)?;
        if different_count(&cafe_pixels, &read_rgba(&renderer, target.texture(), W, H)) != 0 {
            return Err("malformed install must leave cafe pixels unchanged".into());
        }

        renderer
            .install_glb(GLB_KEY, SURVEYOR)
            .map_err(|e| e.to_string())?;
        draw_pose(&mut renderer, &target, &cafe, 0.25, &maps)?;
        let cafe_after_reload = read_rgba(&renderer, target.texture(), W, H);
        if different_count(&cafe_pixels, &cafe_after_reload) != 0 {
            return Err("valid reinstall at cafe stop changed pixels unexpectedly".into());
        }

        draw_pose(&mut renderer, &target, &dock, 0.25, &maps)?;
        let dock_final = read_rgba(&renderer, target.texture(), W, H);
        if different_count(&dock_pixels, &dock_final) != 0 {
            return Err("final dock pose pixels differ from baseline".into());
        }

        Ok(serde_json::to_string(&json!({
            "ok": true,
            "trip": path.display().to_string(),
            "guardDock": dock_pos,
            "guardCafe": cafe_pos,
            "skinJoints": skin_joints,
            "dockAnimDiff": dock_anim_diff,
            "dockVsCafe": dock_vs_cafe,
            "malformedRejected": true,
            "cafeReloadStable": true,
            "finalDockStable": true,
            "dockEarlyVsFinal": different_count(&dock_early, &dock_final),
        }))
        .map_err(|e| e.to_string())?)
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn stub_entity(id: &str, shape: &str, position: [f32; 3]) -> Entity {
            Entity {
                id: id.into(),
                lod: None,
                shape: Some(shape.into()),
                asset: None,
                position,
                scale: [1.; 3],
                rotation: [0., 0., 0., 1.],
                color: [1.; 4],
                visible: true,
                animation: None,
                animation_layers: Vec::new(),
            }
        }

        fn stub_frame(guard_pos: [f32; 3]) -> Frame {
            Frame {
                camera: serde_json::from_str("{}").unwrap(),
                lighting: Default::default(),
                entities: vec![
                    stub_entity(GUARD_ID, "box", guard_pos),
                    stub_entity(CUP_ID, "sphere", [0.2, 0.2, 0.2]),
                ],
            }
        }

        #[test]
        fn trip_path_requires_single_json_argument() {
            assert!(trip_path(&[]).is_err());
            assert!(trip_path(&["a.json".into(), "b.json".into()]).is_err());
            assert_eq!(
                trip_path(&["trip.json".into()]).unwrap(),
                PathBuf::from("trip.json")
            );
        }

        #[test]
        fn load_trip_rejects_wrong_guard_or_cup_counts() {
            let err = load_trip_text(r#"{"guards":2,"cups":1,"frames":[{},{}]}"#)
                .err()
                .unwrap();
            assert!(err.contains("guards"));
            let err = load_trip_text(r#"{"guards":1,"cups":0,"frames":[{},{}]}"#)
                .err()
                .unwrap();
            assert!(err.contains("cups"));
        }

        #[test]
        fn load_trip_rejects_frame_count_and_missing_visible_cup() {
            let err = load_trip_text(r#"{"guards":1,"cups":1,"frames":[{}]}"#)
                .err()
                .unwrap();
            assert!(err.contains("2 frames"));
            let text = r#"{"guards":1,"cups":1,"frames":[
            {"entities":[{"id":"dock/guard","visible":true},{"id":"dock/cup","visible":true}]},
            {"entities":[{"id":"dock/guard","visible":true},{"id":"dock/cup","visible":false}]}
        ]}"#;
            let err = load_trip_text(text).err().unwrap();
            assert!(err.contains(CUP_ID));
        }

        #[test]
        fn skin_guard_hides_primitives_and_wires_surveyor() {
            let mut dock = stub_frame([0., 0., 0.]);
            dock.entities
                .push(stub_entity("dock/torso", "box", [0., 0., 0.]));
            let skinned = skin_guard_frame(dock).unwrap();
            let guard = find_entity(&skinned, GUARD_ID).unwrap();
            assert_eq!(guard.asset.as_deref(), Some(GLB_KEY));
            assert!(guard.animation.as_deref() == Some("Wave"));
            assert!(!find_entity(&skinned, "dock/torso").unwrap().visible);
            assert!(find_entity(&skinned, CUP_ID).unwrap().visible);
        }

        #[test]
        fn surveyor_fixture_bytes_look_like_glb() {
            assert!(SURVEYOR.starts_with(b"glTF"));
        }

        #[test]
        fn load_trip_rejects_invalid_json() {
            assert!(load_trip_text("{").is_err());
        }

        #[test]
        fn load_trip_accepts_minimal_two_stop_contract() {
            let text = r#"{"guards":1,"cups":1,"frames":[
            {"entities":[
                {"id":"dock/guard","position":[-9.25,0.55,0.55],"visible":true},
                {"id":"dock/cup","visible":true}
            ]},
            {"entities":[
                {"id":"dock/guard","position":[10.88,0.56,0.4],"visible":true},
                {"id":"dock/cup","visible":true}
            ]}
        ]}"#;
            let [dock, cafe] = load_trip_text(text).unwrap();
            assert_ne!(
                guard_world_position(&dock).unwrap(),
                guard_world_position(&cafe).unwrap()
            );
        }
    }
}
