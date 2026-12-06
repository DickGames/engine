use crate::asset::tween::Tween;
use crate::asset::{AnimationLayer, PoseScratch, Skeleton};
use engine_embedded::pose_quality::Detail;
use engine_embedded::pose_quality::{PoseClock, PoseProfile};
use glam::Mat4;
use std::collections::HashMap;

#[derive(Default)]
struct Cached {
    clock: PoseClock,
    was_contact: bool,
    was_approaching: bool,
    tween: Option<Box<Tween>>,
    model: String,
    clip: Option<String>,
    layers: Vec<(String, bool)>,
    matrices: Vec<Mat4>,
    seen: bool,
}
impl Cached {
    fn matches(&self, key: &str, selected: Option<&str>, layers: &[AnimationLayer]) -> bool {
        self.model == key
            && self.clip.as_deref() == selected
            && self
                .layers
                .iter()
                .map(|(name, looping)| (name.as_str(), *looping))
                .eq(layers.iter().map(|l| (l.clip.as_str(), l.looping)))
    }
}
#[derive(Default, Clone, Copy)]
struct Contact {
    exact: bool,
    blend: f32,
}
impl Contact {
    fn include(&mut self, ranges: &[[f32; 2]], time: f32, lead: f32) {
        for &[start, end] in ranges {
            if start <= time && time <= end {
                self.exact = true;
            } else if time < start && start - time < lead {
                let t = 1. - (start - time) / lead;
                self.blend = self.blend.max(t * t * (3. - 2. * t));
            }
        }
    }
}
struct Group {
    palettes: Vec<usize>,
    distance: f32,
    important: bool,
    refresh: bool,
    contact: Contact,
}
impl Default for Group {
    fn default() -> Self {
        Self {
            palettes: Vec::new(),
            distance: f32::INFINITY,
            important: false,
            refresh: false,
            contact: Contact::default(),
        }
    }
}
#[derive(Default)]
pub(crate) struct CrowdQuality {
    actors: HashMap<String, bool>,
    membership: HashMap<String, String>,
    groups: HashMap<String, Group>,
    cache: HashMap<String, Cached>,
    pub profile: PoseProfile,
    smoothing: bool,
    contacts: HashMap<String, Vec<[f32; 2]>>,
    lead: f32,
    pub approach_samples: usize,
    pub contact_samples: usize,
    pub sampled: usize,
    pub reused: usize,
    pub shadowed: usize,
}
impl CrowdQuality {
    // Absolute presentation seconds, inclusive endpoints. Replace atomically
    // so cancellation and seeking do not depend on a previous frame.
    pub fn contacts(&mut self, windows: HashMap<String, Vec<[f32; 2]>>) -> Result<(), String> {
        if windows.iter().any(|(id, ranges)| {
            !self.actors.contains_key(id)
                || ranges
                    .iter()
                    .any(|[a, b]| !a.is_finite() || !b.is_finite() || a > b)
        }) {
            return Err(
                "Expected configured crowd IDs and ordered finite contact intervals".into(),
            );
        }
        self.contacts = windows;
        Ok(())
    }
    pub fn lead(&mut self, seconds: f32) -> Result<(), String> {
        if !seconds.is_finite() || seconds < 0. {
            return Err("Expected finite nonnegative contact lead".into());
        }
        self.lead = seconds;
        Ok(())
    }
    pub fn smooth(&mut self, enabled: bool) {
        if self.smoothing != enabled {
            self.cache.clear();
            self.smoothing = enabled;
        }
    }
    pub fn configure(
        &mut self,
        actors: HashMap<String, bool>,
        profile: PoseProfile,
    ) -> Result<(), String> {
        self.configure_groups(actors, HashMap::new(), profile)
    }
    pub fn configure_groups(
        &mut self,
        actors: HashMap<String, bool>,
        membership: HashMap<String, String>,
        profile: PoseProfile,
    ) -> Result<(), String> {
        if membership
            .iter()
            .any(|(id, g)| g.is_empty() || !actors.contains_key(id))
        {
            return Err("Invalid crowd membership".into());
        }
        if !profile.valid() || actors.keys().any(String::is_empty) {
            return Err("Invalid crowd profile or actor ID".into());
        }
        self.cache
            .retain(|id, _| self.membership.get(id) == membership.get(id));
        self.groups = membership
            .values()
            .map(|g| (g.clone(), Group::default()))
            .collect();
        self.contacts.retain(|id, _| {
            actors.contains_key(id) && self.membership.get(id) == membership.get(id)
        });
        self.membership = membership;
        self.actors = actors;
        self.profile = profile;
        self.cache.retain(|id, _| self.actors.contains_key(id));
        Ok(())
    }
    pub fn invalidate(&mut self, key: &str) {
        self.cache.retain(|_, c| c.model != key);
    }
    pub fn begin(&mut self, time: f32) {
        for g in self.groups.values_mut() {
            g.palettes.clear();
            g.distance = f32::INFINITY;
            g.important = false;
            g.refresh = false;
            g.contact = Contact::default();
        }
        for (id, ranges) in &self.contacts {
            if let Some(name) = self.membership.get(id) {
                self.groups
                    .get_mut(name)
                    .unwrap()
                    .contact
                    .include(ranges, time, self.lead);
            }
        }
        self.approach_samples = 0;
        self.contact_samples = 0;
        self.sampled = 0;
        self.reused = 0;
        self.shadowed = 0;
        for c in self.cache.values_mut() {
            c.seen = false
        }
    }
    pub fn grouped(&self) -> bool {
        !self.groups.is_empty()
    }
    // Resolve priorities before sampling so a late clothing change refreshes
    // even the parts that precede it in draw order.
    pub fn observe(
        &mut self,
        id: &str,
        key: &str,
        selected: Option<&str>,
        layers: &[AnimationLayer],
        distance: f32,
    ) {
        let Some(name) = self.membership.get(id) else {
            return;
        };
        let g = self.groups.get_mut(name).unwrap();
        g.distance = g
            .distance
            .min(if distance.is_finite() { distance } else { 0. });
        g.important |= self.actors[id];
        g.refresh |= !self
            .cache
            .get(id)
            .is_some_and(|c| c.matches(key, selected, layers));
    }
    pub fn finish(&mut self) {
        self.cache.retain(|_, c| c.seen);
    }
    pub fn bytes(&self) -> usize {
        self.cache
            .values()
            .map(|c| {
                c.matrices.capacity() * std::mem::size_of::<Mat4>()
                    + c.tween.as_ref().map_or(0, |t| t.bytes())
            })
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
    ) -> Result<(&'a [Mat4], bool, Option<&'a mut Vec<usize>>), String> {
        let Some(&important) = self.actors.get(id) else {
            return Ok((scratch.evaluate(sk, selected, time, layers)?, true, None));
        };
        if !self.cache.contains_key(id) {
            self.cache.insert(id.to_owned(), Cached::default());
        }
        let c = self.cache.get_mut(id).unwrap();
        c.seen = true;
        let (phase_id, distance, important, refresh) = match self.membership.get(id) {
            Some(name) => {
                let g = &self.groups[name];
                (name.as_str(), g.distance, g.important, g.refresh)
            }
            None => (id, distance, important, false),
        };
        let changed = !c.matches(key, selected, layers);
        if refresh || changed {
            if let Some(t) = &mut c.tween {
                t.reset()
            }
            c.clock = PoseClock::default();
        }
        if changed {
            key.clone_into(&mut c.model);
            c.clip = selected.map(str::to_owned);
            c.layers = layers.iter().map(|l| (l.clip.clone(), l.looping)).collect();
        }
        let phase = phase_id.bytes().fold(2166136261u32, |h, b| {
            (h ^ u32::from(b)).wrapping_mul(16777619)
        });
        let mut clock = c.clock;
        let decision = clock.advance(self.profile, time.into(), distance, important, phase);
        let window = match self.membership.get(id) {
            Some(name) => self.groups[name].contact,
            None => {
                let mut w = Contact::default();
                if let Some(ranges) = self.contacts.get(id) {
                    w.include(ranges, time, self.lead);
                }
                w
            }
        };
        let contact = window.exact;
        self.contact_samples += usize::from(contact);
        let smooth = !contact && self.smoothing && decision.detail != Detail::Near;
        // Re-seed the tween on exit even within one sample bucket, while
        // preserving the distance hysteresis used by shadow selection.
        // Cancellation must not reveal an older delayed pose.
        let blend = if smooth { window.blend } else { 0. };
        let cancelled = c.was_approaching && blend == 0. && !contact;
        if cancelled {
            c.tween = None;
        }
        let sample = contact || c.was_contact || cancelled || decision.sample;
        self.approach_samples += usize::from(blend > 0.);
        if sample || blend > 0. {
            if smooth {
                scratch.sample_local(sk, selected, time, layers)?;
            } else {
                let matrices = scratch.evaluate(sk, selected, time, layers)?;
                c.tween = None;
                c.matrices.clear();
                c.matrices.extend_from_slice(matrices);
            }
            self.sampled += 1;
        } else {
            self.reused += 1;
        }
        if smooth {
            let hz = if decision.detail == Detail::Far {
                self.profile.far_hz
            } else {
                self.profile.middle_hz
            };
            c.tween.get_or_insert_with(Default::default).draw(
                scratch,
                sk,
                time,
                hz,
                decision.detail,
                sample,
                blend,
                &mut c.matrices,
            );
        }
        c.was_contact = contact;
        c.was_approaching = blend > 0.;
        c.clock = clock;
        self.shadowed += usize::from(decision.shadow);
        let slots = self
            .membership
            .get(id)
            .map(|name| &mut self.groups.get_mut(name).unwrap().palettes);
        Ok((&c.matrices, decision.shadow, slots))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(c: &mut CrowdQuality, time: f32, coat: &str, distance: f32) -> (usize, usize, usize) {
        let sk = Skeleton {
            nodes: vec![],
            order: vec![],
            roots_meshes: vec![],
            skins: vec![],
            clips: vec![],
        };
        let mut scratch = PoseScratch::default();
        let parts = [("body", "body", 30.), ("coat", coat, distance)];
        c.begin(time);
        for (id, key, d) in parts {
            c.observe(id, key, None, &[], d);
        }
        for (id, key, d) in parts {
            c.evaluate(&mut scratch, id, key, &sk, None, &[], time, d)
                .unwrap();
        }
        c.finish();
        (c.sampled, c.reused, c.shadowed)
    }

    #[test]
    fn lead_blends_whole_outfit_without_extending_exact_window() {
        let mut c = CrowdQuality::default();
        c.configure_groups(
            HashMap::from([("body".into(), false), ("coat".into(), false)]),
            HashMap::from([
                ("body".into(), "person".into()),
                ("coat".into(), "person".into()),
            ]),
            PoseProfile::default(),
        )
        .unwrap();
        c.smooth(true);
        c.lead(0.25).unwrap();
        assert!(c.lead(f32::NAN).is_err());
        c.contacts(HashMap::from([("coat".into(), vec![[1., 1.], [1.1, 1.2]])]))
            .unwrap();
        frame(&mut c, 0.75, "blue", 30.);
        assert_eq!(c.approach_samples, 0);
        frame(&mut c, 0.875, "blue", 30.);
        assert_eq!(c.groups["person"].contact.blend, 0.5);
        assert_eq!((c.approach_samples, c.contact_samples), (2, 0));
        frame(&mut c, 1., "blue", 30.);
        assert_eq!((c.approach_samples, c.contact_samples), (0, 2));
        frame(&mut c, 0.875, "blue", 30.);
        c.contacts(HashMap::new()).unwrap();
        assert_eq!(frame(&mut c, 0.875, "blue", 30.), (2, 0, 0));
        assert_eq!(frame(&mut c, 0.875, "blue", 30.), (0, 2, 0));
        assert_eq!(c.approach_samples, 0);
    }

    #[test]
    fn contact_tracks_outfit_without_enabling_distant_shadows() {
        let mut c = CrowdQuality::default();
        let actors = HashMap::from([("body".into(), false), ("coat".into(), false)]);
        let groups = HashMap::from([
            ("body".into(), "person".into()),
            ("coat".into(), "person".into()),
        ]);
        c.configure_groups(actors, groups, PoseProfile::default())
            .unwrap();
        c.smooth(true);
        c.contacts(HashMap::from([("coat".into(), vec![[1., 1.2], [2., 2.]])]))
            .unwrap();
        assert!(c
            .contacts(HashMap::from([("body".into(), vec![[2., 1.]])]))
            .is_err());
        for t in [1., 1., 1.2, 2., 1.1] {
            assert_eq!(frame(&mut c, t, "blue", 30.), (2, 0, 0));
            assert_eq!(c.contact_samples, 2);
        }
        // At 17 m a previously far outfit stays far until it crosses 16.2 m.
        assert_eq!(frame(&mut c, 1.1, "blue", 17.), (2, 0, 0));
        c.contacts(HashMap::new()).unwrap();
        assert_eq!(frame(&mut c, 1.1, "blue", 30.), (2, 0, 0));
        assert_eq!(frame(&mut c, 1.1, "blue", 30.), (0, 2, 0));
        assert_eq!(c.contact_samples, 0);
    }

    #[test]
    fn clothing_and_body_share_cadence_priority_and_refresh() {
        let mut c = CrowdQuality::default();
        let actors = HashMap::from([("body".into(), false), ("coat".into(), false)]);
        let groups = HashMap::from([
            ("body".into(), "person".into()),
            ("coat".into(), "person".into()),
        ]);
        c.configure_groups(actors.clone(), groups.clone(), PoseProfile::default())
            .unwrap();
        assert_eq!(frame(&mut c, 0., "blue", 30.), (2, 0, 0));
        assert_eq!(frame(&mut c, 0., "blue", 30.), (0, 2, 0));
        // The changed part is evaluated last. Both must refresh on this very frame.
        assert_eq!(frame(&mut c, 0., "red", 30.), (2, 0, 0));
        for i in 1..121 {
            assert!(matches!(
                frame(&mut c, i as f32 / 60., "red", 30.),
                (2, 0, 0) | (0, 2, 0)
            ));
        }
        assert_eq!(frame(&mut c, 2., "red", 1.), (2, 0, 2));
        let mut priority = actors.clone();
        priority.insert("coat".into(), true);
        c.configure_groups(priority, groups, PoseProfile::default())
            .unwrap();
        assert_eq!(frame(&mut c, 2., "red", 30.), (2, 0, 2));
        assert!(c
            .configure_groups(
                actors.clone(),
                HashMap::from([("coat".into(), String::new())]),
                PoseProfile::default()
            )
            .is_err());
        assert_eq!(frame(&mut c, 2., "red", 30.), (2, 0, 2));
        c.configure(actors, PoseProfile::default()).unwrap();
        assert_eq!(frame(&mut c, 2., "red", 1.), (2, 0, 1));
    }
}
