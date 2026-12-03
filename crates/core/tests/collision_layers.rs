use engine_core::{Body, Scene};

#[test]
fn legacy_body_accepts_every_layer_and_authored_masks_are_unsigned() {
    let body: Body = serde_json::from_str(r#"{"kind":"fixed"}"#).unwrap();
    assert_eq!(body.collision_layers, u32::MAX);
    assert_eq!(body.collision_mask, u32::MAX);
    for invalid in ["-1", "4294967296", "2.5"] {
        let json = format!(
            r#"{{"version":1,"entities":[{{"id":"floor","body":{{"kind":"fixed","collision_mask":{invalid}}}}}]}}"#
        );
        assert!(Scene::parse(&json).is_err());
    }
}

#[cfg(feature = "physics")]
mod movement {
    use engine_core::{Contact, GameLogic, Input, RayFilter, Runtime, World};

    #[derive(Default)]
    struct Rules;

    impl GameLogic for Rules {
        fn fixed_update(&mut self, world: &mut World, _: Input, events: &[Contact]) {
            for event in events {
                let peer = if event.a == "player" {
                    &event.b
                } else if event.b == "player" {
                    &event.a
                } else {
                    continue;
                };
                if event.started {
                    world.emit("contact", peer);
                }
            }
        }
    }

    #[test]
    fn query_filters_cover_sensors_exclusions_both_masks_and_high_bit() {
        let mut r = Runtime::<Rules>::from_json(r#"{"version":1,"entities":[
            {"id":"ignored","position":[0,0,1],"body":{"kind":"fixed","collision_layers":2,"collision_mask":4}},
            {"id":"trigger","position":[0,0,2],"body":{"kind":"fixed","collision_layers":2,"collision_mask":1,"sensor":true}},
            {"id":"wall","position":[0,0,3],"body":{"kind":"fixed","collision_layers":2,"collision_mask":1}},
            {"id":"far","position":[0,0,4],"body":{"kind":"fixed","collision_layers":2147483648,"collision_mask":1}}
        ]}"#).unwrap();
        let filter = RayFilter {
            layers: 1,
            mask: 2,
            ..Default::default()
        };
        let mut query = |filter| {
            r.world
                .raycast_filtered([0.; 3], [0., 0., 1.], 8., filter)
                .map(|(id, t)| (id.to_owned(), t))
        };
        assert_eq!(query(filter), Some(("wall".into(), 2.5)));
        assert_eq!(
            query(RayFilter {
                include_sensors: true,
                ..filter
            }),
            Some(("trigger".into(), 1.5))
        );
        assert_eq!(
            query(RayFilter {
                exclude: Some("trigger"),
                include_sensors: true,
                ..filter
            }),
            Some(("wall".into(), 2.5))
        );
        assert_eq!(
            query(RayFilter {
                mask: 1 << 31,
                ..filter
            }),
            Some(("far".into(), 3.5))
        );
        assert!(query(RayFilter { mask: 0, ..filter }).is_none());
        assert_eq!(
            r.world.raycast([0.; 3], [0., 0., 1.], 8.),
            Some(("ignored", 0.5))
        );
    }

    #[test]
    fn dynamics_fall_through_excluded_floor_and_rest_on_accepted_layer() {
        let mut r = Runtime::<Rules>::from_json(r#"{"version":1,"entities":[
            {"id":"crate","position":[0,3,0],"body":{"kind":"dynamic","collision_layers":1,"collision_mask":2}},
            {"id":"upper","position":[0,1,0],"scale":[4,0.2,4],"body":{"kind":"fixed","collision_layers":4,"collision_mask":1}},
            {"id":"lower","position":[0,-1,0],"scale":[4,0.2,4],"body":{"kind":"fixed","collision_layers":2,"collision_mask":1}}
        ]}"#).unwrap();
        for _ in 0..180 {
            r.step_fixed(Input::default());
        }
        let y = r.world.position("crate").unwrap()[1];
        assert!(
            (y + 0.4).abs() < 0.03,
            "crate must rest on the lower floor, y={y}"
        );
    }

    #[test]
    fn same_groups_drive_compound_sweep_and_sensor_events() {
        let mut r = Runtime::<Rules>::from_json(r#"{"version":1,"gravity":[0,0,0],"entities":[
            {"id":"player","body":{"kind":"kinematic","collision_layers":1,"collision_mask":6}},
            {"id":"zone","body":{"kind":"fixed","sensor":true,"collision_layers":4,"collision_mask":1}},
            {"id":"muted","body":{"kind":"fixed","sensor":true,"collision_layers":4,"collision_mask":2}},
            {"id":"decoration","position":[0,0,2],"body":{"kind":"fixed","collision_layers":8,"collision_mask":1}},
            {"id":"one-way-filter","position":[0,0,3],"body":{"kind":"fixed","collision_layers":2,"collision_mask":8}},
            {"id":"wall","position":[0,0,5],"body":{"kind":"fixed","collision_layers":2,"collision_mask":1,
                "colliders":[{"shape":"box","size":[1,1,1]},{"shape":"box","size":[1,1,1],"position":[1,0,0]}]}}
        ]}"#).unwrap();
        r.step_fixed(Input::default());
        assert_eq!(r.world.game_events.len(), 1);
        assert_eq!(r.world.game_events[0].name, "zone");
        let motion = r.world.move_character("player", [0., 0., 8.]).unwrap();
        assert!(
            motion.hits > 0 && (3.8..4.1).contains(&motion.translation[2]),
            "{motion:?}"
        );
    }
}
