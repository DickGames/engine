#![cfg(feature = "physics")]
use engine_core::{Contact, GameLogic, Input, Runtime, World};

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

fn scene() -> Runtime<Rules> {
    Runtime::from_json(r#"{"version":1,"entities":[
        {"id":"door","body":{"kind":"kinematic","collision_layers":1,"collision_mask":2,
          "colliders":[{"shape":"box","size":[2,2.8,0.1],"position":[0,1.4,0]},
                       {"shape":"box","size":[0.06,0.43,0.08],"position":[-0.86,1.26,0.09]}]}},
        {"id":"visitor","position":[0,1,2],"body":{"kind":"kinematic","collision_layers":2,"collision_mask":1,
          "colliders":[{"shape":"capsule","radius":0.25,"height":1.8}]}},
        {"id":"sensor","body":{"kind":"kinematic","sensor":true,"collision_layers":2}},
        {"id":"decor","position":[1,1,0],"body":{"kind":"fixed","collision_layers":4}},
        {"id":"floor","position":[0,-0.5,0],"scale":[12,1,12],"body":{"kind":"fixed","collision_layers":2}}
    ]}"#).unwrap()
}

#[test]
fn passage_and_closing_are_checked_between_endpoints_in_the_same_tick() {
    let mut r = scene();
    let w = &mut r.world;
    assert!(!w.try_move_kinematic("visitor", [0., 1., -2.]).unwrap());
    assert_eq!(w.position("visitor"), Some([0., 1., 2.]));
    assert!(w.try_move_kinematic("door", [2.1, 0., 0.]).unwrap());
    assert!(w.try_move_kinematic("visitor", [0., 1., 0.]).unwrap());
    assert!(!w.try_move_kinematic("door", [-2.1, 0., 0.]).unwrap());
    assert_eq!(w.position("door"), Some([2.1, 0., 0.]));
    assert!(w.try_move_kinematic("visitor", [0., 1., -2.]).unwrap());
    assert!(w.try_move_kinematic("door", [0.; 3]).unwrap());
    assert!(!w.try_move_kinematic("visitor", [0., 1., 2.]).unwrap());
}

#[test]
fn invalid_moves_do_not_change_the_world() {
    let mut r = scene();
    let w = &mut r.world;
    for id in ["missing", "sensor", "decor"] {
        assert!(w.try_move_kinematic(id, [1.; 3]).is_err());
    }
    assert!(w.try_move_kinematic("door", [f32::NAN; 3]).is_err());
    assert_eq!(w.position("door"), Some([0.; 3]));
}

#[test]
fn handle_alone_can_block_and_existing_contacts_can_separate() {
    let mut r = scene();
    let w = &mut r.world;
    // The capsule clears the panel (0.05 + 0.25) but intersects the pull
    // (0.13 + 0.25) along the path. Neither endpoint overlaps.
    assert!(w.set_position("visitor", [0., 1., 0.34]));
    assert!(!w.try_move_kinematic("door", [2.1, 0., 0.]).unwrap());
    assert!(w.set_position("visitor", [-1.24, 1., 0.]));
    assert!(w.try_move_kinematic("door", [2.1, 0., 0.]).unwrap());
}

#[test]
fn closing_clip_can_pause_and_retry_without_advancing_through_a_visitor() {
    let mut r = scene();
    let w = &mut r.world;
    let at = |step: i32| [2.1 * step as f32 / 10., 0., 0.];
    for step in 1..=10 {
        assert!(w.try_move_kinematic("door", at(step)).unwrap());
    }
    assert!(w.try_move_kinematic("visitor", [0., 1., 0.]).unwrap());
    let mut phase = 10;
    while phase > 0 && w.try_move_kinematic("door", at(phase - 1)).unwrap() {
        phase -= 1;
    }
    assert!(phase > 0 && phase < 10);
    assert_eq!(w.position("door"), Some(at(phase)));
    assert!(w.try_move_kinematic("visitor", [0., 1., -2.]).unwrap());
    while phase > 0 {
        assert!(w.try_move_kinematic("door", at(phase - 1)).unwrap());
        phase -= 1;
    }
    assert_eq!(w.position("door"), Some(at(0)));
}
