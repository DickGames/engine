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

    /// Deliberate hands-free high step onto a wide solid. `grip` is in local
    /// metres relative to the interpolated actor root, with `grip.y = top - root.y`
    /// and `grip.z = edge_distance + (depth * 0.34).min(0.095)`.
    pub fn step_onto(phase: f32, grip: Vec3, rise: f32, depth: f32) -> Self {
        if !grip.is_finite() || !phase.is_finite() || !rise.is_finite() || !depth.is_finite() {
            return Self::default();
        }
        let t = phase.clamp(0., 1.);
        let ease = |a: f32, b: f32| {
            let u = ((t - a) / (b - a)).clamp(0., 1.);
            u * u * (3. - 2. * u)
        };
        let pulse = |a: f32, b: f32, c: f32, d: f32| ease(a, b) * (1. - ease(c, d));
        let rise = rise.max(0.);
        let depth = depth.max(0.);
        let high = (rise / 0.7).clamp(0., 1.);
        let inset = (depth * 0.34).min(0.095);
        let edge_z = grip.z - inset;
        let plant_inset = (depth * 0.42).min(0.14);

        let arm_weight = (0.36 + 0.18 * high) * pulse(0.04, 0.24, 0.74, 0.96);
        let mut pose = Self {
            phase: if arm_weight > 0. {
                ease(0.16, 0.86) * std::f32::consts::PI
            } else {
                0.
            },
            weight: arm_weight,
            run: 0.22 * pulse(0.14, 0.36, 0.68, 0.92),
            crouch: (0.08 + 0.06 * high) * pulse(0.02, 0.16, 0.24, 0.42)
                + (0.14 + 0.10 * high) * pulse(0.24, 0.46, 0.66, 0.90)
                + 0.05 * pulse(0.76, 0.88, 0.90, 1.),
            torso: [
                (0.16 + 0.12 * high) * pulse(0.08, 0.34, 0.64, 0.92),
                0.06 * pulse(0.03, 0.16, 0.26, 0.40) - 0.08 * pulse(0.32, 0.50, 0.72, 0.94),
            ],
            ..Self::default()
        };

        // Lift the leading (+X) shoe above the lip before advancing over it,
        // plant inside the lip by 0.32, and hold it world-anchored through the rise.
        let plant = Vec3::new(0., grip.y, edge_z + plant_inset);
        let lead_up = ease(0.02, 0.21);
        let lead_fwd = ease(0.12, 0.30);
        let lead_clear = pulse(0.05, 0.19, 0.22, 0.32) * (0.065 + 0.03 * high);
        let lead_settle = ease(0.78, 0.98);
        let lead_pos = Vec3::new(0., plant.y * lead_up + lead_clear, plant.z * lead_fwd)
            .lerp(Vec3::ZERO, lead_settle);

        // Keep the trailing (-X) foot grounded until the lead foot plants,
        // then lift it behind the edge to clear the lip and settle on top.
        let floor_y = grip.y - rise;
        let trail_active = pulse(0., 0.04, 0.94, 1.);
        let trail_up = ease(0.35, 0.68);
        let trail_arc = pulse(0.35, 0.56, 0.68, 0.90) * (0.085 + 0.04 * high);
        let trail_back = -(0.14 + 0.04 * high) * pulse(0.20, 0.42, 0.58, 0.88);
        let trail_pos = Vec3::new(
            0.,
            (floor_y + rise * trail_up + trail_arc) * trail_active,
            trail_back,
        );

        let desired_offsets = [trail_pos, lead_pos];
        let desired_tilts = [
            Quat::from_rotation_x(0.36 * pulse(0.34, 0.48, 0.68, 0.90)),
            Quat::from_rotation_x(0.22 * pulse(0.03, 0.16, 0.22, 0.32)),
        ];
        // Cancel the gait foot_target contribution so place_feet lands on the
        // exact procedural foot targets while part 1 keeps natural arm swing.
        for (i, side) in [-1., 1.].into_iter().enumerate() {
            let (base_offset, base_roll, _) = pose.foot_target(side, Vec3::ZERO);
            pose.walk_fit.offsets[i] = desired_offsets[i] - base_offset;
            pose.walk_fit.tilt[i] = desired_tilts[i] * base_roll.inverse();
        }
        pose
    }
}

#[test]
fn step_onto_lifts_plants_anchors_and_is_hands_free() {
    let rise = 0.55;
    let depth: f32 = 0.60;
    let edge = 0.34;
    let inset = (depth * 0.34).min(0.095);
    let smooth = |t: f32, a: f32, b: f32| {
        let u = ((t - a) / (b - a)).clamp(0., 1.);
        u * u * (3. - 2. * u)
    };
    let root = |t: f32| {
        let z = if t <= 0.24 {
            (edge - 0.22) * smooth(t, 0., 0.24)
        } else {
            (edge - 0.22) + (0.22 + 0.26) * smooth(t, 0.28, 0.94)
        };
        let y = rise * smooth(t, 0.32, 0.79);
        Vec3::new(0., y, z)
    };
    let grip_at = |t: f32| {
        let r = root(t);
        Vec3::new(0., rise - r.y, (edge - r.z) + inset)
    };
    let foot = |pose: Pose, side: usize| {
        let sign = if side == 1 { 1. } else { -1. };
        let (base, roll, _) = pose.foot_target(sign, Vec3::ZERO);
        (
            base + pose.walk_fit.offsets[side],
            pose.walk_fit.tilt[side] * roll,
        )
    };

    // Neutral endpoints and non-finite guards.
    for t in [0., 1.] {
        assert!(Pose::step_onto(t, grip_at(t), rise, depth) == Pose::default());
        assert!(Pose::step_onto(t, Vec3::new(0., rise, 0.36), rise, depth) == Pose::default());
    }
    assert!(Pose::step_onto(f32::NAN, grip_at(0.5), rise, depth) == Pose::default());
    assert!(Pose::step_onto(0.5, Vec3::splat(f32::INFINITY), rise, depth) == Pose::default());

    // Hands-free and unbraced across the full motion.
    for t in [0., 0.15, 0.21, 0.32, 0.45, 0.68, 0.92, 1.] {
        let p = Pose::step_onto(t, grip_at(t), rise, depth);
        assert!(p.reach.is_none() && p.second_reach.is_none());
        assert!(!p.walk_fit.braced);
    }

    // Leading (+X) foot lifts above the top before crossing the edge; trailing foot stays grounded.
    let lift_t = 0.21;
    let lift = Pose::step_onto(lift_t, grip_at(lift_t), rise, depth);
    let (lead_lift, _) = foot(lift, 1);
    let (trail_lift, _) = foot(lift, 0);
    assert!(lead_lift.y > grip_at(lift_t).y);
    assert!(lead_lift.z < edge - root(lift_t).z);
    assert!(trail_lift.y.abs() < 1e-4);

    // Leading foot plants flush inside the lip by 0.32 and stays world-anchored through transfer.
    let plant_pose = Pose::step_onto(0.32, grip_at(0.32), rise, depth);
    let (lead_plant, lead_tilt) = foot(plant_pose, 1);
    let (trail_ground, _) = foot(plant_pose, 0);
    assert!((lead_plant.y - grip_at(0.32).y).abs() < 1e-5);
    assert!(lead_plant.z > edge - root(0.32).z + 0.05);
    assert!(lead_tilt.angle_between(Quat::IDENTITY) < 1e-5);
    assert!(trail_ground.y.abs() < 1e-4);

    let anchored_world = root(0.32) + lead_plant;
    for t in [0.45, 0.58, 0.68, 0.76] {
        let p = Pose::step_onto(t, grip_at(t), rise, depth);
        let (lead, _) = foot(p, 1);
        assert!((root(t) + lead).distance(anchored_world) < 1e-5);
    }

    // Trailing foot lifts before weight shift finishes, clears the lip, and settles on top.
    let mid = Pose::step_onto(0.45, grip_at(0.45), rise, depth);
    assert!(root(0.45).y + foot(mid, 0).0.y > 0.05);
    assert!(mid.crouch > 0.05 && mid.crouch < 0.4);
    assert!(mid.torso[0] > 0.05);
    assert!(mid.weight > 0.1);

    let clear = Pose::step_onto(0.68, grip_at(0.68), rise, depth);
    assert!(root(0.68).y + foot(clear, 0).0.y > rise + 0.04);

    let settle = Pose::step_onto(0.92, grip_at(0.92), rise, depth);
    assert!((root(0.92).y + foot(settle, 0).0.y - rise).abs() < 1e-4);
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
