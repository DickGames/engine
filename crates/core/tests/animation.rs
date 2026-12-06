use engine_core::{Contact, GameLogic, Input, Runtime, Scene, World};
use serde_json::{json, Value};

#[derive(Default)]
struct Game;
impl GameLogic for Game {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

fn actor() -> Value {
    json!({"id":"body","shape":"mesh","asset":"actor.glb","animator":{
        "initial":"idle","fade":1,
        "states":{"idle":{"clip":"Idle"},"walk":{"clip":"Walk","speed":2},"signal":{"clip":"Wave","looping":false}},
        "transitions":[{"from":"idle","to":"walk","fade":0.5}]
    }})
}

fn layers(game: &Runtime<Game>, id: &str) -> Value {
    let frame: Value = serde_json::from_str(&game.frame_json()).unwrap();
    frame["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == id)
        .unwrap()["animation_layers"]
        .clone()
}

fn advance(game: &mut Runtime<Game>, ticks: u32) {
    for _ in 0..ticks {
        game.step_fixed(Default::default());
    }
}

#[test]
fn interrupted_graph_preserves_contributions_and_repeated_commands_preserve_phase() {
    let mut game =
        Runtime::<Game>::from_json(&json!({"version":1,"entities":[actor()]}).to_string()).unwrap();
    advance(&mut game, 60);
    game.world.set_animation_state("body", "walk").unwrap();
    advance(&mut game, 15);
    let half = layers(&game, "body");
    assert_eq!(
        half,
        json!([{"clip":"Idle","time":1.25,"weight":0.5,"looping":true},
                           {"clip":"Walk","time":0.5,"weight":0.5,"looping":true}])
    );
    game.world.set_animation_state("body", "walk").unwrap();
    game.world.set_animation_state("body", "signal").unwrap();
    assert_eq!(layers(&game, "body"), half);
    advance(&mut game, 30);
    let mixed = layers(&game, "body");
    assert_eq!(
        mixed,
        json!([{"clip":"Idle","time":1.75,"weight":0.25,"looping":true},
                            {"clip":"Walk","time":1.5,"weight":0.25,"looping":true},
                            {"clip":"Wave","time":0.5,"weight":0.5,"looping":false}])
    );
    game.world
        .crossfade_animation("body", "walk", 0.25)
        .unwrap();
    assert_eq!(layers(&game, "body"), mixed);
    advance(&mut game, 15);
    assert_eq!(
        layers(&game, "body"),
        json!([{"clip":"Walk","time":2.,"weight":1.,"looping":true}])
    );
    assert!(game
        .world
        .crossfade_animation("body", "idle", f32::NAN)
        .is_err());
    assert!(game.world.set_animation_state("body", "flying").is_err());
    assert_eq!(game.world.animation_state("body"), Some("walk"));
    game.world
        .crossfade_animation("body", "signal", 0.)
        .unwrap();
    assert_eq!(
        layers(&game, "body"),
        json!([{"clip":"Wave","time":0.,"weight":1.,"looping":false}])
    );
}

#[test]
fn prefab_instances_have_independent_clocks_and_respawn_in_the_initial_state() {
    let mut game = Runtime::<Game>::from_json(
        &json!({"version":1,"prefab_library":{"pilot":[actor()]}}).to_string(),
    )
    .unwrap();
    let first = game
        .world
        .instantiate("pilot", "a", Default::default())
        .unwrap();
    advance(&mut game, 30);
    game.world
        .instantiate("pilot", "b", Default::default())
        .unwrap();
    game.world
        .crossfade_animation("a/body", "signal", 0.)
        .unwrap();
    advance(&mut game, 15);
    assert_eq!(game.world.animation_state("a/body"), Some("signal"));
    assert_eq!(game.world.animation_state("b/body"), Some("idle"));
    game.world.remove_instance(first);
    assert_eq!(game.world.animation_state("a/body"), None);
    game.world
        .instantiate("pilot", "a", Default::default())
        .unwrap();
    assert_eq!(layers(&game, "a/body")[0]["time"], 0.);
    assert_eq!(layers(&game, "b/body")[0]["time"], 0.25);
}

#[test]
fn malformed_state_references_speeds_and_ambiguous_authoring_fail_on_load() {
    for (path, value) in [
        ("/animator/initial", json!("bad")),
        ("/animator/fade", json!(-1)),
        ("/animator/states/walk/speed", json!(-1)),
        ("/animator/states/walk/clip", json!(" ")),
        ("/animator/transitions/0/to", json!("bad")),
        ("/shape", json!("box")),
    ] {
        let mut entity = actor();
        *entity.pointer_mut(path).unwrap() = value;
        assert!(
            Scene::parse(&json!({"version":1,"entities":[entity]}).to_string()).is_err(),
            "{path}"
        );
    }
    let mut entity = actor();
    entity["animation"] = json!("Idle");
    assert!(Scene::parse(&json!({"version":1,"entities":[entity]}).to_string()).is_err());
}

#[test]
fn carrier_motion_and_respawn_do_not_create_false_locomotion_transitions() {
    use engine_core::{CharacterMotion, LocomotionAnimator, LocomotionPhase::*};
    let mut actor = actor();
    for key in ["takeoff", "land", "fall"] {
        actor["animator"]["states"][key] = json!({"clip":key});
    }
    let mut game =
        Runtime::<Game>::from_json(&json!({"version":1,"entities":[actor]}).to_string()).unwrap();
    let mut driver = LocomotionAnimator::default();
    let ride = CharacterMotion {
        translation: [0.3, 0.5, 0.],
        support_translation: [0.3, 0.5, 0.],
        grounded: true,
        hits: 0,
    };
    assert_eq!(driver.apply(&mut game.world, "body", ride).unwrap(), Idle);
    let airborne = CharacterMotion {
        translation: [0., -0.1, 0.],
        support_translation: [0.; 3],
        grounded: false,
        ..ride
    };
    assert_eq!(
        driver.apply(&mut game.world, "body", airborne).unwrap(),
        Fall
    );
    let reborn = game.world.get("body").unwrap().clone();
    assert!(game.world.remove("body"));
    game.world.spawn(reborn).unwrap();
    assert_eq!(driver.apply(&mut game.world, "body", ride).unwrap(), Idle);
}

#[test]
fn manual_clip_interpolates_committed_ticks_in_both_directions_then_holds() {
    let mut body = actor();
    body["animator"]["states"]["idle"]["speed"] = json!(0);
    let mut game =
        Runtime::<Game>::from_json(&json!({"version":1,"entities":[body]}).to_string()).unwrap();
    let displayed = |g: &Runtime<Game>| {
        let frame: Value = serde_json::from_str(&g.render_frame_json()).unwrap();
        frame["entities"][0]["animation_layers"][0]["time"]
            .as_f64()
            .unwrap()
    };
    game.world.seek_animation("body", 0.2).unwrap();
    game.step(1.5 / 60., Input::default());
    game.world.seek_animation("body", 0.4).unwrap();
    game.world.seek_animation("body", 0.8).unwrap();
    assert!((displayed(&game) - 0.5).abs() < 1e-5);
    assert!((layers(&game, "body")[0]["time"].as_f64().unwrap() - 0.8).abs() < 1e-5);
    game.step(1. / 60., Input::default());
    game.world.seek_animation("body", 0.).unwrap();
    assert!((displayed(&game) - 0.4).abs() < 1e-5);
    game.step(1. / 60., Input::default());
    assert_eq!(displayed(&game), 0.);
    for t in [-1., f32::NAN, f32::INFINITY] {
        assert!(game.world.seek_animation("body", t).is_err());
    }
    game.world.set_animation_state("body", "walk").unwrap();
    assert!(game.world.seek_animation("body", 1.).is_err());
    assert!(game.world.seek_animation("missing", 0.).is_err());
}
