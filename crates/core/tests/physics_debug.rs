use engine_core::{Contact, GameLogic, Input, PhysicsDebugSnapshot, Runtime, Scene, World};

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

#[test]
fn empty_world_has_a_serializable_empty_snapshot() {
    let mut runtime = Runtime::<Rules>::new(Scene::default()).unwrap();
    runtime.world.set_physics_debug_enabled(true);
    let json = serde_json::to_value(runtime.world.physics_debug()).unwrap();
    assert_eq!(
        json,
        serde_json::json!({"colliders":[],"contacts":[],"sweeps":[]})
    );
    serde_json::from_value::<PhysicsDebugSnapshot>(json).unwrap();
}

#[cfg(feature = "physics")]
mod simulation {
    use super::*;
    use engine_core::ColliderGeometry;
    use serde_json::json;

    #[test]
    fn reports_actual_geometry_at_current_body_pose_before_the_next_step() {
        let mut runtime = Runtime::<Rules>::from_json(&json!({
            "version":1, "entities":[
                {"id":"rig","scale":[9,9,9],"body":{"kind":"kinematic","collision_layers":2,"collision_mask":4,"colliders":[
                    {"shape":"box","position":[2,0,0],"size":[1,2,3],"rotation":[0,0,1,0]},
                    {"shape":"capsule","position":[0,1,0],"radius":0.25,"height":3},
                    {"shape":"capsule","radius":1,"height":2}
                ]}},
                {"id":"zone","body":{"kind":"fixed","sensor":true,"colliders":[
                    {"shape":"sphere","position":[0,0,2],"radius":0.3}
                ]}},
                {"id":"art"}
            ]
        }).to_string()).unwrap();
        runtime.world.set_position("rig", [3., 0., 0.]);
        runtime.world.set_rotation("rig", [0., 1., 0., 0.]);
        let debug = runtime.world.physics_debug();
        assert_eq!(debug.colliders.len(), 4);
        let box_part = &debug.colliders[0];
        assert_eq!((&*box_part.entity, box_part.part), ("rig", 0));
        assert_eq!((box_part.collision_layers, box_part.collision_mask), (2, 4));
        assert_eq!(box_part.position, [1., 0., 0.]);
        assert_eq!(box_part.rotation, [1., 0., 0., 0.]);
        assert!(matches!(
            box_part.geometry,
            ColliderGeometry::Box { size: [1., 2., 3.] }
        ));
        assert!(matches!(
            debug.colliders[1].geometry,
            ColliderGeometry::Capsule {
                radius: 0.25,
                height: 3.
            }
        ));
        // A capsule with zero axial segment is a Rapier ball.
        assert!(matches!(
            debug.colliders[2].geometry,
            ColliderGeometry::Sphere { radius: 1. }
        ));
        assert!(debug.colliders[3].sensor);
        assert_eq!(debug.colliders[3].position, [0., 0., 2.]);
        let json = serde_json::to_value(&debug).unwrap();
        assert_eq!(json["colliders"][1]["shape"], "capsule");
        serde_json::from_value::<PhysicsDebugSnapshot>(json).unwrap();
    }

    #[test]
    fn resting_manifolds_and_sensor_pairs_persist_without_collision_events() {
        let mut r=Runtime::<Rules>::from_json(&json!({"version":1,"entities":[
            {"id":"floor","scale":[10,1,10],"position":[0,-0.5,0],"body":{"kind":"fixed"}},
            {"id":"crate","position":[0,2,0],"body":{"kind":"dynamic"}},
            {"id":"zone","position":[0,0.5,0],"scale":[2,1,2],"body":{"kind":"fixed","sensor":true}}
        ]}).to_string()).unwrap();
        for _ in 0..180 {
            r.step_fixed(Input::default());
        }
        let debug = r.world.physics_debug();
        let pair = debug
            .contacts
            .iter()
            .find(|c| c.a == "crate" && c.b == "floor")
            .unwrap();
        assert!(!pair.sensor);
        assert!(!pair.points.is_empty());
        assert!(pair
            .points
            .iter()
            .all(|p| p.normal[1] < -0.99 && p.position[1].abs() < 0.03));
        let sensor = debug
            .contacts
            .iter()
            .find(|c| c.a == "crate" && c.b == "zone")
            .unwrap();
        assert!(sensor.sensor && sensor.points.is_empty());
        r.world.set_position("crate", [0., 6., 0.]);
        r.step_fixed(Input::default());
        assert!(r
            .world
            .physics_debug()
            .contacts
            .iter()
            .all(|c| c.a != "crate" && c.b != "crate"));
        r.world.remove("zone");
        assert!(r
            .world
            .physics_debug()
            .contacts
            .iter()
            .all(|c| c.a != "zone" && c.b != "zone"));
    }

    #[test]
    fn sweeps_require_capture_and_expire_on_tick_disable_removal_and_reset() {
        let mut r = Runtime::<Rules>::from_json(
            &json!({"version":1,"entities":[
                {"id":"actor","body":{"kind":"kinematic"}},
                {"id":"wall","position":[2,0,0],"body":{"kind":"fixed"}}
            ]})
            .to_string(),
        )
        .unwrap();
        let sweep = |world: &mut World| {
            world.set_position("actor", [0., 0., 0.]);
            assert!(world.move_character("actor", [3., 0., 0.]).unwrap().hits > 0);
        };
        sweep(&mut r.world);
        assert!(r.world.physics_debug().sweeps.is_empty());
        r.world.set_physics_debug_enabled(true);
        sweep(&mut r.world);
        let hit = r.world.physics_debug().sweeps.remove(0);
        assert_eq!((hit.a.as_str(), hit.b.as_str()), ("actor", "wall"));
        assert!(hit.normal[0] < -0.99 && (hit.point[0] - 1.5).abs() < 0.001);
        r.step_fixed(Input::default());
        assert!(r.world.physics_debug().sweeps.is_empty());
        sweep(&mut r.world);
        r.world.set_physics_debug_enabled(false);
        assert!(r.world.physics_debug().sweeps.is_empty());
        r.world.set_physics_debug_enabled(true);
        sweep(&mut r.world);
        r.world.remove("wall");
        assert!(r.world.physics_debug().sweeps.is_empty());
        r.reset();
        assert!(r.world.physics_debug_enabled());
        sweep(&mut r.world);
        r.reset();
        assert!(r.world.physics_debug().sweeps.is_empty());
    }
}
