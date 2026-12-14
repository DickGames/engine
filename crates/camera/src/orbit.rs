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
