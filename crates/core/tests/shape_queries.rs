#![cfg(feature = "physics")]
use engine_core::{
    ColliderGeometry, ColliderPart, Contact, GameLogic, Input, RayFilter, Runtime, World,
};

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

fn world() -> Runtime<Rules> {
    Runtime::from_json(r#"{"version":1,"entities":[
        {"id":"z-wall","position":[4,0,0],"body":{"kind":"fixed","collision_layers":2,"collision_mask":1,
            "colliders":[{"shape":"box","size":[1,1,1],"position":[1,0,0]},{"shape":"box","size":[1,1,1],"position":[1,4,0]}]}},
        {"id":"trigger","position":[2,0,0],"body":{"kind":"fixed","sensor":true,"collision_layers":2,"collision_mask":1}},
        {"id":"a-extra","position":[5,0,0],"body":{"kind":"fixed","collision_layers":4,"collision_mask":1}}
    ]}"#).unwrap()
}

fn horizontal_capsule() -> ColliderPart {
    let half_turn = std::f32::consts::FRAC_1_SQRT_2;
    ColliderPart {
        position: [0.; 3],
        rotation: [0., 0., half_turn, half_turn],
        geometry: ColliderGeometry::Capsule {
            radius: 0.25,
            height: 2.,
        },
    }
}

fn filter() -> RayFilter<'static> {
    RayFilter {
        layers: 1,
        mask: 2,
        ..Default::default()
    }
}

#[test]
fn sweep_hits_offset_compound_at_distance_in_metres_and_respects_sensor_options() {
    let mut r = world();
    let capsule = horizontal_capsule();
    let hit = r
        .world
        .cast_shape(&capsule, [7., 0., 0.], 4., filter())
        .unwrap();
    assert_eq!(hit.entity, "z-wall");
    assert!((hit.distance - 3.5).abs() < 0.001, "{hit:?}");
    assert!(
        (hit.point[0] - 4.5).abs() < 0.001 && (hit.normal[0] + 1.).abs() < 0.001,
        "{hit:?}"
    );
    assert!(r
        .world
        .cast_shape(&capsule, [1., 0., 0.], 3., filter())
        .is_none());
    assert!(r
        .world
        .cast_shape(
            &capsule,
            [1., 0., 0.],
            5.,
            RayFilter {
                exclude: Some("z-wall"),
                ..filter()
            }
        )
        .is_none());
    assert!(
        (r.world
            .cast_shape(&capsule, [f32::MAX, 0., 0.], 4., filter())
            .unwrap()
            .distance
            - 3.5)
            .abs()
            < 0.001
    );
    let trigger = r
        .world
        .cast_shape(
            &capsule,
            [1., 0., 0.],
            2.,
            RayFilter {
                include_sensors: true,
                ..filter()
            },
        )
        .unwrap();
    assert_eq!(trigger.entity, "trigger");
    assert!((trigger.distance - 0.5).abs() < 0.001);
}

#[test]
fn overlaps_are_exact_sorted_filtered_and_follow_updated_transforms() {
    let mut r = world();
    let mut probe = ColliderPart {
        position: [5., 2., 0.],
        rotation: [0., 0., 0., 1.],
        geometry: ColliderGeometry::Sphere { radius: 0.4 },
    };
    // Empty gap between the two parts of the wall is inside its overall AABB.
    assert!(r.world.overlap_shape(&probe, filter()).is_empty());
    probe.position[1] = 0.;
    let both = RayFilter {
        mask: 6,
        ..filter()
    };
    assert_eq!(r.world.overlap_shape(&probe, both), ["a-extra", "z-wall"]);
    r.world.set_position("a-extra", [9., 0., 0.]);
    assert_eq!(r.world.overlap_shape(&probe, both), ["z-wall"]);
    assert!(r
        .world
        .overlap_shape(&probe, RayFilter { layers: 8, ..both })
        .is_empty());
    let hit = r
        .world
        .cast_shape(&probe, [1., 0., 0.], 0., filter())
        .unwrap();
    assert_eq!(hit.distance, 0.);
    probe.position = [2., 0., 0.];
    assert!(r.world.overlap_shape(&probe, both).is_empty());
    assert_eq!(
        r.world.overlap_shape(
            &probe,
            RayFilter {
                include_sensors: true,
                ..both
            }
        ),
        ["trigger"]
    );
}

#[test]
fn invalid_shapes_or_cast_motion_return_no_hit() {
    let mut r = world();
    let shape = horizontal_capsule();
    for (dir, len) in [
        ([0.; 3], 5.),
        ([f32::NAN, 0., 0.], 3.),
        ([1., 0., 0.], -1.),
        ([1., 0., 0.], f32::INFINITY),
    ] {
        assert!(r.world.cast_shape(&shape, dir, len, filter()).is_none());
    }
    let mut bad = shape;
    bad.position = [5., 0., 0.];
    bad.geometry = ColliderGeometry::Box {
        size: [-1., 1., 1.],
    };
    assert!(r.world.overlap_shape(&bad, filter()).is_empty());
    assert!(r
        .world
        .cast_shape(&bad, [-1., 0., 0.], 8., filter())
        .is_none());
    bad.geometry = ColliderGeometry::Sphere { radius: 0.5 };
    bad.rotation = [0.; 4];
    assert!(r.world.overlap_shape(&bad, filter()).is_empty());
}
