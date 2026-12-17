use mauri_gameplay::passage::{Action, Body, Config, Lane, Passage};

#[derive(Clone, Debug, PartialEq)]
struct SimAgent {
    id: String,
    lane: Lane,
    position: [f32; 3],
    velocity: [f32; 3],
    goal: [f32; 3],
    done: bool,
}

fn config() -> Config {
    Config {
        batch_size: 2,
        hold_timeout: 600,
        max_speed: 5.0,
        slowing_radius: 2.5,
        stopping_radius: 0.3,
    }
}

fn group(prefix: &str, lane: Lane, start: [f32; 3], goal: [f32; 3], n: usize) -> Vec<SimAgent> {
    (0..n)
        .map(|i| {
            let offset = (i as f32) * 0.4;
            SimAgent {
                id: format!("{prefix}{i}"),
                lane,
                position: [start[0], start[1], start[2] + offset],
                velocity: [0.0, 0.0, 0.0],
                goal: [goal[0], goal[1], goal[2] + offset],
                done: false,
            }
        })
        .collect()
}

fn integrate(agent: &mut SimAgent, steer: [f32; 3], dt: f32) {
    agent.velocity = [
        agent.velocity[0] + steer[0] * dt,
        agent.velocity[1] + steer[1] * dt,
        agent.velocity[2] + steer[2] * dt,
    ];
    let speed = (agent.velocity[0] * agent.velocity[0]
        + agent.velocity[1] * agent.velocity[1]
        + agent.velocity[2] * agent.velocity[2])
        .sqrt();
    let max = 5.0;
    if speed > max && speed > 0.0 {
        let s = max / speed;
        agent.velocity = [
            agent.velocity[0] * s,
            agent.velocity[1] * s,
            agent.velocity[2] * s,
        ];
    }
    agent.position = [
        agent.position[0] + agent.velocity[0] * dt,
        agent.position[1] + agent.velocity[1] * dt,
        agent.position[2] + agent.velocity[2] * dt,
    ];
}

fn run_crossing() -> (Vec<String>, u64, usize) {
    let mut passage = Passage::new(config()).unwrap();
    let mut agents = group("w", Lane::AToB, [-8.0, 0.0, 0.0], [8.0, 0.0, 0.0], 2);
    agents.extend(group("e", Lane::BToA, [8.0, 0.0, 0.0], [-8.0, 0.0, 0.0], 2));
    for a in &agents {
        passage.request(&a.id, a.lane).unwrap();
    }

    let dt = 1.0 / 30.0;
    let mut finish_order = Vec::new();
    let limit = 4_000u64;

    for _ in 0..limit {
        let bodies: Vec<Body<'_>> = agents
            .iter()
            .filter(|a| !a.done)
            .map(|a| Body {
                id: a.id.as_str(),
                position: a.position,
                velocity: a.velocity,
                goal: a.goal,
            })
            .collect();
        if bodies.is_empty() {
            break;
        }

        let decisions = passage.tick(&bodies).unwrap();

        // No simultaneous conflicting traversal: one active lane, one Go lane.
        if let Some(lane) = passage.active_lane() {
            for h in passage.active() {
                let agent = agents.iter().find(|a| a.id == h).unwrap();
                assert_eq!(agent.lane, lane, "holder {} wrong lane", h);
            }
        }
        let mut go_lanes = Vec::new();
        for d in &decisions {
            if matches!(d.action, Action::Go { .. }) {
                let agent = agents.iter().find(|a| a.id == d.id).unwrap();
                if !go_lanes.contains(&agent.lane) {
                    go_lanes.push(agent.lane);
                }
            }
        }
        assert!(
            go_lanes.len() <= 1,
            "conflicting Go lanes in one tick: {go_lanes:?}"
        );

        for d in &decisions {
            let Some(agent) = agents.iter_mut().find(|a| a.id == d.id) else {
                continue;
            };
            match &d.action {
                Action::Go { steer } => integrate(agent, *steer, dt),
                Action::Wait => {
                    agent.velocity = [0.0, 0.0, 0.0];
                }
                Action::Released => {
                    agent.done = true;
                    agent.velocity = [0.0, 0.0, 0.0];
                    finish_order.push(agent.id.clone());
                }
                Action::TimedOut | Action::Cancelled => {
                    panic!("unexpected {:?} for {}", d.action, d.id);
                }
            }
        }
    }

    assert!(
        agents.iter().all(|a| a.done),
        "not all agents finished within {limit} ticks; active={:?} queued={:?}",
        passage.active(),
        passage.queued()
    );
    // Finite progress: each side advanced past the corridor midpoint.
    for a in &agents {
        match a.lane {
            Lane::AToB => assert!(a.position[0] > 0.0, "{} stuck at {:?}", a.id, a.position),
            Lane::BToA => assert!(a.position[0] < 0.0, "{} stuck at {:?}", a.id, a.position),
        }
    }
    (finish_order, passage.tick_count(), agents.len())
}

#[test]
fn opposite_groups_cross_without_conflict_and_repeat() {
    let (order_a, ticks_a, n_a) = run_crossing();
    let (order_b, ticks_b, _) = run_crossing();
    assert_eq!(n_a, 4);
    assert_eq!(order_a.len(), 4);
    assert_eq!(order_a, order_b);
    assert_eq!(ticks_a, ticks_b);
    assert!(ticks_a > 0 && ticks_a < 4_000);
}

#[test]
fn new_closer_arrival_cannot_starve_earlier_lane_request() {
    let cfg = Config {
        batch_size: 1,
        hold_timeout: 200,
        max_speed: 8.0,
        slowing_radius: 1.0,
        stopping_radius: 0.5,
    };
    let far = Body {
        id: "early",
        position: [-20.0, 0.0, 0.0],
        velocity: [0.0, 0.0, 0.0],
        goal: [10.0, 0.0, 0.0],
    };
    let near = Body {
        id: "late",
        position: [-0.5, 0.0, 0.0],
        velocity: [0.0, 0.0, 0.0],
        goal: [10.0, 0.0, 0.0],
    };
    let mut granted = None;
    for bodies in [[far, near], [near, far]] {
        let mut q = Passage::new(cfg).unwrap();
        q.request("early", Lane::AToB).unwrap();
        q.close();
        assert!(q
            .tick(&[far])
            .unwrap()
            .iter()
            .all(|d| matches!(d.action, Action::Wait)));
        q.request("late", Lane::AToB).unwrap();
        q.reopen();
        let d = q.tick(&bodies).unwrap();
        assert_eq!(q.active(), vec!["early"]);
        assert!(d
            .iter()
            .any(|x| x.id == "early" && matches!(x.action, Action::Go { .. })));
        assert!(d
            .iter()
            .any(|x| x.id == "late" && matches!(x.action, Action::Wait)));
        granted = Some(q.active()[0].to_string());
    }
    assert_eq!(granted.as_deref(), Some("early"));
}

#[test]
fn timeout_cancel_and_manual_release_errors() {
    let mut p = Passage::new(Config {
        batch_size: 1,
        hold_timeout: 2,
        max_speed: 1.0,
        slowing_radius: 4.0,
        stopping_radius: 0.1,
    })
    .unwrap();
    p.request("slow", Lane::AToB).unwrap();
    let body = |id: &'static str| Body {
        id,
        position: [0.0, 0.0, 0.0],
        velocity: [0.0, 0.0, 0.0],
        goal: [100.0, 0.0, 0.0],
    };
    // Grant at tick 1 (holder.since == 1)
    let d = p.tick(&[body("slow")]).unwrap();
    assert!(matches!(d[0].action, Action::Go { .. }));
    // tick 2: elapsed 1 < 2
    let d = p.tick(&[body("slow")]).unwrap();
    assert!(matches!(d[0].action, Action::Go { .. }));
    // tick 3: elapsed 2 >= hold_timeout
    let d = p.tick(&[body("slow")]).unwrap();
    assert!(matches!(d[0].action, Action::TimedOut));
    assert!(p.active().is_empty());

    p.request("x", Lane::BToA).unwrap();
    let cancel = p.cancel("x").unwrap().unwrap();
    assert!(matches!(cancel.action, Action::Cancelled));
    assert!(p.cancel("x").is_err());
    assert!(p.release("x").is_err());
}

#[test]
fn closed_passage_reopens_and_fair_batches_alternate() {
    let mut p = Passage::new(Config {
        batch_size: 1,
        hold_timeout: 200,
        max_speed: 8.0,
        slowing_radius: 1.0,
        stopping_radius: 0.5,
    })
    .unwrap();
    p.request("a0", Lane::AToB).unwrap();
    p.request("b0", Lane::BToA).unwrap();
    p.close();
    let bodies = [
        Body {
            id: "a0",
            position: [-2.0, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            goal: [2.0, 0.0, 0.0],
        },
        Body {
            id: "b0",
            position: [2.0, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            goal: [-2.0, 0.0, 0.0],
        },
    ];
    let d = p.tick(&bodies).unwrap();
    assert!(d.iter().all(|x| matches!(x.action, Action::Wait)));
    p.reopen();

    let mut first_lane = None;
    for _ in 0..40 {
        let decisions = p.tick(&bodies).unwrap();
        if let Some(lane) = p.active_lane() {
            first_lane = Some(lane);
            // Finish the holder by reporting arrival next ticks near goal.
            let id = p.active()[0].to_string();
            let near = match lane {
                Lane::AToB => Body {
                    id: id.as_str(),
                    position: [2.0, 0.0, 0.0],
                    velocity: [0.0, 0.0, 0.0],
                    goal: [2.0, 0.0, 0.0],
                },
                Lane::BToA => Body {
                    id: id.as_str(),
                    position: [-2.0, 0.0, 0.0],
                    velocity: [0.0, 0.0, 0.0],
                    goal: [-2.0, 0.0, 0.0],
                },
            };
            let other = bodies.iter().find(|b| b.id != id).copied().unwrap();
            let d2 = p.tick(&[near, other]).unwrap();
            assert!(d2.iter().any(|x| x.id == id && matches!(x.action, Action::Released)));
            break;
        }
        let _ = decisions;
    }
    let first = first_lane.expect("batch should start after reopen");
    // Next batch should prefer the opposite lane when that queue is non-empty.
    let d = p.tick(&bodies).unwrap();
    let second = p.active_lane().expect("second batch");
    assert_eq!(second, first.opposite());
    assert!(d.iter().any(|x| matches!(x.action, Action::Go { .. })));
}
