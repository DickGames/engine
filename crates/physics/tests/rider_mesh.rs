#![cfg(feature = "simulation")]
//! Character rides a convex-hull deck through Physics::character_motion.
//!
//! Carry requires `CharacterSettings::move_with_platform` and a walkable
//! kinematic or dynamic support (sensors and the character body are excluded).

use engine_physics::*;

fn unit() -> [f32; 4] {
    [0., 0., 0., 1.]
}

fn follow_settings(follow: bool) -> CharacterSettings {
    CharacterSettings {
        move_with_platform: follow,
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

/// Flat rectangular prism as a convex hull (deck size matches core moving_support).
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

/// Physics does not store character settings on the body; callers pass them each step,
/// then apply the returned translation (same contract as World::move_character).
fn move_character(
    world: &mut Physics,
    id: &str,
    position: &mut V3,
    delta: V3,
    settings: &CharacterSettings,
) -> CharacterMotion {
    let (motion, _) = world
        .character_motion(id, delta, Some(settings), 0., None)
        .expect("kinematic character");
    *position = [
        position[0] + motion.translation[0],
        position[1] + motion.translation[1],
        position[2] + motion.translation[2],
    ];
    world.move_to(id, *position);
    motion
}

fn spawn_pair(world: &mut Physics, follow: bool) -> (V3, CharacterSettings) {
    let settings = follow_settings(follow);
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
    let rider = [0., 1.4, 0.];
    add(
        world,
        "rider",
        BodyKind::Kinematic,
        Some(settings),
        rider,
        [0.4, 1., 0.4],
        None,
    )
    .unwrap();
    (rider, settings)
}

fn land(world: &mut Physics, rider: &mut V3, settings: &CharacterSettings) {
    let movement = move_character(world, "rider", rider, [0., -2., 0.], settings);
    assert!(movement.grounded, "landing {movement:?}");
    assert!((0.59..0.64).contains(&rider[1]), "rider y {}", rider[1]);
}

#[test]
fn kinematic_hull_carries_rider_on_translate_and_yaw() {
    let mut world = Physics::new([0., -20., 0.]);
    let (mut rider, settings) = spawn_pair(&mut world, true);
    land(&mut world, &mut rider, &settings);
    let start_y = rider[1];

    world.move_to("deck", [0.5, 0., 0.]);
    let sideways = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert!(
        sideways.grounded && (sideways.support_translation[0] - 0.5).abs() < 0.001,
        "{sideways:?}"
    );
    assert!((rider[0] - 0.5).abs() < 0.001 && (rider[1] - start_y).abs() < 0.001);

    for h in [0.4, 0.8, 0.3, 0.] {
        world.move_to("deck", [0.5, h, 0.]);
        let m = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
        assert!(m.grounded, "{m:?}");
        assert!(
            (rider[0] - 0.5).abs() < 0.001 && (rider[1] - start_y - h).abs() < 0.001,
            "h={h} rider={rider:?}"
        );
        let idle = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
        assert_eq!(idle.translation, [0.; 3]);
        assert_eq!(idle.support_translation, [0.; 3]);
    }

    // Offset boarding point, then yaw the hull 90° about Y — rider orbits in XZ.
    world.move_to("deck", [0.; 3]);
    rider = [1., 1.4, 0.];
    world.move_to("rider", rider);
    land(&mut world, &mut rider, &settings);
    let half = std::f32::consts::FRAC_1_SQRT_2;
    world.rotate_to("deck", [0., half, 0., half]);
    let yaw = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert!(yaw.grounded, "{yaw:?}");
    assert!(
        rider[0].abs() < 0.001 && (rider[2] + 1.).abs() < 0.001,
        "orbited rider {rider:?}"
    );
    assert!(
        (yaw.relative_translation()[0].abs() < 0.001)
            && (yaw.relative_translation()[2].abs() < 0.001),
        "carry should be pure support motion {yaw:?}"
    );
}

#[test]
fn follow_disabled_skips_carry_on_same_hull() {
    let mut world = Physics::new([0., -20., 0.]);
    let (mut rider, settings) = spawn_pair(&mut world, false);
    land(&mut world, &mut rider, &settings);
    let before = rider;
    world.move_to("deck", [0.5, 0.4, 0.]);
    let m = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert_eq!(m.translation, [0.; 3]);
    assert_eq!(m.support_translation, [0.; 3]);
    assert_eq!(rider, before);
}

#[test]
fn jump_detaches_from_kinematic_hull() {
    let mut world = Physics::new([0., -20., 0.]);
    let (mut rider, settings) = spawn_pair(&mut world, true);
    land(&mut world, &mut rider, &settings);

    world.move_to("deck", [0.5, 0., 0.]);
    let carried = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert!(carried.support_translation[0].abs() > 0.4, "{carried:?}");

    move_character(&mut world, "rider", &mut rider, [0., 0.6, 0.], &settings);
    world.move_to("deck", [0., 0., 0.]);
    let after_jump = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert_eq!(after_jump.translation, [0.; 3]);
    assert_eq!(after_jump.support_translation, [0.; 3]);
}

#[test]
fn removed_hull_drops_stale_support_and_readd_does_not_teleport() {
    let mut world = Physics::new([0., -20., 0.]);
    let (mut rider, settings) = spawn_pair(&mut world, true);
    land(&mut world, &mut rider, &settings);
    let parked = rider;

    world.remove("deck");
    assert!(!world.contains_body("deck"));
    // Stale support collider handle must not invent motion.
    let orphan = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert_eq!(orphan.translation, [0.; 3]);
    assert_eq!(rider, parked);

    add(
        &mut world,
        "deck",
        BodyKind::Kinematic,
        None,
        [20., 0., 0.],
        [1.; 3],
        Some(vec![deck_hull()]),
    )
    .unwrap();
    let readd = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert_eq!(readd.translation, [0.; 3], "re-added far deck must not teleport rider");
    assert_eq!(rider, parked);
}

#[test]
fn dynamic_hull_carries_horizontal_travel_and_skips_when_follow_disabled() {
    let mut world = Physics::new([0., -20., 0.]);
    let settings = follow_settings(true);
    add(
        &mut world,
        "deck",
        BodyKind::Dynamic,
        None,
        [0.; 3],
        [1.; 3],
        Some(vec![deck_hull()]),
    )
    .unwrap();
    let mut rider = [0., 1.4, 0.];
    add(
        &mut world,
        "rider",
        BodyKind::Kinematic,
        Some(settings),
        rider,
        [0.4, 1., 0.4],
        None,
    )
    .unwrap();

    let landing = move_character(&mut world, "rider", &mut rider, [0., -2., 0.], &settings);
    assert!(landing.grounded, "dynamic hull blocks the controller {landing:?}");
    let start_y = rider[1];

    world.move_to("deck", [0.5, 0., 0.]);
    let carried = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert!(
        carried.grounded && (carried.support_translation[0] - 0.5).abs() < 0.001,
        "dynamic deck should carry horizontally {carried:?}"
    );
    assert!((rider[0] - 0.5).abs() < 0.001 && (rider[1] - start_y).abs() < 0.001);

    // Follow off: same real dynamic body, no carry.
    world.remove("rider");
    world.remove("deck");
    let settings = follow_settings(false);
    add(
        &mut world,
        "deck",
        BodyKind::Dynamic,
        None,
        [0.; 3],
        [1.; 3],
        Some(vec![deck_hull()]),
    )
    .unwrap();
    let mut rider = [0., 1.4, 0.];
    add(
        &mut world,
        "rider",
        BodyKind::Kinematic,
        Some(settings),
        rider,
        [0.4, 1., 0.4],
        None,
    )
    .unwrap();
    land(&mut world, &mut rider, &settings);
    let before = rider;
    world.move_to("deck", [0.5, 0., 0.]);
    let idle = move_character(&mut world, "rider", &mut rider, [0.; 3], &settings);
    assert_eq!(idle.translation, [0.; 3]);
    assert_eq!(idle.support_translation, [0.; 3]);
    assert_eq!(rider, before);
}

#[test]
fn character_motion_errors_and_settings_validation() {
    let mut world = Physics::new([0.; 3]);
    add(
        &mut world,
        "deck",
        BodyKind::Kinematic,
        None,
        [0.; 3],
        [1.; 3],
        Some(vec![deck_hull()]),
    )
    .unwrap();
    add(
        &mut world,
        "box",
        BodyKind::Dynamic,
        None,
        [0., 2., 0.],
        [0.4, 1., 0.4],
        None,
    )
    .unwrap();

    let settings = follow_settings(true);
    assert!(
        world
            .character_motion("missing", [0.; 3], Some(&settings), 0., None)
            .is_none()
    );
    assert!(
        world
            .character_motion("box", [0.; 3], Some(&settings), 0., None)
            .is_none(),
        "only kinematic bodies accept character_motion"
    );
    assert!(
        world
            .character_motion("deck", [0.; 3], Some(&settings), 0., None)
            .is_some(),
        "kinematic with a collider can be driven even without authored character settings"
    );

    assert!(!CharacterSettings {
        step_height: -1.,
        ..Default::default()
    }
    .valid());
    assert!(!CharacterSettings {
        max_slope_degrees: 90.,
        ..Default::default()
    }
    .valid());
    assert!(!CharacterSettings {
        snap_distance: Some(-0.1),
        ..Default::default()
    }
    .valid());
    assert!(follow_settings(true).valid());

    let bad_hull = ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::ConvexHull {
            vertices: vec![[0.; 3], [1., 0., 0.], [0., 1., 0.]],
        },
    };
    assert!(!bad_hull.is_valid());
    let err = add(
        &mut world,
        "bad",
        BodyKind::Kinematic,
        None,
        [0.; 3],
        [1.; 3],
        Some(vec![bad_hull]),
    )
    .unwrap_err();
    assert!(err.contains("Invalid or duplicate body"), "{err}");
    assert!(!world.contains_body("bad"));
}
