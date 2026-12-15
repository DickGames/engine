//! Procedural traversal in rig space (+Z forward, +Y up).
use super::{Grasp, HandReach, Pose};
use glam::{Quat, Vec3};

impl Pose {
    /// Keep the rim fixed in world space by transforming the grip into the
    /// current displayed root frame. Rise and thickness are in metres.
    pub fn crossing(
        phase: f32,
        grip: Vec3,
        vault: bool,
        rise: f32,
        depth: f32,
        from_water: bool,
    ) -> Self {
        if !grip.is_finite() || !phase.is_finite() || !rise.is_finite() || !depth.is_finite() {
            return Self::default();
        }
        let t = phase.clamp(0., 1.);
        let ease = |a: f32, b: f32| {
            let u = ((t - a) / (b - a)).clamp(0., 1.);
            u * u * (3. - 2. * u)
        };
        let pulse = |a, b, c, d| ease(a, b) * (1. - ease(c, d));
        let high = (rise / 1.4).clamp(0., 1.);
        let wide = (depth / 0.5).clamp(0., 1.);
        let wet = if from_water { 1. } else { 0. };
        let pull = if from_water {
            0.55
        } else if vault {
            0.36 + 0.07 * high
        } else {
            0.46 + 0.07 * high
        };
        // A low grip needs a squat. A swimmer draws the elbows down first
        // and brings one knee onto the rim before loading that foot.
        let load = pulse(0., 0.15, 0.2, pull + 0.07) * (1. - wet);
        let press = pulse(0.08, pull, pull + 0.09, 0.87);
        let land = pulse(0.8, 0.937, 0.945, 1.);
        let mut pose = Self {
            crouch: (0.66 - 0.57 * high) * load
                + (0.2 + 0.1 * wide) * press
                + (if vault { 0.33 + 0.19 * high } else { 0.18 }) * land,
            torso: [
                0.11 * load + (0.41 + 0.13 * high) * press,
                -0.15 * press + 0.12 * pulse(pull, 0.71, 0.75, 0.94),
            ],
            ..Self::default()
        };
        pose.walk_fit.braced = true;
        let hand = |positive: bool| {
            let delay = if positive { 0. } else { 0.055 + 0.025 * wide };
            let sign = if positive { 1. } else { -1. };
            let end = pull - 0.074 + delay;
            let release = ease(end, end + 0.14);
            let palm = grip + Vec3::new(sign * 0.19, 0.017, -0.058);
            // Draw the hands outward around the lifting knees. Approach
            // from above the tread so the wrists don't sweep through it.
            let mut target = palm.lerp(Vec3::new(sign * 0.46, 0.82, 0.22), release);
            target.y += 0.105 * pulse(0., 0.08, 0.09, 0.185) + 0.13 * release * (1. - release);
            HandReach {
                positive,
                target,
                weight: pulse(0., 0.155 + delay * 0.35, end + 0.115, end + 0.30),
                grasp: Grasp::facing(Vec3::NEG_Y, Vec3::Z, 0.09, 0.12, 0.36),
            }
        };
        pose.reach = Some(hand(true));
        pose.second_reach = Some(hand(false));
        let lead = pulse(pull - 0.19, pull + 0.045, pull + 0.16, 0.87);
        let trail = pulse(pull - 0.09, pull + 0.13, 0.73 + 0.04 * wide, 0.948);
        let kick = wet * pulse(0., 0.2, 0.31, 0.58);
        // Delay forward extension until the toe can clear the vertical face.
        let extend = ease(pull + 0.015, pull + 0.17);
        pose.walk_fit.offsets = [
            Vec3::new(
                -0.085 * trail,
                (0.31 + 0.14 * high) * trail + 0.09 * kick,
                -(0.11 + 0.09 * wide) * trail - 0.18 * kick,
            ),
            Vec3::new(
                0.09 * lead,
                (0.37 + 0.135 * high) * lead + 0.06 * kick,
                ((0.26 + 0.10 * wide) * extend - 0.105) * lead - 0.09 * kick,
            ),
        ];
        if !vault {
            // Put the lead sole on the tread while the rear leg is still
            // recovering. Keep that foot anchored during the weight transfer.
            let plant = pulse(pull + 0.025, pull + 0.135, 0.745, 0.94);
            let step = Vec3::new(
                0.025,
                grip.y + 0.008,
                grip.z + (0.4 * depth).min(0.13) - 0.075,
            );
            pose.walk_fit.offsets[1] = pose.walk_fit.offsets[1].lerp(step, plant);
            pose.walk_fit.offsets[1].y += pulse(0.76, 0.85, 0.87, 0.965) * 0.14;
        }
        pose.walk_fit.tilt = [
            Quat::from_rotation_x(0.44 * trail + 0.33 * kick),
            Quat::from_rotation_x(0.23 * lead * (1. - extend)),
        ];
        pose
    }
}

#[test]
fn braced_transfer_uses_tread_rise_and_takeoff() {
    for (vault, wet) in [(true, false), (false, false), (false, true)] {
        let g = Vec3::new(0., 0.8, 0.36);
        let p = Pose::crossing(0.24, g, vault, 0.8, 0.26, wet);
        let (a, b) = (p.reach.unwrap(), p.second_reach.unwrap());
        assert_eq!((a.weight, b.weight), (1., 1.));
        assert!(a.target.x > 0. && b.target.x < 0.);
        let delta = Vec3::new(0., 0.04, 0.03);
        let moved = Pose::crossing(0.28, g - delta, vault, 0.8, 0.26, wet);
        assert!((moved.reach.unwrap().target + delta).distance(a.target) < 0.0001);
        for t in [0., 1.] {
            let p = Pose::crossing(t, g, vault, 0.8, 0.26, wet);
            assert_eq!(p.crouch, 0.);
            assert_eq!(p.walk_fit.offsets, [Vec3::ZERO; 2]);
            assert_eq!(p.reach.unwrap().weight, 0.);
        }
        assert_ne!(
            Pose::crossing(0.61, g, vault, 0.8, 0.26, wet)
                .walk_fit
                .offsets,
            Pose::crossing(0.61, g, vault, 1., 0.46, wet)
                .walk_fit
                .offsets
        );
    }
}
