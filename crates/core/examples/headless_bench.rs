//! Reproduce with a release build. Timings cover only game/runtime operations.
use engine_core::{Body, BodyKind, Contact, Entity, GameLogic, Input, Runtime, World};
use serde_json::{json, Value};
use std::time::Instant;

#[derive(Default)]
struct ContactCounter;
impl GameLogic for ContactCounter {
    fn fixed_update(&mut self, world: &mut World, _: Input, events: &[Contact]) {
        world.hud.score += events.iter().filter(|c| c.started).count() as i32;
    }
}
fn empty() -> Runtime<ContactCounter> {
    Runtime::from_json(r#"{"version":1,"gravity":[0,-9.81,0]}"#).unwrap()
}
fn body(kind: BodyKind) -> Body {
    Body {
        kind,
        collision_layers: u32::MAX,
        collision_mask: u32::MAX,
        character: None,
        sensor: false,
        restitution: 0.,
        friction: 0.4,
        colliders: None,
        velocity: [0.; 3],
        lock_rotation: false,
        ccd: false,
    }
}
fn us(start: Instant) -> u64 {
    start.elapsed().as_nanos().div_ceil(1000) as u64
}
fn summary(samples: &[u64]) -> Value {
    let mut s = samples.to_vec();
    s.sort_unstable();
    let p = |n: usize| s[(s.len() * n).div_ceil(100) - 1];
    json!({"p50_us":p(50),"p95_us":p(95),"p99_us":p(99),"max_us":s.last()})
}
fn physics(side: usize, dense: bool) -> Value {
    let mut run = empty();
    let mut floor = Entity::new("floor");
    floor.scale = [128., 0.2, 128.];
    floor.position = [0., -0.1, 0.];
    floor.body = Some(body(BodyKind::Fixed));
    run.world.spawn(floor).unwrap();
    let count = side * side * 3;
    let ids: Vec<_> = (0..count).map(|i| format!("body-{i}")).collect();
    let start = Instant::now();
    for (i, id) in ids.iter().enumerate() {
        let mut e = Entity::new(id.clone());
        e.body = Some(body(BodyKind::Dynamic));
        if dense {
            e.position = [
                (i % side) as f32 * 0.99,
                0.50 + (i / (side * side)) as f32 * 0.99,
                (i / side % side) as f32 * 0.99,
            ];
        } else {
            e.position = [(i % side) as f32 * 2.2, 0.50, (i / side) as f32 * 2.2];
        }
        run.world.spawn(e).unwrap();
    }
    let setup_us = us(start);
    let mut elapsed = Vec::with_capacity(121);
    for _ in 0..121 {
        let start = Instant::now();
        run.step_fixed(Input::default());
        elapsed.push(us(start));
    }
    let edges = run.world.hud.score;
    if !dense {
        assert_eq!(
            edges as usize, count,
            "each separated cube should meet the floor"
        );
    }
    let live = run.world.stats();
    let start = Instant::now();
    for id in ids {
        assert!(run.world.remove(&id));
    }
    assert!(run.world.remove("floor"));
    let teardown_us = us(start);
    let after = run.world.stats();
    assert_eq!(after.entities, 0);
    assert_eq!(after.bodies, 0);
    assert_eq!(after.colliders, 0);
    json!({"workload":if dense{"dense_stack"}else{"separated_rows"},"dynamic_bodies":count,"fixed_bodies":1,"setup_us":setup_us,"first_step_us":elapsed[0],"step_distribution":summary(&elapsed[1..]),"step_us":elapsed,"contact_start_events":edges,"live":live,"teardown_us":teardown_us,"after_teardown":after})
}
fn churn(count: usize) -> Value {
    let mut run = empty();
    // Prepare the actual lifecycle inputs outside the timed interval.
    let ids: Vec<_> = (0..count).map(|i| format!("object-{i}")).collect();
    let mut spawns = Vec::new();
    let mut removes = Vec::new();
    for _ in 0..10 {
        let entities: Vec<_> = ids.iter().map(|id| Entity::new(id.clone())).collect();
        let start = Instant::now();
        for e in entities {
            run.world.spawn(e).unwrap();
        }
        spawns.push(us(start));
        assert_eq!(run.world.stats().entities, count);
        let start = Instant::now();
        for id in &ids {
            assert!(run.world.remove(id));
        }
        removes.push(us(start));
        assert_eq!(run.world.stats().entities, 0);
    }
    json!({"workload":"spawn_remove","count_per_cycle":count,"spawn_us":spawns,"remove_us":removes,"spawn_distribution":summary(&spawns),"remove_distribution":summary(&removes),"after_teardown":run.world.stats()})
}
fn main() {
    let model = std::env::var("BENCH_MACHINE").unwrap_or_else(|_| std::env::consts::ARCH.into());
    let mut workloads = Vec::new();
    for r in 1..=3 {
        for side in [4, 8] {
            for dense in [r % 2 == 0, r % 2 != 0] {
                let mut row = physics(side, dense);
                row["repeat"] = json!(r);
                workloads.push(row);
            }
        }
    }
    for count in [256, 4096] {
        workloads.push(churn(count));
    }
    let report = json!({"schema":1,"machine":model,"os":std::env::consts::OS,"arch":std::env::consts::ARCH,
    "build":if cfg!(debug_assertions){"debug"}else{"release"},"configuration":"fixed 60 Hz; Rapier default sleep; no rendering, ECS iteration benchmark or solver warm-up. Percentiles use ticks 2–121, full per-tick series includes tick 1. Bulk lifecycle excludes preparation of Entity values. Collection sizes measure engine ownership; process memory unavailable.","workloads":workloads});
    println!("{}", serde_json::to_string_pretty(&report).unwrap());
}
