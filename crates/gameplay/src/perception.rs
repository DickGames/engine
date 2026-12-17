//! Optional 3D perception: cone visibility and fading observation memory (std-only).

use std::collections::BTreeMap;

/// Last known sighting of an entity, keyed by `id` in [`Memory`].
#[derive(Clone, Debug, PartialEq)]
pub struct Observation {
    /// Stable entity identifier.
    pub id: String,
    /// Simulation tick when this sighting was recorded.
    pub tick: u64,
    /// World position at observation time.
    pub position: [f32; 3],
    /// Confidence in `[0, 1]` (faded on [`Memory::recall`]).
    pub confidence: f32,
}

/// TTL map of last observations; [`Memory::recall`] fades then expires entries.
#[derive(Clone, Debug, Default)]
pub struct Memory {
    ttl: u64,
    store: BTreeMap<String, Entry>,
}

#[derive(Clone, Debug)]
struct Entry {
    tick: u64,
    position: [f32; 3],
    peak: f32,
}

impl Memory {
    /// Create memory that forgets observations older than `ttl` ticks.
    ///
    /// `ttl == 0` means entries never survive a recall (immediate expiry).
    pub fn new(ttl: u64) -> Self {
        Self {
            ttl,
            store: BTreeMap::new(),
        }
    }

    /// Record or replace the last observation for `id` at `tick`.
    ///
    /// Replaces only when `tick` is greater than or equal to the stored tick.
    /// Errors on empty `id`, non-finite position, or confidence outside `[0, 1]`.
    pub fn observe(
        &mut self,
        tick: u64,
        id: &str,
        position: [f32; 3],
        confidence: f32,
    ) -> Result<(), String> {
        require_id(id)?;
        require_vec3(position, "position")?;
        require_confidence(confidence)?;
        let replace = match self.store.get(id) {
            None => true,
            Some(prev) => tick >= prev.tick,
        };
        if replace {
            self.store.insert(
                id.to_owned(),
                Entry {
                    tick,
                    position,
                    peak: clean_zero(confidence),
                },
            );
        }
        Ok(())
    }

    /// Return active observations at `tick` with faded confidence, oldest-expired removed.
    ///
    /// Confidence is `peak * (1 - age / ttl)` while `age < ttl`, else the entry is dropped.
    /// Order is deterministic by ascending `id`.
    pub fn recall(&mut self, tick: u64) -> Vec<Observation> {
        let ttl = self.ttl;
        let mut out = Vec::new();
        self.store
            .retain(|id, entry| match faded(entry.peak, entry.tick, tick, ttl) {
                None => false,
                Some(confidence) => {
                    out.push(Observation {
                        id: id.clone(),
                        tick: entry.tick,
                        position: entry.position,
                        confidence: clean_zero(confidence),
                    });
                    true
                }
            });
        out
    }
}

/// Whether `target` lies in the observer's view cone and is not occluded.
///
/// Checks distance `<= range`, angle from `forward` within `fov_radians / 2`,
/// and `occluded == false`. Target coinciding with `origin` is not visible.
/// Errors on non-finite inputs, negative `range` / `fov_radians`, or a near-zero
/// `forward`.
pub fn visible(
    origin: [f32; 3],
    forward: [f32; 3],
    target: [f32; 3],
    range: f32,
    fov_radians: f32,
    occluded: bool,
) -> Result<bool, String> {
    require_vec3(origin, "origin")?;
    require_vec3(forward, "forward")?;
    require_vec3(target, "target")?;
    if !range.is_finite() || range < 0.0 {
        return Err("range must be finite and >= 0".into());
    }
    if !fov_radians.is_finite() || fov_radians < 0.0 {
        return Err("fov_radians must be finite and >= 0".into());
    }

    if occluded {
        return Ok(false);
    }

    let offset = sub(target, origin);
    let dist = length(offset);
    if dist > range {
        return Ok(false);
    }

    let flen = length(forward);
    if flen <= 1e-8 {
        return Err("forward length must be > 0".into());
    }
    if dist <= 1e-8 {
        return Ok(false);
    }

    let f = scale(forward, 1.0 / flen);
    let u = scale(offset, 1.0 / dist);
    let dot = f[0] * u[0] + f[1] * u[1] + f[2] * u[2];
    let dot = dot.clamp(-1.0, 1.0);
    Ok(dot.acos() <= fov_radians * 0.5)
}

fn faded(peak: f32, observed_at: u64, tick: u64, ttl: u64) -> Option<f32> {
    if ttl == 0 {
        return None;
    }
    if tick <= observed_at {
        return Some(peak);
    }
    let age = tick - observed_at;
    if age >= ttl {
        return None;
    }
    let t = 1.0 - (age as f32) / (ttl as f32);
    Some((peak * t).clamp(0.0, 1.0))
}

fn require_id(id: &str) -> Result<(), String> {
    if id.is_empty() {
        Err("id must be non-empty".into())
    } else {
        Ok(())
    }
}

fn require_confidence(c: f32) -> Result<(), String> {
    if !c.is_finite() || !(0.0..=1.0).contains(&c) {
        Err("confidence must be finite and in [0, 1]".into())
    } else {
        Ok(())
    }
}

fn require_vec3(v: [f32; 3], label: &str) -> Result<(), String> {
    if v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
        Ok(())
    } else {
        Err(format!("{label} must be finite"))
    }
}

fn clean_zero(v: f32) -> f32 {
    if v == 0.0 {
        0.0
    } else {
        v
    }
}

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale(v: [f32; 3], s: f32) -> [f32; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}

fn length(v: [f32; 3]) -> f32 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: [f32; 3] = [0.0, 0.0, 0.0];
    const FORWARD: [f32; 3] = [1.0, 0.0, 0.0];

    #[test]
    fn visible_accepts_in_cone_rejects_range_fov_occlusion() {
        let ahead = [5.0, 0.0, 0.0];
        assert!(visible(
            ORIGIN,
            FORWARD,
            ahead,
            10.0,
            std::f32::consts::FRAC_PI_2,
            false
        )
        .unwrap());
        assert!(!visible(
            ORIGIN,
            FORWARD,
            ahead,
            10.0,
            std::f32::consts::FRAC_PI_2,
            true
        )
        .unwrap());
        assert!(!visible(
            ORIGIN,
            FORWARD,
            ahead,
            4.0,
            std::f32::consts::FRAC_PI_2,
            false
        )
        .unwrap());
        let side = [0.0, 0.0, 5.0];
        assert!(!visible(
            ORIGIN,
            FORWARD,
            side,
            10.0,
            std::f32::consts::FRAC_PI_2,
            false
        )
        .unwrap());
        assert!(!visible(ORIGIN, FORWARD, ORIGIN, 10.0, std::f32::consts::TAU, false).unwrap());
    }

    #[test]
    fn visible_rejects_invalid_inputs() {
        assert!(visible(ORIGIN, FORWARD, [1.0, 0.0, 0.0], -1.0, 1.0, false).is_err());
        assert!(visible(ORIGIN, FORWARD, [1.0, 0.0, 0.0], 1.0, -0.1, false).is_err());
        assert!(visible(ORIGIN, [0.0; 3], [1.0, 0.0, 0.0], 10.0, 1.0, false).is_err());
        assert!(visible(
            [f32::NAN, 0.0, 0.0],
            FORWARD,
            [1.0, 0.0, 0.0],
            10.0,
            1.0,
            false
        )
        .is_err());
        assert!(visible(ORIGIN, FORWARD, [f32::INFINITY, 0.0, 0.0], 10.0, 1.0, false).is_err());
    }

    #[test]
    fn visible_is_deterministic() {
        let t = [3.0, 0.5, 0.0];
        let a = visible(ORIGIN, FORWARD, t, 10.0, 1.2, false).unwrap();
        let b = visible(ORIGIN, FORWARD, t, 10.0, 1.2, false).unwrap();
        assert_eq!(a, b);
    }

    #[test]
    fn memory_observe_recall_fades_and_expires() {
        let mut mem = Memory::new(10);
        mem.observe(0, "a", [1.0, 2.0, 3.0], 1.0).unwrap();
        let now = mem.recall(0);
        assert_eq!(now.len(), 1);
        assert_eq!(now[0].confidence, 1.0);
        assert_eq!(now[0].position, [1.0, 2.0, 3.0]);
        assert_eq!(now[0].tick, 0);

        let mid = mem.recall(5);
        assert_eq!(mid.len(), 1);
        assert!((mid[0].confidence - 0.5).abs() < 1e-5);

        assert!(mem.recall(10).is_empty());
        assert!(mem.recall(0).is_empty());
    }

    #[test]
    fn memory_keeps_latest_tick_and_sorts_by_id() {
        let mut mem = Memory::new(100);
        mem.observe(1, "b", [0.0, 0.0, 0.0], 0.5).unwrap();
        mem.observe(1, "a", [1.0, 0.0, 0.0], 0.8).unwrap();
        mem.observe(0, "a", [9.0, 0.0, 0.0], 1.0).unwrap(); // older, ignored
        let rows = mem.recall(1);
        assert_eq!(
            rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["a", "b"]
        );
        assert_eq!(rows[0].position, [1.0, 0.0, 0.0]);
    }

    #[test]
    fn memory_observe_validates_and_ttl_zero_expires() {
        let mut mem = Memory::new(10);
        assert!(mem.observe(0, "", [0.0; 3], 1.0).is_err());
        assert!(mem.observe(0, "a", [f32::NAN, 0.0, 0.0], 1.0).is_err());
        assert!(mem.observe(0, "a", [0.0; 3], 1.5).is_err());
        assert!(mem.observe(0, "a", [0.0; 3], -0.1).is_err());

        let mut short = Memory::new(0);
        short.observe(0, "z", [0.0; 3], 1.0).unwrap();
        assert!(short.recall(0).is_empty());
    }
}
