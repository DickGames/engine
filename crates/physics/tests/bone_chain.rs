#![cfg(feature = "simulation")]
use engine_physics::*;

fn spawn(world: &mut Physics, id: &str, kind: BodyKind, position: V3, scale: V3) {
    let def = Body {
        kind,
        collision_layers: u32::MAX,
        // Isolate joint motion from contact impulses between overlapping link shapes.
        collision_mask: 0,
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

fn segment_hinge(motor_target: f32, motor_max_force: f32) -> Hinge {
    Hinge {
        parent_anchor: [0., 0., 0.],
        child_anchor: [-0.5, 0., 0.],
        axis: [0., 0., 1.],
        limits: [-std::f32::consts::PI, std::f32::consts::PI],
        motor_target,
        motor_max_force,
    }
}

fn expect_chain_err(world: &mut Physics, links: &[BoneLink], message: &str) {
    let err = world
        .bone_chain(links)
        .err()
        .expect("expected bone_chain to fail");
    assert_eq!(err, message);
}

fn two_link_chain() -> [BoneLink; 2] {
    [
        BoneLink {
            name: "upper".into(),
            parent: "base".into(),
            child: "upper".into(),
            hinge: segment_hinge(0., 8.),
        },
        BoneLink {
            name: "lower".into(),
            parent: "upper".into(),
            child: "lower".into(),
            hinge: segment_hinge(0., 8.),
        },
    ]
}

#[test]
fn two_bones_swing_under_gravity() {
    let mut world = Physics::new([0., -9.81, 0.]);
    spawn(&mut world, "base", BodyKind::Fixed, [0., 1., 0.], [0.2; 3]);
    spawn(
        &mut world,
        "upper",
        BodyKind::Dynamic,
        [0.5, 1., 0.],
        [1., 0.2, 0.2],
    );
    spawn(
        &mut world,
        "lower",
        BodyKind::Dynamic,
        [1., 1., 0.],
        [1., 0.2, 0.2],
    );
    let chain = world.bone_chain(&two_link_chain()).unwrap();
    let mut contacts = vec![];
    for _ in 0..300 {
        world.step(&mut contacts);
    }
    let tip = chain.world_pose(&world, "lower").unwrap();
    assert!(
        tip.position[1] < 0.85,
        "lower bone should sag under gravity: {:?}",
        tip.position
    );
}

#[test]
fn driven_mode_retargets_child_motor() {
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "base", BodyKind::Fixed, [0., 0., 0.], [0.2; 3]);
    spawn(
        &mut world,
        "upper",
        BodyKind::Dynamic,
        [0.5, 0., 0.],
        [1., 0.2, 0.2],
    );
    spawn(
        &mut world,
        "lower",
        BodyKind::Dynamic,
        [1., 0., 0.],
        [1., 0.2, 0.2],
    );
    let chain = world.bone_chain(&two_link_chain()).unwrap();
    chain
        .set_motor_target(&mut world, "lower", std::f32::consts::FRAC_PI_2)
        .unwrap();
    let mut contacts = vec![];
    for _ in 0..240 {
        world.step(&mut contacts);
    }
    let driven = chain.world_pose(&world, "lower").unwrap();
    assert!(
        driven.position[1].abs() > 0.35,
        "motor should lift the tip: {:?}",
        driven.position
    );
}

#[test]
fn detach_releases_constraints() {
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "base", BodyKind::Fixed, [0., 0., 0.], [0.2; 3]);
    spawn(
        &mut world,
        "upper",
        BodyKind::Dynamic,
        [0.5, 0., 0.],
        [1., 0.2, 0.2],
    );
    spawn(
        &mut world,
        "lower",
        BodyKind::Dynamic,
        [1., 0., 0.],
        [1., 0.2, 0.2],
    );
    let mut chain = world.bone_chain(&two_link_chain()).unwrap();
    let before = chain.world_pose(&world, "upper").unwrap();
    chain.detach(&mut world);
    assert!(chain.set_motor_target(&mut world, "upper", 1.).is_err());
    world.impulse("upper", [0., 0., 4.]).unwrap();
    let mut contacts = vec![];
    for _ in 0..20 {
        world.step(&mut contacts);
    }
    let after = world.dynamic_body_state("upper").unwrap();
    assert_eq!(before.position[0], after.position[0]);
    assert!(after.linear_velocity[2].abs() > 0.5 || after.position[2].abs() > 0.1);
}

#[test]
fn creation_rolls_back_on_stale_child_id() {
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "base", BodyKind::Fixed, [0., 0., 0.], [0.2; 3]);
    spawn(
        &mut world,
        "upper",
        BodyKind::Dynamic,
        [0.5, 0., 0.],
        [1., 0.2, 0.2],
    );
    let links = [
        BoneLink {
            name: "upper".into(),
            parent: "base".into(),
            child: "upper".into(),
            hinge: segment_hinge(0., 50.),
        },
        BoneLink {
            name: "missing".into(),
            parent: "upper".into(),
            child: "ghost".into(),
            hinge: segment_hinge(0., 50.),
        },
    ];
    expect_chain_err(&mut world, &links, "expected dynamic body: ghost");
    let mut retry = world
        .bone_chain(&[links[0].clone()])
        .expect("partial hinges must roll back so a single link can be built");
    retry.detach(&mut world);
    world.impulse("upper", [0., 0., 5.]).unwrap();
    let mut contacts = vec![];
    for _ in 0..15 {
        world.step(&mut contacts);
    }
    let free = world.dynamic_body_state("upper").unwrap();
    assert!(free.linear_velocity[2].abs() > 0.5 || free.position[2].abs() > 0.05);
}

#[test]
fn rejects_duplicate_children_and_cycles() {
    let mut world = Physics::new([0.; 3]);
    for (id, x) in [("a", 0.), ("b", 1.), ("c", 2.), ("d", 3.)] {
        spawn(&mut world, id, BodyKind::Dynamic, [x, 0., 0.], [0.5; 3]);
    }
    let hinge = segment_hinge(0., 20.);
    let duplicate = [
        BoneLink {
            name: "one".into(),
            parent: "a".into(),
            child: "b".into(),
            hinge,
        },
        BoneLink {
            name: "two".into(),
            parent: "c".into(),
            child: "b".into(),
            hinge,
        },
    ];
    expect_chain_err(&mut world, &duplicate, "duplicate child");

    let cycle = [
        BoneLink {
            name: "ab".into(),
            parent: "a".into(),
            child: "b".into(),
            hinge,
        },
        BoneLink {
            name: "bc".into(),
            parent: "b".into(),
            child: "c".into(),
            hinge,
        },
        BoneLink {
            name: "cd".into(),
            parent: "c".into(),
            child: "d".into(),
            hinge,
        },
        BoneLink {
            name: "da".into(),
            parent: "d".into(),
            child: "a".into(),
            hinge,
        },
    ];
    expect_chain_err(&mut world, &cycle, "cycle");
}

#[test]
fn rejects_empty_and_malformed_links() {
    let mut world = Physics::new([0.; 3]);
    expect_chain_err(&mut world, &[], "empty bone chain");

    let hinge = segment_hinge(0., 20.);
    expect_chain_err(
        &mut world,
        &[BoneLink {
            name: String::new(),
            parent: "a".into(),
            child: "b".into(),
            hinge,
        }],
        "invalid bone link",
    );
    spawn(&mut world, "a", BodyKind::Dynamic, [0., 0., 0.], [0.5; 3]);
    spawn(&mut world, "b", BodyKind::Dynamic, [1., 0., 0.], [0.5; 3]);
    expect_chain_err(
        &mut world,
        &[
            BoneLink {
                name: "same".into(),
                parent: "a".into(),
                child: "b".into(),
                hinge,
            },
            BoneLink {
                name: "same".into(),
                parent: "b".into(),
                child: "a".into(),
                hinge,
            },
        ],
        "duplicate link name",
    );
    expect_chain_err(
        &mut world,
        &[BoneLink {
            name: "loop".into(),
            parent: "a".into(),
            child: "a".into(),
            hinge,
        }],
        "self constraint",
    );
}

#[test]
fn missing_link_errors_are_independent() {
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "base", BodyKind::Fixed, [0., 0., 0.], [0.2; 3]);
    spawn(
        &mut world,
        "upper",
        BodyKind::Dynamic,
        [0.5, 0., 0.],
        [1., 0.2, 0.2],
    );
    let mut chain = world
        .bone_chain(&two_link_chain()[..1])
        .expect("single link chain");
    assert_eq!(
        chain
            .set_motor_target(&mut world, "ghost", 0.)
            .err()
            .expect("expected missing link on motor"),
        "missing link"
    );
    assert_eq!(
        chain
            .world_pose(&world, "ghost")
            .err()
            .expect("expected missing link on pose"),
        "missing link"
    );
    chain.detach(&mut world);
}
