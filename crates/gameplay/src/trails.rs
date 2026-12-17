//! Time-limited 3D particle trail histories for rendering (std-only).
//!
//! Composes [`crate::constraints`]: each [`Trails::tick`] advances
//! [`constraints::step`] then appends bounded samples. Histories stay sorted
//! per particle for polyline drawing, decay by lifetime and path length, break
//! on teleports, and clear on recycle so reused slots never bridge trails.
//!
//! # Public API
//! - [`Config`] — per-particle / total caps, lifetime, distance, teleport gap
//! - [`Sample`] — one history point (`particle`, `tick`, `age`, `position`,
//!   `segment_start`)
//! - [`Trails`] — deterministic recorder over a fixed particle slot count
//! - [`Trails::tick`] — constraint step + sample append / decay
//! - [`Trails::recycle`] — clear one slot without bridging to the next occupant
//! - [`Trails::samples`] — flat history sorted by particle then tick

use std::collections::VecDeque;

use crate::constraints::{self, Aabb, Link, Params, Particle};

/// Bounds and decay rules for trail recording.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Config {
    /// Maximum retained samples for a single particle (`>= 1`).
    pub max_per_particle: usize,
    /// Maximum retained samples across all particles (`>= 1`).
    pub max_total: usize,
    /// Sample age limit in seconds (`> 0`); older points are dropped.
    pub lifetime: f32,
    /// Maximum polyline length in metres (`> 0`); oldest points drop first.
    pub max_distance: f32,
    /// Gap that starts a new segment without connecting to the previous point.
    pub teleport_distance: f32,
}

/// One recorded point in a particle trail.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sample {
    /// Particle slot index.
    pub particle: usize,
    /// Simulation tick when the point was recorded.
    pub tick: u64,
    /// Seconds since the point was recorded.
    pub age: f32,
    /// World-space position at record time.
    pub position: [f32; 3],
    /// When true, renderers must not connect this point to the previous sample
    /// of the same particle (teleport or first point after recycle).
    pub segment_start: bool,
}

#[derive(Clone, Debug)]
struct Point {
    tick: u64,
    age: f32,
    position: [f32; 3],
    /// Distance to the next newer point along a continuous segment (`0` at tip).
    segment_len: f32,
    segment_start: bool,
}

/// Deterministic trail recorder for a fixed number of particle slots.
#[derive(Clone, Debug)]
pub struct Trails {
    config: Config,
    tick: u64,
    histories: Vec<VecDeque<Point>>,
    /// Last recorded position per slot; `None` after recycle or before first sample.
    last: Vec<Option<[f32; 3]>>,
}

impl Trails {
    /// Create a recorder for `particle_count` slots.
    ///
    /// Errors when `particle_count` is zero or [`Config`] fields are invalid.
    pub fn new(particle_count: usize, config: Config) -> Result<Self, String> {
        if particle_count == 0 {
            return Err("particle_count must be >= 1".into());
        }
        validate_config(&config)?;
        Ok(Self {
            config,
            tick: 0,
            histories: (0..particle_count).map(|_| VecDeque::new()).collect(),
            last: vec![None; particle_count],
        })
    }

    /// Simulation tick count (number of successful [`Self::tick`] calls).
    pub fn tick_count(&self) -> u64 {
        self.tick
    }

    /// Total retained samples across all particles.
    pub fn sample_count(&self) -> usize {
        self.histories.iter().map(VecDeque::len).sum()
    }

    /// Number of particle slots this recorder tracks.
    pub fn particle_count(&self) -> usize {
        self.histories.len()
    }

    /// Trail configuration.
    pub fn config(&self) -> Config {
        self.config
    }

    /// Flat history sorted by ascending `particle`, then ascending `tick`.
    pub fn samples(&self) -> Vec<Sample> {
        let mut out = Vec::with_capacity(self.sample_count());
        for (particle, hist) in self.histories.iter().enumerate() {
            for p in hist {
                out.push(Sample {
                    particle,
                    tick: p.tick,
                    age: p.age,
                    position: p.position,
                    segment_start: p.segment_start,
                });
            }
        }
        out
    }

    /// Clear history for `index` so a reused slot does not bridge trails.
    ///
    /// Errors when `index` is out of range.
    pub fn recycle(&mut self, index: usize) -> Result<(), String> {
        if index >= self.histories.len() {
            return Err(format!("recycle index {index} out of range"));
        }
        self.histories[index].clear();
        self.last[index] = None;
        Ok(())
    }

    /// Advance constraints by `dt`, then record and decay trail samples.
    ///
    /// Calls [`constraints::step`] with the same arguments, then appends one
    /// sample per particle. Teleports beyond `teleport_distance` start a new
    /// segment. Errors propagate from the solver or when `particles.len()`
    /// does not match the recorder slot count.
    pub fn tick(
        &mut self,
        particles: &mut [Particle],
        links: &[Link],
        colliders: &[Aabb],
        params: &Params,
        dt: f32,
    ) -> Result<(), String> {
        if particles.len() != self.histories.len() {
            return Err(format!(
                "particles length {} != trail slots {}",
                particles.len(),
                self.histories.len()
            ));
        }
        constraints::step(particles, links, colliders, params, dt)?;
        self.tick = self.tick.saturating_add(1);
        self.age_and_decay(dt);
        for i in 0..particles.len() {
            self.record(i, particles[i].position);
        }
        self.enforce_total_cap();
        Ok(())
    }
}

impl Trails {
    fn age_and_decay(&mut self, dt: f32) {
        let lifetime = self.config.lifetime;
        for hist in &mut self.histories {
            for p in hist.iter_mut() {
                p.age += dt;
            }
            while hist.front().map(|p| p.age > lifetime).unwrap_or(false) {
                hist.pop_front();
                if let Some(front) = hist.front_mut() {
                    front.segment_start = true;
                    front.segment_len = 0.0;
                }
            }
            recompute_segment_lens(hist);
            trim_distance(hist, self.config.max_distance);
        }
    }

    fn record(&mut self, index: usize, position: [f32; 3]) {
        let teleport = self.config.teleport_distance;
        let max_per = self.config.max_per_particle;
        let max_distance = self.config.max_distance;
        let segment_start = match self.last[index] {
            None => true,
            Some(prev) => dist(prev, position) > teleport,
        };

        if let Some(prev_tip) = self.histories[index].back_mut() {
            if !segment_start {
                prev_tip.segment_len = dist(prev_tip.position, position);
            }
        }

        let hist = &mut self.histories[index];
        hist.push_back(Point {
            tick: self.tick,
            age: 0.0,
            position,
            segment_len: 0.0,
            segment_start,
        });
        while hist.len() > max_per {
            hist.pop_front();
            if let Some(front) = hist.front_mut() {
                front.segment_start = true;
                front.segment_len = 0.0;
            }
        }
        recompute_segment_lens(hist);
        trim_distance(hist, max_distance);
        self.last[index] = Some(position);
    }

    fn enforce_total_cap(&mut self) {
        let max_total = self.config.max_total;
        while self.sample_count() > max_total {
            let victim = self
                .histories
                .iter()
                .enumerate()
                .filter_map(|(i, h)| h.front().map(|p| (p.tick, i)))
                .min()
                .map(|(_, i)| i);
            let Some(i) = victim else {
                break;
            };
            self.histories[i].pop_front();
            if let Some(front) = self.histories[i].front_mut() {
                front.segment_start = true;
                front.segment_len = 0.0;
            }
            recompute_segment_lens(&mut self.histories[i]);
        }
    }
}

fn validate_config(config: &Config) -> Result<(), String> {
    if config.max_per_particle == 0 {
        return Err("max_per_particle must be >= 1".into());
    }
    if config.max_total == 0 {
        return Err("max_total must be >= 1".into());
    }
    if !config.lifetime.is_finite() || config.lifetime <= 0.0 {
        return Err("lifetime must be finite and > 0".into());
    }
    if !config.max_distance.is_finite() || config.max_distance <= 0.0 {
        return Err("max_distance must be finite and > 0".into());
    }
    if !config.teleport_distance.is_finite() || config.teleport_distance <= 0.0 {
        return Err("teleport_distance must be finite and > 0".into());
    }
    Ok(())
}

fn recompute_segment_lens(hist: &mut VecDeque<Point>) {
    let n = hist.len();
    if n == 0 {
        return;
    }
    for i in 0..n {
        hist[i].segment_len = 0.0;
    }
    for i in 0..n.saturating_sub(1) {
        if hist[i + 1].segment_start {
            hist[i].segment_len = 0.0;
        } else {
            hist[i].segment_len = dist(hist[i].position, hist[i + 1].position);
        }
    }
}

fn path_length(hist: &VecDeque<Point>) -> f32 {
    hist.iter().map(|p| p.segment_len).sum()
}

fn trim_distance(hist: &mut VecDeque<Point>, max_distance: f32) {
    while hist.len() > 1 && path_length(hist) > max_distance {
        hist.pop_front();
        if let Some(front) = hist.front_mut() {
            front.segment_start = true;
            front.segment_len = 0.0;
        }
        recompute_segment_lens(hist);
    }
}

fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    (dx * dx + dy * dy + dz * dz).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg() -> Config {
        Config {
            max_per_particle: 8,
            max_total: 32,
            lifetime: 2.0,
            max_distance: 10.0,
            teleport_distance: 1.0,
        }
    }

    #[test]
    fn new_rejects_empty_and_bad_config() {
        assert!(Trails::new(0, cfg()).is_err());
        let mut bad = cfg();
        bad.max_per_particle = 0;
        assert!(Trails::new(1, bad).is_err());
        bad = cfg();
        bad.lifetime = 0.0;
        assert!(Trails::new(1, bad).is_err());
        bad = cfg();
        bad.teleport_distance = f32::NAN;
        assert!(Trails::new(1, bad).is_err());
    }

    #[test]
    fn recycle_rejects_out_of_range() {
        let mut trails = Trails::new(2, cfg()).unwrap();
        assert!(trails.recycle(2).is_err());
    }

    #[test]
    fn tick_rejects_length_mismatch() {
        let mut trails = Trails::new(2, cfg()).unwrap();
        let mut particles = vec![Particle {
            position: [0.0, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            pinned: false,
        }];
        let params = Params::default();
        assert!(trails
            .tick(&mut particles, &[], &[], &params, 1.0 / 60.0)
            .is_err());
    }
}
