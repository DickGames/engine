#![cfg(feature = "physics")]

use engine_core::{Contact, Entity, GameLogic, Input, Runtime, World};
use serde_json::json;

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

fn scene(follow: bool, wall: bool) -> Runtime<Rules> {
    let mut entities = vec![
        json!({"id":"deck","scale":[4.,0.2,3.],"body":{"kind":"kinematic"}}),
        json!({"id":"rider","position":[0.,1.4,0.],"scale":[0.4,1.,0.4],
            "body":{"kind":"kinematic","character":{"move_with_platform":follow}}}),
    ];
    if wall {
        entities.push(
            json!({"id":"wall","position":[1.,2.,0.],"scale":[0.2,4.,3.],
            "body":{"kind":"fixed"}}),
        );
    }
    Runtime::from_json(&json!({"version":1,"entities":entities}).to_string()).unwrap()
}

fn land(world: &mut World) {
    let movement = world.move_character("rider", [0., -2., 0.]).unwrap();
    assert!(movement.grounded, "landing {movement:?}");
    let y = world.position("rider").unwrap()[1];
    assert!((0.59..0.64).contains(&y), "rider y {y}");
}

#[test]
fn moving_support_carries_stationary_rider_up_down_and_sideways_once() {
    for follow in [false, true] {
        let mut game = scene(follow, false);
        let w = &mut game.world;
        land(w);
        let start = w.position("rider").unwrap();
        w.set_position("deck", [0.5, 0., 0.]);
        let movement = w.move_character("rider", [0.; 3]).unwrap();
        if !follow {
            assert_eq!(movement.translation, [0.; 3]);
            continue;
        }
        assert!(
            movement.grounded && (movement.translation[0] - 0.5).abs() < 0.001,
            "{movement:?}"
        );
        for h in [0.4, 0.8, 0.3, 0.] {
            w.set_position("deck", [0.5, h, 0.]);
            assert!(w.move_character("rider", [0.; 3]).unwrap().grounded);
            let p = w.position("rider").unwrap();
            assert!((p[0] - 0.5).abs() < 0.001 && (p[1] - start[1] - h).abs() < 0.001);
            assert_eq!(
                w.move_character("rider", [0.; 3]).unwrap().translation,
                [0.; 3]
            );
        }
    }
}

#[test]
fn walls_limit_carry_and_jump_drops_support() {
    let mut game = scene(true, true);
    let w = &mut game.world;
    land(w);
    w.set_position("deck", [1., 0., 0.]);
    let m = w.move_character("rider", [0.; 3]).unwrap();
    assert!(
        m.hits > 0 && (0.55..0.71).contains(&m.translation[0]),
        "{m:?}"
    );
    w.move_character("rider", [0., 0.6, 0.]).unwrap();
    w.set_position("deck", [0., 0., 0.]);
    assert_eq!(
        w.move_character("rider", [0.; 3]).unwrap().translation,
        [0.; 3]
    );
}

#[test]
fn walking_off_or_teleporting_away_detaches_even_with_reused_platform_id() {
    let mut game = scene(true, false);
    let w = &mut game.world;
    land(w);
    w.move_character("rider", [3., 0., 0.]).unwrap();
    w.set_position("deck", [0.5, 0., 0.]);
    assert_eq!(
        w.move_character("rider", [0.; 3]).unwrap().translation,
        [0.; 3]
    );

    w.set_position("rider", [0.5, 1.4, 0.]);
    land(w);
    w.set_position("rider", [12., 2., 0.]);
    w.set_position("deck", [1., 0., 0.]);
    assert_eq!(
        w.move_character("rider", [0.; 3]).unwrap().translation,
        [0.; 3]
    );

    w.set_position("rider", [1., 1.4, 0.]);
    land(w);
    assert!(w.remove("deck"));
    let new_deck: Entity = serde_json::from_value(json!({"id":"deck","position":[20.,0.,0.],
        "scale":[4.,0.2,3.],"body":{"kind":"kinematic"}}))
    .unwrap();
    w.spawn(new_deck).unwrap();
    assert_eq!(
        w.move_character("rider", [0.; 3]).unwrap().translation,
        [0.; 3]
    );
}

#[test]
fn yawing_deck_orbits_rider_without_changing_facing() {
    let mut game = scene(true, false);
    let w = &mut game.world;
    w.set_position("rider", [1., 1.4, 0.]);
    land(w);
    let facing = w.entity(w.key("rider").unwrap()).unwrap().rotation;
    let half = std::f32::consts::FRAC_1_SQRT_2;
    w.set_rotation("deck", [0., half, 0., half]);
    let movement = w.move_character("rider", [0.; 3]).unwrap();
    assert!(movement.grounded);
    let p = w.position("rider").unwrap();
    assert!(p[0].abs() < 0.001 && (p[2] + 1.).abs() < 0.001, "{p:?}");
    assert_eq!(w.entity(w.key("rider").unwrap()).unwrap().rotation, facing);
}

#[test]
fn ceiling_blocks_vertical_carry() {
    let mut game = scene(true, false);
    let w = &mut game.world;
    land(w);
    let roof: Entity = serde_json::from_value(json!({"id":"roof","position":[0.,1.55,0.],
        "scale":[4.,0.1,3.],"body":{"kind":"fixed"}}))
    .unwrap();
    w.spawn(roof).unwrap();
    w.set_position("deck", [0., 1., 0.]);
    let m = w.move_character("rider", [0.; 3]).unwrap();
    assert!(
        m.hits > 0 && m.translation[1] > 0.2 && w.position("rider").unwrap()[1] <= 1.0,
        "{m:?}"
    );
}
