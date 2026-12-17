//! Deterministic action scheduler for named actors, timed steps, and shared exclusive slots.
use std::collections::{BTreeMap, BTreeSet};

/// Scheduler event for a step boundary on a given tick.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Event {
    pub actor: String,
    pub action: String,
    /// `"start"`, `"finish"`, or `"cancel"`.
    pub kind: String,
    pub tick: u32,
}

/// One timed step that may hold exclusive slots until it finishes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Step {
    action: String,
    ticks: u32,
    locks: Vec<String>,
}

impl Step {
    /// Create a step lasting `ticks` while holding `locks`.
    pub fn new(action: &str, ticks: u32, locks: &[&str]) -> Self {
        Self {
            action: action.into(),
            ticks,
            locks: locks.iter().map(|s| (*s).to_string()).collect(),
        }
    }
}

#[derive(Clone, Debug)]
struct Running {
    action: String,
    left: u32,
    locks: Vec<String>,
}

#[derive(Clone, Debug)]
struct Actor {
    queue: Vec<Step>,
    current: Option<Running>,
}

/// Named-actor step scheduler with atomic exclusive slot allocation.
#[derive(Clone, Debug, Default)]
pub struct Scheduler {
    tick: u32,
    actors: BTreeMap<String, Actor>,
    held: BTreeMap<String, String>,
}

impl Scheduler {
    /// Queue `steps` for `actor`. Rejects duplicates, empty strings, and zero-tick steps.
    pub fn start(&mut self, actor: &str, steps: Vec<Step>) -> Result<(), String> {
        if actor.is_empty() {
            return Err("empty actor".into());
        }
        if self.actors.contains_key(actor) {
            return Err(format!("duplicate actor {actor}"));
        }
        if steps.is_empty() {
            return Err("empty steps".into());
        }
        for step in &steps {
            if step.action.is_empty() {
                return Err("empty action".into());
            }
            if step.ticks == 0 {
                return Err("zero ticks".into());
            }
            let mut seen = BTreeSet::new();
            for lock in &step.locks {
                if lock.is_empty() {
                    return Err("empty lock".into());
                }
                if !seen.insert(lock.as_str()) {
                    return Err(format!("duplicate lock {lock}"));
                }
            }
        }
        self.actors.insert(
            actor.into(),
            Actor {
                queue: steps,
                current: None,
            },
        );
        Ok(())
    }

    /// Advance one tick (first tick is 1). Emits start/finish events in actor-id order.
    pub fn tick(&mut self) -> Vec<Event> {
        self.tick = self.tick.saturating_add(1);
        let mut events = Vec::new();

        for actor in self.actors.values_mut() {
            if let Some(run) = &mut actor.current {
                run.left = run.left.saturating_sub(1);
            }
        }
        // An actor that consumed this tick can free its slot for another
        // actor immediately, but its next step starts on the next tick.
        let mut started = BTreeSet::new();
        for id in self.ids() {
            if self.current_done(&id) {
                started.insert(id.clone());
                self.finish(&id, &mut events);
            }
        }

        loop {
            let mut newly = Vec::new();
            for id in self.ids() {
                if started.contains(&id) {
                    continue;
                }
                let Some(actor) = self.actors.get(&id) else {
                    continue;
                };
                if actor.current.is_some() || actor.queue.is_empty() {
                    continue;
                }
                if !self.can_lock(&actor.queue[0].locks) {
                    continue;
                }
                self.begin(&id, &mut events);
                started.insert(id.clone());
                newly.push(id);
            }
            if newly.is_empty() {
                break;
            }
            for id in &newly {
                if let Some(run) = self.actors.get_mut(id).and_then(|a| a.current.as_mut()) {
                    run.left = run.left.saturating_sub(1);
                }
            }
            for id in &newly {
                if self.current_done(id) {
                    self.finish(id, &mut events);
                }
            }
        }

        self.actors
            .retain(|_, a| a.current.is_some() || !a.queue.is_empty());
        events
    }

    /// Cancel `actor`, release its locks, and emit a cancel event for a running step.
    pub fn cancel(&mut self, actor: &str) -> Vec<Event> {
        let Some(mut state) = self.actors.remove(actor) else {
            return Vec::new();
        };
        let Some(run) = state.current.take() else {
            return Vec::new();
        };
        for lock in &run.locks {
            self.held.remove(lock);
        }
        vec![Event {
            actor: actor.into(),
            action: run.action,
            kind: "cancel".into(),
            tick: self.tick,
        }]
    }

    fn ids(&self) -> Vec<String> {
        self.actors.keys().cloned().collect()
    }

    fn can_lock(&self, locks: &[String]) -> bool {
        locks.iter().all(|lock| !self.held.contains_key(lock))
    }

    fn current_done(&self, id: &str) -> bool {
        self.actors
            .get(id)
            .and_then(|a| a.current.as_ref())
            .is_some_and(|r| r.left == 0)
    }

    fn begin(&mut self, id: &str, events: &mut Vec<Event>) {
        let actor = self.actors.get_mut(id).expect("actor");
        let step = actor.queue.remove(0);
        for lock in &step.locks {
            self.held.insert(lock.clone(), id.to_string());
        }
        events.push(Event {
            actor: id.into(),
            action: step.action.clone(),
            kind: "start".into(),
            tick: self.tick,
        });
        actor.current = Some(Running {
            action: step.action,
            left: step.ticks,
            locks: step.locks,
        });
    }

    fn finish(&mut self, id: &str, events: &mut Vec<Event>) {
        let actor = self.actors.get_mut(id).expect("actor");
        let run = actor.current.take().expect("running");
        for lock in &run.locks {
            self.held.remove(lock);
        }
        events.push(Event {
            actor: id.into(),
            action: run.action,
            kind: "finish".into(),
            tick: self.tick,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(events: &[Event]) -> Vec<(&str, &str, &str, u32)> {
        events
            .iter()
            .map(|e| (e.actor.as_str(), e.action.as_str(), e.kind.as_str(), e.tick))
            .collect()
    }

    #[test]
    fn timed_steps_emit_start_and_finish() {
        let mut s = Scheduler::default();
        s.start("a", vec![Step::new("swing", 2, &[])]).unwrap();
        assert_eq!(kinds(&s.tick()), [("a", "swing", "start", 1)]);
        assert_eq!(kinds(&s.tick()), [("a", "swing", "finish", 2)]);
    }

    #[test]
    fn rejects_duplicates_zero_ticks_and_empty_strings() {
        let mut s = Scheduler::default();
        assert_eq!(
            s.start("", vec![Step::new("x", 1, &[])]).unwrap_err(),
            "empty actor"
        );
        assert_eq!(
            s.start("a", vec![Step::new("", 1, &[])]).unwrap_err(),
            "empty action"
        );
        assert_eq!(
            s.start("a", vec![Step::new("x", 0, &[])]).unwrap_err(),
            "zero ticks"
        );
        assert_eq!(
            s.start("a", vec![Step::new("x", 1, &[""])]).unwrap_err(),
            "empty lock"
        );
        assert_eq!(
            s.start("a", vec![Step::new("x", 1, &["l", "l"])])
                .unwrap_err(),
            "duplicate lock l"
        );
        s.start("a", vec![Step::new("x", 1, &["l"])]).unwrap();
        assert_eq!(
            s.start("a", vec![Step::new("y", 1, &[])]).unwrap_err(),
            "duplicate actor a"
        );
        assert_eq!(s.start("b", vec![]).unwrap_err(), "empty steps");
    }

    #[test]
    fn locks_hand_off_same_tick_in_actor_order() {
        let mut s = Scheduler::default();
        s.start("b", vec![Step::new("take", 1, &["slot"])]).unwrap();
        s.start("a", vec![Step::new("take", 1, &["slot"])]).unwrap();
        assert_eq!(
            kinds(&s.tick()),
            [
                ("a", "take", "start", 1),
                ("a", "take", "finish", 1),
                ("b", "take", "start", 1),
                ("b", "take", "finish", 1),
            ]
        );
    }

    #[test]
    fn cancel_releases_and_clone_forecast_is_nonmutating() {
        let mut s = Scheduler::default();
        s.start("a", vec![Step::new("hold", 2, &["gate"])]).unwrap();
        s.start("b", vec![Step::new("wait", 1, &["gate"])]).unwrap();
        assert_eq!(kinds(&s.tick()), [("a", "hold", "start", 1)]);

        let mut forecast = s.clone();
        assert_eq!(
            kinds(&forecast.tick()),
            [
                ("a", "hold", "finish", 2),
                ("b", "wait", "start", 2),
                ("b", "wait", "finish", 2),
            ]
        );
        assert_eq!(
            kinds(&s.tick()),
            [
                ("a", "hold", "finish", 2),
                ("b", "wait", "start", 2),
                ("b", "wait", "finish", 2),
            ]
        );

        let mut s = Scheduler::default();
        s.start("a", vec![Step::new("again", 3, &["gate"])])
            .unwrap();
        s.start("b", vec![Step::new("wait", 1, &["gate"])]).unwrap();
        s.tick();
        assert_eq!(kinds(&s.cancel("a")), [("a", "again", "cancel", 1)]);
        assert_eq!(
            kinds(&s.tick()),
            [("b", "wait", "start", 2), ("b", "wait", "finish", 2)]
        );
        assert!(s.cancel("missing").is_empty());
    }

    #[test]
    fn sequence_advances_one_leaf_per_tick() {
        let mut s = Scheduler::default();
        s.start(
            "hero",
            vec![
                Step::new("draw", 1, &["arm"]),
                Step::new("strike", 2, &["arm"]),
            ],
        )
        .unwrap();
        assert_eq!(
            kinds(&s.tick()),
            [("hero", "draw", "start", 1), ("hero", "draw", "finish", 1)]
        );
        assert_eq!(kinds(&s.tick()), [("hero", "strike", "start", 2)]);
        assert_eq!(kinds(&s.tick()), [("hero", "strike", "finish", 3)]);
    }
}
