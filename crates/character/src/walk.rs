//! Overlapping walkable floors with world-space X/Z bounds and continuous ramp elevation.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Ramp {
    pub bounds: [f32; 4],
    /// World X,Z followed by elevation in metres.
    pub start: [f32; 3],
    pub end: [f32; 3],
    /// Number of physical treads between the low and high landing. Zero is a continuous ramp.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub treads: u16,
}

fn is_zero(n: &u16) -> bool {
    *n == 0
}

pub struct WalkSurface<'a> {
    pub bounds: [f32; 4],
    pub base_y: f32,
    pub ramps: &'a [Ramp],
    pub obstacles: &'a [[f32; 4]],
}
fn contains(b: [f32; 4], [x, z]: [f32; 2]) -> bool {
    x >= b[0] && x <= b[2] && z >= b[1] && z <= b[3]
}

mod motor;
pub use motor::{MotorSettings, MotorState, MotorStep};
mod indexed;
pub use indexed::{IndexedRamps, IndexedWalkSurface};

trait Surface {
    fn permits(&self, p: [f32; 2]) -> bool;
    fn support(&self, p: [f32; 2], previous_y: f32) -> (f32, Option<&Ramp>);
}

impl Surface for WalkSurface<'_> {
    fn permits(&self, p: [f32; 2]) -> bool {
        WalkSurface::permits(self, p)
    }
    fn support(&self, p: [f32; 2], previous_y: f32) -> (f32, Option<&Ramp>) {
        support(self.ramps.iter(), p, previous_y, self.base_y)
    }
}

fn support<'a>(
    ramps: impl Iterator<Item = &'a Ramp>,
    p: [f32; 2],
    previous_y: f32,
    base: f32,
) -> (f32, Option<&'a Ramp>) {
    ramps
        .filter(|r| contains(r.bounds, p))
        .map(|r| {
            let dx = r.end[0] - r.start[0];
            let dz = r.end[1] - r.start[1];
            let t = ((p[0] - r.start[0]) * dx + (p[1] - r.start[1]) * dz)
                / (dx * dx + dz * dz).max(0.000001);
            let t = t.clamp(0., 1.);
            let rise = r.end[2] - r.start[2];
            let h = if r.treads == 0 {
                r.start[2] + rise * t
            } else {
                let uphill = if rise >= 0. { t } else { 1. - t };
                let tread = (uphill * f32::from(r.treads)).ceil();
                r.start[2].min(r.end[2]) + rise.abs() * tread / f32::from(r.treads)
            };
            (h, Some(r))
        })
        .min_by(|a, b| {
            (a.0 - previous_y)
                .abs()
                .total_cmp(&(b.0 - previous_y).abs())
        })
        .unwrap_or((base, None))
}

fn step(
    surface: &impl Surface,
    from: [f32; 2],
    to: [f32; 2],
    previous_y: f32,
    step_height: f32,
    step_width: f32,
    snap_distance: f32,
) -> Option<f32> {
    if !surface.permits(from) || !surface.permits(to) {
        return None;
    }
    let dx = to[0] - from[0];
    let dz = to[1] - from[1];
    let len = dx.hypot(dz);
    if !len.is_finite() || len > 32. {
        return None;
    }
    let steps = (len / 0.1).ceil().max(1.) as u32;
    let mut prev = previous_y;
    let mut prior = surface.support(from, previous_y).1;
    for n in 1..=steps {
        let t = n as f32 / steps as f32;
        let point = [from[0] + t * dx, from[1] + t * dz];
        let (height, support) = surface.support(point, prev);
        let delta = height - prev;
        let stairs = support
            .filter(|r| r.treads > 0)
            .or(prior.filter(|r| r.treads > 0));
        let allowed = if let Some(r) = stairs {
            let depth = (r.end[0] - r.start[0]).hypot(r.end[1] - r.start[1]) / f32::from(r.treads);
            delta.abs() < 0.001
                || (depth >= step_width && delta <= step_height && -delta <= snap_distance)
        } else {
            delta.abs() <= len / steps as f32 * 1.8 + 0.02
        };
        prior = support;
        if !surface.permits(point) || !allowed {
            return None;
        }
        prev = height;
    }
    Some(prev)
}

impl WalkSurface<'_> {
    pub fn permits(&self, p: [f32; 2]) -> bool {
        contains(self.bounds, p)
            && !self.obstacles.iter().any(|&b| contains(b, p))
            && (self.ramps.is_empty() || self.ramps.iter().any(|r| contains(r.bounds, p)))
    }

    pub fn elevation_near(&self, p: [f32; 2], previous_y: f32) -> f32 {
        Surface::support(self, p, previous_y).0
    }

    pub fn permits_step_from(&self, from: [f32; 2], to: [f32; 2], previous_y: f32) -> Option<f32> {
        self.character_step(from, to, previous_y, 0., 0., 0.)
    }

    /// Grounded character movement on an authored walk surface, in metres.
    pub fn character_step(
        &self,
        from: [f32; 2],
        to: [f32; 2],
        previous_y: f32,
        step_height: f32,
        step_width: f32,
        snap_distance: f32,
    ) -> Option<f32> {
        step(
            self,
            from,
            to,
            previous_y,
            step_height,
            step_width,
            snap_distance,
        )
    }
}

/// Horizontal walkable top, such as a raised lawn or curb, in world metres.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct GroundPatch {
    pub bounds: [f32; 4],
    pub height: f32,
}

impl GroundPatch {
    pub fn valid(patches: &[Self]) -> bool {
        patches.len() <= 2048 && patches.iter().all(|patch| {
            let [l, b, r, f] = patch.bounds;
            patch.bounds.iter().all(|n| n.is_finite()) && l < r && b < f && patch.height.is_finite()
        })
    }

    /// Choose the highest authored top above the default street plane.
    pub fn height_at(patches: &[Self], point: [f32; 2]) -> f32 {
        patches.iter().filter(|p| contains(p.bounds, point)).fold(0., |h, p| h.max(p.height))
    }
}

/// One-entry cache for a walker's immutable floor and collision queries.
/// Use a distinct area for each floor and invalidate after terrain edits.
/// Check transient movement permissions such as streaming barriers separately.
#[derive(Default)]
pub struct StepCache {
    last: Option<(StepQuery, Option<f32>)>,
}

#[derive(Clone, Copy, PartialEq)]
struct StepQuery {
    area: Option<usize>,
    from: [f32; 2],
    to: [f32; 2],
    elevation: f32,
}

impl StepCache {
    pub fn invalidate(&mut self) {
        self.last = None;
    }

    pub fn support(
        &mut self,
        area: Option<usize>,
        from: [f32; 2],
        to: [f32; 2],
        elevation: f32,
        query: impl FnOnce() -> Option<f32>,
    ) -> Option<f32> {
        let key = StepQuery { area, from, to, elevation };
        if let Some((prev, result)) = self.last {
            if prev == key {
                return result;
            }
        }
        let result = query();
        self.last = Some((key, result));
        result
    }
}

#[test]
fn stationary_support_reuses_hits_and_misses_only_on_the_same_floor() {
    let mut cache = StepCache::default();
    let p = [0., 0.];
    assert_eq!(cache.support(None, p, p, 1., || Some(1.)), Some(1.));
    assert_eq!(cache.support(None, p, p, 1., || panic!()), Some(1.));
    assert_eq!(cache.support(Some(0), p, p, 1., || None), None);
    assert_eq!(cache.support(Some(0), p, p, 1., || panic!()), None);
    assert_eq!(cache.support(Some(0), p, p, 3., || Some(3.)), Some(3.));
    cache.invalidate();
    assert_eq!(cache.support(Some(0), p, p, 3., || None), None);
}

#[cfg(test)]
mod stair_tests {
    use super::*;

    #[test]
    fn height_width_and_snap_limits_apply_in_each_direction() {
        let flight = Ramp { bounds: [0., 0., 2., 1.], start: [0., 0.5, 0.],
            end: [2., 0.5, 1.], treads: 5 };
        let ramps = [flight];
        let floor = WalkSurface { bounds: ramps[0].bounds, base_y: 0., ramps: &ramps, obstacles: &[] };
        let a = [0.39, 0.5];
        let b = [0.41, 0.5];
        assert_eq!(floor.character_step(a, b, 0.2, 0.22, 0.1, 0.24), Some(0.4));
        assert_eq!(floor.character_step(b, a, 0.4, 0.22, 0.1, 0.24), Some(0.2));
        assert_eq!(floor.character_step(a, b, 0.2, 0.1, 0.1, 0.24), None);
        assert_eq!(floor.character_step(a, b, 0.2, 0.22, 0.5, 0.24), None);
        assert_eq!(floor.character_step(b, a, 0.4, 0.22, 0.1, 0.1), None);
    }
}

/// Vertical motion over a caller-supplied support surface, in metres and seconds.
/// Feed one request per press. Keep the floor separate from the feet when
/// resolving stacked surfaces. Reset to default on teleport.
#[derive(Default, Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Flight {
    pub offset: f32,
    pub speed: f32,
    pending: f32,
    grace: f32,
}
impl Flight {
    pub fn request(&mut self) { self.pending = 0.12; }
    pub fn advance(&mut self, dt:f32, floor_delta:f32, impulse:f32, gravity:f32, snap:f32) {
        if dt <= 0. { return }
        let grounded = self.offset == 0. && self.speed == 0.;
        if grounded { self.grace = 0.075; }
        let launch = self.pending > 0. && self.grace > 0.;
        if launch {
            self.speed = impulse;
            self.pending = 0.;
            self.grace = 0.;
        }
        self.pending = (self.pending-dt).max(0.);
        self.grace = (self.grace-dt).max(0.);
        if grounded && !launch && floor_delta >= -snap { return }
        self.offset += (self.speed - 0.5*gravity*dt)*dt - floor_delta;
        self.speed -= gravity*dt;
        if self.offset <= 0. { self.offset=0.; self.speed=0.; }
    }
}

#[cfg(test)]
mod flight_tests {
    use super::*;
    #[test]
    fn jump_land_drop_and_no_double_jump() {
        for hz in [30,60,120] {
            let mut f=Flight::default();
            f.request();
            let mut peak=0f32;
            for i in 0..hz {
                if i==hz/4 { f.request(); }
                f.advance(1./hz as f32,0.,6.,18.,0.22);
                peak=peak.max(f.offset);
            }
            assert!((peak-1.).abs()<0.003 && f.offset==0.);
            f.advance(0.016,-0.18,6.,18.,0.22);
            assert_eq!(f.offset,0.);
            f.advance(0.016,-1.,6.,18.,0.22);
            assert!(f.offset>0.99 && f.speed<0.);
            f.advance(0.016,1.,6.,18.,0.22);
            assert_eq!(f.offset,0.);
        }
    }
}
pub mod passage;
