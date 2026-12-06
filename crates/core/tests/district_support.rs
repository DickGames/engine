#![cfg(feature = "physics")]
use engine_core::*;

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

const PAGE: &str = r#"{"version":1,"entities":[
    {"id":"floor","body":{"kind":"fixed"}},
    {"id":"wall","position":[3,0,0],"body":{"kind":"fixed"}},
    {"id":"trigger","body":{"kind":"fixed","sensor":true}},
    {"id":"prop","body":{"kind":"dynamic"}}
]}"#;

#[test]
fn support_is_queryable_without_spawning_game_entities() {
    let mut runtime = Runtime::<Rules>::new(Scene::default()).unwrap();
    let w = &mut runtime.world;
    assert_eq!(w.install_support("west", PAGE).unwrap(), 2);
    assert_eq!(w.stats().entities, 0);
    assert_eq!(w.physics_debug().colliders.len(), 2);
    assert_eq!(
        w.raycast([0., 2., 0.], [0., -1., 0.], 4.).unwrap().0,
        "@support/west/floor"
    );
    assert!(w.spawn(Entity::new("@support/west/floor")).is_err());
    assert!(w.install_support("west", PAGE).is_err());
    assert!(w.remove_support("west"));
    assert!(!w.remove_support("west"));
    assert_eq!(w.stats().bodies, 0);
    assert!(w.raycast([0., 2., 0.], [0., -1., 0.], 4.).is_none());
}

#[test]
fn invalid_pages_cannot_partially_replace_live_support() {
    let mut runtime = Runtime::<Rules>::new(Scene::default()).unwrap();
    let w = &mut runtime.world;
    w.install_support("west", PAGE).unwrap();
    w.spawn(Entity::new("@support/east/wall")).unwrap();
    assert!(w.install_support("east", PAGE).is_err());
    assert!(w.install_support("bad/id", PAGE).is_err());
    assert!(w
        .install_support("empty", r#"{"version":1,"entities":[]}"#)
        .is_err());
    assert_eq!(w.stats().bodies, 2);
    assert!(w.remove("@support/east/wall"));
    w.install_support("east", PAGE).unwrap();
    assert_eq!(w.stats().bodies, 4);
    assert!(w.remove_support("west"));
    assert_eq!(
        w.raycast([0., 2., 0.], [0., -1., 0.], 4.).unwrap().0,
        "@support/east/floor"
    );
}

#[test]
fn camera_observes_streamed_solids_before_and_after_eviction() {
    let mut runtime = Runtime::<Rules>::new(Scene::default()).unwrap();
    let w = &mut runtime.world;
    let mut actor = Entity::new("actor");
    actor.position = [0., 0., -2.];
    w.spawn(actor).unwrap();
    assert!(w.follow_camera_collision("actor", [0., 0., 4.], [0.; 3], 0.1, 1));
    w.install_support("west", PAGE).unwrap();
    assert!(w.presentation_camera(0.5).eye[2] < -0.5);
    assert!(w.remove_support("west"));
    assert!(w.presentation_camera(0.5).eye[2] > 1.9);
}

#[test]
fn static_draws_flatten_parent_transforms_and_reject_live_actors() {
    let scene = r#"{"version":1,"entities":[
        {"id":"root","position":[4,0,0]},
        {"id":"child","parent":"root","position":[1,2,3]}
    ]}"#;
    let draws: Vec<serde_json::Value> =
        serde_json::from_str(&World::static_draws(scene).unwrap()).unwrap();
    let child = draws.iter().find(|e| e["id"] == "child").unwrap();
    assert_eq!(child["position"], serde_json::json!([5.0,2.0,3.0]));
    assert!(World::static_draws(PAGE).is_err());
}
