use crate::asset::{AnimationLayer, PoseScratch, Skeleton};
use engine_embedded::pose_quality::{PoseClock, PoseProfile};
use glam::Mat4;
use std::collections::HashMap;

#[derive(Default)]
struct Cached {
    clock: PoseClock,
    model: String,
    clip: Option<String>,
    layers: Vec<(String, bool)>,
    matrices: Vec<Mat4>,
    seen: bool,
}
#[derive(Default)]
pub(crate) struct CrowdQuality {
    actors: HashMap<String, bool>,
    cache: HashMap<String, Cached>,
    pub profile: PoseProfile,
    pub sampled: usize,
    pub reused: usize,
    pub shadowed: usize,
}
impl CrowdQuality {
    pub fn configure(
        &mut self,
        actors: HashMap<String, bool>,
        profile: PoseProfile,
    ) -> Result<(), String> {
        if !profile.valid() || actors.keys().any(String::is_empty) {
            return Err("Invalid crowd profile or actor ID".into());
        }
        self.actors = actors;
        self.profile = profile;
        self.cache.retain(|id, _| self.actors.contains_key(id));
        Ok(())
    }
    pub fn invalidate(&mut self, key: &str) {
        self.cache.retain(|_, c| c.model != key);
    }
    pub fn begin(&mut self) {
        self.sampled = 0;
        self.reused = 0;
        self.shadowed = 0;
        for c in self.cache.values_mut() {
            c.seen = false
        }
    }
    pub fn finish(&mut self) {
        self.cache.retain(|_, c| c.seen);
    }
    pub fn bytes(&self) -> usize {
        self.cache
            .values()
            .map(|c| c.matrices.capacity() * std::mem::size_of::<Mat4>())
            .sum()
    }
    pub fn evaluate<'a>(
        &'a mut self,
        scratch: &'a mut PoseScratch,
        id: &str,
        key: &str,
        sk: &Skeleton,
        selected: Option<&str>,
        layers: &[AnimationLayer],
        time: f32,
        distance: f32,
    ) -> Result<(&'a [Mat4], bool), String> {
        let Some(&important) = self.actors.get(id) else {
            return Ok((scratch.evaluate(sk, selected, time, layers)?, true));
        };
        if !self.cache.contains_key(id) {
            self.cache.insert(id.to_owned(), Cached::default());
        }
        let c = self.cache.get_mut(id).unwrap();
        c.seen = true;
        if c.model != key
            || c.clip.as_deref() != selected
            || !c
                .layers
                .iter()
                .map(|(name, looping)| (name.as_str(), *looping))
                .eq(layers.iter().map(|l| (l.clip.as_str(), l.looping)))
        {
            c.clock = PoseClock::default();
            key.clone_into(&mut c.model);
            c.clip = selected.map(str::to_owned);
            c.layers = layers.iter().map(|l| (l.clip.clone(), l.looping)).collect();
        }
        let phase = id.bytes().fold(2166136261u32, |h, b| {
            (h ^ u32::from(b)).wrapping_mul(16777619)
        });
        let mut clock = c.clock;
        let decision = clock.advance(self.profile, time.into(), distance, important, phase);
        if decision.sample {
            let matrices = scratch.evaluate(sk, selected, time, layers)?;
            c.matrices.clear();
            c.matrices.extend_from_slice(matrices);
            self.sampled += 1;
        } else {
            self.reused += 1;
        }
        c.clock = clock;
        self.shadowed += usize::from(decision.shadow);
        Ok((&c.matrices, decision.shadow))
    }
}
