use engine_core::{Contact, Entity, GameLogic, Input, Runtime, Scene, World};
#[derive(Default)]
struct Events;
impl GameLogic for Events {
    fn fixed_update(&mut self, w: &mut World, i: Input, _: &[Contact]) {
        if i.interact {
            w.hud.score += 1
        }
    }
}
#[test]
fn malformed_hierarchy_and_generation() {
    assert!(Scene::parse(
        r#"{"version":1,"entities":[{"id":"a","parent":"b"},{"id":"b","parent":"a"}]}"#
    )
    .is_err());
    assert!(Scene::parse(r#"{"version":1,"entities":[{"id":"a"},{"id":"a"}]}"#).is_err());
    let mut game=Runtime::<Events>::from_json(r#"{"version":1,"entities":[{"id":"a","position":[1,2,3]},{"id":"b","parent":"a","position":[0,1,0]}]}"#).unwrap();
    let before = game.world.key("a").unwrap();
    let frame: serde_json::Value = serde_json::from_str(&game.frame_json()).unwrap();
    assert_eq!(
        frame["entities"][1]["position"],
        serde_json::json!([1., 3., 3.])
    );
    game.world.remove("a");
    assert!(game.world.get("b").is_none());
    game.world.spawn(Entity::new("a")).unwrap();
    assert!(game.world.entity(before).is_none());
}
#[test]
fn edge_input_survives_zero_steps_but_never_repeats_when_held() {
    let mut game = Runtime::<Events>::from_json(r#"{"version":1}"#).unwrap();
    game.step(
        0.001,
        Input {
            interact: true,
            ..Default::default()
        },
    );
    game.step(0.016, Input::default());
    assert_eq!(game.world.hud.score, 1);
    game.step(
        11.,
        Input {
            interact: true,
            ..Default::default()
        },
    );
    assert_eq!(game.world.tick, 9);
    assert_eq!(game.world.hud.score, 2);
    game.step_fixed(Input {
        interact: true,
        ..Default::default()
    });
    assert_eq!(game.world.hud.score, 2);
}

#[derive(Default)]
struct Walk;
impl GameLogic for Walk {
    fn fixed_update(&mut self, w: &mut World, _: Input, _: &[Contact]) {
        let [x, y, z] = w.position("parent").unwrap();
        w.set_position("parent", [x + 1., y, z]);
    }
}
fn sample(frame: &str, index: usize) -> f64 {
    let value: serde_json::Value = serde_json::from_str(frame).unwrap();
    value["entities"][index]["position"][0].as_f64().unwrap()
}
#[test]
fn render_interpolates_parent_and_child_while_mcp_state_is_authoritative() {
    let mut game=Runtime::<Walk>::from_json(r#"{"version":1,"entities":[{"id":"parent"},{"id":"child","parent":"parent","position":[2,0,0]}]}"#).unwrap();
    game.step(1.5 / 60., Input::default());
    assert_eq!(sample(&game.frame_json(), 1), 3.);
    assert!((sample(&game.render_frame_json(), 1) - 2.5).abs() < 1e-5);
    game.step_fixed(Input::default());
    assert_eq!(sample(&game.render_frame_json(), 1), 4.);
}

#[derive(Default)]
struct TrackChild;
impl GameLogic for TrackChild {
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        let p = w.position("parent").unwrap();
        w.set_position("parent", [p[0] + 1., 0., 0.]);
        w.set_rotation("parent", [0., 0., 1., 0.]);
        if input.interact {
            w.camera.eye = [12., 4., 5.];
        } else {
            assert!(w.follow_camera("child", [1., 2., 3.], [0., 0.7, 0.]));
        }
    }
}

#[test]
fn follow_camera_samples_the_rendered_child_and_releases_on_a_cut() {
    let mut game=Runtime::<TrackChild>::from_json(r#"{"version":1,"entities":[{"id":"parent"},{"id":"child","parent":"parent","position":[2,0,0]}]}"#).unwrap();
    game.step(1.5 / 60., Input::default());
    for frame in [game.frame_json(), game.render_frame_json()] {
        let value: serde_json::Value = serde_json::from_str(&frame).unwrap();
        let p = &value["entities"][1]["position"];
        for (key, offset) in [("eye", [1., 2., 3.]), ("target", [0., 0.7, 0.])] {
            for i in 0..3 {
                let relative = value["camera"][key][i].as_f64().unwrap() - p[i].as_f64().unwrap();
                assert!((relative - offset[i]).abs() < 1e-5);
            }
        }
    }
    game.step(
        1. / 60.,
        Input {
            interact: true,
            ..Default::default()
        },
    );
    let frame: serde_json::Value = serde_json::from_str(&game.render_frame_json()).unwrap();
    assert_eq!(frame["camera"]["eye"], serde_json::json!([12., 4., 5.]));
}

#[test]
#[cfg(feature = "physics")]
fn physics_lifetime_and_scene_replacement_are_atomic() {
    let source = r#"{"version":1,"entities":[{"id":"floor","body":{"kind":"fixed"}},{"id":"ball","position":[0,3,0],"shape":"sphere","body":{"kind":"dynamic"}}]}"#;
    let mut game = Runtime::<Events>::from_json(source).unwrap();
    for _ in 0..10 {
        let key = game.world.key("ball").unwrap();
        assert_eq!(
            game.world.stats(),
            engine_core::WorldStats {
                entities: 2,
                bodies: 2,
                colliders: 2
            }
        );
        for _ in 0..30 {
            game.step_fixed(Input::default());
        }
        assert!(game.world.position("ball").unwrap()[1] < 3.);
        let (name, _) = game
            .world
            .raycast([0., 8., 0.], [0., -1., 0.], 20.)
            .unwrap();
        assert_eq!(name, "ball");
        game.world.remove("ball");
        assert_eq!(
            game.world.stats(),
            engine_core::WorldStats {
                entities: 1,
                bodies: 1,
                colliders: 1
            }
        );
        let old = game.frame_json();
        assert!(game.replace_scene(r#"{"version":100}"#).is_err());
        assert_eq!(old, game.frame_json());
        game.reset();
        assert!(game.world.entity(key).is_none());
    }
    game.replace_scene(r#"{"version":1}"#).unwrap();
    assert_eq!(
        game.world.stats(),
        engine_core::WorldStats {
            entities: 0,
            bodies: 0,
            colliders: 0
        }
    );
}

#[test]
#[cfg(feature = "physics")]
fn character_sweeps_through_sensors_and_stops_at_solid_wall() {
    let mut r=Runtime::<Events>::from_json(r#"{"version":1,"gravity":[0,0,0],"entities":[{"id":"walker","body":{"kind":"kinematic"}},{"id":"trigger","position":[1.2,0,0],"scale":[0.1,2,4],"body":{"kind":"fixed","sensor":true}},{"id":"wall","position":[3,0,0],"scale":[1,3,4],"body":{"kind":"fixed"}}]}"#).unwrap();
    let moved = r.world.move_character("walker", [6., 0., 0.]).unwrap();
    assert!(moved.hits > 0);
    assert!((1.9..=2.).contains(&moved.translation[0]));
    assert_eq!(r.world.position("walker").unwrap(), moved.translation);
    r.world.set_position("wall", [8., 0., 0.]);
    assert!(
        r.world
            .move_character("walker", [1., 0., 0.])
            .unwrap()
            .translation[0]
            > 0.99
    );
}

#[test]
fn binary_client_frame_preserves_scene_and_reduces_size() {
    let entities: Vec<_> = (0..1000).map(|i| serde_json::json!({
        "id": format!("item-{i}"), "position": [i as f32 * 0.25, 0., -1.125]
    })).collect();
    let scene = serde_json::json!({"version":1, "entities":entities});
    let game = Runtime::<Events>::from_json(&scene.to_string()).unwrap();
    for interpolate in [false, true] {
        let bytes = game.frame_bytes(interpolate);
        let json = if interpolate { game.render_frame_json() } else { game.frame_json() };
        let binary: serde_json::Value = rmp_serde::from_slice(&bytes).unwrap();
        let original: serde_json::Value = serde_json::from_str(&json).unwrap();
        for (a, b) in binary["entities"].as_array().unwrap().iter().zip(original["entities"].as_array().unwrap()) {
            assert_eq!(a["id"], b["id"]);
            for field in ["position", "rotation", "scale", "color"] {
                let values = |v: &serde_json::Value| v[field].as_array().unwrap().iter().map(|n| n.as_f64().unwrap() as f32).collect::<Vec<_>>();
                assert_eq!(values(a), values(b));
            }
        }
        assert_eq!(binary["entities"].as_array().unwrap().len(), 1000);
        assert!(bytes.len() < json.len());
        println!("1000 entities: JSON {} bytes, MessagePack {} bytes", json.len(), bytes.len());
    }
}
