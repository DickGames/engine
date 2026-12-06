//! Reproducible single-threaded catch-up benchmark. No rendering, network or storage.
use engine_core::district_state::{District, Rate, Record};
use serde_json::{json, Value};
use std::time::Instant;
fn run(size: usize, reserve: usize) -> (Value, District) {
    let mut d = District::new("load", "1");
    for i in 0..size {
        let live = i < 32;
        let mut r = Record::new(if live { 599 } else { 0 }, json!({"distance":0,"events":0}));
        if !live {
            r.schedule("wake", 300, json!(1)).unwrap();
        }
        d.records
            .insert(format!("{}{i}", if live { "live" } else { "sleep" }), r);
    }
    let mut times = vec![];
    let mut first_current = None;
    let mut calls = 0;
    for tick in 600..840 {
        let start = Instant::now();
        let count = d
            .advance_reserved(
                tick,
                256,
                reserve,
                |id| {
                    if id.starts_with("live") {
                        Rate::Full
                    } else {
                        Rate::Dormant
                    }
                },
                |id| id.starts_with("live"),
                |u, v| {
                    v["distance"] = json!(v["distance"].as_u64().unwrap() + u.to - u.from);
                    if u.event.is_some() {
                        v["events"] = json!(1);
                    }
                    Ok(())
                },
            )
            .unwrap();
        times.push(start.elapsed().as_micros() as u64);
        assert!(count <= 256);
        calls += count;
        if first_current.is_none()
            && d.records
                .iter()
                .filter(|(id, _)| id.starts_with("live"))
                .all(|(_, r)| r.tick == tick)
        {
            first_current = Some(tick - 600);
        }
    }
    assert_eq!(calls, size - 32 + 240 * 32);
    times.sort_unstable();
    (
        json!({"records":size,"reserved":reserve,"callbacks":calls,"live_wait_ticks":first_current.unwrap(),
 "p50_us":times[119],"p95_us":times[227],"max_us":times[239]}),
        d,
    )
}
fn main() {
    let mut report = vec![];
    for n in [1000, 10000, 30000] {
        let (a, baseline) = run(n, 0);
        let (b, priority) = run(n, 32);
        assert_eq!(baseline, priority);
        report.extend([a, b]);
    }
    println!("{}", serde_json::to_string_pretty(&report).unwrap());
}
