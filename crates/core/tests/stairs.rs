#![cfg(feature = "physics")]
use engine_core::{Contact, GameLogic, Input, Runtime, World};
use serde_json::{json, Value};

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}
fn box_body(id: &str, pos: [f32; 3], size: [f32; 3]) -> Value {
    json!({"id":id,"position":pos,"scale":size,"body":{"kind":"fixed"}})
}
fn level(settings: Option<Value>, props: Vec<Value>) -> Runtime<Rules> {
    level_with_hero(settings, props, None, 1.)
}
fn level_with_hero(
    settings: Option<Value>,
    props: Vec<Value>,
    collider: Option<Value>,
    height: f32,
) -> Runtime<Rules> {
    let mut hero = json!({"id":"hero","position":[0.,0.505,0.],"scale":[0.36,1.,0.36],"body":{"kind":"kinematic"}});
    hero["scale"][1] = json!(height);
    hero["position"][1] = json!(height / 2. + 0.008);
    if let Some(c) = collider {
        hero["body"]["colliders"] = json!([c]);
    }
    if let Some(s) = settings {
        hero["body"]["character"] = s;
    }
    let mut entities = vec![hero, box_body("floor", [0., -0.1, 0.], [20., 0.2, 6.])];
    entities.extend(props);
    Runtime::from_json(&json!({"version":1,"gravity":[0,0,0],"entities":entities}).to_string())
        .unwrap()
}
fn walk(game: &mut Runtime<Rules>, x: f32, ticks: usize) -> [f32; 3] {
    for _ in 0..ticks {
        game.world.move_character("hero", [x, -0.02, 0.]).unwrap();
        game.step_fixed(Input::default());
    }
    game.world.position("hero").unwrap()
}
#[test]
fn climbed_staircase_descends_one_tread_at_a_time_and_stops_at_tall_wall() {
    let mut steps = Vec::new();
    for n in 1..=4 {
        let h = 0.2 * n as f32;
        steps.push(box_body(
            &format!("stair-{n}"),
            [0.8 + (n - 1) as f32 * 0.7, h / 2., 0.],
            [0.7, h, 3.],
        ));
    }
    steps.push(box_body("wall", [3.4, 1., 0.], [0.4, 2., 3.]));
    let mut old = level(None, steps.clone());
    let mut game = level(
        Some(json!({"step_height":0.24,"step_width":0.2,"snap_distance":0.24})),
        steps,
    );
    assert!(walk(&mut old, 0.04, 100)[0] < 0.4);
    let top = walk(&mut game, 0.04, 100);
    assert!(
        (2.95..3.1).contains(&top[0]) && (1.28..1.34).contains(&top[1]),
        "{top:?}"
    );
    let mut seen = [false; 5];
    let mut prev = top[1];
    for _ in 0..95 {
        let [_, y, _] = walk(&mut game, -0.04, 1);
        assert!(prev - y < 0.23, "unexpected drop from {prev} to {y}");
        seen[((y - 0.505) / 0.2).round().clamp(0., 4.) as usize] = true;
        prev = y;
    }
    assert_eq!(seen, [true; 5]);
    assert!((0.49..0.53).contains(&prev));
}
#[test]
fn slope_limit_accepts_gentle_ramp_and_blocks_steep_climb() {
    fn travel(angle: f32, limit: f32) -> [f32; 3] {
        let t = angle.to_radians();
        let mut ramp = box_body(
            "ramp",
            [
                0.4 + 1.5 * t.cos() + 0.1 * t.sin(),
                1.5 * t.sin() - 0.1 * t.cos(),
                0.,
            ],
            [3., 0.2, 2.],
        );
        ramp["rotation"] = json!([0., 0., (t * 0.5).sin(), (t * 0.5).cos()]);
        let mut game = level(Some(json!({"max_slope_degrees":limit})), vec![ramp]);
        walk(&mut game, 0.05, 60)
    }
    let gentle = travel(20., 30.);
    assert!(gentle[0] > 1.8 && gentle[1] > 1.0, "{gentle:?}");
    let steep = travel(50., 30.);
    assert!(steep[0] < 0.55 && steep[1] < 0.65, "{steep:?}");
}
#[test]
fn rejects_invalid_character_configuration() {
    for body in [
        json!({"kind":"dynamic","character":{}}),
        json!({"kind":"kinematic","sensor":true,"character":{}}),
        json!({"kind":"kinematic","character":{"max_slope_degrees":90}}),
        json!({"kind":"kinematic","character":{"step_width":0}}),
    ] {
        assert!(Runtime::<Rules>::from_json(
            &json!({"version":1,"entities":[{"id":"hero","body":body}]}).to_string()
        )
        .is_err());
    }
}

#[test]
fn residential_flight_keeps_feet_on_narrow_treads_during_descent() {
    let depth = 6.4 / 18.;
    let mut props = vec![box_body("landing", [8.4, 1.5, 0.], [4., 3., 4.])];
    for i in 0..18 {
        let top = (i + 1) as f32 / 6.;
        props.push(box_body(
            &format!("step{i}"),
            [(i as f32 + 0.5) * depth, top / 2., 0.],
            [depth, top, 4.],
        ));
    }
    let mut game = level_with_hero(
        Some(
            json!({"step_height":0.22,"step_width":0.09,"max_slope_degrees":40,"snap_distance":0.24,"move_with_platform":true}),
        ),
        props,
        None,
        1.4,
    );
    game.world.set_position("hero", [8.5, 3.714, 0.]);
    for _ in 0..200 {
        game.world
            .move_character("hero", [-0.05, -0.015, 0.])
            .unwrap();
        game.step_fixed(Input::default());
        let [x, y, _] = game.world.position("hero").unwrap();
        let tread = (((x + 0.18) / depth).ceil().clamp(0., 18.)) / 6.;
        assert!(
            (y - tread - 0.714).abs() < 0.19,
            "x={x} y={y} tread={tread}"
        );
    }
    assert!((game.world.position("hero").unwrap()[1] - 0.714).abs() < 0.02);
}

#[test]
fn capsule_steps_onto_low_tread_and_requires_overhead_clearance() {
    let travel = |ceiling| {
        let mut props = vec![box_body("tread", [1.2, 0.09, 0.], [1.6, 0.18, 2.])];
        if ceiling {
            props.push(box_body("ceiling", [1., 1.12, 0.], [2., 0.08, 2.]));
        }
        let mut game = level_with_hero(
            Some(json!({"step_height":0.24,"step_width":0.15})),
            props,
            Some(json!({"shape":"capsule","radius":0.18,"height":1.})),
            1.,
        );
        walk(&mut game, 0.04, 35)
    };
    let clear = travel(false);
    assert!(clear[0] > 0.85 && clear[1] > 0.66, "{clear:?}");
    let blocked = travel(true);
    assert!(blocked[0] < 0.5 && blocked[1] < 0.6, "{blocked:?}");
}
#[test]
fn snap_needs_initial_support_and_an_in_range_landing() {
    let mut game = level(
        Some(json!({"snap_distance":0.24})),
        vec![box_body("ledge", [0., 0.25, 0.], [1., 0.5, 1.])],
    );
    game.world.set_position("hero", [0., 1.01, 0.]);
    let edge = game.world.move_character("hero", [1., -0.005, 0.]).unwrap();
    assert!(edge.translation[1] > -0.03, "{edge:?}");
    game.world.set_position("hero", [1.5, 0.66, 0.]);
    let air = game
        .world
        .move_character("hero", [0.01, -0.005, 0.])
        .unwrap();
    assert!((air.translation[1] + 0.005).abs() < 0.001, "{air:?}");
}
