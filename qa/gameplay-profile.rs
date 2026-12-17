// Single-use oracle built for both targets by gameplay-profile.mjs.
#![allow(dead_code)]
#[path = "../crates/gameplay/src/actions.rs"]
mod actions;
#[path = "../crates/gameplay/src/effects.rs"]
mod effects;
#[path = "../crates/gameplay/src/ledger.rs"]
mod ledger;
#[path = "../crates/gameplay/src/utility.rs"]
mod utility;
fn trace(ticks: u32) -> String {
    use actions::{Scheduler, Step};
    let mut sim = Scheduler::default();
    for actor in ["b", "a"] {
        sim.start(
            actor,
            vec![
                Step::new("serve", ticks, &["desk"]),
                Step::new("exit", 1, &[]),
            ],
        )
        .unwrap();
    }
    let mut result = Vec::new();
    let mut book = ledger::Abilities::new(9, 10, 1).unwrap();
    book.reserve("1", "serve", 4, 2).unwrap();
    book.cancel("1").unwrap();
    result.push(book.energy().to_string());
    book.reserve("2", "serve", 4, 2).unwrap();
    book.commit("2").unwrap();
    for _ in 0..2 * ticks + 2 {
        book.tick(1);
        result.push(book.energy().to_string());
        for e in sim.tick() {
            result.push(format!("{} {} {} {}", e.tick, e.actor, e.kind, e.action));
        }
    }
    result.push(
        utility::choose(&[("wait", 1, true), ("serve", 1, true), ("leave", 8, false)]).unwrap(),
    );
    let mut fx = effects::Effects::default();
    let period = ticks + 1;
    for (id, kind, amount) in [("z", "fire", 3.), ("a", "heal", 2.), ("b", "damage", 1.)] {
        fx.apply(id, kind, "pier", period * 3, Some((period, amount)))
            .unwrap();
    }
    assert!(fx.step(ticks).is_empty());
    let mut resumed = effects::Effects::default();
    resumed.restore(&fx.snapshot()).unwrap();
    let mut events = resumed.step(1);
    resumed.apply("water", "wet", "rain", period, None).unwrap();
    events.extend(resumed.step(period * 2));
    for e in events {
        result.push(format!(
            "{} {} {} {} {} {}",
            e.at, e.id, e.source, e.effect, e.kind, e.amount
        ));
    }
    result.join("|")
}
#[cfg(not(target_arch = "wasm32"))]
fn main() {
    print!(
        "{}",
        trace(std::env::args().nth(1).unwrap().parse().unwrap())
    )
}
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn probe(ticks: u32) -> *const u8 {
    let s = trace(ticks);
    let mut bytes = (s.len() as u32).to_le_bytes().to_vec();
    bytes.extend_from_slice(s.as_bytes());
    bytes.leak().as_ptr()
}
