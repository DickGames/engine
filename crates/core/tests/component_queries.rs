use engine_core::{Component, Contact, Entity, GameLogic, Input, Runtime, World};
use serde_json::json;

#[derive(Default)]
struct CountEnemies;
impl GameLogic for CountEnemies {
    fn fixed_update(&mut self, w: &mut World, _: Input, _: &[Contact]) {
        w.hud.score = w
            .query(&[Component::Asset, Component::Custom("enemy")])
            .count() as i32;
    }
}

#[test]
fn intersections_follow_authoring_component_edits_and_entity_lifetime() {
    let source = json!({"version":1,"entities":[
        {"id":"guard","shape":"mesh","asset":"guard.glb","components":{"enemy":null},"animator":{
            "initial":"idle","states":{"idle":{"clip":"Idle"}}}},
        {"id":"tree","shape":"mesh","asset":"tree.glb","lod":{"asset":"distant-tree.glb","distance":20}},
        {"id":"animated","shape":"mesh","asset":"spoon.glb","animation":"spin"},
        {"id":"trigger","components":{"enemy":true}}
    ]});
    let mut game = Runtime::<CountEnemies>::from_json(&source.to_string()).unwrap();
    assert_eq!(game.world.query(&[]).count(), 4);
    assert_eq!(game.world.query(&[Component::Body]).count(), 0);
    assert_eq!(game.world.query(&[Component::Custom("health")]).count(), 0);
    assert_eq!(
        game.world
            .query(&[Component::Lod, Component::Asset])
            .next()
            .unwrap()
            .1
            .id,
        "tree"
    );
    assert_eq!(
        game.world
            .query(&[Component::Animation])
            .next()
            .unwrap()
            .1
            .id,
        "animated"
    );
    let original = game
        .world
        .query(&[Component::Animator, Component::Custom("enemy")])
        .next()
        .unwrap()
        .0;
    game.step_fixed(Input::default());
    assert_eq!(game.world.hud.score, 1);
    game.world
        .components_mut("tree")
        .unwrap()
        .insert("enemy".into(), json!(true));
    game.step_fixed(Input::default());
    assert_eq!(game.world.hud.score, 2);
    game.world.remove("guard");
    let replacement = game.world.spawn(Entity::new("guard")).unwrap();
    assert!(game.world.entity(original).is_none());
    assert!(game.world.query(&[Component::Animator]).next().is_none());
    assert_eq!(
        game.world
            .query(&[])
            .find(|(_, e)| e.id == "guard")
            .unwrap()
            .0,
        replacement
    );
    game.replace_scene(&source.to_string()).unwrap();
    assert!(game.world.entity(replacement).is_none());
    assert_eq!(game.world.query(&[Component::Animator]).count(), 1);
}

#[test]
#[cfg(feature = "physics")]
fn body_queries_include_sensors_and_exclude_visual_children() {
    let game = Runtime::<CountEnemies>::from_json(
        r#"{"version":1,"entities":[
        {"id":"plate","body":{"kind":"fixed","sensor":true},"components":{"activator":true}},
        {"id":"lamp","parent":"plate","components":{"activator":true}},
        {"id":"crate","body":{"kind":"dynamic"}}
    ]}"#,
    )
    .unwrap();
    assert_eq!(game.world.query(&[Component::Body]).count(), 2);
    let (key, entity) = game
        .world
        .query(&[Component::Body, Component::Custom("activator")])
        .next()
        .unwrap();
    assert_eq!(entity.id, "plate");
    assert_eq!(game.world.key("plate"), Some(key));
}
