//! Game-owned durable deltas and bounded decision updates, independent of rendering.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Record {
    pub tick: u64,
    pub data: Value,
    pending: BTreeMap<String, (u64, Value)>,
    applied: BTreeSet<String>,
}
impl Record {
    pub fn new(tick: u64, data: Value) -> Self {
        Self {
            tick,
            data,
            pending: BTreeMap::new(),
            applied: BTreeSet::new(),
        }
    }
    /// Stable keys are scoped to this record. Retries cannot reapply a completed event.
    pub fn schedule(&mut self, key: &str, at: u64, payload: Value) -> Result<bool, String> {
        if key.trim().is_empty() {
            return Err("empty event ID".into());
        }
        if self.applied.contains(key) {
            return Ok(false);
        }
        if let Some(old) = self.pending.get(key) {
            return if old == &(at, payload) {
                Ok(false)
            } else {
                Err("conflicting event".into())
            };
        }
        if at <= self.tick {
            return Err("event must follow committed tick".into());
        }
        self.pending.insert(key.into(), (at, payload));
        Ok(true)
    }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct District {
    format: u32,
    pub district: String,
    pub revision: String,
    pub records: BTreeMap<String, Record>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rate {
    Full,
    Every(std::num::NonZeroU64),
    Dormant,
}
pub struct Update<'a> {
    pub id: &'a str,
    pub from: u64,
    pub to: u64,
    pub rate: Rate,
    pub event: Option<(&'a str, &'a Value)>,
}
impl District {
    pub fn new(district: &str, revision: &str) -> Self {
        Self {
            format: 1,
            district: district.into(),
            revision: revision.into(),
            records: BTreeMap::new(),
        }
    }
    pub fn parse(text: &str, district: &str) -> Result<Self, String> {
        let state: Self = serde_json::from_str(text).map_err(|e| e.to_string())?;
        if state.format != 1
            || district.trim().is_empty()
            || state.district != district
            || state.revision.trim().is_empty()
        {
            return Err("unsupported district, format or revision".into());
        }
        for (id, r) in &state.records {
            if id.trim().is_empty()
                || r.applied.iter().any(|k| k.trim().is_empty())
                || r.pending
                    .iter()
                    .any(|(k, (t, _))| k.trim().is_empty() || r.applied.contains(k) || *t < r.tick)
            {
                return Err(format!("invalid record {id}"));
            }
        }
        Ok(state)
    }
    /// None explicitly retires an ID. Missing targets and many-to-one mappings fail closed.
    pub fn migrate(
        &self,
        revision: &str,
        known: &BTreeSet<String>,
        mapping: &BTreeMap<String, Option<String>>,
    ) -> Result<Self, String> {
        if revision.trim().is_empty() {
            return Err("empty revision".into());
        }
        let mut next = Self::new(&self.district, revision);
        for (old, r) in &self.records {
            let id = match mapping.get(old) {
                Some(None) => continue,
                Some(Some(id)) => id,
                None => old,
            };
            if id.trim().is_empty()
                || !known.contains(id)
                || next.records.insert(id.clone(), r.clone()).is_some()
            {
                return Err(format!("missing or conflicting target for {old}"));
            }
        }
        Ok(next)
    }
    /// Each callback commits one delta atomically. Keep external effects out of the
    /// callback. A failed callback leaves its event pending. Earlier commits stand.
    /// Events wake dormant records. Equal-tick events run in key order.
    pub fn advance(
        &mut self,
        now: u64,
        budget: usize,
        rate: impl Fn(&str) -> Rate,
        apply: impl FnMut(Update<'_>, &mut Value) -> Result<(), String>,
    ) -> Result<usize, String> {
        self.advance_reserved(now, budget, 0, rate, |_| false, apply)
    }
    /// Reserve up to priority_budget callbacks for latency-sensitive records.
    /// Remaining callbacks follow global deadline order. Ordering within each
    /// record is preserved. Only opt in when records can advance independently.
    pub fn advance_reserved(
        &mut self,
        now: u64,
        budget: usize,
        priority_budget: usize,
        rate: impl Fn(&str) -> Rate,
        priority: impl Fn(&str) -> bool,
        mut apply: impl FnMut(Update<'_>, &mut Value) -> Result<(), String>,
    ) -> Result<usize, String> {
        if self.records.values().any(|r| r.tick > now) {
            return Err("clock moved backwards".into());
        }
        if budget == 0 {
            return Ok(0);
        }
        use std::{cmp::Reverse, collections::BinaryHeap};
        // Iteration is in ID order, so an index preserves deterministic ties
        // without cloning IDs or looking up records on every callback.
        let mut active = Vec::new();
        let (mut normal, mut urgent) = (Vec::new(), Vec::new());
        for (id, r) in &mut self.records {
            let mode = rate(id);
            if let Some((at, event)) = due(r, mode, now) {
                let queue = if priority_budget > 0 && priority(id) {
                    &mut urgent
                } else {
                    &mut normal
                };
                queue.push(Reverse((at, active.len(), event)));
                active.push((id, r, mode));
            }
        }
        let mut normal = BinaryHeap::from(normal);
        let mut urgent = BinaryHeap::from(urgent);
        let mut count = 0;
        while count < budget {
            let prefer =
                !urgent.is_empty() && (count < priority_budget || urgent.peek() > normal.peek());
            let queue = if prefer { &mut urgent } else { &mut normal };
            let Some(Reverse((to, index, key))) = queue.pop() else {
                break;
            };
            let (id, r, mode) = &mut active[index];
            let mode = *mode;
            let event = key.as_deref().map(|k| (k, &r.pending[k].1));
            let mut data = r.data.clone();
            apply(
                Update {
                    id,
                    from: r.tick,
                    to,
                    rate: mode,
                    event,
                },
                &mut data,
            )?;
            r.data = data;
            r.tick = to;
            if let Some(k) = key {
                r.pending.remove(&k);
                r.applied.insert(k);
            }
            count += 1;
            if let Some((at, event)) = due(r, mode, now) {
                queue.push(Reverse((at, index, event)));
            }
        }
        Ok(count)
    }
}
fn due(r: &Record, rate: Rate, now: u64) -> Option<(u64, Option<String>)> {
    let regular = match rate {
        Rate::Full => r.tick.checked_add(1),
        Rate::Every(n) => r.tick.checked_add(n.get()),
        Rate::Dormant => None,
    }
    .filter(|t| *t <= now);
    let event = r
        .pending
        .iter()
        .filter(|(_, (t, _))| *t <= now)
        .min_by_key(|(_, (t, _))| *t);
    match event {
        Some((k, (t, _))) if regular.map_or(true, |next| *t <= next) => Some((*t, Some(k.clone()))),
        _ => regular.map(|t| (t, None)),
    }
}

pub trait DistrictSlots: crate::SlotStore {
    /// Single-writer migration. Keep the original bytes in a separate rollback slot.
    fn migrate_district(
        &self,
        slot: &str,
        backup: &str,
        district: &str,
        expected: &str,
        revision: &str,
        known: &BTreeSet<String>,
        mapping: &BTreeMap<String, Option<String>>,
    ) -> Result<District, String> {
        if slot.eq_ignore_ascii_case(backup) {
            return Err("choose a separate backup".into());
        }
        let original = self.read(slot).map_err(|e| e.to_string())?;
        let state = District::parse(&original, district)?;
        if state.revision != expected {
            return Err("unexpected source revision".into());
        }
        let next = state.migrate(revision, known, mapping)?;
        let text = serde_json::to_string(&next).map_err(|e| e.to_string())?;
        District::parse(&text, district)?;
        self.write(backup, &original).map_err(|e| e.to_string())?;
        self.write(slot, &text).map_err(|e| e.to_string())?;
        Ok(next)
    }
}

impl<T: crate::SlotStore + ?Sized> DistrictSlots for T {}
