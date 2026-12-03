use engine_core::Scene;
use serde_json::json;

#[test]
fn rejects_invalid_parts_in_levels_and_spawnable_templates() {
    for parts in [
        json!([]),
        json!([{"shape":"box","size":[1,0,1]}]),
        json!([{"shape":"sphere","radius":-1}]),
        json!([{"shape":"capsule","height":1,"radius":1}]),
        json!([{"shape":"cone","radius":1}]),
        json!([{"shape":"sphere","radius":1,"size":[1,1,1]}]),
        json!([{"shape":"sphere","radius":1,"rotation":[0,0,0,0]}]),
    ] {
        let entity = json!({"id":"obstacle","body":{"kind":"fixed","colliders":parts}});
        for level in [
            json!({"version":1, "entities":[entity]}),
            json!({"version":1, "prefab_library":{"prop":[entity]}}),
        ] {
            assert!(Scene::parse(&level.to_string()).is_err(), "{level}");
        }
    }
}

#[cfg(feature = "physics")]
mod simulation {
    use super::*;
    use engine_core::{Contact, GameLogic, Input, PrefabPose, Runtime, World};
    #[derive(Default)]
    struct Rules;
    impl GameLogic for Rules {
        fn fixed_update(&mut self, world: &mut World, _: Input, contacts: &[Contact]) {
            for contact in contacts {
                if let Some(id) = contact.other("zone") {
                    world.emit(if contact.started { "enter" } else { "leave" }, id);
                }
            }
        }
    }

    #[test]
    fn rays_resolve_rotated_parts_and_empty_space_across_spawn_teardown_and_reset() {
        let mut runtime = Runtime::<Rules>::from_json(
            &json!({"version":1, "prefab_library":{"gate":[{
                "id":"root","scale":[10,10,10],"body":{"kind":"fixed","colliders":[
                    {"shape":"box","size":[0.5,3,0.5],"position":[-2,0,0],
                        "rotation":[0,0,0.7071068,0.7071068]},
                    {"shape":"capsule","radius":0.25,"height":2,"position":[2,0,0]},
                    {"shape":"sphere","radius":0.5,"position":[0,2,0]}
                ]}
            }]}})
            .to_string(),
        )
        .unwrap();
        let spawned = runtime
            .world
            .instantiate(
                "gate",
                "first",
                PrefabPose {
                    scale: 2.,
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(runtime.world.stats().colliders, 1);
        let mut ray = |x, y| {
            runtime
                .world
                .raycast([x, y, -5.], [0., 0., 1.], 10.)
                .map(|(id, d)| (id.to_owned(), d))
        };
        assert_eq!(ray(-6., 0.).unwrap().0, "first/root"); // rotated box
        assert!(ray(4., 1.5).is_some()); // upper half of capsule
        assert!((ray(0., 4.).unwrap().1 - 4.).abs() < 0.001);
        assert!(ray(0., 0.).is_none());
        assert!(ray(-6., 1.).is_none());
        runtime.world.set_position("first/root", [10., 0., 0.]);
        runtime.world.set_rotation("first/root", [0., 1., 0., 0.]);
        assert!(runtime
            .world
            .raycast([16., 0., -5.], [0., 0., 1.], 10.)
            .is_some());
        runtime.world.remove_instance(spawned);
        assert_eq!(runtime.world.stats().bodies, 0);
        assert!(runtime
            .world
            .raycast([16., 0., -5.], [0., 0., 1.], 10.)
            .is_none());
        runtime
            .world
            .instantiate("gate", "first", Default::default())
            .unwrap();
        runtime.reset();
        assert_eq!(runtime.world.stats().colliders, 0);
    }

    #[test]
    fn compound_character_sweeps_an_offset_part_against_compound_wall() {
        let mut r = Runtime::<Rules>::from_json(
            &json!({"version":1, "entities":[
                {"id":"player","body":{"kind":"kinematic","colliders":[
                    {"shape":"sphere","radius":0.25},
                    {"shape":"capsule","height":1,"radius":0.25,"position":[1,0,0]}
                ]}},
                {"id":"wall","position":[0,0,2],"body":{"kind":"fixed","colliders":[
                    {"shape":"box","size":[0.5,2,0.5],"position":[1,0,0]},
                    {"shape":"box","size":[0.5,2,0.5],"position":[-2,0,0]}
                ]}}
            ]})
            .to_string(),
        )
        .unwrap();
        let motion = r.world.move_character("player", [0., 0., 3.]).unwrap();
        assert!(
            motion.hits > 0 && (1.3..1.6).contains(&motion.translation[2]),
            "{motion:?}"
        );
        r.world.set_position("player", [-1., 0., 0.]);
        let clear = r.world.move_character("player", [0., 0., 3.]).unwrap();
        assert_eq!(clear.hits, 0);
        assert_eq!(clear.translation, [0., 0., 3.]);
    }

    #[test]
    fn single_offset_capsule_uses_its_own_pose_in_sweeps() {
        let mut r = Runtime::<Rules>::from_json(
            &json!({"version":1, "entities":[
                {"id":"player","body":{"kind":"kinematic","colliders":[
                    {"shape":"capsule","height":1,"radius":0.25,"position":[2,0,0]}
                ]}},
                {"id":"wall","position":[2,0,2],"scale":[0.5,2,0.5],"body":{"kind":"fixed"}}
            ]})
            .to_string(),
        )
        .unwrap();
        let motion = r.world.move_character("player", [0., 0., 3.]).unwrap();
        assert!(
            motion.hits > 0 && (1.3..1.6).contains(&motion.translation[2]),
            "{motion:?}"
        );
    }

    #[test]
    fn sensor_reports_one_pair_for_overlapping_children_and_filters_rays() {
        let parts = json!([
            {"shape":"sphere","position":[-0.5,0,0],"radius":1},
            {"shape":"capsule","position":[0.5,0,0],"radius":1,"height":2}
        ]);
        let mut r = Runtime::<Rules>::from_json(
            &json!({"version":1,"gravity":[0,0,0],"entities":[
                {"id":"zone","body":{"kind":"fixed","sensor":true,"colliders":parts}},
                {"id":"crate","body":{"kind":"dynamic","colliders":parts}}
            ]})
            .to_string(),
        )
        .unwrap();
        r.step_fixed(Input::default());
        assert_eq!(r.world.game_events.len(), 1);
        assert_eq!(r.world.game_events[0].kind, "enter");
        assert_eq!(r.world.game_events[0].name, "crate");
        r.world.set_position("crate", [10., 0., 0.]);
        r.step_fixed(Input::default());
        assert_eq!(r.world.game_events.len(), 1);
        assert_eq!(r.world.game_events[0].kind, "leave");
        assert!(r.world.raycast([0., 0., -2.], [0., 0., 1.], 5.).is_none());
    }

    #[test]
    fn dynamic_compound_lands_on_offset_foot() {
        let mut r = Runtime::<Rules>::from_json(&json!({"version":1,"entities":[
            {"id":"floor","position":[0,-0.5,0],"scale":[20,1,20],"body":{"kind":"fixed"}},
            {"id":"crate","position":[0,3,0],"body":{"kind":"dynamic","lock_rotation":true,"colliders":[
                {"shape":"box","size":[1,1,1]},
                {"shape":"sphere","radius":0.5,"position":[0,-1,0]}
            ]}}
        ]}).to_string()).unwrap();
        for _ in 0..180 {
            r.step_fixed(Input::default());
        }
        let y = r.world.position("crate").unwrap()[1];
        assert!((y - 1.5).abs() < 0.03, "{y}");
    }
}
