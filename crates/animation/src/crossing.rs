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

    /// Deliberate hands-free step down from a ledge. `lip` is in actor-local
    /// metres relative to the interpolated root, with `lip.y = floor - root.y`
    /// and `lip.z` signed positive before the edge. `drop` is the positive
    /// vertical descent and `depth` is the forward landing distance from the lip.
    pub fn step_down(phase: f32, lip: Vec3, drop: f32, depth: f32) -> Self {
        if !lip.is_finite() || !phase.is_finite() || !drop.is_finite() || !depth.is_finite() {
            return Self::default();
        }
        let t = phase.clamp(0., 1.);
        let ease = |a: f32, b: f32| {
            let u = ((t - a) / (b - a)).clamp(0., 1.);
            u * u * (3. - 2. * u)
        };
        let pulse = |a: f32, b: f32, c: f32, d: f32| ease(a, b) * (1. - ease(c, d));
        let drop = drop.max(0.);
        let depth = depth.max(0.);
        let high = (drop / 0.6).clamp(0., 1.);
        let land_offset = (depth * 0.82).clamp(0.20, 0.42);

        let arm_weight = (0.28 + 0.18 * high) * pulse(0.06, 0.26, 0.76, 0.96);
        let mut pose = Self {
            phase: if arm_weight > 0. {
                ease(0.14, 0.88) * std::f32::consts::PI
            } else {
                0.
            },
            weight: arm_weight,
            run: (0.16 + 0.14 * high) * pulse(0.18, 0.42, 0.68, 0.92),
            crouch: (0.08 + 0.09 * high) * pulse(0.14, 0.34, 0.43, 0.61)
                + (0.065 + 0.09 * high) * pulse(0.60, 0.72, 0.75, 0.96),
            torso: [
                (0.06 + 0.06 * high) * pulse(0.10, 0.34, 0.68, 0.94),
                0.05 * pulse(0.06, 0.24, 0.44, 0.58) - 0.06 * pulse(0.54, 0.68, 0.80, 0.94),
            ],
            ..Self::default()
        };

        // Extend the leading (+X) shoe beyond the lip before lowering it to
        // the landing plane, anchor it through weight absorption, then settle.
        let lead_active = ease(0., 0.04);
        let lead_fwd = ease(0.04, 0.32);
        let lead_down = ease(0.26, 0.56);
        let lead_clear = pulse(0.02, 0.14, 0.24, 0.38) * (0.045 + 0.02 * high);
        let lead_settle = ease(0.78, 0.96);
        let lead_pos = Vec3::new(
            0.,
            (lip.y - drop * lead_down + lead_clear) * lead_active,
            (lip.z + land_offset) * lead_fwd,
        )
        .lerp(Vec3::ZERO, lead_settle);

        // Keep the supporting (-X) foot planted back on the lip until the
        // leading foot accepts weight, then lift it clear of the lip and land.
        let trail_active = pulse(0., 0.04, 0.94, 1.);
        let support_z = (lip.z - 0.09).min(0.);
        let trail_fwd = ease(0.49, 0.79);
        let trail_down = ease(0.59, 0.89);
        let trail_clear = pulse(0.49, 0.56, 0.59, 0.72) * 0.024;
        let trail_pos = Vec3::new(
            -0.095 * high * pulse(0.39, 0.58, 0.69, 0.86),
            (lip.y - drop * trail_down + trail_clear) * trail_active,
            support_z * (1. - trail_fwd) * trail_active,
        );

        let desired_offsets = [trail_pos, lead_pos];
        let desired_tilts = [
            Quat::from_rotation_x((0.50 + 0.39 * high) * pulse(0.39, 0.58, 0.69, 0.90)),
            Quat::from_rotation_x((0.16 + 0.10 * high) * pulse(0.20, 0.34, 0.46, 0.56)),
        ];
        // Cancel the gait foot_target contribution so place_feet lands on the
        // exact procedural foot targets while part 1 keeps natural arm balance.
        for (i, side) in [-1., 1.].into_iter().enumerate() {
            let (base_offset, base_roll, _) = pose.foot_target(side, Vec3::ZERO);
            pose.walk_fit.offsets[i] = desired_offsets[i] - base_offset;
            pose.walk_fit.tilt[i] = desired_tilts[i] * base_roll.inverse();
        }
        pose
    }

    /// Layer a carried-object grip onto an already computed hands-free step
    /// up or down. Reach targets and grasp weights are taken from `grip`
    /// unchanged; planted feet, gait phase, and arm-swing weight stay put.
    /// Torso counterbalance and crouch respond subtly to mass, signed lateral
    /// offset, and one- vs two-handed hold, without excess lean away from the load.
    pub fn carry_step(&mut self, grip: &Pose, phase: f32, mass_kg: f32, lateral_m: f32) {
        if !phase.is_finite() || !mass_kg.is_finite() || !lateral_m.is_finite() {
            return;
        }
        let hands = [grip.reach.as_ref(), grip.second_reach.as_ref()];
        if hands.iter().all(|h| h.is_none()) {
            return;
        }
        for hand in hands.into_iter().flatten() {
            if !hand.target.is_finite() || !hand.weight.is_finite() {
                return;
            }
        }
        let t = phase.clamp(0., 1.);
        self.reach = grip.reach;
        self.second_reach = grip.second_reach;

        let ease = |a: f32, b: f32| {
            let u = ((t - a) / (b - a)).clamp(0., 1.);
            u * u * (3. - 2. * u)
        };
        let active = ease(0.06, 0.28) * (1. - ease(0.74, 0.96));
        let two_hand = grip.reach.is_some() && grip.second_reach.is_some();
        let load = (mass_kg.max(0.) / 14.).clamp(0., 1.);
        let side = if two_hand { 0.45 } else { 1. };

        self.crouch = (self.crouch
            + (0.035 + 0.055 * load) * if two_hand { 1.1 } else { 0.8 } * active)
            .clamp(0., 1.);

        // Counterbalance opposite the carried offset; clamp so lean away stays modest.
        let away = -lateral_m.signum();
        let span = (lateral_m.abs() / 0.32).clamp(0., 1.);
        let lateral = away * (0.03 + 0.04 * load) * span * side * active;
        if self.torso[1] * away > 0. {
            self.torso[1] *= 1. - 0.4 * active * span;
        }
        let next = self.torso[1] + lateral;
        let max_away = 0.09;
        self.torso[1] = if next * away > max_away {
            away * max_away
        } else {
            next.clamp(-0.11, 0.11)
        };

        self.torso[0] += (0.025 + 0.035 * load) * if two_hand { 0.65 } else { 1. } * active;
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
fn step_down_anchors_support_clears_lip_and_absorbs_landing() {
    let smooth = |t: f32, a: f32, b: f32| {
        let u = ((t - a) / (b - a)).clamp(0., 1.);
        u * u * (3. - 2. * u)
    };
    let foot = |pose: Pose, side: usize| {
        let sign = if side == 1 { 1. } else { -1. };
        let (base, roll, _) = pose.foot_target(sign, Vec3::ZERO);
        (
            base + pose.walk_fit.offsets[side],
            pose.walk_fit.tilt[side] * roll,
        )
    };

    let cases = [
        (0.24_f32, 0.36_f32, 0.06_f32, 0.06_f32),
        (0.42, 0.40, 0.14, 0.14),
        (0.60, 0.48, 0.18, 0.18),
    ];
    let mut absorb_crouch = Vec::new();

    for (drop, depth, edge, reach) in cases {
        let total = edge + depth;
        let root = |t: f32| {
            let z = reach * smooth(t, 0., 0.36) + (total - reach) * smooth(t, 0.19, 0.88);
            let y = drop * (1. - smooth(t, 0.16, 0.68));
            Vec3::new(0., y, z)
        };
        let lip_at = |t: f32| {
            let r = root(t);
            Vec3::new(0., drop - r.y, edge - r.z)
        };

        // Neutral endpoints and non-finite guards.
        for t in [0., 1.] {
            assert!(Pose::step_down(t, lip_at(t), drop, depth) == Pose::default());
            assert!(Pose::step_down(t, Vec3::new(0., drop, 0.24), drop, depth) == Pose::default());
        }
        assert!(Pose::step_down(f32::NAN, lip_at(0.5), drop, depth) == Pose::default());
        assert!(Pose::step_down(0.5, Vec3::splat(f32::INFINITY), drop, depth) == Pose::default());
        assert!(Pose::step_down(0.5, lip_at(0.5), f32::NAN, depth) == Pose::default());
        assert!(Pose::step_down(0.5, lip_at(0.5), drop, f32::INFINITY) == Pose::default());

        // Hands-free, unbraced, and neither foot passes through the lip.
        for i in 0..=100 {
            let t = i as f32 / 100.;
            let p = Pose::step_down(t, lip_at(t), drop, depth);
            assert!(p.reach.is_none() && p.second_reach.is_none());
            assert!(!p.walk_fit.braced);
            let r = root(t);
            for side in [0, 1] {
                let world = r + foot(p, side).0;
                if world.z <= edge + 1e-4 {
                    assert!(
                        world.y >= drop - 1e-4,
                        "foot {side} clipped lip at t={t} drop={drop}: world={world:?} edge={edge}"
                    );
                }
            }
        }

        // Supporting (-X) foot stays planted back on the lip until weight transfer.
        for t in [0.16, 0.26, 0.38, 0.48, 0.49] {
            let p = Pose::step_down(t, lip_at(t), drop, depth);
            let world_trail = root(t) + foot(p, 0).0;
            assert!((world_trail.y - drop).abs() < 1e-4);
            assert!(world_trail.z <= edge - 0.05);
        }

        // Leading (+X) foot extends beyond the edge before dropping below the lip.
        let ext_t = 0.24;
        let ext = Pose::step_down(ext_t, lip_at(ext_t), drop, depth);
        let world_lead_ext = root(ext_t) + foot(ext, 1).0;
        assert!(world_lead_ext.z > edge + 0.05);
        assert!(world_lead_ext.y >= drop);

        // Leading foot lands flush on the lower plane by 0.56 and stays world-anchored.
        let land_pose = Pose::step_down(0.56, lip_at(0.56), drop, depth);
        let (lead_land, lead_tilt) = foot(land_pose, 1);
        let anchored_world = root(0.56) + lead_land;
        assert!(anchored_world.y.abs() < 1e-5);
        assert!(anchored_world.z > edge + 0.15);
        assert!(lead_tilt.angle_between(Quat::IDENTITY) < 1e-5);
        for t in [0.60, 0.68, 0.76] {
            let p = Pose::step_down(t, lip_at(t), drop, depth);
            let world_lead = root(t) + foot(p, 1).0;
            assert!(world_lead.distance(anchored_world) < 1e-5);
        }

        // Weight absorption, subtle torso lean, arm balance, and trailing clearance.
        let absorb = Pose::step_down(0.68, lip_at(0.68), drop, depth);
        assert!(absorb.crouch > 0.065 && absorb.crouch < 0.45);
        assert!(absorb.torso[0] > 0.02 && absorb.torso[0] < 0.2);
        assert!(absorb.weight > 0.1);
        absorb_crouch.push(absorb.crouch);

        let swing = Pose::step_down(0.58, lip_at(0.58), drop, depth);
        let world_trail_clear = root(0.58) + foot(swing, 0).0;
        assert!(world_trail_clear.y > drop + 0.01);

        let settle = Pose::step_down(0.92, lip_at(0.92), drop, depth);
        let world_trail_settle = root(0.92) + foot(settle, 0).0;
        assert!(world_trail_settle.y.abs() < 1e-4);
    }

    assert!(absorb_crouch[2] > absorb_crouch[0]);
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

#[test]
fn loaded_step_preserves_fingers_and_foot_placement() {
    let hand = HandReach {
        target: Vec3::Y,
        positive: true,
        weight: 1.,
        grasp: None,
    };
    let mut grip = Pose {
        reach: Some(hand),
        ..Pose::default()
    };
    for t in [0., 0.5, 1.] {
        let mut step = Pose::step_onto(t, Vec3::new(0., 0.4, 0.2), 0.5, 0.6);
        let feet = step.walk_fit;
        let mut light = step;
        light.carry_step(&grip, t, 0.4, 0.3);
        step.carry_step(&grip, t, 4., 0.3);
        assert_eq!(step.reach, Some(hand));
        assert_eq!(step.walk_fit, feet);
        if t == 0.5 {
            assert!(step.crouch > light.crouch);
        }
    }
    grip.second_reach = Some(HandReach {
        positive: false,
        ..hand
    });
    let mut step = Pose::step_down(0.45, Vec3::ZERO, 0.4, 0.37);
    step.carry_step(&grip, 0.45, 2., 0.);
    assert_eq!(step.second_reach, grip.second_reach);
}
