//! Procedural two-hand traversal in rig space (+Z forward, +Y up).
use super::{Grasp, HandReach, Pose};
use glam::{Quat, Vec3};

impl Pose {
    /// Sample the reach, push, split knee transfer and landing. The host
    /// transforms the fixed lip into the *displayed* root's frame every frame.
    pub fn crossing(phase: f32, grip: Vec3, vault: bool) -> Self {
        let t = phase.clamp(0., 1.);
        if !t.is_finite() || !grip.is_finite() {
            return Self::default();
        }
        let ease = |a: f32, b: f32| {
            let v = ((t - a) / (b - a)).clamp(0., 1.);
            v * v * (3. - 2. * v)
        };
        let pulse = |a, b, c, d| ease(a, b) * (1. - ease(c, d));
        // A high grip needs a shallower preload than a low rail.
        let load = pulse(0., 0.15, 0.16, 0.39) * (1.8 - grip.y).clamp(0.45, 1.25);
        let press = if vault {
            pulse(0.05, 0.32, 0.46, 0.8)
        } else {
            pulse(0.08, 0.4, 0.62, 0.89)
        };
        let land = pulse(0.77, 0.91, 0.92, 1.);
        let mut pose = Self {
            crouch: 0.29 * load + 0.18 * press + if vault { 0.46 * land } else { 0.22 * land },
            torso: [0.12 * load + 0.48 * press, -0.19 * press],
            ..Self::default()
        };
        pose.walk_fit.braced = true;
        // Release the leading hand first. Open palms press down on the rim.
        let hand = |positive: bool| {
            let delay = if positive { 0. } else { 0.065 };
            let end = if vault { 0.32 } else { 0.46 };
            let release = ease(end + delay, end + delay + 0.19);
            let sign = if positive { 1. } else { -1. };
            let palm = grip + Vec3::new(sign * 0.195, 0.030, -0.050);
            HandReach {
                positive,
                target: palm.lerp(Vec3::new(sign * 0.49, 0.70, 0.20), release),
                weight: pulse(
                    0.,
                    0.145 + delay * 0.4,
                    end + delay + 0.17,
                    end + delay + 0.38,
                ),
                grasp: Grasp::facing(Vec3::NEG_Y, Vec3::Z, 0.14, 0.18, 0.3),
            }
        };
        pose.reach = Some(hand(true));
        pose.second_reach = Some(hand(false));
        let lead = if vault {
            pulse(0.24, 0.43, 0.62, 0.86)
        } else {
            pulse(0.24, 0.54, 0.58, 0.82)
        };
        let trail = if vault {
            pulse(0.26, 0.46, 0.72, 0.93)
        } else {
            pulse(0.43, 0.65, 0.76, 0.96)
        };
        pose.walk_fit.offsets = [
            Vec3::new(-0.075, 0.39, -0.17) * trail,
            Vec3::new(0.09, 0.48, 0.19 * ease(0.43, 0.62)) * lead,
        ];
        pose.walk_fit.tilt = [
            Quat::from_rotation_x(0.43 * trail),
            Quat::from_rotation_x(0.15 * lead),
        ];
        pose
    }
}

#[test]
fn palm_contacts_follow_the_lip_and_knees_lead_in_sequence() {
    for vault in [true, false] {
        let g = Vec3::new(0., 0.8, 0.36);
        let p = Pose::crossing(0.24, g, vault);
        let (a, b) = (p.reach.unwrap(), p.second_reach.unwrap());
        assert_eq!((a.weight, b.weight), (1., 1.));
        assert!(a.target.x > 0. && b.target.x < 0. && a.target.y > g.y);
        let flight = Pose::crossing(0.46, g, vault);
        assert!(flight.walk_fit.offsets[1].y > flight.walk_fit.offsets[0].y);
        for t in [0., 1.] {
            let p = Pose::crossing(t, g, vault);
            assert_eq!(p.crouch, 0.);
            assert_eq!(p.walk_fit.offsets, [Vec3::ZERO; 2]);
            assert_eq!(p.reach.unwrap().weight, 0.);
        }
    }
}
