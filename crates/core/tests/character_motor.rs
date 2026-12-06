#![cfg(feature = "physics")]
use engine_core::{CharacterMotor, Contact, GameLogic, Input, Runtime, World};
use serde_json::{json, Value};

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}
fn level(extra: Vec<Value>) -> Runtime<Rules> {
    let mut entities = vec![
        json!({"id":"hero","position":[0,0.51,0],"scale":[0.4,1,0.4],"body":{"kind":"kinematic","character":{"snap_distance":0.12}}}),
        json!({"id":"floor","position":[0,-0.1,0],"scale":[20,0.2,10],"body":{"kind":"fixed"}}),
    ];
    entities.extend(extra);
    Runtime::from_json(&json!({"version":1, "entities":entities}).to_string()).unwrap()
}
fn tick(m: &mut CharacterMotor, r: &mut Runtime<Rules>, x: f32, held: bool) -> f32 {
    m.step(&mut r.world, "hero", [x, 0.], held).unwrap();
    r.step_fixed(Input::default());
    r.world.position("hero").unwrap()[1]
}

#[test]
fn grounded_jump_preserves_horizontal_speed_and_requires_release_for_next_jump() {
    let mut r = level(vec![]);
    let mut motor = CharacterMotor::default();
    let mut peak: f32 = 0.;
    for tick_index in 0..120 {
        let y = tick(&mut motor, &mut r, 1., true);
        peak = peak.max(y);
        if tick_index > 75 {
            assert!(y < 0.53, "held jump repeated: {y}");
        }
    }
    assert!((1.72..1.84).contains(&peak), "{peak}");
    assert!((r.world.position("hero").unwrap()[0] - 2.).abs() < 0.02);
    tick(&mut motor, &mut r, 0., false);
    assert!(tick(&mut motor, &mut r, 0., true) > 0.58);
    tick(&mut motor, &mut r, 0., false);
    let v = motor.vertical_speed();
    tick(&mut motor, &mut r, 0., true);
    assert!(motor.vertical_speed() < v, "midair jump reset velocity");
}

#[test]
fn ceiling_stops_ascent_and_removed_ground_cannot_launch() {
    let mut r = level(vec![
        json!({"id":"ceiling","position":[0,1.4,0],"scale":[3,0.2,3],"body":{"kind":"fixed"}}),
    ]);
    let mut motor = CharacterMotor::default();
    let mut reached = false;
    for _ in 0..100 {
        let y = tick(&mut motor, &mut r, 0., true);
        assert!(y < 0.802);
        reached |= y > 0.77 && motor.vertical_speed() == 0.;
    }
    assert!(reached);
    tick(&mut motor, &mut r, 0., false);
    r.world.remove("floor");
    let before = r.world.position("hero").unwrap()[1];
    assert!(tick(&mut motor, &mut r, 0., true) < before);
    assert!(motor.vertical_speed() < 0.);
}

#[test]
fn contact_impulses_move_a_dynamic_crate_only_when_enabled() {
    for (mass, should_move) in [(0., false), (10., true)] {
        let mut r = level(vec![
            json!({"id":"crate","position":[1,0.4,0],"scale":[0.8,0.8,0.8],"body":{"kind":"dynamic","lock_rotation":true}}),
        ]);
        let mut motor = CharacterMotor::default();
        motor.push_mass = mass;
        for _ in 0..70 {
            tick(&mut motor, &mut r, 2., false);
        }
        let x = r.world.position("crate").unwrap()[0];
        if should_move {
            assert!(x > 2., "enabled: {x}");
        } else {
            assert!((x - 1.).abs() < 0.025, "disabled: {x}");
        }
    }
}

#[test]
fn locomotion_graph_uses_resolved_motion_for_walls_jumps_and_landing() {
    use engine_core::{LocomotionAnimator, LocomotionPhase::*};
    let mut r = level(vec![
        json!({"id":"wall","position":[1,1,0],"scale":[0.2,3,3],"body":{"kind":"fixed"}}),
        json!({"id":"skin","parent":"hero","shape":"mesh","asset":"actor.glb","animator":{
        "initial":"idle","fade":0.05,"states":{
            "idle":{"clip":"Idle"},"walk":{"clip":"Walk"},"takeoff":{"clip":"Jump"},
            "fall":{"clip":"Fall"},"land":{"clip":"Land","looping":false}
        }}}),
    ]);
    let mut motor = CharacterMotor::default();
    let mut animator = LocomotionAnimator::default();
    let mut sample = |x, jump| {
        let motion = motor.step(&mut r.world, "hero", [x, 0.], jump).unwrap();
        let phase = animator.apply(&mut r.world, "skin", motion).unwrap();
        assert_eq!(r.world.animation_state("skin"), Some(phase.state()));
        r.step_fixed(Input::default());
        phase
    };
    assert_eq!(sample(0., false), Idle);
    assert_eq!(sample(2., false), Walk);
    for _ in 0..40 {
        sample(2., false);
    }
    assert_eq!(sample(2., false), Idle);
    assert_eq!(sample(0., true), Takeoff);
    let phases: Vec<_> = (0..90).map(|_| sample(0., false)).collect();
    let mut sequence = phases.clone();
    sequence.dedup();
    assert_eq!(sequence, [Takeoff, Fall, Land, Idle]);
    assert_eq!(phases.iter().filter(|phase| **phase == Land).count(), 8);
}

#[test]
fn checkpoint_resumes_midair_on_a_new_key_and_preserves_jump_edges() {
    let mut first = level(vec![]);
    let mut motor = CharacterMotor::default();
    for _ in 0..10 {
        tick(&mut motor, &mut first, 1., true);
    }
    let state = motor.checkpoint(&first.world, "hero").unwrap();
    assert!(state.vertical_speed > 0. && state.jump_held);
    let position = first.world.position("hero").unwrap();
    let mut second = level(vec![]);
    assert_ne!(first.world.key("hero"), second.world.key("hero"));
    second.world.set_position("hero", position);
    let mut resumed = CharacterMotor::default();
    resumed.restore(&second.world, "hero", state).unwrap();
    for _ in 0..100 {
        let expected = tick(&mut motor, &mut first, 1., true);
        assert_eq!(expected, tick(&mut resumed, &mut second, 1., true));
    }

    let held = resumed.checkpoint(&second.world, "hero").unwrap();
    assert_eq!(held.vertical_speed, 0.);
    let mut grounded = CharacterMotor::default();
    grounded.restore(&second.world, "hero", held).unwrap();
    let invalid = engine_core::CharacterMotorState {
        vertical_speed: f32::NAN,
        ..held
    };
    assert!(grounded.restore(&second.world, "hero", invalid).is_err());
    assert!(grounded.restore(&second.world, "floor", held).is_err());
    assert_eq!(grounded.checkpoint(&second.world, "hero").unwrap(), held);
    assert!(tick(&mut grounded, &mut second, 0., true) < 0.53);
    tick(&mut grounded, &mut second, 0., false);
    assert!(tick(&mut grounded, &mut second, 0., true) > 0.58);
}

#[test]
fn dynamic_checkpoint_resumes_translation_and_spin_and_rejects_bad_data_atomically() {
    use engine_core::DynamicBodyState;
    let crate_entity = json!({"id":"crate","body":{"kind":"dynamic","lock_rotation":false}});
    let mut first = level(vec![crate_entity.clone()]);
    let initial = DynamicBodyState {
        position: [4., 5., 0.],
        rotation: [0., 0., 0., 1.],
        linear_velocity: [1., 2., 0.],
        angular_velocity: [0., 0., 2.],
    };
    first.world.restore_dynamic_body("crate", initial).unwrap();
    first.step_fixed(Input::default());
    let state = first.world.dynamic_body_state("crate").unwrap();
    assert_ne!(state.position, initial.position);
    assert_ne!(state.rotation, initial.rotation);
    let mut second = level(vec![crate_entity]);
    let decoded = serde_json::from_value(serde_json::to_value(state).unwrap()).unwrap();
    second.world.restore_dynamic_body("crate", decoded).unwrap();
    let before = second.world.dynamic_body_state("crate").unwrap();
    for invalid in [
        DynamicBodyState {
            rotation: [0.; 4],
            ..initial
        },
        DynamicBodyState {
            position: [f32::INFINITY; 3],
            ..initial
        },
        DynamicBodyState {
            linear_velocity: [f32::NAN; 3],
            ..initial
        },
        DynamicBodyState {
            angular_velocity: [f32::NAN; 3],
            ..initial
        },
    ] {
        assert!(second.world.restore_dynamic_body("crate", invalid).is_err());
        assert_eq!(second.world.dynamic_body_state("crate").unwrap(), before);
    }
    for id in ["floor", "hero", "absent"] {
        assert!(second.world.dynamic_body_state(id).is_err());
        assert!(second.world.restore_dynamic_body(id, initial).is_err());
    }
    for _ in 0..10 {
        first.step_fixed(Input::default());
        second.step_fixed(Input::default());
    }
    let a = first.world.dynamic_body_state("crate").unwrap();
    let b = second.world.dynamic_body_state("crate").unwrap();
    for (a, b) in a
        .position
        .into_iter()
        .chain(a.rotation)
        .chain(a.linear_velocity)
        .chain(a.angular_velocity)
        .zip(
            b.position
                .into_iter()
                .chain(b.rotation)
                .chain(b.linear_velocity)
                .chain(b.angular_velocity),
        )
    {
        assert!((a - b).abs() < 1e-5);
    }
}

#[test]
fn support_probe_tracks_current_pose_and_ignores_sensors_and_removed_floors() {
    let mut r = level(vec![json!({"id":"sensor","position":[0,-0.1,0],
        "scale":[20,0.2,10],"body":{"kind":"fixed","sensor":true}})]);
    let w = &mut r.world;
    assert_eq!(w.character_on_floor("missing"), None);
    assert_eq!(w.character_on_floor("floor"), None);
    assert_eq!(w.character_on_floor("hero"), Some(true));
    w.set_position("hero", [0., 2., 0.]);
    assert_eq!(w.character_on_floor("hero"), Some(false));
    w.set_position("hero", [0., 0.51, 0.]);
    assert_eq!(w.character_on_floor("hero"), Some(true));
    w.remove("floor");
    assert_eq!(w.character_on_floor("hero"), Some(false));
}

#[test]
fn descending_past_a_tread_edge_snaps_to_the_next_surface() {
    // At the end of this step the rear of the box clears the high tread
    // by about 2 mm. A near miss must not hide the lower support.
    let mut r = Runtime::<Rules>::from_json(&json!({
        "version":1,"entities":[
            {"id":"hero","position":[1.6453213,1.714,-0.5],"scale":[0.36,1.4,0.36],
             "body":{"kind":"kinematic","character":{"step_height":0.22,"step_width":0.09,
                "max_slope_degrees":40,"snap_distance":0.24,"move_with_platform":true}}},
            {"id":"high","position":[1.9555556,0.5,0],"scale":[0.35555556,1,4],"body":{"kind":"fixed"}},
            {"id":"low","position":[1.6,0.41666667,0],"scale":[0.35555556,0.83333333,4],"body":{"kind":"fixed"}}
        ]
    }).to_string()).unwrap();
    let w = &mut r.world;
    assert_eq!(w.character_on_floor("hero"), Some(true));
    w.move_character("hero", [-0.05, -0.015, 0.]).unwrap();
    let [x, y, _] = w.position("hero").unwrap();
    assert!(x + 0.18 < 1.7777778 && (y - 1.5473).abs() < 0.005, "{x}, {y}");
    assert_eq!(w.character_on_floor("hero"), Some(true));
}
