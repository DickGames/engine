//! Presentation only. Movement, collisions and network updates stay at their
//! normal cadence. Hosts decide which actors are important for the current view.
#[derive(Clone, Copy, Debug)]
pub struct PoseProfile {
    pub near: f32,
    pub far: f32,
    pub hysteresis: f32,
    pub middle_hz: f32,
    pub far_hz: f32,
    pub far_shadows: bool,
}
impl Default for PoseProfile {
    fn default() -> Self {
        Self {
            near: 6.,
            far: 18.,
            hysteresis: 0.1,
            middle_hz: 24.,
            far_hz: 10.,
            far_shadows: false,
        }
    }
}
impl PoseProfile {
    pub fn valid(self) -> bool {
        [self.near, self.far, self.middle_hz, self.far_hz]
            .iter()
            .all(|x| x.is_finite() && *x > 0.)
            && self.near < self.far
            && self.middle_hz >= self.far_hz
            && (0.0..0.5).contains(&self.hysteresis)
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Detail {
    Near,
    Middle,
    Far,
}
#[derive(Clone, Copy, Debug)]
pub struct Decision {
    pub detail: Detail,
    pub sample: bool,
    pub shadow: bool,
}
#[derive(Default, Clone, Copy)]
pub struct PoseClock {
    previous: Option<(Detail, f64)>,
}
impl PoseClock {
    /// Stable phase spreads expensive updates across frames. Reset the clock
    /// on appearance or clip changes, even if the actor stays far away.
    pub fn advance(
        &mut self,
        profile: PoseProfile,
        time: f64,
        distance: f32,
        important: bool,
        phase: u32,
    ) -> Decision {
        let previous = self.previous.filter(|(_, last)| time >= *last);
        let h = profile.hysteresis;
        let near = profile.near
            * match previous {
                Some((Detail::Near, _)) => 1. + h,
                Some(_) => 1. - h,
                None => 1.,
            };
        let far = profile.far
            * match previous {
                Some((Detail::Far, _)) => 1. - h,
                Some(_) => 1. + h,
                None => 1.,
            };
        let detail = if important || !distance.is_finite() || distance <= near {
            Detail::Near
        } else if distance <= far {
            Detail::Middle
        } else {
            Detail::Far
        };
        let hz = match detail {
            Detail::Near => 0.,
            Detail::Middle => profile.middle_hz,
            Detail::Far => profile.far_hz,
        };
        let bucket = |t: f64| (t * f64::from(hz) + f64::from(phase) / 4294967296.).floor();
        let sample = detail == Detail::Near
            || previous.is_none_or(|(old, last)| old != detail || bucket(time) != bucket(last));
        self.previous = Some((detail, time));
        Decision {
            detail,
            sample,
            shadow: detail != Detail::Far || profile.far_shadows,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transitions_rewinds_and_priority_refresh_immediately() {
        let p = PoseProfile::default();
        assert!(p.valid());
        let mut clock = PoseClock::default();
        assert!(clock.advance(p, 0., 22., false, 0).sample);
        let held = clock.advance(p, 0.01, 17., false, 0);
        assert!(!held.sample && !held.shadow);
        assert!(clock.advance(p, 0.02, 15., false, 0).sample);
        let focused = clock.advance(p, 0.03, 40., true, 0);
        assert!(focused.sample && focused.shadow);
        assert!(clock.advance(p, 0.04, 40., false, 0).sample);
        assert!(clock.advance(p, 0., 40., false, 0).sample);
    }
    #[test]
    fn staggered_updates_have_the_same_long_term_rate() {
        for phase in [0, 123456789, 3000000000] {
            let mut clock = PoseClock::default();
            let count = (0..600)
                .filter(|i| {
                    clock
                        .advance(
                            PoseProfile::default(),
                            f64::from(*i) / 60.,
                            40.,
                            false,
                            phase,
                        )
                        .sample
                })
                .count();
            assert!((100..=101).contains(&count));
        }
    }
}

/// Per-actor sample storage for embedded clients. Use the same returned pose
/// for picking, visible meshes and shadow passes. World transforms stay live.
pub struct PoseSamples<K, T> {
    values: std::collections::HashMap<K, (PoseClock, T, u64)>,
    frame: u64,
}
impl<K, T> Default for PoseSamples<K, T> {
    fn default() -> Self {
        Self {
            values: Default::default(),
            frame: 0,
        }
    }
}
impl<K: std::hash::Hash + Eq, T: Copy> PoseSamples<K, T> {
    pub fn begin(&mut self) {
        self.frame = self.frame.wrapping_add(1);
    }
    pub fn finish(&mut self) {
        self.values.retain(|_, v| v.2 == self.frame);
    }
    pub fn invalidate(&mut self, key: &K) {
        self.values.remove(key);
    }
    pub fn sample(
        &mut self,
        key: K,
        profile: PoseProfile,
        time: f64,
        distance: f32,
        important: bool,
        phase: u32,
        pose: T,
    ) -> (T, Decision) {
        let entry = self
            .values
            .entry(key)
            .or_insert((PoseClock::default(), pose, self.frame));
        let decision = entry.0.advance(profile, time, distance, important, phase);
        if decision.sample {
            entry.1 = pose;
        }
        entry.2 = self.frame;
        (entry.1, decision)
    }
}

#[cfg(test)]
mod samples_tests {
    use super::*;
    #[test]
    fn actor_order_does_not_change_identity_and_departure_drops_history() {
        let mut s = PoseSamples::default();
        let p = PoseProfile::default();
        s.begin();
        s.sample(1, p, 0., 30., false, 0, 10);
        s.sample(2, p, 0., 30., false, 0, 20);
        s.finish();
        s.begin();
        assert_eq!(s.sample(2, p, 0.01, 30., false, 0, 21).0, 20);
        s.finish();
        s.begin();
        assert_eq!(s.sample(1, p, 0.02, 30., false, 0, 12).0, 12);
        assert_eq!(s.sample(2, p, 0.02, 30., true, 0, 22).0, 22);
    }
}
