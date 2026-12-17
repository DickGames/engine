//! Headless cafe shift: two NPCs, one exclusive work slot, authored NavSurface,
//! engine_core actions, and mauri_gameplay scheduling/utility.

use engine_core::{
    actions::{ActionEvent, ActionState},
    Contact, GameLogic, Input, NavAgent, NavProfile, NavStatus, Runtime, World,
};
use mauri_gameplay::actions::{Scheduler, Step};

use mauri_gameplay::utility::choose;
#[derive(Default)]
struct Shift;
impl GameLogic for Shift {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

fn work_open(actions: &ActionState) -> bool {
    !actions
        .snapshot()
        .any(|o| o.object == "counter" && o.slot == "work")
}

fn work_score(world: &World, actions: &ActionState, actor: &str) -> Option<i32> {
    let choice = actions
        .choices(world, actor, |_, name, _| name == "work")
        .ok()?
        .into_iter()
        .find(|c| c.object == "counter")?;
    Some((-choice.distance * 1000.0) as i32)
}

fn main() {
    let json = r#"{"version":1,"navigation":{"origin":[0,0,0],"cell_size":1,"rows":[
      [0,0,0,0,0,0,0],[0,0,0,0,0,0,0],[0,0,0,0,0,0,0],[0,0,0,0,0,0,0],
      [0,0,0,0,0,0,0],[0,0,0,0,0,0,0],[0,0,0,0,0,0,0]
    ]},"entities":[
      {"id":"npc_a","position":[1,0,1]},
      {"id":"npc_b","position":[1,0,5]},
      {"id":"cup","position":[3.5,1.2,2]},
      {"id":"gate","position":[3.5,0,2.2],"components":{"actions":{"open":{
        "reach":1.1,"effect":{"kind":"door","open":true,"destination":[2.5,0,2.2]}
      }}}},
      {"id":"counter","position":[5,0,3],"components":{"actions":{"work":{
        "reach":5.5,"approach":[0,0,-1.2],
        "effect":{"kind":"hold","slot":"work","anchor":[0,0.9,0],"pose":"serve","yaw":0}
      }}}}
    ]}"#;
    let mut world = Runtime::<Shift>::from_json(json).unwrap().world;
    let mut actions = ActionState::default();
    let mut sched = Scheduler::default();
    let mut nav_a = NavAgent::new(NavProfile::default(), 0.);
    let mut nav_b = NavAgent::new(NavProfile::default(), 0.);

    let score_a = work_score(&world, &actions, "npc_a").expect("npc_a sees counter");
    let score_b = work_score(&world, &actions, "npc_b").expect("npc_b sees counter");
    assert!(score_a > score_b, "npc_a is closer");
    assert_eq!(
        choose(&[("counter", score_a, work_open(&actions))]).as_deref(),
        Some("counter")
    );
    assert_eq!(
        choose(&[("counter", score_b, work_open(&actions))]).as_deref(),
        Some("counter")
    );

    let approach = actions
        .choices(&world, "npc_a", |_, name, _| name == "work")
        .unwrap()
        .into_iter()
        .find(|c| c.object == "counter")
        .expect("work choice")
        .approach;
    nav_a.set_target(approach);
    let mut queue = approach;
    queue[0] -= 1.5;
    nav_b.set_target(queue);

    sched
        .start("npc_a", vec![Step::new("serve", 3, &["work"])])
        .unwrap();
    sched
        .start("npc_b", vec![Step::new("serve", 2, &["work"])])
        .unwrap();

    let mut a_arrived = false;
    let mut b_arrived = false;
    for _ in 0..600 {
        if !a_arrived && nav_a.advance(&mut world, "npc_a", 2.5, 1. / 60.) == NavStatus::Arrived {
            a_arrived = true;
        }
        if !b_arrived && nav_b.advance(&mut world, "npc_b", 2.5, 1. / 60.) == NavStatus::Arrived {
            b_arrived = true;
        }
        if a_arrived && b_arrived {
            break;
        }
    }
    assert!(
        a_arrived && b_arrived,
        "both NPCs reach the counter approach"
    );

    let ActionEvent::Started(occ_a) = actions
        .perform(&mut world, "npc_a", "counter", "work", |_, _| true)
        .expect("npc_a reserves work slot")
    else {
        panic!("expected Started hold");
    };
    assert_eq!(occ_a.slot, "work");
    assert_eq!(occ_a.object, "counter");

    let blocked_b = actions
        .perform(&mut world, "npc_b", "counter", "work", |_, _| true)
        .is_err();
    assert!(blocked_b, "npc_b must wait while npc_a holds the slot");
    assert_eq!(choose(&[("counter", score_b, work_open(&actions))]), None);

    let mut hold_released = false;
    let mut b_started = false;
    let mut b_done = false;
    let mut gen_b = 0u64;

    for _ in 0..12 {
        if b_done {
            break;
        }
        for ev in sched.tick() {
            if ev.actor == "npc_a" && ev.kind == "finish" && ev.action == "serve" {
                assert!(actions
                    .cancel(&mut world, "npc_a", occ_a.generation)
                    .is_some());
                hold_released = true;
            }
            if ev.actor == "npc_b" && ev.kind == "start" && ev.action == "serve" {
                assert!(hold_released, "npc_b serves only after npc_a releases");
                b_started = true;
                let ActionEvent::Started(occ_b) = actions
                    .perform(&mut world, "npc_b", "counter", "work", |_, _| true)
                    .expect("npc_b takes work slot")
                else {
                    panic!("expected Started hold");
                };
                gen_b = occ_b.generation;
            }
            if ev.actor == "npc_b" && ev.kind == "finish" && ev.action == "serve" {
                assert!(actions.cancel(&mut world, "npc_b", gen_b).is_some());
                b_done = true;
            }
        }
    }
    assert!(hold_released);
    assert!(b_started);
    assert!(b_done);
    assert_eq!(actions.snapshot().count(), 0);

    deliver(&mut world, &mut actions).expect("cup delivery");
    println!("cafe_shift ok");
    println!("  choose: npc_a score={score_a} npc_b score={score_b} (a nearer)");
    println!("  approach={approach:?}");
    println!("  nav: npc_a_arrived={a_arrived} npc_b_arrived={b_arrived}");
    println!("  action: npc_b_blocked_while_held={blocked_b}");
    println!("  scheduler: npc_a_released_then_npc_b_served (holds_clear=true)");
}

// No skeleton or mesh needed. The world owns transforms and validates access.
// Carry tracks hand ownership. Only a reachable IK target can receive the cup.
fn deliver(world: &mut World, actions: &mut ActionState) -> Result<(), String> {
    use mauri_gameplay::carry::{Carry, Hand};
    use mauri_gameplay::routes::{route, Edge};
    let mut hands = Carry::new(1.)?;
    let actor = "npc_b";
    hands.register_character(actor)?;
    let [x, y, z] = world.position(actor).unwrap();
    let shoulder = [x + 0.15, y + 1.4, z];
    let pole = [x + 0.5, y + 1., z];
    let cup = world.position("cup").unwrap();
    hands.register_prop("cup", 0.35, cup)?;
    let generation = hands.attach(actor, Hand::Right, "cup")?;
    let grip = hands.grip_held(actor, Hand::Right, shoulder, pole, 0.36, 0.36)?;
    assert!(grip.reached);
    let door = world.position("gate").unwrap();
    let handle = [door[0], 1.15, door[2]];
    let left = Carry::grip_pose(
        [x - 0.15, y + 1.4, z],
        handle,
        [x - 0.5, y + 1., z],
        0.36,
        0.36,
    )?;
    actions.perform(world, actor, "gate", "open", |_, _| {
        left.reached && hands.assert_free(actor, Hand::Left).is_ok()
    })?;
    assert_ne!(world.position("gate").unwrap(), door);
    assert_eq!(hands.owner("cup")?, Some((actor.to_string(), Hand::Right)));
    let table = [x + 0.4, y + 0.9, z + 0.3];
    let pose = Carry::grip_pose(shoulder, table, pole, 0.36, 0.36)?;
    assert!(pose.reached);
    hands.drop(actor, Hand::Right, generation, pose.hand)?;
    world.set_position("cup", hands.pose("cup")?);
    assert_eq!(world.position("cup"), Some(table));
    assert!(hands.owner("cup")?.is_none());
    let edge = |from: &str, to: &str, mode: &str, seats| Edge {
        from: from.into(),
        to: to.into(),
        mode: mode.into(),
        cost: 1,
        seats,
        open: true,
    };
    let mut edges = [
        edge("cafe", "dock", "walk", 3),
        edge("dock", "island", "ferry", 2),
        edge("cafe", "island", "lift", 1),
    ];
    let path = route("cafe", "island", 2, &edges).unwrap();
    assert_eq!(path, edges[..2]);
    edges[1].open = false;
    assert!(route("cafe", "island", 2, &edges).is_none());
    println!("  right hand cup, left hand gate, table {table:?}; walk and ferry for two, closed link rejected");
    Ok(())
}
