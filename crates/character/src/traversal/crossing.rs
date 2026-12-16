//! Marker-free traversal of solid edges. Only the host may select a route.
use super::{Ledge, TraversalPlanner};
use crate::walk::{MotorState, MotorStep};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Crossing {
    pub start: [f32; 3],
    pub landing: [f32; 3],
    pub direction: [f32; 2],
    pub top: f32,
    pub reach: f32,
    /// Top thickness along the approach (metres), independent of inset landing.
    /// For [`Self::descending`], horizontal distance beyond the lip.
    pub depth: f32,
    pub from_water: bool,
    running: bool,
    tick: u8,
    /// Added duration for a carried load on hands-free steps. Zero unless
    /// [`Self::with_load`] applied a valid stretch; never compounds.
    #[serde(default)]
    extra_ticks: u8,
}

impl TraversalPlanner {
    /// A low oblique approach needs a stable boot patch, not parallel palm contacts.
    /// The host supplies unpadded load-bearing tops, never a navigation margin.
    pub fn step_onto(
        &self,
        start: [f32; 3],
        (direction, reach, top): ([f32; 2], f32, f32),
        mut support: impl FnMut([f32; 2]) -> Option<f32>,
        mut open: impl FnMut([f32; 2], f32, f32) -> bool,
    ) -> Option<Crossing> {
        let [x, y, z] = start;
        let [dx, dz] = direction;
        let l = self.limits;
        let rise = top - y;
        if !super::finite_ordered_limits(l)
            || !super::finite3(start)
            || !(0.02..=l.max_reach).contains(&reach)
            || !(0.999..=1.001).contains(&dx.hypot(dz))
            || rise <= l.max_step
            || rise > l.max_mantle
            || !Crossing::step_up_geometry(rise, 0.50, false, false)
        {
            return None;
        }
        let at = |d: f32, w: f32| [x + dx * d + dz * w, z + dz * d - dx * w];
        let mut tread = |p: [f32; 2]| support(p).is_some_and(|h| (h - top).abs() < 0.025);
        let lip = at(reach + 0.02, 0.);
        if !tread(lip) {
            return None;
        }
        // Find a contiguous half-metre tread along the direction of travel.
        // Both boots need room at touchdown, even if one arrives later.
        for i in 1..=10 {
            let p = at(reach + i as f32 * 0.05, 0.);
            if !tread(p) {
                return None;
            }
        }
        let distance = (0..=5).map(|i| reach + 0.25 + i as f32 * 0.03).find(|&d| {
            [-0.17, 0., 0.17].into_iter().all(|w| {
                [-0.17, 0., 0.17].into_iter().all(|u| {
                    let p = at(d + u, w);
                    tread(p) && open(p, top + 0.035, top + l.min_headroom)
                })
            })
        })?;
        let steps = (distance / 0.045).ceil() as usize;
        if steps > 64 {
            return None;
        }
        for i in 0..=steps {
            let d = distance * i as f32 / steps as f32;
            for w in [-0.19, 0., 0.19] {
                let p = at(d, w);
                let bottom = if d < reach - 0.035 && !tread(p) {
                    y + l.max_step
                } else {
                    top + 0.035
                };
                if !open(p, bottom, top + l.min_headroom) {
                    return None;
                }
            }
        }
        let [a, b] = at(distance, 0.);
        Some(Crossing {
            start,
            landing: [a, top, b],
            direction,
            top,
            reach,
            depth: 0.50,
            from_water: false,
            running: false,
            tick: 0,
            extra_ticks: 0,
        })
    }

    /// Probe an inward-facing edge. Solid contact and locomotion support are
    /// independent: navigable space may be inset from both sides of a barrier.
    pub fn crossing(
        &self,
        start: [f32; 3],
        (direction, reach, top): ([f32; 2], f32, f32),
        mut solid: impl FnMut([f32; 2]) -> Option<f32>,
        mut floor: impl FnMut([f32; 2]) -> Option<f32>,
        mut open: impl FnMut([f32; 2], f32, f32) -> bool,
    ) -> Option<Crossing> {
        let l = self.limits;
        let [x, y, z] = start;
        let [dx, dz] = direction;
        let rise = top - y;
        if !super::finite_ordered_limits(l)
            || !super::finite3(start)
            || !top.is_finite()
            || !(0.999..=1.001).contains(&dx.hypot(dz))
            || !(0.02..=l.max_reach).contains(&reach)
            || rise <= l.max_step
            || rise > l.max_mantle
        {
            return None;
        }
        let at = |d: f32, w: f32| [x + d * dx + w * dz, z + d * dz - w * dx];
        let lane = [-0.19, 0., 0.19];
        // Require an unbroken handhold under both palms. No point contacts.
        for w in lane {
            for d in [0.03, 0.09] {
                if !(-0.055..=0.055).contains(&(solid(at(reach + d, w))? - top)) {
                    return None;
                }
            }
        }
        // Find the back face or a deep enough tread for two feet.
        let mut depth = 0.09;
        while depth < 0.51
            && lane
                .iter()
                .all(|&w| solid(at(reach + depth, w)).is_some_and(|h| (h - top).abs() <= 0.065))
        {
            depth += 0.03;
        }
        let mantle = depth >= 0.50;
        if !mantle && (rise > l.max_vault || depth > l.max_depth) {
            return None;
        }
        let base = reach + if mantle { 0.26 } else { depth + 0.32 };
        let mut destination = None;
        for i in 0..=8 {
            let d = base + i as f32 * 0.04;
            let Some(h) = floor(at(d, 0.)) else { continue };
            if !h.is_finite()
                || (h - if mantle { top } else { y }).abs() > if mantle { 0.065 } else { 0.25 }
            {
                continue;
            }
            if [-0.18, 0., 0.18].into_iter().all(|u| {
                lane.iter().all(|&w| {
                    let p = at(d + u, w);
                    floor(p).is_some_and(|v| (v - h).abs() < 0.065)
                        && open(p, h + 0.09, h + l.min_headroom)
                })
            }) {
                destination = Some((d, h));
                break;
            }
        }
        let (d, h) = destination?;
        // Test the entire corridor, including the approach below the lip,
        // the overhead sweep and the descent. Never bridge a second wall.
        let steps = (d / 0.045).ceil() as usize;
        if steps > 64 {
            return None;
        }
        for i in 0..=steps {
            let u = d * i as f32 / steps as f32;
            let bottom = if u < reach - 0.035 {
                y + l.max_step
            } else if !mantle && u > reach + depth + 0.025 {
                h + l.max_step
            } else {
                top + 0.075
            };
            if !lane
                .into_iter()
                .all(|w| open(at(u, w), bottom, top + l.min_headroom))
            {
                return None;
            }
        }
        let [a, b] = at(d, 0.);
        Some(Crossing {
            start,
            landing: [a, h, b],
            direction,
            top,
            reach,
            depth,
            from_water: false,
            running: false,
            tick: 0,
            extra_ticks: 0,
        })
    }
    /// Pull out of a fluid over a raised rim onto a lower walkable deck.
    /// The host supplies the inner edge normal and actual rim thickness.
    /// Probe both palms, the overhead corridor and the entire foot patch.
    /// The floor callback receives true for a navigable centre and false
    /// for physical boot samples. Never apply locomotion padding twice.
    pub fn water_exit(
        &self,
        start: [f32; 3],
        (direction, reach, top): ([f32; 2], f32, f32),
        depth: f32,
        mut tread: impl FnMut([f32; 2]) -> Option<f32>,
        mut floor: impl FnMut([f32; 2], bool) -> Option<f32>,
        mut clear: impl FnMut([f32; 2], f32, f32) -> bool,
    ) -> Option<Crossing> {
        let l = self.limits;
        let [x, y, z] = start;
        let [dx, dz] = direction;
        if !super::finite_ordered_limits(l)
            || !super::finite3(start)
            || !(0.999..=1.001).contains(&dx.hypot(dz))
            || !(0.12..=l.max_reach).contains(&reach)
            || !(0.12..=l.max_depth).contains(&depth)
            || !(l.max_step..=l.max_mantle).contains(&(top - y))
        {
            return None;
        }
        let at = |d: f32, w: f32| [x + d * dx + w * dz, z + d * dz - w * dx];
        let lanes = [-0.19, 0., 0.19];
        for w in lanes {
            for d in [0.035, depth * 0.5, depth - 0.035] {
                if !(-0.035..=0.035).contains(&(tread(at(reach + d, w))? - top)) {
                    return None;
                }
            }
        }
        for i in 0..=7 {
            let d = reach + depth + 0.22 + i as f32 * 0.045;
            let Some(h) = floor(at(d, 0.), true) else {
                continue;
            };
            if !(-0.26..=0.05).contains(&(h - top)) {
                continue;
            }
            if ![-0.18, 0., 0.18].into_iter().all(|u| {
                lanes.iter().all(|&w| {
                    let p = at(d + u, w);
                    floor(p, false).is_some_and(|v| (v - h).abs() < 0.07)
                        && clear(p, h + 0.09, h + l.min_headroom)
                })
            }) {
                continue;
            }
            let n = (d / 0.045).ceil() as usize;
            if n > 64
                || !(0..=n).all(|j| {
                    lanes.iter().all(|&w| {
                        clear(
                            at(d * j as f32 / n as f32, w),
                            top + 0.025,
                            top + l.min_headroom,
                        )
                    })
                })
            {
                return None;
            }
            let [a, b] = at(d, 0.);
            return Some(Crossing {
                start,
                landing: [a, h, b],
                direction,
                top,
                reach,
                depth,
                from_water: true,
                running: false,
                tick: 0,
                extra_ticks: 0,
            });
        }
        None
    }
}

impl Crossing {
    pub fn from_ledge(start: [f32; 3], ledge: Ledge) -> Self {
        Self {
            start,
            landing: ledge.landing,
            direction: ledge.direction,
            top: ledge.top,
            reach: ledge.distance,
            depth: 0.36,
            from_water: false,
            running: false,
            tick: 0,
            extra_ticks: 0,
        }
    }
    /// Hands-free step down off a lip. `depth` stores horizontal distance
    /// beyond the edge.
    pub fn descending(
        start: [f32; 3],
        direction: [f32; 2],
        reach: f32,
        landing: [f32; 3],
        running: bool,
    ) -> Option<Self> {
        let [dx, dz] = direction;
        let ox = landing[0] - start[0];
        let oz = landing[2] - start[2];
        let along = ox * dx + oz * dz;
        let horiz = ox.hypot(oz);
        let drop = start[1] - landing[1];
        let beyond = horiz - reach;
        if !super::finite3(start)
            || !super::finite3(landing)
            || !dx.is_finite()
            || !dz.is_finite()
            || !reach.is_finite()
            || !(0.999..=1.001).contains(&dx.hypot(dz))
            || !(0. ..=0.21).contains(&reach)
            || !(drop > 0. && drop <= 0.601)
            || along <= 0.
            || (ox - dx * along).hypot(oz - dz * along) > 1e-3
            || !(0.28..=0.55).contains(&beyond)
        {
            return None;
        }
        Some(Self {
            start,
            landing,
            direction,
            top: start[1],
            reach,
            depth: beyond,
            from_water: false,
            running,
            tick: 0,
            extra_ticks: 0,
        })
    }
    /// Stretch duration for a carried mass on hands-free step up/down only.
    /// Replaces any prior load stretch (idempotent; never compounds). Invalid
    /// loads and other traversal kinds leave the route unchanged.
    pub fn with_load(mut self, mass_kg: f32, lateral_m: f32, two_handed: bool) -> Self {
        if !(self.is_step_up() || self.is_step_down())
            || !mass_kg.is_finite()
            || mass_kg <= 0.
            || !lateral_m.is_finite()
        {
            return self;
        }
        let base = self.ticks().saturating_sub(self.extra_ticks);
        // ~4% at 0.45 kg, ~25% at 4 kg, soft asymptote clamped near 40%.
        let weight = (0.625 * mass_kg / (mass_kg + 6.)).min(0.4);
        let grip = (if two_handed { 0.02 } else { 0. }) + (0.05 * lateral_m.abs()).min(0.05);
        let frac = (weight + grip).min(0.4);
        self.extra_ticks = (base as f32 * frac).round() as u8;
        self
    }
    pub fn vault(&self) -> bool {
        !self.from_water && !self.is_step_down() && self.landing[1] < self.top - 0.10
    }
    /// Dry non-vault onto a wide solid tread: hands-free high step.
    pub fn step_up_geometry(rise: f32, depth: f32, vault: bool, wet: bool) -> bool {
        !wet && !vault && depth >= 0.50 && rise > 0. && rise <= 0.60 + 0.001
    }
    pub fn is_step_up(&self) -> bool {
        Self::step_up_geometry(
            self.top - self.start[1],
            self.depth,
            self.vault(),
            self.from_water,
        )
    }
    /// Dry hands-free descent: lip at start height, landing strictly below.
    pub fn is_step_down(&self) -> bool {
        !self.from_water && self.top == self.start[1] && self.landing[1] < self.start[1]
    }
    /// Durations at 60 Hz. A swimmer cannot push off with the feet.
    pub fn ticks(&self) -> u8 {
        let base = if self.is_step_down() {
            let drop = self.start[1] - self.landing[1];
            if self.running {
                (13. + 13.3 * drop).round().clamp(13., 21.) as u8
            } else {
                (20. + 23.3 * drop).round().clamp(20., 34.) as u8
            }
        } else {
            let rise = self.top - self.start[1];
            if self.is_step_up() {
                (38. + 14. * rise).round().clamp(38., 48.) as u8
            } else {
                let kind = if self.vault() {
                    31.
                } else if self.from_water {
                    57.
                } else {
                    43.
                };
                (kind + 17. * rise + 19. * self.depth)
                    .round()
                    .clamp(36., 105.) as u8
            }
        };
        base.saturating_add(self.extra_ticks)
    }
    /// Shared cue for local and remote procedural animation.
    pub fn cue(&self) -> [f32; 9] {
        if self.is_step_down() {
            let [dx, dz] = self.direction;
            let lip = [
                self.start[0] + dx * self.reach,
                self.top,
                self.start[2] + dz * self.reach,
            ];
            return [
                self.phase(),
                lip[0],
                lip[1],
                lip[2],
                0.,
                self.landing[1] - self.start[1],
                self.depth,
                self.ticks() as f32,
                0.,
            ];
        }
        let [x, y, z] = self.grip();
        [
            self.phase(),
            x,
            y,
            z,
            self.vault() as u8 as f32,
            self.top - self.start[1],
            self.depth,
            self.ticks() as f32,
            self.from_water as u8 as f32,
        ]
    }
    pub fn phase(&self) -> f32 {
        self.tick as f32 / self.ticks() as f32
    }
    pub fn yaw(&self) -> f32 {
        self.direction[0].atan2(self.direction[1])
    }
    pub fn grip(&self) -> [f32; 3] {
        [
            self.start[0] + self.direction[0] * (self.reach + (self.depth * 0.34).min(0.095)),
            self.top,
            self.start[2] + self.direction[1] * (self.reach + (self.depth * 0.34).min(0.095)),
        ]
    }
    pub fn sample(&self, t: f32) -> [f32; 3] {
        let ease = |a: f32, b: f32| {
            let u = ((t - a) / (b - a)).clamp(0., 1.);
            u * u * (3. - 2. * u)
        };
        let [x, y, z] = self.start;
        let [a, h, b] = self.landing;
        let distance = (a - x).hypot(b - z);
        if self.is_step_down() {
            let travel = self.reach * ease(0., 0.36) + (distance - self.reach) * ease(0.19, 0.88);
            let height = y + (h - y) * ease(0.16, 0.68);
            return [
                x + self.direction[0] * travel,
                height,
                z + self.direction[1] * travel,
            ];
        }
        if self.is_step_up() {
            let brace = (self.reach - 0.22).max(0.).min(distance);
            let travel = brace * ease(0., 0.24) + (distance - brace) * ease(0.28, 0.94);
            let height = y + (h - y) * ease(0.32, 0.79);
            return [
                x + self.direction[0] * travel,
                height,
                z + self.direction[1] * travel,
            ];
        }
        let vault = self.vault();
        let rise = self.top - y;
        let thick = (self.depth / 0.5).clamp(0., 1.);
        let high = (rise / 1.4).clamp(0., 1.);
        // Get the shoulders over the hands before the hips cross the edge.
        // Hold clearance until the trailing ankle clears the far face.
        let pull = if self.from_water {
            0.55
        } else if vault {
            0.36 + 0.07 * high
        } else {
            0.46 + 0.07 * high
        };
        let shift = if vault {
            0.64 + 0.07 * thick
        } else {
            0.73 + 0.04 * thick
        };
        let brace = (self.reach - 0.29).max(0.).min(distance);
        let travel = brace * ease(0., 0.22) + (distance - brace) * ease(pull - 0.105, 0.935);
        let peak = self.top - if vault { 0.12 - 0.055 * thick } else { -0.035 };
        let height = y + (peak - y) * ease(0.14, pull + 0.12) + (h - peak) * ease(shift, 0.935);
        [
            x + self.direction[0] * travel,
            height,
            z + self.direction[1] * travel,
        ]
    }
    pub fn advance(mut self, m: &mut MotorState) -> MotorStep {
        let before = m.position;
        self.tick += 1;
        let [x, y, z] = self.sample(self.phase());
        if self.tick >= self.ticks() {
            *m = MotorState::grounded([self.landing[0], self.landing[2]], self.landing[1]);
        } else {
            *m = MotorState::grounded([x, z], self.start[1].min(self.landing[1]));
            m.flight.offset = y - m.floor;
            m.crossing = Some(self);
        }
        MotorStep {
            travel: [m.position[0] - before[0], m.position[1] - before[1]],
            requested: [0.; 2],
            launched: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::traversal::TraversalLimits;
    #[test]
    fn low_corner_checks_both_bootprints_and_corridor() {
        let planner = TraversalPlanner::new(TraversalLimits {
            max_step: 0.22,
            max_vault: 1.,
            max_mantle: 1.25,
            max_depth: 0.49,
            min_headroom: 1.8,
            max_reach: 0.6,
        });
        let route = |width: f32, blocked: bool| {
            planner.step_onto(
                [0.; 3],
                ([0.6, 0.8], 0.4, 0.5),
                |[x, z]| (z >= 0.32 && x <= width && x >= 0.).then_some(0.5),
                |[_, z], _, _| !blocked || z > 0.1,
            )
        };
        assert!(route(1., false).is_some_and(|r| r.is_step_up()));
        assert!(route(0.56, false).is_none());
        assert!(route(1., true).is_none());
    }
    fn route(width: f32, height: f32, room: f32, landing: bool) -> Option<Crossing> {
        let planner = TraversalPlanner::new(TraversalLimits {
            max_step: 0.22,
            max_vault: 1.,
            max_mantle: 1.25,
            max_depth: 0.49,
            min_headroom: 1.8,
            max_reach: 0.6,
        });
        let d = |[x, z]: [f32; 2]| 0.6 * x + 0.8 * z - 0.4;
        let solid = |p| {
            Some(if (0.0..width).contains(&d(p)) {
                height
            } else {
                0.
            })
        };
        planner.crossing(
            [0.; 3],
            ([0.6, 0.8], 0.4, height),
            solid,
            |p| {
                if landing && (d(p) > width || width > 0.5) {
                    solid(p)
                } else {
                    None
                }
            },
            |p, low, high| solid(p).unwrap() <= low && (d(p) < 0.1 || high <= room),
        )
    }
    #[test]
    fn selected_arc_replays_from_a_checkpoint() {
        for (width, height, vault) in [(0.24, 0.88, true), (1.4, 1.14, false)] {
            let path = route(width, height, 4., true).unwrap();
            assert_eq!(path.vault(), vault);
            let mut m = MotorState::grounded([0., 0.], 0.);
            path.advance(&mut m);
            for _ in 1..20 {
                m.crossing.unwrap().advance(&mut m);
            }
            let mut replay = m;
            for _ in 20..path.ticks() {
                m.crossing.unwrap().advance(&mut m);
                replay.crossing.unwrap().advance(&mut replay);
                assert_eq!(m, replay);
            }
            assert!(m.crossing.is_none());
            assert_eq!(m.flight.offset, 0.);
            assert_eq!(m.floor, if vault { 0. } else { height });
            assert_eq!(m.position, [path.landing[0], path.landing[2]]);
        }
    }
    #[test]
    fn rejects_trim_steps_unsafe_landings_and_overhangs() {
        for (width, h, room, landing) in [
            (0.06, 0.8, 4., true),
            (0.26, 0.18, 4., true),
            (0.24, 1.2, 4., true),
            (0.3, 0.8, 4., false),
            (0.24, 0.8, 2.4, true),
            (1.4, 1.4, 4., true),
            (0.68, 0.8, 4., false),
        ] {
            assert!(route(width, h, room, landing).is_none())
        }
    }
    #[test]
    fn step_up_geometry_excludes_vault_wet_thin_and_out_of_rise() {
        assert!(Crossing::step_up_geometry(0.45, 0.50, false, false));
        assert!(Crossing::step_up_geometry(0.601, 0.50, false, false));
        assert!(!Crossing::step_up_geometry(0.602, 0.50, false, false));
        assert!(!Crossing::step_up_geometry(0., 0.50, false, false));
        assert!(!Crossing::step_up_geometry(0.45, 0.49, false, false));
        assert!(!Crossing::step_up_geometry(0.45, 0.50, true, false));
        assert!(!Crossing::step_up_geometry(0.45, 0.50, false, true));
        let high = route(1.4, 1.14, 4., true).unwrap();
        let vault = route(0.24, 0.88, 4., true).unwrap();
        assert!(!high.is_step_up());
        assert!(!vault.is_step_up());
        assert!((36..=105).contains(&high.ticks()));
        assert!(high.ticks() > 48);
    }
    #[test]
    fn step_up_timing_sample_ends_and_phase_replay() {
        let path = route(1.4, 0.45, 4., true).unwrap();
        assert!(path.is_step_up());
        assert!(!path.vault());
        assert!((38..=48).contains(&path.ticks()));
        assert_eq!(path.sample(0.), path.start);
        let end = path.sample(1.);
        assert!((end[0] - path.landing[0]).abs() < 0.001);
        assert!((end[1] - path.landing[1]).abs() < 0.001);
        assert!((end[2] - path.landing[2]).abs() < 0.001);
        let mut m = MotorState::grounded([0., 0.], 0.);
        path.advance(&mut m);
        for _ in 1..12 {
            m.crossing.unwrap().advance(&mut m);
        }
        let mut replay = m;
        for _ in 12..path.ticks() {
            m.crossing.unwrap().advance(&mut m);
            replay.crossing.unwrap().advance(&mut replay);
            assert_eq!(m, replay);
        }
        assert!(m.crossing.is_none());
        assert_eq!(m.flight.offset, 0.);
        assert_eq!(m.floor, 0.45);
        assert_eq!(m.position, [path.landing[0], path.landing[2]]);
    }
    fn down(reach: f32, beyond: f32, drop: f32, running: bool) -> Option<Crossing> {
        Crossing::descending(
            [0., 1., 0.],
            [1., 0.],
            reach,
            [reach + beyond, 1. - drop, 0.],
            running,
        )
    }
    #[test]
    fn descending_rejects_malformed_inputs() {
        assert!(down(0.1, 0.37, 0.4, false).is_some());
        assert!(Crossing::descending([0.; 3], [1., 0.], 0.1, [0.47, -0.4, 0.], false).is_some());
        assert!(down(0.22, 0.37, 0.4, false).is_none());
        assert!(down(0.1, 0.37, 0., false).is_none());
        assert!(down(0.1, 0.37, 0.602, false).is_none());
        assert!(down(0.1, 0.27, 0.4, false).is_none());
        assert!(down(0.1, 0.56, 0.4, false).is_none());
        assert!(Crossing::descending([0.; 3], [2., 0.], 0.1, [0.47, -0.4, 0.], false).is_none());
        assert!(Crossing::descending([0.; 3], [1., 0.], 0.1, [0.47, -0.4, 0.2], false).is_none());
        assert!(
            Crossing::descending([f32::NAN; 3], [1., 0.], 0.1, [0.47, -0.4, 0.], false).is_none()
        );
    }
    #[test]
    fn descending_sample_ends_monotone_and_excludes_vault_step_up() {
        let walk = down(0.1, 0.37, 0.45, false).unwrap();
        let run = down(0.1, 0.47, 0.45, true).unwrap();
        assert!(walk.is_step_down() && run.is_step_down());
        assert!(!walk.vault() && !run.vault());
        assert!(!walk.is_step_up() && !run.is_step_up());
        assert!(walk.depth > 0. && run.depth > 0.);
        assert!((20..=34).contains(&walk.ticks()));
        assert!((13..=21).contains(&run.ticks()));
        assert_eq!(walk.sample(0.), walk.start);
        let end = walk.sample(1.);
        assert!((end[0] - walk.landing[0]).abs() < 0.001);
        assert!((end[1] - walk.landing[1]).abs() < 0.001);
        assert!((end[2] - walk.landing[2]).abs() < 0.001);
        let cue = walk.cue();
        assert_eq!(cue[4], 0.);
        assert!(cue[5] < 0.);
        assert!((cue[6] - walk.depth).abs() < 1e-6);
        let mut prev = walk.sample(0.);
        for i in 1..=20 {
            let p = walk.sample(i as f32 / 20.);
            assert!(p[0] + 1e-5 >= prev[0]);
            assert!(p[1] <= prev[1] + 1e-5);
            prev = p;
        }
    }
    #[test]
    fn descending_advance_replays_from_a_checkpoint() {
        let path = down(0.12, 0.37, 0.5, false).unwrap();
        let mut m = MotorState::grounded([0., 0.], 1.);
        path.advance(&mut m);
        for _ in 1..8 {
            m.crossing.unwrap().advance(&mut m);
        }
        let mut replay = m;
        for _ in 8..path.ticks() {
            m.crossing.unwrap().advance(&mut m);
            replay.crossing.unwrap().advance(&mut replay);
            assert_eq!(m, replay);
        }
        assert!(m.crossing.is_none());
        assert_eq!(m.flight.offset, 0.);
        assert_eq!(m.floor, path.landing[1]);
        assert_eq!(m.position, [path.landing[0], path.landing[2]]);
    }
    #[test]
    fn with_load_stretches_hands_free_steps_only() {
        let up = route(1.4, 0.45, 4., true).unwrap();
        assert!(up.is_step_up());
        let up_base = up.ticks();
        let light = up.with_load(0.45, 0., false);
        let heavy = up.with_load(4., 0., false);
        let gripped = up.with_load(4., 0.3, true);
        let light_r = light.ticks() as f32 / up_base as f32 - 1.;
        let heavy_r = heavy.ticks() as f32 / up_base as f32 - 1.;
        assert!((0.02..0.07).contains(&light_r), "{light_r}");
        assert!((0.20..0.30).contains(&heavy_r), "{heavy_r}");
        assert!(gripped.ticks() > heavy.ticks());
        assert!(gripped.ticks() as f32 / up_base as f32 - 1. <= 0.401);
        assert_eq!(light.landing, up.landing);
        assert_eq!(light.sample(0.5), up.sample(0.5));
        assert_eq!(light.cue()[7], light.ticks() as f32);
        assert_eq!(up.with_load(4., 0., false).with_load(4., 0., false), heavy);

        let step_down = down(0.1, 0.37, 0.45, false).unwrap();
        let down_base = step_down.ticks();
        let loaded = step_down.with_load(4., 0., false);
        assert!(loaded.ticks() > down_base);
        assert_eq!(loaded.cue()[7], loaded.ticks() as f32);

        let vault = route(0.24, 0.88, 4., true).unwrap();
        let vault_t = vault.ticks();
        assert_eq!(vault.with_load(4., 0.2, true).ticks(), vault_t);
        let high = route(1.4, 1.14, 4., true).unwrap();
        assert!(!high.is_step_up());
        assert_eq!(high.with_load(4., 0., false).ticks(), high.ticks());
    }
    #[test]
    fn with_load_rejects_invalid_and_replays() {
        let path = route(1.4, 0.45, 4., true).unwrap();
        let base = path.ticks();
        assert_eq!(path.with_load(0., 0., false).ticks(), base);
        assert_eq!(path.with_load(-1., 0., false).ticks(), base);
        assert_eq!(path.with_load(f32::NAN, 0., false).ticks(), base);
        assert_eq!(path.with_load(4., f32::INFINITY, false).ticks(), base);
        let loaded = path.with_load(4., 0., false);
        assert_eq!(loaded.with_load(0., 0., false).ticks(), loaded.ticks());
        let path = path.with_load(4., 0.1, true);
        let mut m = MotorState::grounded([0., 0.], 0.);
        path.advance(&mut m);
        for _ in 1..10 {
            m.crossing.unwrap().advance(&mut m);
        }
        let mut replay = m;
        for _ in 10..path.ticks() {
            m.crossing.unwrap().advance(&mut m);
            replay.crossing.unwrap().advance(&mut replay);
            assert_eq!(m, replay);
        }
        assert!(m.crossing.is_none());
        assert_eq!(m.position, [path.landing[0], path.landing[2]]);
    }
}

#[test]
fn rim_exit_requires_both_palms_a_clear_path_and_a_dry_landing() {
    let p = TraversalPlanner::new(super::TraversalLimits {
        max_step: 0.22,
        max_vault: 0.9,
        max_mantle: 1.55,
        max_depth: 0.65,
        min_headroom: 1.8,
        max_reach: 0.5,
    });
    let route = |y, depth, side, room, deck| {
        p.water_exit(
            [0., y, 0.],
            ([1., 0.], 0.34, 1.4),
            depth,
            |q| (q[1] <= side).then_some(1.4),
            |q, _| (q[0] > deck).then_some(1.2),
            |_, _, h| h <= room,
        )
    };
    let r = route(0., 0.24, 0.2, 4., 0.82).unwrap();
    assert!(r.from_water && !r.vault() && r.landing[0] > 1.);
    assert!(r.ticks() > route(0.45, 0.24, 0.2, 4., 0.82).unwrap().ticks());
    assert!(r.ticks() < route(0., 0.4, 0.2, 4., 0.82).unwrap().ticks());
    assert!(route(0., 0.24, 0.1, 4., 0.82).is_none());
    assert!(route(0., 0.24, 0.2, 3., 0.82).is_none());
    assert!(route(0., 0.24, 0.2, 4., 2.).is_none());
    assert!((r.sample(1.)[0] - r.landing[0]).abs() < 0.001);
}
