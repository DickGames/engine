#![cfg(feature = "simulation")]
use engine_physics::*;
fn spawn(world: &mut Physics, id: &str, x: f32) {
    let def = Body {
        kind: BodyKind::Dynamic,
        collision_layers: u32::MAX,
        collision_mask: u32::MAX,
        character: None,
        colliders: None,
        sensor: false,
        restitution: 0.,
        friction: 0.5,
        velocity: [0.; 3],
        lock_rotation: false,
        ccd: true,
    };
    world
        .add(BodyInput {
            id,
            body: &def,
            position: [x, 0., 0.],
            rotation: [0., 0., 0., 1.],
            scale: [1.; 3],
            sphere: false,
        })
        .unwrap();
}
#[test]
fn mass_sleep_restore_and_constraint() {
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "a", 0.);
    spawn(&mut world, "b", 2.);
    world.set_mass("a", Mass::Kilograms(2.)).unwrap();
    world.set_mass("b", Mass::Density(2.)).unwrap();
    let initial = world.dynamic_body_state("a").unwrap();
    world.set_sleeping("a", true).unwrap();
    assert!(world.is_sleeping("a").unwrap());
    world.impulse("a", [4., 0., 0.]).unwrap();
    assert!(!world.is_sleeping("a").unwrap());
    assert_eq!(world.velocity("a").unwrap()[0], 2.);
    let joint = world.attach("a", "b").unwrap();
    for _ in 0..60 {
        world.step(&mut vec![]);
    }
    let x = |id| world.dynamic_body_state(id).unwrap().position[0];
    assert!((x("b") - x("a") - 2.).abs() < 0.01 && x("a") > 0.9);
    assert!(world.detach(joint));
    assert!(!world.detach(joint));
    world.restore_dynamic_body("a", initial).unwrap();
    assert_eq!(world.dynamic_body_state("a").unwrap(), initial);
    assert!(world.impulse("a", [f32::NAN; 3]).is_err());
}

#[test]
fn checkpoint_rewinds_topology_sleep_and_motion() {
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "a", 0.);
    spawn(&mut world, "b", 2.);
    spawn(&mut world, "rest", 10.);
    world.set_sleeping("rest", true).unwrap();
    let link = world.attach("a", "b").unwrap();
    world.impulse("a", [1., 0., 0.]).unwrap();
    world.step(&mut vec![]);
    let saved = world.checkpoint();
    world.step(&mut vec![]);
    let next = world.dynamic_body_state("b").unwrap();
    world.remove("b");
    world.remove("rest");
    spawn(&mut world, "new", 5.);
    world.restore(saved);
    assert!(!world.contains_body("new"));
    assert!(world.is_sleeping("rest").unwrap());
    world.step(&mut vec![]);
    assert_eq!(next, world.dynamic_body_state("b").unwrap());
    assert!(world.detach(link));
}
