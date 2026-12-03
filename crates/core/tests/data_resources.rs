use engine_core::{Contact, GameLogic, Input, Runtime, Scene, World};
use serde::Deserialize;

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

#[derive(Debug, Deserialize)]
struct Patrol<'a> {
    route: &'a str,
    speed: f32,
}

#[test]
fn resources_are_shared_versioned_and_scoped_to_the_active_level() {
    let scene = Scene::parse(r#"{"version":1,"resources":{"guards/patrol":{"version":2,"data":{"route":"tower","speed":1.5}}}}"#).unwrap();
    let table = scene.resources.clone();
    let mut game = Runtime::<Rules>::new(scene).unwrap();
    assert!(std::ptr::eq(
        &table["guards/patrol"],
        game.world.resource("guards/patrol").unwrap()
    ));
    let patrol: Patrol = game.world.read_resource("guards/patrol", 2).unwrap();
    assert_eq!((patrol.route, patrol.speed), ("tower", 1.5));
    assert!(game
        .world
        .read_resource::<Patrol>("guards/patrol", 3)
        .unwrap_err()
        .contains("expected version 3, found 2"));
    assert!(game
        .world
        .read_resource::<u32>("guards/patrol", 2)
        .unwrap_err()
        .contains("guards/patrol"));
    game.reset();
    assert!(std::ptr::eq(
        &table["guards/patrol"],
        game.world.resource("guards/patrol").unwrap()
    ));
    game.replace_scene(r#"{"version":1}"#).unwrap();
    assert!(game
        .world
        .read_resource::<Patrol>("guards/patrol", 2)
        .unwrap_err()
        .contains("missing resource"));
}

#[test]
fn invalid_authored_resource_is_rejected_before_world_creation() {
    for invalid in [
        r#"{"v":{"version":0,"data":1}}"#,
        r#"{" ":{"version":1,"data":1}}"#,
        r#"{"v":{"version":1}}"#,
        r#"{"v":{"data":1}}"#,
        r#"{"v":{"version":1,"data":1,"other":2}}"#,
    ] {
        assert!(
            Scene::parse(&format!(r#"{{"version":1,"resources":{invalid}}}"#)).is_err(),
            "{invalid}"
        );
    }
}
