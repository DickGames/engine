use std::collections::BTreeMap;

const CAPACITY: usize = 64;

#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub id: String,
    pub kind: String,
    pub source: String,
    pub effect: String,
    pub amount: f64,
    pub at: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub time: u64,
    pub immune: Vec<String>,
    pub effects: Vec<SnapshotEffect>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SnapshotEffect {
    pub id: String,
    pub kind: String,
    pub source: String,
    pub remaining: u32,
    pub period: u32,
    pub since_pulse: u32,
    pub amount: f64,
}

#[derive(Clone, Debug)]
struct Effect {
    id: String,
    kind: String,
    source: String,
    remaining: u32,
    period: u32,
    since_pulse: u32,
    amount: f64,
}

#[derive(Clone, Debug, Default)]
pub struct Effects {
    time: u64,
    immune: Vec<String>,
    effects: Vec<Effect>,
}

impl Effects {
    pub fn apply(
        &mut self,
        id: &str,
        kind: &str,
        source: &str,
        duration: u32,
        pulse: Option<(u32, f64)>,
    ) -> Result<(), String> {
        if id.is_empty() || kind.is_empty() || source.is_empty() {
            return Err("id, kind, and source must be nonempty".into());
        }
        if duration == 0 {
            return Err("duration must be positive".into());
        }
        if self.effects.iter().any(|e| e.id == id) {
            return Err("duplicate effect id".into());
        }
        if kind == "fire" && self.is_wet() {
            return Err("wet target blocks fire".into());
        }
        if self.is_immune(kind) {
            return Err("immune to effect kind".into());
        }
        let (period, amount) = match pulse {
            Some((period, amount)) => {
                if period == 0 || !amount.is_finite() {
                    return Err("invalid pulse parameters".into());
                }
                (period, amount)
            }
            None => (0, 0.0),
        };
        if kind == "wet" {
            self.effects.retain(|e| e.kind != "fire");
        }
        if self.effects.len() >= CAPACITY {
            return Err("effect capacity exceeded".into());
        }
        self.effects.push(Effect {
            id: id.to_string(),
            kind: kind.to_string(),
            source: source.to_string(),
            remaining: duration,
            period,
            since_pulse: 0,
            amount,
        });
        Ok(())
    }

    pub fn set_immune(&mut self, kind: &str, immune: bool) {
        if kind.is_empty() {
            return;
        }
        if immune {
            if !self.immune.iter().any(|k| k == kind) {
                self.immune.push(kind.to_string());
                self.immune.sort();
            }
        } else {
            self.immune.retain(|k| k != kind);
        }
    }

    fn is_immune(&self, kind: &str) -> bool {
        self.immune.iter().any(|k| k == kind)
    }

    fn is_wet(&self) -> bool {
        self.effects.iter().any(|e| e.kind == "wet")
    }

    pub fn step(&mut self, ticks: u32) -> Vec<Event> {
        let mut events = Vec::new();
        for _ in 0..ticks {
            self.time = self.time.saturating_add(1);
            let timestamp = self.time;
            for e in &mut self.effects {
                if e.period > 0 {
                    e.since_pulse += 1;
                    if e.since_pulse >= e.period {
                        e.since_pulse = 0;
                        let effect = pulse_name(&e.kind);
                        if let Some(effect) = effect {
                            events.push(Event {
                                id: e.id.clone(),
                                kind: effect.to_string(),
                                source: e.source.clone(),
                                effect: e.kind.clone(),
                                amount: e.amount,
                                at: timestamp,
                            });
                        }
                    }
                }
                e.remaining = e.remaining.saturating_sub(1);
            }
            self.effects.retain(|e| e.remaining > 0);
        }
        events.sort_by(|a, b| a.at.cmp(&b.at).then_with(|| a.id.cmp(&b.id)));
        events
    }

    pub fn snapshot(&self) -> Snapshot {
        Snapshot {
            time: self.time,
            immune: self.immune.clone(),
            effects: self
                .effects
                .iter()
                .map(|e| SnapshotEffect {
                    id: e.id.clone(),
                    kind: e.kind.clone(),
                    source: e.source.clone(),
                    remaining: e.remaining,
                    period: e.period,
                    since_pulse: e.since_pulse,
                    amount: e.amount,
                })
                .collect(),
        }
    }

    pub fn restore(&mut self, snapshot: &Snapshot) -> Result<(), String> {
        if snapshot.effects.len() > CAPACITY {
            return Err("snapshot exceeds capacity".into());
        }
        let mut ids = BTreeMap::new();
        let mut restored = Vec::with_capacity(snapshot.effects.len());
        for e in &snapshot.effects {
            if e.id.is_empty() || e.kind.is_empty() || e.source.is_empty() {
                return Err("snapshot has empty identifier".into());
            }
            if e.remaining == 0 {
                return Err("snapshot effect has zero remaining".into());
            }
            if e.period == 0 && (e.since_pulse != 0 || e.amount != 0.0) {
                return Err("snapshot non-pulsing effect has pulse state".into());
            }
            if e.period == 0 && e.since_pulse != 0 {
                return Err("snapshot non-pulsing effect has partial period".into());
            }
            if !e.amount.is_finite() {
                return Err("snapshot amount is not finite".into());
            }
            if e.period > 0 && e.since_pulse >= e.period {
                return Err("snapshot partial period out of range".into());
            }
            if ids.insert(e.id.clone(), ()).is_some() {
                return Err("snapshot has duplicate id".into());
            }
            restored.push(Effect {
                id: e.id.clone(),
                kind: e.kind.clone(),
                source: e.source.clone(),
                remaining: e.remaining,
                period: e.period,
                since_pulse: e.since_pulse,
                amount: e.amount,
            });
        }
        if snapshot.immune.iter().any(|k| k.is_empty()) {
            return Err("snapshot has empty immune kind".into());
        }
        let mut immune = snapshot.immune.clone();
        immune.sort();
        immune.dedup();
        if immune.len() != snapshot.immune.len() {
            return Err("snapshot has duplicate immune kinds".into());
        }
        if immune != snapshot.immune {
            return Err("snapshot immune kinds are not sorted".into());
        }
        if restored.iter().any(|e| e.kind == "wet") && restored.iter().any(|e| e.kind == "fire") {
            return Err("snapshot contains wet and fire together".into());
        }
        self.time = snapshot.time;
        self.immune = immune;
        self.effects = restored;
        Ok(())
    }
}

fn pulse_name(kind: &str) -> Option<&'static str> {
    match kind {
        "fire" | "damage" => Some("damage"),
        "heal" => Some("heal"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pulses_damage_and_heal_every_period_including_final_tick() {
        let mut fx = Effects::default();
        fx.apply("a", "damage", "src", 3, Some((2, 5.0))).unwrap();
        fx.apply("b", "heal", "src", 3, Some((1, 2.0))).unwrap();
        let events = fx.step(3);
        assert_eq!(
            events
                .iter()
                .map(|e| (e.at, e.id.as_str()))
                .collect::<Vec<_>>(),
            [(1, "b"), (2, "a"), (2, "b"), (3, "b")]
        );
        assert_eq!(events[1].amount, 5.0);
        assert_eq!(events[3].effect, "heal");
    }

    #[test]
    fn custom_tags_never_pulse() {
        let mut fx = Effects::default();
        fx.apply("x", "custom", "src", 3, Some((1, 9.0))).unwrap();
        assert!(fx.step(3).is_empty());
    }

    #[test]
    fn wet_extinguishes_and_blocks_fire() {
        let mut fx = Effects::default();
        fx.apply("f", "fire", "src", 5, Some((1, 1.0))).unwrap();
        fx.apply("w", "wet", "src", 2, None).unwrap();
        assert!(fx.apply("f2", "fire", "src", 1, None).is_err());
        let _ = fx.step(1);
        assert!(fx.snapshot().effects.iter().all(|e| e.kind != "fire"));
    }

    #[test]
    fn immune_rejects_new_applications() {
        let mut fx = Effects::default();
        fx.set_immune("damage", true);
        assert!(fx.apply("x", "damage", "s", 1, None).is_err());
        fx.set_immune("damage", false);
        assert!(fx.apply("x", "damage", "s", 1, None).is_ok());
    }

    #[test]
    fn snapshot_preserves_remaining_partial_period_immune_and_time() {
        let mut fx = Effects::default();
        fx.set_immune("damage", true);
        fx.apply("h", "heal", "src", 5, Some((3, 4.0))).unwrap();
        let _ = fx.step(1);
        let snap = fx.snapshot();
        let mut other = Effects::default();
        other.restore(&snap).unwrap();
        assert_eq!(other.snapshot(), snap);
        assert_eq!(snap.effects[0].since_pulse, 1);
        assert_eq!(snap.time, 1);
    }

    #[test]
    fn restore_rejects_forged_snapshot_atomically() {
        let mut fx = Effects::default();
        fx.apply("ok", "heal", "src", 2, None).unwrap();
        let before = fx.snapshot();
        let forged = Snapshot {
            time: 99,
            immune: vec!["heal".into(), "heal".into()],
            effects: Vec::new(),
        };
        assert!(fx.restore(&forged).is_err());
        assert_eq!(fx.snapshot(), before);
    }

    #[test]
    fn rejects_invalid_apply_inputs() {
        let mut fx = Effects::default();
        assert!(fx.apply("", "heal", "s", 1, None).is_err());
        assert!(fx.apply("a", "heal", "s", 0, None).is_err());
        assert!(fx.apply("a", "heal", "s", 1, Some((0, 1.0))).is_err());
        assert!(fx.apply("a", "heal", "s", 1, Some((1, f64::NAN))).is_err());
    }
}
