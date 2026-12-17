//! Public consumer: planner waypoints from `engine_navigation` plus `Passage`
//! arbitration through the dock↔cafe door. No path planner code here.

use engine_navigation::bake::{bake, bake_dirty, BakeParams};
use engine_navigation::{NavLayer, NavLink, NavObstacle, NavProfile, NavSurface, Navigation};
use mauri_gameplay::passage::{Action, Body, Config, Lane, Passage};
use mauri_gameplay::steering;

const CELL: f32 = 1.0;
const DOCK_START: [f32; 3] = [0.5, 0.0, 1.5];
const CAFE_GOAL: [f32; 3] = [6.5, 3.0, 1.5];
const DT: f32 = 1.0 / 30.0;
const LIMIT: u64 = 6_000;

fn params() -> BakeParams {
    BakeParams {
        cell_size: CELL,
        max_slope_degrees: 45.0,
        up: [0.0, 1.0, 0.0],
        support_samples: 2,
        min_clearance: 1.5,
        height_step: 0.25,
    }
}

fn grid_origin() -> [f32; 3] {
    [0.5 * CELL, 0.0, 0.5 * CELL]
}

fn flat_tris(w: f32, d: f32, y: f32) -> Vec<[[f32; 3]; 3]> {
    vec![
        [[0.0, y, 0.0], [w, y, 0.0], [w, y, d]],
        [[0.0, y, 0.0], [w, y, d], [0.0, y, d]],
    ]
}

/// Dock (layer 0) and cafe (layer 1) joined by one door link — same shape as
/// `crates/navigation/tests/storeys.rs`.
fn compose_dock_cafe() -> NavSurface {
    let origin = grid_origin();
    let p = params();
    let dock = bake(origin, 7, 3, &flat_tris(7.0, 3.0, 0.0), &[], p).expect("dock bake");
    let cafe = bake(origin, 7, 3, &flat_tris(7.0, 3.0, 3.0), &[], p).expect("cafe bake");
    let mut surface = dock;
    surface.layers = vec![NavLayer { rows: cafe.rows }];
    surface.links = vec![NavLink {
        from: [0, 3, 1],
        to: [1, 3, 1],
        bidirectional: true,
        platform: Some("door".into()),
    }];
    surface.validate().expect("composed storeys");
    surface
}

fn door_cutout() -> NavObstacle {
    NavObstacle {
        id: "door".into(),
        min: [2.45, 0.0, 0.45],
        max: [3.55, 2.0, 1.55],
        enabled: true,
    }
}

fn passage_config() -> Config {
    Config {
        batch_size: 2,
        hold_timeout: 800,
        max_speed: 5.0,
        slowing_radius: 2.5,
        stopping_radius: 0.35,
    }
}

fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    (dx * dx + dy * dy + dz * dz).sqrt()
}

fn integrate(position: &mut [f32; 3], velocity: &mut [f32; 3], steer: [f32; 3], max_speed: f32) {
    *velocity = [
        velocity[0] + steer[0] * DT,
        velocity[1] + steer[1] * DT,
        velocity[2] + steer[2] * DT,
    ];
    let speed = (velocity[0] * velocity[0]
        + velocity[1] * velocity[1]
        + velocity[2] * velocity[2])
        .sqrt();
    if speed > max_speed && speed > 0.0 {
        let s = max_speed / speed;
        *velocity = [velocity[0] * s, velocity[1] * s, velocity[2] * s];
    }
    *position = [
        position[0] + velocity[0] * DT,
        position[1] + velocity[1] * DT,
        position[2] + velocity[2] * DT,
    ];
}

#[derive(Clone, Debug, PartialEq)]
struct Agent {
    id: String,
    lane: Lane,
    position: [f32; 3],
    velocity: [f32; 3],
    /// Planner waypoints excluding start; last is the trip goal.
    waypoints: Vec<[f32; 3]>,
    wp: usize,
    /// True while [`Passage`] owns corridor motion.
    in_passage: bool,
    /// Set after a corridor release so the agent does not re-queue at the landing.
    crossed: bool,
    done: bool,
}

impl Agent {
    fn waypoint_goal(&self) -> [f32; 3] {
        self.waypoints
            .get(self.wp)
            .copied()
            .unwrap_or(*self.waypoints.last().unwrap_or(&self.position))
    }

    fn trip_end(&self) -> [f32; 3] {
        *self.waypoints.last().unwrap_or(&self.position)
    }

    /// Corridor exit for [`Passage`]: far side of the door, else trip end.
    fn passage_goal(&self) -> [f32; 3] {
        match self.lane {
            Lane::AToB => self
                .waypoints
                .iter()
                .copied()
                .find(|w| w[1] >= 2.5)
                .unwrap_or_else(|| self.trip_end()),
            Lane::BToA => self
                .waypoints
                .iter()
                .copied()
                .find(|w| w[1] <= 0.5)
                .unwrap_or_else(|| self.trip_end()),
        }
    }

    fn advance_waypoints(&mut self, stop: f32) {
        while self.wp + 1 < self.waypoints.len()
            && dist(self.position, self.waypoint_goal()) <= stop
        {
            self.wp += 1;
        }
        if dist(self.position, self.trip_end()) <= stop {
            self.done = true;
            self.velocity = [0.0, 0.0, 0.0];
        }
    }

    /// Near the authored door landings (storeys link column).
    fn near_door(&self) -> bool {
        (self.position[0] - 3.5).abs() < 1.25 && (self.position[2] - 1.5).abs() < 1.25
    }
}

fn group(
    prefix: &str,
    lane: Lane,
    start: [f32; 3],
    waypoints: &[[f32; 3]],
    n: usize,
) -> Vec<Agent> {
    (0..n)
        .map(|i| {
            let offset = (i as f32) * 0.35;
            let shift = |p: [f32; 3]| [p[0], p[1], p[2] + offset];
            Agent {
                id: format!("{prefix}{i}"),
                lane,
                position: shift(start),
                velocity: [0.0, 0.0, 0.0],
                waypoints: waypoints.iter().copied().map(shift).collect(),
                wp: 0,
                in_passage: false,
                crossed: false,
                done: false,
            }
        })
        .collect()
}

fn plan_both(nav: &Navigation) -> (Vec<[f32; 3]>, Vec<[f32; 3]>) {
    let profile = NavProfile::default();
    let up = nav
        .find_path(DOCK_START, CAFE_GOAL, profile)
        .expect("dock to cafe");
    assert!(!up.is_empty());
    assert_eq!(up.last().map(|w| w[1]), Some(3.0));
    let down = nav
        .find_path(CAFE_GOAL, DOCK_START, profile)
        .expect("cafe to dock");
    assert!(!down.is_empty());
    assert_eq!(down.last().map(|w| w[1]), Some(0.0));
    (up, down)
}

#[derive(Clone, Debug, PartialEq)]
struct RunTrace {
    finish_order: Vec<String>,
    ticks: u64,
    heights_at_release: Vec<(String, i32)>,
}

fn run_opposing(close_at: Option<u64>, reopen_after: u64) -> RunTrace {
    let open = compose_dock_cafe();
    let mut nav = Navigation::new(open.clone()).expect("open nav");
    let (up, down) = plan_both(&nav);

    let mut passage = Passage::new(passage_config()).unwrap();
    let mut agents = group("w", Lane::AToB, DOCK_START, &up, 2);
    agents.extend(group("e", Lane::BToA, CAFE_GOAL, &down, 2));

    let mut finish_order = Vec::new();
    let mut heights_at_release = Vec::new();
    let mut closed = false;
    let mut reopened = false;
    let stop = passage_config().stopping_radius;
    let max_speed = passage_config().max_speed;

    for tick in 0..LIMIT {
        if close_at == Some(tick) && !closed {
            let blocked = bake_dirty(
                &open,
                [2.0, -0.5, 0.0],
                [4.0, 2.5, 2.0],
                &flat_tris(7.0, 3.0, 0.0),
                &[door_cutout()],
                params(),
            )
            .expect("dirty block");
            assert!(blocked.links.is_empty(), "door link dropped while closed");
            nav = Navigation::new(blocked).expect("blocked nav");
            assert!(nav
                .find_path(DOCK_START, CAFE_GOAL, NavProfile::default())
                .is_none());
            passage.close();
            closed = true;
        }
        if closed && !reopened && tick >= close_at.unwrap_or(0).saturating_add(reopen_after) {
            let restored = bake_dirty(
                &open,
                [2.0, -0.5, 0.0],
                [4.0, 2.5, 2.0],
                &flat_tris(7.0, 3.0, 0.0),
                &[],
                params(),
            )
            .expect("dirty reopen");
            assert_eq!(restored.links.len(), 1);
            nav = Navigation::new(restored).expect("reopened nav");
            let (up2, down2) = plan_both(&nav);
            for a in &mut agents {
                if a.done {
                    continue;
                }
                let path = match a.lane {
                    Lane::AToB => &up2,
                    Lane::BToA => &down2,
                };
                // Recomputed route from current pose toward the trip end.
                let end = *path.last().expect("path end");
                let fresh = nav
                    .find_path(a.position, end, NavProfile::default())
                    .expect("recomputed route");
                a.waypoints = if fresh.is_empty() { vec![end] } else { fresh };
                a.wp = 0;
            }
            passage.reopen();
            reopened = true;
        }

        for a in &mut agents {
            if a.done || a.in_passage {
                continue;
            }
            if a.near_door() && !a.crossed {
                match passage.request(&a.id, a.lane) {
                    Ok(()) => a.in_passage = true,
                    Err(err) if err.contains("duplicate") => a.in_passage = true,
                    Err(err) => panic!("unexpected request error: {err}"),
                }
            }
        }

        let bodies: Vec<Body<'_>> = agents
            .iter()
            .filter(|a| a.in_passage && !a.done)
            .map(|a| Body {
                id: a.id.as_str(),
                position: a.position,
                velocity: a.velocity,
                goal: a.passage_goal(),
            })
            .collect();

        let decisions = if bodies.is_empty() {
            Vec::new()
        } else {
            passage.tick(&bodies).unwrap()
        };

        if let Some(lane) = passage.active_lane() {
            for h in passage.active() {
                let agent = agents.iter().find(|a| a.id == h).unwrap();
                assert_eq!(agent.lane, lane, "holder {h} wrong lane");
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

        let mut decided = std::collections::BTreeSet::new();
        for d in &decisions {
            decided.insert(d.id.clone());
            let Some(agent) = agents.iter_mut().find(|a| a.id == d.id) else {
                continue;
            };
            match &d.action {
                Action::Go { steer } => {
                    integrate(&mut agent.position, &mut agent.velocity, *steer, max_speed);
                }
                Action::Wait => {
                    agent.velocity = [0.0, 0.0, 0.0];
                    assert!(
                        passage.is_closed()
                            || passage.active_lane().is_some_and(|l| l != agent.lane)
                            || !passage.active().is_empty(),
                        "{} waited without closed door or opposing batch",
                        agent.id
                    );
                }
                Action::Released => {
                    heights_at_release.push((agent.id.clone(), agent.position[1].round() as i32));
                    agent.in_passage = false;
                    agent.crossed = true;
                    agent.velocity = [0.0, 0.0, 0.0];
                    agent.advance_waypoints(stop);
                    if agent.done {
                        finish_order.push(agent.id.clone());
                    }
                }
                Action::TimedOut | Action::Cancelled => {
                    panic!("unexpected {:?} for {}", d.action, d.id);
                }
            }
        }

        // Outside the corridor: follow planner waypoints with arrival steering.
        for agent in &mut agents {
            if agent.done || agent.in_passage || decided.contains(&agent.id) {
                continue;
            }
            if closed && !reopened && agent.near_door() {
                agent.velocity = [0.0, 0.0, 0.0];
                continue;
            }
            let steer = steering::arrival(
                agent.position,
                agent.velocity,
                agent.waypoint_goal(),
                max_speed,
                passage_config().slowing_radius,
                stop,
            )
            .unwrap();
            integrate(
                &mut agent.position,
                &mut agent.velocity,
                steer,
                max_speed,
            );
            agent.advance_waypoints(stop);
            if agent.done {
                finish_order.push(agent.id.clone());
            }
        }

        if agents.iter().all(|a| a.done) {
            return RunTrace {
                finish_order,
                ticks: passage.tick_count().max(tick + 1),
                heights_at_release,
            };
        }
    }

    panic!(
        "not finished within {LIMIT}; done={} active={:?} queued={:?} closed={closed} reopened={reopened}",
        agents.iter().filter(|a| a.done).count(),
        passage.active(),
        passage.queued(),
    );
}

#[test]
fn opposing_groups_follow_planner_waypoints_both_ways() {
    let a = run_opposing(None, 0);
    let b = run_opposing(None, 0);
    assert_eq!(a.finish_order.len(), 4);
    assert_eq!(a.heights_at_release.len(), 4);
    assert_eq!(a.finish_order, b.finish_order);
    assert_eq!(a.ticks, b.ticks);
    assert_eq!(a.heights_at_release, b.heights_at_release);
    assert!(a.ticks > 0 && a.ticks < LIMIT);
    // Finite progress: dock→cafe releases upstairs, cafe→dock downstairs.
    for (id, h) in &a.heights_at_release {
        if id.starts_with('w') {
            assert!(*h >= 2, "{id} release height {h}");
        } else {
            assert!(*h <= 1, "{id} release height {h}");
        }
    }
}

#[test]
fn door_closure_waits_then_recomputed_route_on_reopen() {
    let a = run_opposing(Some(40), 25);
    let b = run_opposing(Some(40), 25);
    assert_eq!(a.finish_order.len(), 4);
    assert_eq!(a, b, "deterministic state replay across identical runs");
    assert!(a.ticks > 40 + 25);
}

#[test]
fn consumer_surface_and_passage_errors() {
    let mut bad = compose_dock_cafe();
    bad.links = vec![NavLink {
        from: [0, 1, 0],
        to: [0, 2, 0],
        bidirectional: true,
        platform: None,
    }];
    assert!(bad.validate().is_err());
    assert!(Navigation::new(bad).is_err());

    assert!(bake_dirty(
        &compose_dock_cafe(),
        [2.0, 0.0, 0.0],
        [1.0, 1.0, 1.0],
        &flat_tris(7.0, 3.0, 0.0),
        &[],
        params(),
    )
    .is_err());

    let mut p = Passage::new(passage_config()).unwrap();
    p.request("a", Lane::AToB).unwrap();
    assert!(p.request("a", Lane::BToA).is_err());
    assert!(p.release("missing").is_err());
    assert!(p.cancel("missing").is_err());
    assert!(Passage::new(Config {
        batch_size: 0,
        ..passage_config()
    })
    .is_err());
}
