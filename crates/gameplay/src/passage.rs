//! Deterministic narrow-passage coordinator for NPC groups (std-only).
//!
//! Arbitrates exclusive, fair, one-direction batches through a single corridor.
//! Hosts supply abstract lanes, body poses, and exit goals; this module does not
//! plan routes. Within a lane, earlier enqueue time wins; equal arrival reuses
//! [`crate::steering::yield_priorities`]. Motion advice reuses [`crate::steering::arrival`].
//!
//! # Public API
//! - [`Lane`] — which way a group intends to cross
//! - [`Config`] — batch size, hold timeout, arrival radii / speed
//! - [`Body`] — per-tick pose, velocity, and exit goal for one agent
//! - [`Action`] / [`Decision`] — wait, go (with steering force), or terminal events
//! - [`Passage`] — queue, fair release, timeout/cancel, obstacle close/reopen

use std::collections::{BTreeMap, BTreeSet};

use crate::steering::{self, Agent as SteerAgent};

/// Intended crossing direction through the shared corridor.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Lane {
    /// Enter at portal A, exit toward portal B.
    AToB,
    /// Enter at portal B, exit toward portal A.
    BToA,
}

impl Lane {
    /// Opposite queue; used for fair turn-taking after a batch completes.
    pub fn opposite(self) -> Self {
        match self {
            Self::AToB => Self::BToA,
            Self::BToA => Self::AToB,
        }
    }
}

/// Batch capacity, hold timeout, and arrival steering parameters.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Config {
    /// Maximum agents released together in one direction (`>= 1`).
    pub batch_size: usize,
    /// Ticks a holder may remain active before automatic timeout (`>= 1`).
    pub hold_timeout: u64,
    /// Peak speed passed to [`steering::arrival`] (`> 0`).
    pub max_speed: f32,
    /// Slowing radius for arrival (`>= 0`, `>= stopping_radius`).
    pub slowing_radius: f32,
    /// Stopping radius for arrival and auto-release (`>= 0`).
    pub stopping_radius: f32,
}

/// One agent pose observed this tick.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Body<'a> {
    /// Stable non-empty identifier.
    pub id: &'a str,
    /// Current world position.
    pub position: [f32; 3],
    /// Current velocity.
    pub velocity: [f32; 3],
    /// Host-supplied exit goal beyond the far portal (not planned here).
    pub goal: [f32; 3],
}

/// Per-agent advice or terminal event for one [`Passage::tick`].
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
    /// Do not enter; remain outside the corridor.
    Wait,
    /// Enter / continue; apply this arrival steering force.
    Go {
        /// `desired_velocity - velocity` from [`steering::arrival`].
        steer: [f32; 3],
    },
    /// Holder reached the exit (distance `<= stopping_radius`) or host released.
    Released,
    /// Holder exceeded [`Config::hold_timeout`] without finishing.
    TimedOut,
    /// Removed by [`Passage::cancel`] this tick (emitted from cancel, not tick).
    Cancelled,
}

/// Deterministic decision for one agent.
#[derive(Clone, Debug, PartialEq)]
pub struct Decision {
    /// Agent id.
    pub id: String,
    /// Advice or terminal event.
    pub action: Action,
}

#[derive(Clone, Debug)]
struct Queued {
    id: String,
    lane: Lane,
    since: u64,
}

#[derive(Clone, Debug)]
struct Holder {
    id: String,
    lane: Lane,
    since: u64,
}

/// Narrow-passage arbitrator: one active direction, fair batches, obstacle gate.
#[derive(Clone, Debug)]
pub struct Passage {
    config: Config,
    tick: u64,
    closed: bool,
    /// Lane preferred for the next batch after the previous one completed.
    prefer: Option<Lane>,
    queue: Vec<Queued>,
    holders: Vec<Holder>,
}

impl Passage {
    /// Create a coordinator. Errors when [`Config`] fields are invalid.
    pub fn new(config: Config) -> Result<Self, String> {
        validate_config(&config)?;
        Ok(Self {
            config,
            tick: 0,
            closed: false,
            prefer: None,
            queue: Vec::new(),
            holders: Vec::new(),
        })
    }

    /// Configuration snapshot.
    pub fn config(&self) -> Config {
        self.config
    }

    /// Simulation tick count (successful [`Self::tick`] calls).
    pub fn tick_count(&self) -> u64 {
        self.tick
    }

    /// Whether an obstacle currently blocks new batches.
    pub fn is_closed(&self) -> bool {
        self.closed
    }

    /// Ids waiting outside the corridor, in queue order.
    pub fn queued(&self) -> Vec<&str> {
        self.queue.iter().map(|q| q.id.as_str()).collect()
    }

    /// Ids currently granted the corridor (one lane).
    pub fn active(&self) -> Vec<&str> {
        self.holders.iter().map(|h| h.id.as_str()).collect()
    }

    /// Active batch lane, if any.
    pub fn active_lane(&self) -> Option<Lane> {
        self.holders.first().map(|h| h.lane)
    }

    /// Enqueue `id` to cross `lane`. Errors on empty/duplicate id.
    pub fn request(&mut self, id: &str, lane: Lane) -> Result<(), String> {
        require_id(id)?;
        if self.known(id) {
            return Err(format!("duplicate agent \"{id}\""));
        }
        self.queue.push(Queued {
            id: id.into(),
            lane,
            since: self.tick,
        });
        Ok(())
    }

    /// Remove a queued or active agent. Emits [`Action::Cancelled`] when found.
    pub fn cancel(&mut self, id: &str) -> Result<Option<Decision>, String> {
        require_id(id)?;
        if let Some(i) = self.queue.iter().position(|q| q.id == id) {
            self.queue.remove(i);
            return Ok(Some(Decision {
                id: id.into(),
                action: Action::Cancelled,
            }));
        }
        if let Some(i) = self.holders.iter().position(|h| h.id == id) {
            let lane = self.holders[i].lane;
            self.holders.remove(i);
            if self.holders.is_empty() {
                self.prefer = Some(lane.opposite());
            }
            return Ok(Some(Decision {
                id: id.into(),
                action: Action::Cancelled,
            }));
        }
        Err(format!("unknown agent \"{id}\""))
    }

    /// Host signals that `id` finished crossing. Errors if not an active holder.
    pub fn release(&mut self, id: &str) -> Result<Decision, String> {
        require_id(id)?;
        let i = self
            .holders
            .iter()
            .position(|h| h.id == id)
            .ok_or_else(|| format!("agent \"{id}\" is not holding the passage"))?;
        let lane = self.holders[i].lane;
        self.holders.remove(i);
        if self.holders.is_empty() {
            self.prefer = Some(lane.opposite());
        }
        Ok(Decision {
            id: id.into(),
            action: Action::Released,
        })
    }

    /// Block starting new batches (active holders may still finish).
    pub fn close(&mut self) {
        self.closed = true;
    }

    /// Allow new batches after an obstacle clears.
    pub fn reopen(&mut self) {
        self.closed = false;
    }

    /// Advance one tick: timeouts, auto-release on arrival, fair batch fill, advice.
    ///
    /// `bodies` must cover every queued and holding agent. Decisions are ordered
    /// by ascending agent id. Errors on missing/duplicate bodies or bad poses.
    pub fn tick(&mut self, bodies: &[Body<'_>]) -> Result<Vec<Decision>, String> {
        let map = index_bodies(bodies)?;
        for id in self.all_ids() {
            if !map.contains_key(id.as_str()) {
                return Err(format!("missing body for \"{id}\""));
            }
        }

        self.tick = self.tick.saturating_add(1);
        let mut decisions: BTreeMap<String, Action> = BTreeMap::new();

        // Timeouts and arrival auto-release on current holders.
        let mut finished_lane: Option<Lane> = None;
        let mut remain = Vec::new();
        for holder in self.holders.drain(..) {
            let body = map[holder.id.as_str()];
            let dist = length(sub(body.goal, body.position));
            if dist <= self.config.stopping_radius {
                decisions.insert(holder.id.clone(), Action::Released);
                finished_lane = Some(holder.lane);
                continue;
            }
            if self.tick.saturating_sub(holder.since) >= self.config.hold_timeout {
                decisions.insert(holder.id.clone(), Action::TimedOut);
                finished_lane = Some(holder.lane);
                continue;
            }
            remain.push(holder);
        }
        self.holders = remain;
        if self.holders.is_empty() {
            if let Some(lane) = finished_lane {
                self.prefer = Some(lane.opposite());
            }
        }

        // Start a fair batch when the corridor is free and open.
        if self.holders.is_empty() && !self.closed {
            if let Some(lane) = self.pick_lane(&map)? {
                self.fill_batch(lane, &map)?;
            }
        }

        // Advice for holders and waiters.
        let active: BTreeSet<String> = self.holders.iter().map(|h| h.id.clone()).collect();
        for holder in &self.holders {
            let body = map[holder.id.as_str()];
            let steer = steering::arrival(
                body.position,
                body.velocity,
                body.goal,
                self.config.max_speed,
                self.config.slowing_radius,
                self.config.stopping_radius,
            )?;
            decisions.insert(holder.id.clone(), Action::Go { steer });
        }
        for queued in &self.queue {
            if active.contains(&queued.id) {
                continue;
            }
            decisions.entry(queued.id.clone()).or_insert(Action::Wait);
        }

        Ok(decisions
            .into_iter()
            .map(|(id, action)| Decision { id, action })
            .collect())
    }
}

impl Passage {
    fn known(&self, id: &str) -> bool {
        self.queue.iter().any(|q| q.id == id) || self.holders.iter().any(|h| h.id == id)
    }

    fn all_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.queue.iter().map(|q| q.id.clone()).collect();
        for h in &self.holders {
            if !ids.iter().any(|x| x == &h.id) {
                ids.push(h.id.clone());
            }
        }
        ids.sort();
        ids.dedup();
        ids
    }

    fn pick_lane(&self, map: &BTreeMap<&str, Body<'_>>) -> Result<Option<Lane>, String> {
        let has = |lane: Lane| self.queue.iter().any(|q| q.lane == lane);
        if let Some(prefer) = self.prefer {
            if has(prefer) {
                return Ok(Some(prefer));
            }
            if has(prefer.opposite()) {
                return Ok(Some(prefer.opposite()));
            }
            return Ok(None);
        }
        // Cold start: yield order across one representative per waiting lane.
        let mut reps: Vec<(Lane, SteerAgent<'_>)> = Vec::new();
        for lane in [Lane::AToB, Lane::BToA] {
            if let Some(best) = self.best_waiter(lane, map)? {
                let body = map[best];
                reps.push((
                    lane,
                    SteerAgent {
                        id: best,
                        position: body.position,
                        goal: body.goal,
                    },
                ));
            }
        }
        if reps.is_empty() {
            return Ok(None);
        }
        if reps.len() == 1 {
            return Ok(Some(reps[0].0));
        }
        let agents: Vec<SteerAgent<'_>> = reps.iter().map(|(_, a)| *a).collect();
        let order = steering::yield_priorities(&agents)?;
        Ok(Some(reps[order[0]].0))
    }

    fn best_waiter<'s>(
        &'s self,
        lane: Lane,
        map: &BTreeMap<&str, Body<'_>>,
    ) -> Result<Option<&'s str>, String> {
        let indices = self.lane_indices(lane);
        if indices.is_empty() {
            return Ok(None);
        }
        let order = self.lane_fair_order(&indices, map)?;
        Ok(Some(self.queue[indices[order[0]]].id.as_str()))
    }

    fn fill_batch(
        &mut self,
        lane: Lane,
        map: &BTreeMap<&str, Body<'_>>,
    ) -> Result<(), String> {
        let indices = self.lane_indices(lane);
        if indices.is_empty() {
            return Ok(());
        }
        let order = self.lane_fair_order(&indices, map)?;
        let take = order.len().min(self.config.batch_size);
        let mut chosen: Vec<usize> = order[..take].iter().map(|&k| indices[k]).collect();
        chosen.sort_unstable_by(|a, b| b.cmp(a)); // remove high indices first
        for idx in chosen {
            let q = self.queue.remove(idx);
            self.holders.push(Holder {
                id: q.id,
                lane: q.lane,
                since: self.tick,
            });
        }
        self.holders
            .sort_by(|a, b| a.id.cmp(&b.id).then_with(|| a.since.cmp(&b.since)));
        Ok(())
    }

    fn lane_indices(&self, lane: Lane) -> Vec<usize> {
        self.queue
            .iter()
            .enumerate()
            .filter(|(_, q)| q.lane == lane)
            .map(|(i, _)| i)
            .collect()
    }

    /// Earlier `Queued.since` first; equal arrival uses [`steering::yield_priorities`].
    fn lane_fair_order(
        &self,
        indices: &[usize],
        map: &BTreeMap<&str, Body<'_>>,
    ) -> Result<Vec<usize>, String> {
        let agents: Vec<SteerAgent<'_>> = indices
            .iter()
            .map(|&i| {
                let q = &self.queue[i];
                let body = map[q.id.as_str()];
                SteerAgent {
                    id: q.id.as_str(),
                    position: body.position,
                    goal: body.goal,
                }
            })
            .collect();
        let steer = steering::yield_priorities(&agents)?;
        let mut steer_rank = vec![0usize; agents.len()];
        for (rank, &k) in steer.iter().enumerate() {
            steer_rank[k] = rank;
        }
        let mut order: Vec<usize> = (0..indices.len()).collect();
        order.sort_by(|&a, &b| {
            let sa = self.queue[indices[a]].since;
            let sb = self.queue[indices[b]].since;
            sa.cmp(&sb)
                .then_with(|| steer_rank[a].cmp(&steer_rank[b]))
                .then_with(|| a.cmp(&b))
        });
        Ok(order)
    }
}

fn validate_config(config: &Config) -> Result<(), String> {
    if config.batch_size == 0 {
        return Err("batch_size must be >= 1".into());
    }
    if config.hold_timeout == 0 {
        return Err("hold_timeout must be >= 1".into());
    }
    if !config.max_speed.is_finite() || config.max_speed <= 0.0 {
        return Err("max_speed must be finite and > 0".into());
    }
    if !config.slowing_radius.is_finite() || config.slowing_radius < 0.0 {
        return Err("slowing_radius must be finite and >= 0".into());
    }
    if !config.stopping_radius.is_finite() || config.stopping_radius < 0.0 {
        return Err("stopping_radius must be finite and >= 0".into());
    }
    if config.stopping_radius > config.slowing_radius {
        return Err("stopping_radius must be <= slowing_radius".into());
    }
    Ok(())
}

fn require_id(id: &str) -> Result<(), String> {
    if id.is_empty() {
        return Err("id must be non-empty".into());
    }
    Ok(())
}

fn index_bodies<'a>(bodies: &'a [Body<'a>]) -> Result<BTreeMap<&'a str, Body<'a>>, String> {
    let mut map = BTreeMap::new();
    for (i, body) in bodies.iter().enumerate() {
        if body.id.is_empty() {
            return Err(format!("bodies[{i}].id must be non-empty"));
        }
        require_vec3(body.position, &format!("bodies[{i}].position"))?;
        require_vec3(body.velocity, &format!("bodies[{i}].velocity"))?;
        require_vec3(body.goal, &format!("bodies[{i}].goal"))?;
        if map.insert(body.id, *body).is_some() {
            return Err(format!("duplicate body \"{}\"", body.id));
        }
    }
    Ok(map)
}

fn require_vec3(v: [f32; 3], label: &str) -> Result<(), String> {
    if v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
        Ok(())
    } else {
        Err(format!("{label} must be finite"))
    }
}

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn length(v: [f32; 3]) -> f32 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> Config {
        Config {
            batch_size: 2,
            hold_timeout: 120,
            max_speed: 4.0,
            slowing_radius: 2.0,
            stopping_radius: 0.25,
        }
    }

    #[test]
    fn rejects_invalid_config_and_empty_id() {
        assert!(Passage::new(Config {
            batch_size: 0,
            ..cfg()
        })
        .is_err());
        assert!(Passage::new(Config {
            hold_timeout: 0,
            ..cfg()
        })
        .is_err());
        assert!(Passage::new(Config {
            stopping_radius: 3.0,
            slowing_radius: 1.0,
            ..cfg()
        })
        .is_err());
        let mut p = Passage::new(cfg()).unwrap();
        assert!(p.request("", Lane::AToB).is_err());
        p.request("a", Lane::AToB).unwrap();
        assert!(p.request("a", Lane::BToA).is_err());
    }

    #[test]
    fn cancel_unknown_errors_and_close_blocks_new_batch() {
        let mut p = Passage::new(cfg()).unwrap();
        assert!(p.cancel("missing").is_err());
        p.request("a", Lane::AToB).unwrap();
        let body = Body {
            id: "a",
            position: [0.0, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            goal: [10.0, 0.0, 0.0],
        };
        p.close();
        let d = p.tick(&[body]).unwrap();
        assert!(p.active().is_empty());
        assert!(matches!(d[0].action, Action::Wait));
        p.reopen();
        let d = p.tick(&[body]).unwrap();
        assert_eq!(p.active(), vec!["a"]);
        assert!(matches!(d[0].action, Action::Go { .. }));
    }

    #[test]
    fn earlier_lane_request_beats_closer_later_arrival() {
        let far = Body {
            id: "early",
            position: [-20.0, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            goal: [10.0, 0.0, 0.0],
        };
        let near = Body {
            id: "late",
            position: [-1.0, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            goal: [10.0, 0.0, 0.0],
        };
        // Body order permutation must not change who is granted.
        for bodies in [[far, near], [near, far]] {
            let mut q = Passage::new(Config {
                batch_size: 1,
                ..cfg()
            })
            .unwrap();
            q.request("early", Lane::AToB).unwrap();
            q.close();
            q.tick(&[far]).unwrap();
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
        }
    }

    #[test]
    fn equal_arrival_keeps_steering_priority_tie_break() {
        let mut p = Passage::new(Config {
            batch_size: 1,
            ..cfg()
        })
        .unwrap();
        p.request("far", Lane::AToB).unwrap();
        p.request("near", Lane::AToB).unwrap();
        let bodies = [
            Body {
                id: "far",
                position: [-20.0, 0.0, 0.0],
                velocity: [0.0, 0.0, 0.0],
                goal: [10.0, 0.0, 0.0],
            },
            Body {
                id: "near",
                position: [-1.0, 0.0, 0.0],
                velocity: [0.0, 0.0, 0.0],
                goal: [10.0, 0.0, 0.0],
            },
        ];
        let d = p.tick(&bodies).unwrap();
        assert_eq!(p.active(), vec!["near"]);
        assert!(d
            .iter()
            .any(|x| x.id == "near" && matches!(x.action, Action::Go { .. })));
        assert!(d
            .iter()
            .any(|x| x.id == "far" && matches!(x.action, Action::Wait)));
    }
}
