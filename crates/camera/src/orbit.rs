//! Stable third-person framing. Hosts choose a preset explicitly and apply the
//! foreground mask only to scenery in the main view, never to physics or shadows.
use glam::{Mat4, Vec3};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Preset {
    Follow,
    Interior,
    Overhead,
    FirstPerson,
}

#[derive(Clone, Copy, Debug)]
pub struct Framing {
    pub distance: f32,
    pub height: f32,
    pub pitch: f32,
    pub vertical_fov: f32,
}

impl Preset {
    /// Metres and radians for a standing 1.7 m character. Override individual
    /// fields for other scales. Yaw stays under player control.
    pub fn framing(self) -> Framing {
        let (distance, height, degrees) = match self {
            Self::Follow => (3.8, 1.12, 16.0_f32),
            Self::Interior => (3.15, 0.98, 34.0),
            Self::Overhead => (8.5, 0.9, 60.0),
            Self::FirstPerson => (0., 1.50, 0.),
        };
        Framing {
            distance,
            height,
            pitch: degrees.to_radians(),
            vertical_fov: 64_f32.to_radians(),
        }
    }
}

pub struct Orbit {
    pub eye: Vec3,
    pub backward: Vec3,
    pub view: Mat4,
}
impl Framing {
    pub fn orbit(self, feet: Vec3, yaw: f32, aspect: f32, near: f32, far: f32) -> Orbit {
        let (s, c) = yaw.sin_cos();
        let (up, flat) = self.pitch.clamp(-1.56, 1.56).sin_cos();
        let backward = Vec3::new(s * flat, up, c * flat);
        let eye = feet + Vec3::Y * self.height + backward * self.distance;
        Orbit {
            eye,
            backward,
            view: Mat4::perspective_rh(self.vertical_fov, aspect, near, far)
                * Mat4::look_to_rh(eye, -backward, Vec3::Y),
        }
    }
}

/// XYZ is the point to reveal, W its radius. Zero disables the effect.
/// Match orbit.wgsl. Positive values are inside the fully open region.
#[derive(Clone, Copy, Default)]
pub struct Reveal(pub [f32; 4]);
impl Reveal {
    fn inside(self, eye: Vec3, p: Vec3) -> bool {
        let r = self.0[3];
        let center = Vec3::from_array([self.0[0], self.0[1], self.0[2]]);
        let arm = eye - center;
        if r <= 0. || arm.length_squared() < 0.0001 {
            return false;
        }
        let delta = p - center;
        let axis = arm.normalize();
        let z = delta.dot(axis);
        z >= 0.23 * r && delta.y >= -0.72 * r && (delta - axis * z).length() <= r + 0.80 * z
    }
    /// Start a visual picking ray after the cut foreground. The fully open
    /// region is convex. Never use this for physical reach or permissions.
    pub fn sight_start(self, eye: Vec3, target: Vec3) -> Vec3 {
        if !self.inside(eye, eye) {
            return eye;
        }
        if self.inside(eye, target) {
            return target;
        }
        let (mut a, mut b) = (eye, target);
        for _ in 0..14 {
            let mid = (a + b) * 0.5;
            if self.inside(eye, mid) {
                a = mid
            } else {
                b = mid
            }
        }
        a
    }
}
pub const REVEAL_WGSL: &str = include_str!("orbit.wgsl");

#[test]
fn framing_and_foreground_are_independent() {
    for preset in [
        Preset::Follow,
        Preset::Interior,
        Preset::Overhead,
        Preset::FirstPerson,
    ] {
        let f = preset.framing();
        for aspect in [0.46, 1.78] {
            let o = f.orbit(Vec3::ZERO, 0., aspect, 0.035, 160.);
            assert!(o.view.is_finite());
            assert!((o.eye.distance(Vec3::Y * f.height) - f.distance).abs() < 1e-5);
        }
    }
    let mask = Reveal([0., 0.82, 0., 1.]);
    let eye = Vec3::new(0., 0.82, 4.);
    let target = Vec3::Y * 0.82;
    assert!((mask.sight_start(eye, target).z - 0.23).abs() < 0.001);
    assert!(!mask.inside(eye, Vec3::new(0., 0., 2.)));
    assert!(!mask.inside(eye, Vec3::new(0., 1., -1.)));
    assert!(!mask.inside(eye, Vec3::new(4., 1., 1.)));
    assert_eq!(Reveal::default().sight_start(eye, target), eye);
}

mod visibility;
pub use visibility::*;

/// Vertical follow for a stepped ground signal. Add the returned correction
/// to the framing height before resolving occlusion. The actor's actual feet,
/// viewing angles, zoom and any independent jump offset stay unchanged.
#[derive(Default)]
pub struct GroundFollow {
    last: Option<(Vec3, f64)>,
    height: f32,
    speed: f32,
}

impl GroundFollow {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// Units are metres and seconds. A step response settles to within 5%
    /// in approximately `settle` seconds, with no accumulated lag on warps.
    pub fn correction(&mut self, ground: Vec3, now: f64, settle: f32) -> f32 {
        if !ground.is_finite() || !now.is_finite() || !settle.is_finite() || settle <= 0. {
            self.reset();
            return 0.;
        }
        let last = self.last.replace((ground, now));
        let (previous, time) = last.unwrap_or((ground, now));
        let dt = (now - time) as f32;
        if last.is_none()
            || !(0.0..=0.25).contains(&dt)
            || previous.distance_squared(ground) > 4.
            || (ground.y - previous.y).abs() > 0.55
        {
            self.height = ground.y;
            self.speed = 0.;
            return 0.;
        }
        // Exact critically damped response over this render interval.
        let omega = 4.744 / settle.max(0.001);
        let decay = (-omega * dt).exp();
        let error = self.height - ground.y;
        let impulse = (self.speed + omega * error) * dt;
        let mut offset = ((error + impulse) * decay).clamp(-0.26, 0.26);
        self.speed = (self.speed - omega * impulse) * decay;
        if error * offset <= 0. || (offset.abs() < 0.0002 && self.speed.abs() < 0.005) {
            offset = 0.;
            self.speed = 0.;
        }
        self.height = ground.y + offset;
        offset
    }
}

#[test]
fn ground_follow_handles_both_directions_at_different_frame_rates() {
    for hz in [30, 60, 120] {
        for step in [0.18, -0.18] {
            let mut camera = GroundFollow::default();
            assert_eq!(camera.correction(Vec3::ZERO, 0., 0.2), 0.);
            let mut y = 0.;
            for frame in 1..=hz {
                let target = Vec3::new(frame as f32 / hz as f32, step, 0.);
                let offset = camera.correction(target, frame as f64 / hz as f64, 0.2);
                let next = step + offset;
                assert!((next - y) * step >= -1e-6 && (next - y).abs() < 2. / hz as f32);
                assert!(next.abs() <= step.abs() + 1e-6);
                if frame == hz / 5 {
                    assert!((offset.abs() - 0.009).abs() < 0.0001);
                }
                y = next;
            }
            assert_eq!(y, step);
        }
    }
}

#[test]
fn ground_follow_restarts_on_warp_pause_or_reset() {
    let mut camera = GroundFollow::default();
    for (p, now) in [
        (Vec3::ZERO, 0.),
        (Vec3::Y, 0.05),
        (Vec3::new(3., 1.1, 0.), 0.1),
        (Vec3::new(3., 1.2, 0.), 0.6),
    ] {
        assert_eq!(camera.correction(p, now, 0.2), 0.);
    }
    let next = Vec3::new(3., 1.35, 0.);
    let offset = camera.correction(next, 0.62, 0.2);
    assert!(offset < 0.);
    assert!((camera.correction(next, 0.62, 0.2) - offset).abs() < 1e-6);
    camera.reset();
    assert_eq!(camera.correction(next, 0.65, 0.2), 0.);
}
