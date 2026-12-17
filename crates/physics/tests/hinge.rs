#![cfg(feature = "simulation")]
use engine_physics::*;

fn spawn(world: &mut Physics, id: &str, kind: BodyKind, position: V3, scale: V3) {
    let def = Body {
        kind,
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
            position,
            rotation: [0., 0., 0., 1.],
            scale,
            sphere: false,
        })
        .unwrap();
}

fn door_hinge(target: f32, max_force: f32) -> Hinge {
    Hinge {
        parent_anchor: [0., 0., 0.],
        child_anchor: [-0.5, 0., 0.],
        axis: [0., 1., 0.],
        limits: [0., std::f32::consts::FRAC_PI_2],
        motor_target: target,
        motor_max_force: max_force,
    }
}

#[test]
fn motor_opens_stops_retargets_and_detaches() {
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "frame", BodyKind::Fixed, [0., 0., 0.], [0.2; 3]);
    spawn(
        &mut world,
        "door",
        BodyKind::Dynamic,
        [0.5, 0., 0.],
        [1., 2., 0.1],
    );
    let joint = world
        .hinge("frame", "door", door_hinge(std::f32::consts::FRAC_PI_2, 200.))
        .unwrap();
    let mut contacts = vec![];
    for _ in 0..240 {
        world.step(&mut contacts);
    }
    let open = world.dynamic_body_state("door").unwrap();
    assert!(
        open.position[2] < -0.3 && open.position[0].abs() < 0.2,
        "door should swing open about +Y: {:?}",
        open.position
    );
    assert!(
        glam::Vec3::from(open.angular_velocity).length() < 0.15,
        "motor should settle at the open stop"
    );

    world.set_hinge_target(joint, 0.).unwrap();
    for _ in 0..240 {
        world.step(&mut contacts);
    }
    let closed = world.dynamic_body_state("door").unwrap();
    assert!(
        (closed.position[0] - 0.5).abs() < 0.15 && closed.position[2].abs() < 0.15,
        "door should return toward closed: {:?}",
        closed.position
    );
    assert!(glam::Vec3::from(closed.angular_velocity).length() < 0.15);

    assert!(world.detach(joint));
    assert!(!world.detach(joint));
    assert!(world.set_hinge_target(joint, 1.).is_err());
    world.impulse("door", [0., 0., 2.]).unwrap();
    for _ in 0..30 {
        world.step(&mut contacts);
    }
    let free = world.dynamic_body_state("door").unwrap();
    assert!(free.position[2].abs() > 0.05 || free.linear_velocity[2].abs() > 0.05);
}

#[test]
fn rejects_invalid_config_and_non_hinge_constraint() {
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "frame", BodyKind::Fixed, [0., 0., 0.], [1.; 3]);
    spawn(&mut world, "door", BodyKind::Dynamic, [1., 0., 0.], [1.; 3]);

    assert!(world
        .hinge(
            "frame",
            "door",
            Hinge {
                axis: [0., 0., 0.],
                ..door_hinge(0., 10.)
            },
        )
        .is_err());
    assert!(world
        .hinge(
            "frame",
            "door",
            Hinge {
                limits: [1., 0.],
                ..door_hinge(0., 10.)
            },
        )
        .is_err());
    assert!(world
        .hinge(
            "frame",
            "door",
            Hinge {
                motor_max_force: 0.,
                ..door_hinge(0., 10.)
            },
        )
        .is_err());
    assert!(world
        .hinge(
            "frame",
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
    assert!(world.hinge("frame", "frame", door_hinge(0., 10.)).is_err());

    let fixed = world.attach("frame", "door").unwrap();
    assert!(world.set_hinge_target(fixed, 0.5).is_err());
    assert!(world.set_hinge_target(fixed, f32::NAN).is_err());
}
