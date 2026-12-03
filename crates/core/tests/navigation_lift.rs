#![cfg(feature = "physics")]

use engine_core::{Contact, GameLogic, Input, NavAgent, NavProfile, NavStatus, Runtime, World};
use serde_json::json;

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

#[test]
fn agent_waits_on_landing_rides_actual_deck_and_walks_off_in_both_directions() {
    let mut game = Runtime::<Rules>::from_json(
        &json!({
            "version":1,
            "navigation":{
                "origin":[0,0,0],"cell_size":1,"rows":[[0,0]],
                "layers":[{"rows":[[3,3]]}],
                "links":[{"from":[0,1,0],"to":[1,1,0],"platform":"deck"}]
            },
            "entities":[
                {"id":"lower","position":[0,-0.1,0],"scale":[1,0.2,1],"body":{"kind":"fixed"}},
                {"id":"upper","position":[0,2.9,0],"scale":[1,0.2,1],"body":{"kind":"fixed"}},
                {"id":"deck","position":[1,2.9,0],"scale":[1,0.2,1],"body":{"kind":"kinematic"}},
                {"id":"rider","position":[0,0.505,0],"scale":[0.3,1,0.3],
                 "body":{"kind":"kinematic","character":{"move_with_platform":true,"step_height":0.18,"step_width":0.08,"snap_distance":0.2}}}
            ]
        })
        .to_string(),
    )
    .unwrap();
    let w = &mut game.world;
    let mut agent = NavAgent::new(NavProfile::default(), 0.5);
    for (board, exit) in [(0., 3.), (3., 0.)] {
        agent.set_target([0., exit, 0.]);
        w.set_position("deck", [1., exit - 0.1, 0.]);
        for _ in 0..50 {
            assert_eq!(agent.advance(w, "rider", 2., 0.02), NavStatus::Blocked);
            assert!(w.position("rider").unwrap()[0].abs() < 0.005);
        }
        w.set_position("deck", [1., board - 0.1, 0.]);
        for _ in 0..60 {
            agent.advance(w, "rider", 2., 0.02);
        }
        assert!((w.position("rider").unwrap()[0] - 1.).abs() < 0.005);
        for step in 1..=60 {
            if step == 30 && board == 3. {
                agent.set_target([0.1, exit, 0.]);
            }
            let y = board + (exit - board) * step as f32 / 60.;
            w.set_position("deck", [1., y - 0.1, 0.]);
            agent.advance(w, "rider", 2., 0.02);
            let pos = w.position("rider").unwrap();
            assert!((pos[1] - 0.5 - y).abs() < 0.025, "deck {y}, rider {pos:?}");
        }
        for _ in 0..60 {
            agent.advance(w, "rider", 2., 0.02);
        }
        assert_eq!(agent.status(), NavStatus::Arrived);
        let goal_x = if board == 3. { 0.1 } else { 0. };
        assert!((w.position("rider").unwrap()[0] - goal_x).abs() < 0.005);
    }
}
