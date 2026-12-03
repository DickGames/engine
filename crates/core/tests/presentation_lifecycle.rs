//! Compare the incremental presentation visible to the game host with a complete
//! snapshot, including frames between simulation ticks and independent readers.
use engine_core::{Contact, Entity, FrameHistory, GameLogic, Input, Runtime, World};
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;

#[derive(Default, Deserialize, Debug, Clone, PartialEq)]
struct Draw {
    id: String,
    position: [f32; 3],
    rotation: [f32; 4],
    scale: [f32; 3],
    #[serde(flatten)]
    rest: HashMap<String, Value>,
}

#[derive(Deserialize)]
struct Packet {
    reset: bool,
    sequence: u32,
    order: Option<Vec<String>>,
    updates: Vec<(usize, Draw)>,
    poses: Vec<(usize, [f32; 3], [f32; 4], [f32; 3])>,
    game_events: Vec<Value>,
}

#[derive(Default)]
struct Reader {
    history: FrameHistory,
    entities: Vec<Draw>,
    sequence: u32,
}

impl Reader {
    fn check(&mut self, game: &Runtime<Rules>, interpolate: bool, reset: bool) -> Vec<Value> {
        let bytes = self.history.encode(game, interpolate, reset);
        let packet: Packet = rmp_serde::from_slice(&bytes).unwrap();
        if packet.reset {
            self.entities.clear();
            self.sequence = 0;
        }
        self.sequence += 1;
        assert_eq!(packet.sequence, self.sequence);

        if let Some(order) = packet.order {
            let mut old: HashMap<_, _> =
                self.entities.drain(..).map(|d| (d.id.clone(), d)).collect();
            self.entities = order
                .into_iter()
                .map(|id| old.remove(&id).unwrap_or_default())
                .collect();
        }
        for (i, draw) in packet.updates {
            self.entities[i] = draw;
        }
        for (i, pos, rot, scale) in packet.poses {
            let draw = &mut self.entities[i];
            (draw.position, draw.rotation, draw.scale) = (pos, rot, scale);
        }
        #[derive(Deserialize)]
        struct Snapshot {
            entities: Vec<Draw>,
            game_events: Vec<Value>,
        }
        let expected: Snapshot = rmp_serde::from_slice(&game.frame_bytes(interpolate)).unwrap();
        assert_eq!(self.entities, expected.entities);
        assert_eq!(packet.game_events, expected.game_events);
        packet.game_events
    }

    fn entity(&self, id: &str) -> &Draw {
        self.entities.iter().find(|d| d.id == id).unwrap()
    }
}

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        for command in w.ui_actions().to_vec() {
            w.emit("command", &command);
            match command.as_str() {
                "remove" => {
                    assert!(w.remove("branch"));
                    w.emit("removed", "branch");
                }
                "spawn" => {
                    w.spawn(Entity::new("branch")).unwrap();
                    w.emit("spawned", "branch");
                }
                _ => {}
            }
        }
        w.emit("tick", &w.tick.to_string());
        if input.x != 0. {
            let [x, y, z] = w.position("root").unwrap();
            w.set_position("root", [x + input.x, y, z]);
        }
    }
}

const SCENE: &str = r#"{"version":1,"entities":[
    {"id":"root"},{"id":"branch","parent":"root","position":[2,0,0]},
    {"id":"leaf","parent":"branch","position":[3,0,0]},{"id":"unrelated"}
]}"#;

#[test]
fn interpolated_descendants_match_full_snapshots_for_independent_consumers() {
    let mut game = Runtime::<Rules>::from_json(SCENE).unwrap();
    let (mut frequent, mut delayed) = (Reader::default(), Reader::default());
    frequent.check(&game, true, false);
    delayed.check(&game, false, false);
    game.step(
        1.25 / 60.,
        Input {
            x: 1.,
            ..Default::default()
        },
    );
    frequent.check(&game, true, false);
    assert!((frequent.entity("leaf").position[0] - 5.25).abs() < 1e-5);

    // Only interpolation alpha changes; gameplay has not moved the parent again.
    game.step(0.5 / 60., Input::default());
    frequent.check(&game, true, false);
    assert!((frequent.entity("leaf").position[0] - 5.75).abs() < 1e-5);
    delayed.check(&game, false, false);
    assert_eq!(delayed.entity("leaf").position[0], 6.);

    // Settling the previous endpoints must invalidate the entire subtree.
    game.step(0.5 / 60., Input::default());
    frequent.check(&game, true, false);
    assert_eq!(frequent.entity("leaf").position[0], 6.);
    game.world.set_rotation("root", [0., 0., 1., 0.]);
    game.world.set_visible("root", false);
    game.world.set_color("unrelated", [0., 0.5, 1., 1.]);
    frequent.check(&game, true, false);
    delayed.check(&game, false, false);
    assert_eq!(delayed.entity("leaf").position[0], -4.);
    assert_eq!(frequent.entity("leaf").rest["visible"], false);

    // Install a new previous endpoint even when the authoritative position is unchanged.
    game.world
        .set_position_history("root", [-3., 0., 0.], [1., 0., 0.]);
    frequent.check(&game, true, false);
    delayed.check(&game, false, false);
    frequent.check(&game, false, false);
    frequent.check(&game, true, false);
}

#[test]
fn out_of_date_reader_handles_recreated_ids_subtree_removal_and_level_switch() {
    let mut game = Runtime::<Rules>::from_json(SCENE).unwrap();
    let mut reader = Reader::default();
    reader.check(&game, true, false);
    let branch = game.world.key("branch").unwrap();
    let leaf = game.world.key("leaf").unwrap();
    let root = game.world.key("root").unwrap();
    game.world.set_color("branch", [1., 0., 0., 1.]);
    game.world.remove("branch");
    let mut replacement = Entity::new("branch");
    replacement.position = [7., 8., 9.];
    let next = game.world.spawn(replacement).unwrap();
    assert_ne!(next, branch);
    assert!(game.world.entity(branch).is_none() && game.world.entity(leaf).is_none());
    reader.check(&game, true, false);
    assert_eq!(reader.entity("branch").position, [7., 8., 9.]);
    assert!(reader.entities.iter().all(|d| d.id != "leaf"));
    assert!(game.replace_scene(r#"{"version":99}"#).is_err());
    reader.check(&game, true, false);
    assert!(game.world.entity(next).is_some());

    game.replace_scene(SCENE).unwrap();
    reader.check(&game, true, true);
    assert!(game.world.entity(root).is_none() && game.world.entity(next).is_none());
    assert_eq!(reader.entity("leaf").position, [5., 0., 0.]);
    let old = game.world.key("root").unwrap();
    game.reset();
    assert!(game.world.entity(old).is_none());
    reader.check(&game, true, false);
}

#[test]
fn commands_keep_order_and_game_events_span_only_the_current_host_step() {
    let mut game = Runtime::<Rules>::from_json(SCENE).unwrap();
    let mut reader = Reader::default();
    let names = |events: Vec<Value>| -> Vec<String> {
        events
            .iter()
            .map(|e| {
                format!(
                    "{} {}",
                    e["kind"].as_str().unwrap(),
                    e["name"].as_str().unwrap()
                )
            })
            .collect()
    };
    let original = game.world.key("branch").unwrap();
    game.command("remove").unwrap();
    game.command("spawn").unwrap();
    game.step(0.25 / 60., Input::default());
    assert!(reader.check(&game, true, false).is_empty());
    game.step(2. / 60., Input::default());
    assert_eq!(
        names(reader.check(&game, true, false)),
        [
            "command remove",
            "removed branch",
            "command spawn",
            "spawned branch",
            "tick 1",
            "tick 2"
        ]
    );
    assert_ne!(game.world.key("branch").unwrap(), original);
    assert!(game.world.entity(original).is_none());
    assert!(reader.entities.iter().all(|d| d.id != "leaf"));
    game.step(0., Input::default());
    assert!(reader.check(&game, false, false).is_empty());
    game.command("obsolete").unwrap();
    game.replace_scene(SCENE).unwrap();
    game.step_fixed(Input::default());
    assert_eq!(names(reader.check(&game, false, true)), ["tick 1"]);
}

#[test]
fn idle_frame_and_isolated_change_skip_unrelated_draws() {
    let entities: Vec<_> = (0..1024)
        .map(|i| Entity::new(&format!("item-{i}")))
        .collect();
    let scene = engine_core::Scene {
        entities,
        ..Default::default()
    };
    let mut game = Runtime::<Rules>::new(scene).unwrap();
    let mut reader = Reader::default();
    reader.check(&game, false, false);
    assert!(reader.history.full_scan());
    reader.check(&game, false, false);
    assert!(!reader.history.full_scan());
    assert_eq!(reader.history.entities_examined(), 0);
    game.world.set_position("item-1000", [3., 4., 0.]);
    game.world.set_color("item-1000", [1., 0., 0., 1.]);
    reader.check(&game, false, false);
    assert!(!reader.history.full_scan());
    assert_eq!(reader.history.entities_examined(), 1);
}

#[test]
#[cfg(feature = "physics")]
fn physics_and_animation_advance_between_sparse_reads() {
    let mut game = Runtime::<Rules>::from_json(
        r#"{"version":1,"entities":[
        {"id":"ball","position":[0,3,0],"shape":"sphere","body":{"kind":"dynamic"}},
        {"id":"marker","parent":"ball","position":[2,0,0]},
        {"id":"actor","shape":"mesh","asset":"actor.glb","animator":{"initial":"idle",
         "states":{"idle":{"clip":"Idle"},"walk":{"clip":"Walk"}}}},
        {"id":"stationary"}
    ]}"#,
    )
    .unwrap();
    let mut reader = Reader::default();
    reader.check(&game, true, false);
    game.world.set_animation_state("actor", "walk").unwrap();
    for _ in 0..6 {
        game.step_fixed(Input::default());
    }
    reader.check(&game, true, false);
    assert_eq!(reader.entity("actor").rest["animation_state"], "walk");
    assert!(reader.entity("marker").position[1] < 3.);
    assert_eq!(reader.history.entities_examined(), 3);
}
