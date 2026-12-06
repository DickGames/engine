//! Per-instance glTF clip clocks and fixed-step state transitions.
use crate::{SlotKey, World};
use serde::{Deserialize, Serialize, Serializer};
use std::collections::{BTreeMap, HashSet};

fn default_fade() -> f32 {
    0.2
}
fn one() -> f32 {
    1.0
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Animator {
    pub initial: String,
    #[serde(default = "default_fade")]
    pub fade: f32,
    pub states: BTreeMap<String, AnimationState>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub transitions: Vec<AnimationTransition>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AnimationState {
    pub clip: String,
    #[serde(default = "one")]
    pub speed: f32,
    #[serde(default = "yes")]
    pub looping: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct AnimationTransition {
    pub from: String,
    pub to: String,
    pub fade: f32,
}

impl Animator {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if !self.states.contains_key(&self.initial) || !self.fade.is_finite() || self.fade < 0.0 {
            return Err("invalid initial animation state or fade duration".into());
        }
        for (name, state) in &self.states {
            if name.trim().is_empty()
                || state.clip.trim().is_empty()
                || !state.speed.is_finite()
                || state.speed < 0.0
            {
                return Err(format!("invalid animation state {name}"));
            }
        }
        let mut seen = HashSet::new();
        for edge in &self.transitions {
            if !self.states.contains_key(&edge.from)
                || !self.states.contains_key(&edge.to)
                || !edge.fade.is_finite()
                || edge.fade < 0.0
                || !seen.insert((&edge.from, &edge.to))
            {
                return Err(format!(
                    "invalid animation transition {} -> {}",
                    edge.from, edge.to
                ));
            }
        }
        Ok(())
    }
}

#[derive(Default)]
struct ManualClock {
    tick: u64,
    previous: f32,
    current: f32,
}

impl ManualClock {
    fn set(&mut self, tick: u64, seconds: f32) {
        if tick != self.tick {
            self.previous = self.current;
        }
        self.tick = tick;
        self.current = seconds;
    }

    fn sample(&self, tick: u64, offset: f32) -> f32 {
        if tick == self.tick && tick != 0 && offset < 0. {
            self.previous + (self.current - self.previous) * (1. + offset)
        } else {
            self.current
        }
    }
}

struct Track {
    manual: ManualClock,
    state: String,
    started: u64,
    weight_at_start: f32,
}

pub(crate) struct AnimationPlayer {
    tracks: Vec<Track>,
    target: String,
    changed: u64,
    fade: f32,
}

fn elapsed(tick: u64, since: u64, offset: f32) -> f32 {
    ((tick.saturating_sub(since) as f64 + offset as f64).max(0.) / 60.) as f32
}

impl AnimationPlayer {
    pub(crate) fn new(graph: &Animator, tick: u64) -> Self {
        Self {
            tracks: vec![Track {
                state: graph.initial.clone(),
                started: tick,
                manual: ManualClock::default(),
                weight_at_start: 1.,
            }],
            target: graph.initial.clone(),
            changed: tick,
            fade: 0.,
        }
    }
    fn fraction(&self, tick: u64, offset: f32) -> f32 {
        if self.fade == 0. {
            1.
        } else {
            (elapsed(tick, self.changed, offset) / self.fade).min(1.)
        }
    }
    fn transition(&mut self, next: &str, fade: f32, tick: u64) {
        if self.target == next {
            return;
        }
        let f = self.fraction(tick, 0.);
        for track in &mut self.tracks {
            track.weight_at_start *= 1. - f;
            if track.state == self.target {
                track.weight_at_start += f;
            }
        }
        self.tracks
            .retain(|track| track.weight_at_start > 0. && (fade > 0. || track.state == next));
        if !self.tracks.iter().any(|track| track.state == next) {
            self.tracks.push(Track {
                state: next.to_owned(),
                started: tick,
                manual: ManualClock::default(),
                weight_at_start: 0.,
            });
        }
        self.target = next.to_owned();
        self.changed = tick;
        self.fade = fade;
    }
}

impl World {
    /// Set the target clip time in seconds for an authored zero-speed state.
    /// Presentation interpolates from the previous fixed tick. Without another
    /// write the pose holds. Several writes in one tick share the same origin.
    pub fn seek_animation(&mut self, id: &str, seconds: f32) -> Result<(), String> {
        if !seconds.is_finite() || seconds < 0. {
            return Err("expected finite nonnegative clip time".into());
        }
        let (key, graph) = self.animation_graph(id)?;
        let target = &self.animations[&key].target;
        if graph.states[target].speed != 0. {
            return Err(format!("{id}: manual playback requires speed zero"));
        }
        let player = self.animations.get_mut(&key).expect("registered animator");
        let track = player
            .tracks
            .iter_mut()
            .find(|t| t.state == player.target)
            .expect("target track");
        track.manual.set(self.tick, seconds);
        Ok(())
    }

    /// Select a state. Repeating the current target preserves its clock.
    pub fn set_animation_state(&mut self, id: &str, state: &str) -> Result<(), String> {
        let (key, graph) = self.animation_graph(id)?;
        let current = &self.animations[&key].target;
        if current == state {
            return Ok(());
        }
        let duration = graph
            .transitions
            .iter()
            .find(|edge| edge.from == *current && edge.to == state)
            .map_or(graph.fade, |edge| edge.fade);
        self.crossfade_animation(id, state, duration)
    }
    /// Override authored transition timing for this change, in seconds. Zero cuts immediately.
    pub fn crossfade_animation(
        &mut self,
        id: &str,
        state: &str,
        seconds: f32,
    ) -> Result<(), String> {
        let (key, graph) = self.animation_graph(id)?;
        if !seconds.is_finite() || seconds < 0. {
            return Err("invalid animation fade duration".into());
        }
        if !graph.states.contains_key(state) {
            return Err(format!("{id}: unknown animation state {state}"));
        }
        self.animations
            .get_mut(&key)
            .expect("registered animator")
            .transition(state, seconds, self.tick);
        Ok(())
    }
    pub fn animation_state(&self, id: &str) -> Option<&str> {
        Some(&self.animations.get(self.names.get(id)?)?.target)
    }
    fn animation_graph(&self, id: &str) -> Result<(SlotKey, &Animator), String> {
        let key = *self
            .names
            .get(id)
            .ok_or_else(|| format!("missing entity {id}"))?;
        let graph = self.entities[key]
            .animator
            .as_deref()
            .ok_or_else(|| format!("{id}: no animator"))?;
        Ok((key, graph))
    }
}

#[derive(Serialize)]
pub(crate) struct Playback<'a> {
    animation_state: &'a str,
    animation_layers: Layers<'a>,
}
struct Layers<'a> {
    player: &'a AnimationPlayer,
    graph: &'a Animator,
    tick: u64,
    offset: f32,
}
impl<'a> Playback<'a> {
    pub(crate) fn new(
        player: &'a AnimationPlayer,
        graph: &'a Animator,
        tick: u64,
        alpha: f32,
    ) -> Self {
        Self {
            animation_state: &player.target,
            animation_layers: Layers {
                player,
                graph,
                tick,
                offset: alpha - 1.,
            },
        }
    }
}
impl Serialize for Layers<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        #[derive(Serialize)]
        struct Layer<'a> {
            clip: &'a str,
            time: f32,
            weight: f32,
            looping: bool,
        }
        let f = self.player.fraction(self.tick, self.offset);
        serializer.collect_seq(self.player.tracks.iter().filter_map(|track| {
            let mut weight = track.weight_at_start * (1. - f);
            if track.state == self.player.target {
                weight += f;
            }
            if weight <= 0. {
                return None;
            }
            let state = &self.graph.states[&track.state];
            Some(Layer {
                clip: &state.clip,
                time: if state.speed == 0. {
                    track.manual.sample(self.tick, self.offset)
                } else {
                    elapsed(self.tick, track.started, self.offset) * state.speed
                },
                weight,
                looping: state.looping,
            })
        }))
    }
}
