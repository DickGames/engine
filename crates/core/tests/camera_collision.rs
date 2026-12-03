#![cfg(feature = "physics")]

use engine_core::{Contact, FrameHistory, GameLogic, Input, Runtime, World};

#[derive(Default)]
struct Passage;

impl GameLogic for Passage {
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        w.set_position("door", [input.x * 2., 0., 2.]);
        assert!(w.follow_camera_collision("rider", [0., 0., 4.], [0.; 3], 0.2, 1));
    }
}

const PASSAGE: &str = r#"{
  "version":1,
  "entities":[
    {"id":"rider","body":{"kind":"kinematic","collision_layers":1}},
    {"id":"sensor","position":[0,0,0.7],"body":{"kind":"fixed","sensor":true}},
    {"id":"decoration","position":[0,0,0.8],"body":{"kind":"fixed","collision_layers":2}},
    {"id":"door","position":[-2,0,2],"body":{"kind":"kinematic","collision_layers":1,
      "colliders":[{"shape":"box","position":[0,0,-0.25],"size":[0.3,2,0.2]}]}}
  ]
}"#;

fn arm(frame: &str) -> f64 {
    let f: serde_json::Value = serde_json::from_str(frame).unwrap();
    f["camera"]["eye"][2].as_f64().unwrap()
}

#[test]
fn sliding_door_blocks_between_ticks_and_releases_behind_it() {
    let mut game = Runtime::<Passage>::from_json(PASSAGE).unwrap();
    game.step(
        1.5 / 60.,
        Input {
            x: 1.,
            ..Default::default()
        },
    );
    // The moving door has already crossed the rider at the latest tick.
    assert_eq!(arm(&game.frame_json()), 4.);
    // At half a tick its *rendered* collider is directly across the view.
    assert!((arm(&game.render_frame_json()) - 1.45).abs() < 0.001);
    let packet = FrameHistory::default().encode(&game, true, false);
    let delta: serde_json::Value = rmp_serde::from_slice(&packet).unwrap();
    assert!((delta["camera"]["eye"][2].as_f64().unwrap() - 1.45).abs() < 0.001);
    game.step_fixed(Input::default());
    assert!((game.world.camera.eye[2] - 1.45).abs() < 0.001);
    assert!(game.world.remove("door"));
    assert_eq!(arm(&game.render_frame_json()), 4.);
}

#[test]
fn sphere_grazes_edge_and_overlapping_pivot_keeps_direction() {
    let mut game = Runtime::<Passage>::from_json(PASSAGE).unwrap();
    game.world.set_position("door", [0.30, 0., 2.]);
    assert!(game
        .world
        .follow_camera_collision("rider", [0., 0., 4.], [0.; 3], 0.2, 1));
    // A center ray clears the side of the door by 0.15 m.
    assert!((1.49..1.54).contains(&game.world.camera.eye[2]));
    game.world.set_position("door", [0., 0., 0.25]);
    assert!(game
        .world
        .follow_camera_collision("rider", [0., 0., 4.], [0.; 3], 0.2, 1));
    assert_eq!(game.world.camera.eye, [0.; 3]);
    assert!(game.world.camera.target[2] < 0.);
    assert!(!game
        .world
        .follow_camera_collision("rider", [0.; 3], [0.; 3], 0.2, 1));
    assert!(!game
        .world
        .follow_camera_collision("rider", [0., 0., 4.], [0.; 3], f32::NAN, 1));
}

#[test]
fn camera_sees_a_newly_spawned_wall_before_and_after_index_sync() {
    let mut game = Runtime::<Passage>::from_json(PASSAGE).unwrap();
    game.step_fixed(Input {
        x: 1.,
        ..Default::default()
    });
    let wall = serde_json::from_str(r#"{"id":"wall","position":[0,0,3],"body":{"kind":"fixed"}}"#)
        .unwrap();
    game.world.spawn(wall).unwrap();
    assert!((arm(&game.render_frame_json()) - 2.3).abs() < 0.001);
    game.step_fixed(Input {
        x: 1.,
        ..Default::default()
    });
    assert!((arm(&game.render_frame_json()) - 2.3).abs() < 0.001);
    game.world.remove("wall");
    assert_eq!(arm(&game.render_frame_json()), 4.);
}
