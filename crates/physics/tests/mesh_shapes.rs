#![cfg(feature = "simulation")]
use engine_physics::*;

fn unit() -> [f32; 4] {
    [0., 0., 0., 1.]
}

fn body(kind: BodyKind, colliders: Vec<ColliderPart>) -> Body {
    Body {
        kind,
        collision_layers: u32::MAX,
        collision_mask: u32::MAX,
        character: None,
        colliders: Some(colliders),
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
    position: V3,
    colliders: Vec<ColliderPart>,
) -> Result<(), String> {
    world.add(BodyInput {
        id,
        body: &body(kind, colliders),
        position,
        rotation: unit(),
        scale: [1.; 3],
        sphere: false,
    })
}

fn solid_tetra() -> Vec<V3> {
    vec![
        [1., 1., 1.],
        [1., -1., -1.],
        [-1., 1., -1.],
        [-1., -1., 1.],
    ]
}

fn transformed_tetra_hull() -> ColliderPart {
    let half = std::f32::consts::FRAC_1_SQRT_2;
    ColliderPart {
        position: [0.25, 0.4, -0.15],
        rotation: [0., half, 0., half],
        geometry: ColliderGeometry::ConvexHull {
            vertices: solid_tetra(),
        },
    }
}

fn triangle_floor() -> ColliderPart {
    ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::TriangleMesh {
            vertices: vec![
                [-4., 0., -4.],
                [4., 0., -4.],
                [4., 0., 4.],
                [-4., 0., 4.],
            ],
            triangles: vec![[0, 1, 2], [0, 2, 3]],
        },
    }
}

#[test]
fn transformed_tetra_hull_contacts_triangle_floor_and_answers_queries() {
    let mut world = Physics::new([0., -20., 0.]);
    add(
        &mut world,
        "floor",
        BodyKind::Fixed,
        [0.; 3],
        vec![triangle_floor()],
    )
    .unwrap();
    add(
        &mut world,
        "tetra",
        BodyKind::Dynamic,
        [0., 5., 0.],
        vec![transformed_tetra_hull()],
    )
    .unwrap();

    let mut events = Vec::new();
    let mut contacted = false;
    for _ in 0..180 {
        events.clear();
        world.step(&mut events);
        if events.iter().any(|c| {
            c.started
                && matches!(
                    (c.a.as_str(), c.b.as_str()),
                    ("floor", "tetra") | ("tetra", "floor")
                )
        }) {
            contacted = true;
            break;
        }
    }
    assert!(contacted, "expected started contact between tetra and floor");
    let y = world.dynamic_body_state("tetra").unwrap().position[1];
    assert!(y.is_finite() && y < 4., "tetra should settle toward the floor, y={y}");

    let probe = ColliderPart {
        position: [0., 3., 0.],
        rotation: unit(),
        geometry: ColliderGeometry::Sphere { radius: 0.2 },
    };
    let hit = world
        .cast_shape(&probe, [0., -1., 0.], 8., RayFilter { exclude: Some("tetra"), ..Default::default() })
        .expect("shape cast should hit triangle floor");
    assert_eq!(hit.entity, "floor");
    assert!((hit.distance - 2.8).abs() < 0.05, "{hit:?}");
    assert!(hit.normal[1] > 0.9, "{hit:?}");

    let (entity, distance) = world
        .raycast([0., 2., 0.], [0., -1., 0.], 8., RayFilter { exclude: Some("tetra"), ..Default::default() })
        .expect("ray should hit triangle floor");
    assert_eq!(entity, "floor");
    assert!((distance - 2.).abs() < 0.05, "distance={distance}");
}

#[test]
fn rejects_degenerate_hulls_and_bad_triangle_indices() {
    let coplanar = ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::ConvexHull {
            vertices: vec![[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [0.5, 0.5, 0.]],
        },
    };
    let too_few = ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::ConvexHull {
            vertices: solid_tetra()[..3].to_vec(),
        },
    };
    let nan_hull = ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::ConvexHull {
            vertices: vec![[0.; 3], [1., 0., 0.], [0., 1., 0.], [0., 0., f32::NAN]],
        },
    };
    let bad_index = ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::TriangleMesh {
            vertices: vec![[0.; 3], [1., 0., 0.], [0., 1., 0.]],
            triangles: vec![[0, 1, 3]],
        },
    };
    let duplicate_corner = ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::TriangleMesh {
            vertices: vec![[0.; 3], [1., 0., 0.], [0., 1., 0.]],
            triangles: vec![[0, 0, 1]],
        },
    };
    let zero_area = ColliderPart {
        position: [0.; 3],
        rotation: unit(),
        geometry: ColliderGeometry::TriangleMesh {
            vertices: vec![[0.; 3], [1., 0., 0.], [2., 0., 0.]],
            triangles: vec![[0, 1, 2]],
        },
    };

    for part in [
        &coplanar,
        &too_few,
        &nan_hull,
        &bad_index,
        &duplicate_corner,
        &zero_area,
    ] {
        assert!(!part.is_valid(), "{part:?}");
    }

    let mut world = Physics::new([0.; 3]);
    let before = world.counts();
    for (id, part) in [
        ("coplanar", coplanar),
        ("few", too_few),
        ("nan", nan_hull),
        ("oob", bad_index),
        ("dup", duplicate_corner),
        ("flat", zero_area),
    ] {
        let err = add(&mut world, id, BodyKind::Fixed, [0.; 3], vec![part]).unwrap_err();
        assert!(
            err.contains("Invalid or duplicate body"),
            "id={id} err={err}"
        );
        assert!(!world.contains_body(id));
    }
    assert_eq!(world.counts(), before);
}

#[test]
fn rejects_dynamic_triangle_mesh_without_mutating_world() {
    let mesh = triangle_floor();
    assert!(mesh.is_valid());
    assert!(!mesh.supports_dynamic());

    let def = body(BodyKind::Dynamic, vec![mesh.clone()]);
    assert!(!def.allows_collider(&mesh));

    let mut world = Physics::new([0.; 3]);
    add(
        &mut world,
        "anchor",
        BodyKind::Fixed,
        [2., 0., 0.],
        vec![ColliderPart {
            position: [0.; 3],
            rotation: unit(),
            geometry: ColliderGeometry::Box { size: [1.; 3] },
        }],
    )
    .unwrap();
    let before = world.counts();

    let err = add(&mut world, "mesh", BodyKind::Dynamic, [0.; 3], vec![mesh]).unwrap_err();
    assert!(
        err.contains("Dynamic body cannot use triangle mesh collider"),
        "{err}"
    );
    assert!(!world.contains_body("mesh"));
    assert_eq!(world.counts(), before);
    assert!(world.contains_body("anchor"));
}
