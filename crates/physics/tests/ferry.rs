#![cfg(feature = "simulation")]
//! One Physics world: moving convex deck, passenger, and motorized door.

use engine_physics::*;

fn unit() -> [f32; 4] {
    [0., 0., 0., 1.]
}

fn follow_settings() -> CharacterSettings {
    CharacterSettings {
        move_with_platform: true,
        ..Default::default()
    }
}

fn body(
    kind: BodyKind,
    character: Option<CharacterSettings>,
    colliders: Option<Vec<ColliderPart>>,
) -> Body {
    Body {
        kind,
        collision_layers: u32::MAX,
        collision_mask: u32::MAX,
        character,
        colliders,
        sensor: false,
        restitution: 0.,
        friction: 0.5,
        velocity: [0.; 3],
        lock_rotation: false,
        ccd: true,
    }
}

fn add(
    world: &mut Physics,
    id: &str,
    kind: BodyKind,
    character: Option<CharacterSettings>,
    position: V3,
    scale: V3,
    colliders: Option<Vec<ColliderPart>>,
) -> Result<(), String> {
    world.add(BodyInput {
        id,
        body: &body(kind, character, colliders),
        position,
        rotation: unit(),
        scale,
        sphere: false,
    })
}

/// Flat rectangular prism as a convex hull (same deck as rider_mesh).
fn deck_hull() -> ColliderPart {
    ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::ConvexHull {
            vertices: vec![
                [-2., -0.1, -1.5],
                [2., -0.1, -1.5],
                [2., -0.1, 1.5],
                [-2., -0.1, 1.5],
                [-2., 0.1, -1.5],
                [2., 0.1, -1.5],
                [2., 0.1, 1.5],
                [-2., 0.1, 1.5],
            ],
        },
    }
}

fn door_hinge(target: f32, max_force: f32) -> Hinge {
    Hinge {
        parent_anchor: [1., 1., 0.],
        child_anchor: [-0.5, 0., 0.],
        axis: [0., 1., 0.],
        limits: [0., std::f32::consts::FRAC_PI_2],
        motor_target: target,
        motor_max_force: max_force,
    }
}

/// Physics does not store character settings on the body; callers pass them each step,
/// then apply the returned translation (same contract as rider_mesh).
fn move_passenger(
    world: &mut Physics,
    position: &mut V3,
    delta: V3,
    settings: &CharacterSettings,
) -> CharacterMotion {
    let (motion, _) = world
        .character_motion("passenger", delta, Some(settings), 0., None)
        .expect("kinematic passenger");
    *position = [
        position[0] + motion.translation[0],
        position[1] + motion.translation[1],
        position[2] + motion.translation[2],
    ];
    world.move_to("passenger", *position);
    motion
}

fn step(world: &mut Physics, ticks: usize) {
    let mut contacts = Vec::new();
    for _ in 0..ticks {
        world.step(&mut contacts);
    }
}

struct Ferry {
    settings: CharacterSettings,
    passenger: V3,
    door: Constraint,
}

/// Deck + passenger + motorized door hinged to the deck.
fn spawn_ferry(world: &mut Physics) -> Ferry {
    let settings = follow_settings();
    add(
        world,
        "deck",
        BodyKind::Kinematic,
        None,
        [0.; 3],
        [1.; 3],
        Some(vec![deck_hull()]),
    )
    .unwrap();
    let passenger = [0., 1.4, 0.];
    add(
        world,
        "passenger",
        BodyKind::Kinematic,
        Some(settings),
        passenger,
        [0.4, 1., 0.4],
        None,
    )
    .unwrap();
    add(
        world,
        "door",
        BodyKind::Dynamic,
        None,
        [1.5, 1., 0.],
        [1., 2., 0.1],
        None,
    )
    .unwrap();
    let door = world
        .hinge("deck", "door", door_hinge(0., 200.))
        .unwrap();
    Ferry {
        settings,
        passenger,
        door,
    }
}

fn land(world: &mut Physics, ferry: &mut Ferry) {
    let movement = move_passenger(world, &mut ferry.passenger, [0., -2., 0.], &ferry.settings);
    assert!(movement.grounded, "landing {movement:?}");
    assert!(
        (0.59..0.64).contains(&ferry.passenger[1]),
        "passenger y {}",
        ferry.passenger[1]
    );
}

#[test]
fn ferry_carries_passenger_while_door_stays_hinged() {
    let mut world = Physics::new([0., -20., 0.]);
    let mut ferry = spawn_ferry(&mut world);
    land(&mut world, &mut ferry);
    let start_y = ferry.passenger[1];
    let door_before = world.dynamic_body_state("door").unwrap();

    world.move_to("deck", [0.5, 0., 0.]);
    let carried = move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    assert!(
        carried.grounded && (carried.support_translation[0] - 0.5).abs() < 0.001,
        "{carried:?}"
    );
    assert!(
        (ferry.passenger[0] - 0.5).abs() < 0.001 && (ferry.passenger[1] - start_y).abs() < 0.001
    );

    // Door remains the same hinge; settle pulls it along with the teleported deck.
    step(&mut world, 60);
    let door_after = world.dynamic_body_state("door").unwrap();
    assert!(
        door_after.position[0] > door_before.position[0] + 0.2,
        "door should travel with deck: before={door_before:?} after={door_after:?}"
    );
    assert!(world.set_hinge_target(ferry.door, 0.).is_ok());
}

#[test]
fn opens_powered_door_then_passenger_jumps_and_leaves() {
    let mut world = Physics::new([0., -20., 0.]);
    let mut ferry = spawn_ferry(&mut world);
    land(&mut world, &mut ferry);

    let closed = world.dynamic_body_state("door").unwrap();
    world
        .set_hinge_target(ferry.door, std::f32::consts::FRAC_PI_2)
        .unwrap();
    step(&mut world, 240);
    let open = world.dynamic_body_state("door").unwrap();
    assert!(
        open.position[2] < closed.position[2] - 0.3,
        "motor should swing door open: closed={closed:?} open={open:?}"
    );
    let spin = open.angular_velocity;
    let speed = (spin[0] * spin[0] + spin[1] * spin[1] + spin[2] * spin[2]).sqrt();
    assert!(speed < 0.15, "motor should settle at the open stop, speed={speed}");

    world.move_to("deck", [0.5, 0., 0.]);
    let carried = move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    assert!(carried.support_translation[0].abs() > 0.4, "{carried:?}");

    move_passenger(
        &mut world,
        &mut ferry.passenger,
        [0., 0.6, 0.],
        &ferry.settings,
    );
    world.move_to("deck", [0., 0., 0.]);
    let after_jump = move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    assert_eq!(after_jump.translation, [0.; 3]);
    assert_eq!(after_jump.support_translation, [0.; 3]);

    // Leave the ferry along +X past the open doorway.
    move_passenger(
        &mut world,
        &mut ferry.passenger,
        [3., 0., 0.],
        &ferry.settings,
    );
    let left = ferry.passenger;
    world.move_to("deck", [0.5, 0., 0.]);
    let idle = move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    assert_eq!(idle.support_translation, [0.; 3]);
    assert_eq!(ferry.passenger, left);

    assert!(world.detach(ferry.door));
    assert!(!world.detach(ferry.door));
    assert!(world.set_hinge_target(ferry.door, 0.).is_err());
}

#[test]
fn checkpoint_replays_identical_door_and_passenger_tick() {
    let mut world = Physics::new([0., -20., 0.]);
    let mut ferry = spawn_ferry(&mut world);
    land(&mut world, &mut ferry);

    world.move_to("deck", [0.4, 0., 0.]);
    move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    world
        .set_hinge_target(ferry.door, std::f32::consts::FRAC_PI_2)
        .unwrap();
    step(&mut world, 40);

    let saved = world.checkpoint();
    let passenger_saved = ferry.passenger;

    world.move_to("deck", [0.55, 0., 0.]);
    move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    step(&mut world, 1);
    let door_next = world.dynamic_body_state("door").unwrap();
    let passenger_next = ferry.passenger;

    world.restore(saved);
    ferry.passenger = passenger_saved;
    world.move_to("deck", [0.55, 0., 0.]);
    move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    step(&mut world, 1);
    assert_eq!(world.dynamic_body_state("door").unwrap(), door_next);
    assert_eq!(ferry.passenger, passenger_next);
}

#[test]
fn removing_deck_underway_drops_support_and_door_constraint() {
    let mut world = Physics::new([0., -20., 0.]);
    let mut ferry = spawn_ferry(&mut world);
    land(&mut world, &mut ferry);

    world.move_to("deck", [0.5, 0., 0.]);
    let carried = move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    assert!(carried.support_translation[0].abs() > 0.4, "{carried:?}");
    let parked = ferry.passenger;
    let door = ferry.door;

    world.remove("deck");
    assert!(!world.contains_body("deck"));
    let orphan = move_passenger(&mut world, &mut ferry.passenger, [0.; 3], &ferry.settings);
    assert_eq!(orphan.translation, [0.; 3]);
    assert_eq!(orphan.support_translation, [0.; 3]);
    assert_eq!(ferry.passenger, parked);

    assert!(world.set_hinge_target(door, std::f32::consts::FRAC_PI_2).is_err());
    assert!(!world.detach(door));
    assert!(world.contains_body("door"));
    assert!(world.contains_body("passenger"));
}

#[test]
fn rejects_invalid_door_motors_on_ferry() {
    let mut world = Physics::new([0., -20., 0.]);
    let ferry = spawn_ferry(&mut world);
    let before = world.counts();

    assert!(world
        .hinge(
            "deck",
            "door",
            Hinge {
                axis: [0., 0., 0.],
                ..door_hinge(0., 10.)
            },
        )
        .is_err());
    assert!(world
        .hinge(
            "deck",
            "door",
            Hinge {
                limits: [1., 0.],
                ..door_hinge(0., 10.)
            },
        )
        .is_err());
    assert!(world
        .hinge(
            "deck",
            "door",
            Hinge {
                motor_max_force: 0.,
                ..door_hinge(0., 10.)
            },
        )
        .is_err());
    assert!(world
        .hinge(
            "deck",
            "door",
            Hinge {
                parent_anchor: [f32::NAN, 0., 0.],
                ..door_hinge(0., 10.)
            },
        )
        .is_err());
    assert!(world
        .hinge("missing", "door", door_hinge(0., 10.))
        .is_err());
    assert!(world.hinge("deck", "deck", door_hinge(0., 10.)).is_err());
    assert!(world.set_hinge_target(ferry.door, f32::NAN).is_err());
    assert!(world.set_hinge_target(ferry.door, 0.).is_ok());

    assert!(world.detach(ferry.door));
    assert!(world.set_hinge_target(ferry.door, 0.5).is_err());
    assert!(!world.detach(ferry.door));

    let fixed = world.attach("deck", "door").unwrap();
    assert!(world.set_hinge_target(fixed, 0.5).is_err());
    assert!(world.set_hinge_target(fixed, f32::NAN).is_err());
    assert!(world.detach(fixed));

    assert_eq!(world.counts(), before);
    assert!(world.contains_body("deck"));
    assert!(world.contains_body("door"));
    assert!(world.contains_body("passenger"));
}
