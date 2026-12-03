use engine_core::{Contact, GameLogic, Input, PrefabPose, Runtime, World};

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _world: &mut World, _input: Input, _contacts: &[Contact]) {}
}

#[test]
fn instances_have_scoped_links_and_handles_and_fail_atomically() {
    let mut r = Runtime::<Rules>::from_json(
        r#"{"version":1,"prefab_library":{"door":[
      {"id":"lamp","parent":"root","position":[0,2,0]},
      {"id":"root","position":[1,0,0],"components":{"links":[{"$entity":"lamp"}]}}
    ]}}"#,
    )
    .unwrap();
    let pose = PrefabPose {
        position: [5., 0., 0.],
        rotation: [0., 1., 0., 0.],
        scale: 2.,
    };
    let a = r.world.instantiate("door", "a", pose).unwrap();
    let b = r
        .world
        .instantiate("door", "b", Default::default())
        .unwrap();
    assert_eq!(r.world.position("a/root").unwrap(), [3., 0., 0.]);
    assert_eq!(
        r.world.get("a/root").unwrap().components["links"][0],
        "a/lamp"
    );
    assert_eq!(
        r.world.get("b/lamp").unwrap().parent.as_deref(),
        Some("b/root")
    );
    // Duplicate is the second template entry: no earlier entry may leak.
    r.world.remove("a/lamp");
    assert!(r.world.instantiate("door", "a", pose).is_err());
    assert!(r.world.get("a/lamp").is_none());
    r.world.remove_instance(a);
    assert_eq!(r.world.stats().entities, 2);
    r.reset();
    let new = r.world.instantiate("door", "b", pose).unwrap();
    r.world.remove_instance(b);
    assert_eq!(r.world.stats().entities, 2);
    r.world.remove_instance(new);
    assert_eq!(r.world.stats().entities, 0);
}
