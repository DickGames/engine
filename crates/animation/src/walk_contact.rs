//! Corrections are applied before the two-link solve. They never move the
//! actor root, change game speed, or modify the other planted foot.
use super::{Gait, Pose, Rig};
use glam::{Mat3, Quat, Vec2, Vec3};

#[derive(Default, Clone, Copy, PartialEq, Debug)]
pub struct WalkFit {
    /// Ankle offsets in figure space, negative then positive local X.
    pub offsets: [Vec3; 2],
    /// Upper bound on pelvis motion imposed by the supporting leg(s).
    reach_limit: Option<f32>,
    ground_rise: Option<f32>,
    pub(super) braced: bool,
    pub(super) tilt: [Quat; 2],
    /// Fraction of the ordinary arm swing to suppress (0..1).
    pub tuck: f32,
}

impl Pose {
    /// A planted stance or a directed kick keeps its own motion.
    pub fn follows_ground(&self) -> bool {
        self.weight > 0.04
            && self.crouch == 0.
            && !self.seated
            && self.seat_weight == 0.
            && !self.action.is_some_and(|a| a.strike.is_some())
    }
    /// Remove the common part of both boot corrections and return the
    /// corresponding visual body rise. Keep a full stride independent of
    /// vertical foot recovery, and leave world-space hand targets anchored.
    pub fn take_stance_lift(&mut self) -> f32 {
        if self.reach.is_some()
            || self.second_reach.is_some()
            || self.seated
            || self.seat_weight > 0.
        {
            return 0.;
        }
        let [a, b] = self.walk_fit.offsets.map(|o| o.y);
        let shared = self
            .walk_fit
            .ground_rise
            .unwrap_or_else(|| a.min(b) * (1. - self.weight.clamp(0., 1.)));
        let rise = shared.min(self.walk_fit.reach_limit.unwrap_or(shared));
        for o in &mut self.walk_fit.offsets {
            o.y -= rise;
        }
        self.walk_fit.reach_limit = None;
        rise
    }

    pub(super) fn foot_target(self, side: f32, ankle: Vec3) -> (Vec3, Quat, f32) {
        let (sin, cos) = self.stride_yaw.sin_cos();
        let cycle =
            (self.phase / std::f32::consts::TAU + if side < 0. { 0.5 } else { 0. }).rem_euclid(1.);
        let stance = 0.5 - 0.17 * self.run;
        let (offset, lift) = if cycle < stance {
            (stance * 0.5 - cycle, 0.)
        } else {
            let s = (cycle - stance) / (1. - stance);
            // Give both soles a short contact window during weight transfer.
            // Horizontal travel and the locomotion clock stay unchanged.
            let transfer = if self.walk_fit.ground_rise.is_some() {
                ((s - 0.20) / 0.60).clamp(0., 1.)
            } else {
                s
            };
            (
                stance * (s * s * (3. - 2. * s) - 0.5),
                (std::f32::consts::PI * transfer).sin().powi(2),
            )
        };
        let kick = self
            .action
            .filter(|a| a.strike.is_some())
            .map_or(Vec3::ZERO, |a| a.foot_offset(side));
        let target = ankle
            + kick
            + self.weight
                * (Vec3::new(sin, 0., cos) * (offset * Gait::stride(self.run))
                    + Vec3::Y
                        * (Gait::running_sink(self.phase, self.run)
                            + lift * (0.075 + 0.16 * self.run)));
        let roll = if self.walk_fit.ground_rise.is_some() {
            Quat::IDENTITY
        } else {
            Quat::from_axis_angle(
                Vec3::new(cos, 0., -sin),
                self.weight * lift * 0.4 * self.run,
            )
        };
        (target, roll, lift * self.weight)
    }
}

impl<const N: usize> Rig<N> {
    /// Probe the measured, animated shoe in figure space. Callback receives
    /// the bottom centre, horizontal half sizes and swing weight. Return the
    /// correction and surface gradient in figure space. Both descent and horizontal replants are
    /// allowed. The caller applies take_stance_lift to the visual root.
    pub fn fit_steps(
        &self,
        pose: &mut Pose,
        ground_rise: Option<f32>,
        mut probe: impl FnMut(Vec3, Vec2, f32) -> (Vec3, Vec2),
    ) {
        pose.walk_fit = WalkFit {
            tuck: pose.walk_fit.tuck,
            ..Default::default()
        };
        if pose.seated || pose.seat_weight > 0. {
            return;
        }
        if pose.follows_ground() {
            pose.walk_fit.ground_rise = ground_rise;
        }
        let mut limits = [f32::INFINITY; 2];
        let mut contacts = [false; 2];
        for &[hip, knee, ankle] in &self.legs {
            let x = self.joints[hip].origin.x;
            let side = usize::from(x > 0.);
            let Some((lo, hi)) = self.shape.boots[side] else {
                continue;
            };
            let (p, q, swing) = pose.foot_target(x, self.joints[ankle].origin);
            let center = p + q * ((lo + hi) * 0.5);
            let h = Mat3::from_quat(q).abs() * ((hi - lo) * 0.5);
            let bottom = center - Vec3::Y * h.y;
            let half = Vec2::new(h.x, h.z);
            let (mut offset, grade) = probe(bottom, half, swing);
            if !offset.is_finite() || !grade.is_finite() {
                continue;
            }
            if grade != Vec2::ZERO {
                // Rotate about the sole contact, not the ankle.
                let up = Vec3::new(-grade.x, 1., -grade.y).normalize();
                let tilt = Quat::from_rotation_arc(Vec3::Y, up);
                pose.walk_fit.tilt[side] = tilt;
                offset += (bottom - p) - tilt * (bottom - p);
            }
            pose.walk_fit.offsets[side] = offset;
            // Lower the hips when a planted ankle would be out of reach.
            // Otherwise clamping the IK chain pulls the heel off the tread.
            let [a, b, c] = [hip, knee, ankle].map(|i| self.joints[i].origin);
            let length = a.distance(b) + b.distance(c);
            let d = p + offset - a;
            let limit = (length * length - d.x * d.x - d.z * d.z).max(0.).sqrt() + d.y;
            limits[side] = limit;
            contacts[side] = swing < 0.01;
        }
        let lower = limits[0].min(limits[1]);
        if let Some(rise) = pose.walk_fit.ground_rise {
            // When both feet can take weight, ease out of the shorter
            // reach. Keep at least one planted, and let the other lift
            // early on a drop instead of pulling the pelvis down with it.
            let support = match contacts {
                [true, true] => limits[0].max(limits[1]),
                [true, false] => limits[0],
                [false, true] => limits[1],
                _ => rise,
            };
            let height = support.min(rise - (rise - lower).clamp(0., 0.018));
            pose.walk_fit.reach_limit = Some(height);
            for (offset, limit) in pose.walk_fit.offsets.iter_mut().zip(limits) {
                offset.y += (height - limit).max(0.);
            }
        } else {
            pose.walk_fit.reach_limit = Some(lower);
        }
        if pose.walk_fit.offsets == [Vec3::ZERO; 2] {
            pose.walk_fit.reach_limit = None;
        }
    }
}

#[test]
fn correction_only_affects_the_contacting_boot() {
    use super::{Joint, Track, Transform};
    use bytemuck::Zeroable;
    let joints = [1., 0.55, 0.1]
        .into_iter()
        .enumerate()
        .map(|(i, y)| Joint {
            parent: i.checked_sub(1),
            origin: Vec3::new(0.14, y, 0.),
            bind: Quat::IDENTITY,
            local: Quat::IDENTITY,
            track: Track {
                times: vec![],
                rotations: vec![],
            },
            part: 2,
            knee: i == 1,
            elbow: false,
            overlay: None,
        })
        .collect();
    let mut rig = Rig::<3> {
        shape: Default::default(),
        actions: vec![],
        nodes: Default::default(),
        duration: 1.,
        overlay_seconds: 1.,
        fade_seconds: 0.1,
        head_parent: None,
        head: None,
        legs: vec![[0, 1, 2]],
        joints,
    };
    rig.shape.boots[1] = Some((Vec3::new(-0.09, -0.1, -0.1), Vec3::new(0.09, 0.06, 0.2)));
    let mut pose = Pose::default();
    rig.fit_steps(&mut pose, None, |p, h, swing| {
        assert_eq!(swing, 0.);
        assert!(
            p.distance(Vec3::new(0.14, 0., 0.05)) < 1e-5
                && h.distance(Vec2::new(0.09, 0.15)) < 1e-5
        );
        (Vec3::new(0., 0.11, -0.06), Vec2::ZERO)
    });
    assert_eq!(
        pose.walk_fit.offsets,
        [Vec3::ZERO, Vec3::new(0., 0.11, -0.06)]
    );
    let mut bones = [Transform::zeroed(); 3];
    rig.sample_part(2, pose, &mut bones);
    assert!((bones[2].shift[2] + 0.06).abs() < 1e-5);
    assert!((bones[2].shift[1] - 0.11).abs() < 1e-5);

    pose.phase = 1.07;
    pose.weight = 1.;
    rig.fit_steps(&mut pose, Some(0.), |_, _, _| {
        (Vec3::ZERO, Vec2::new(0.12, -0.2))
    });
    assert_eq!(pose.phase, 1.07);
    let normal = pose.walk_fit.tilt[1] * Vec3::Y;
    assert!(normal.distance(Vec3::new(-0.12, 1., 0.2).normalize()) < 1e-5);
    rig.fit_steps(&mut pose, None, |_, _, _| (Vec3::ZERO, Vec2::ZERO));
    assert_eq!(pose.walk_fit.tilt, [Quat::IDENTITY; 2]);
}

#[test]
fn shared_support_does_not_make_the_character_squat() {
    let mut pose = Pose::default();
    pose.walk_fit.offsets = [Vec3::Y * 0.09; 2];
    assert_eq!(pose.take_stance_lift(), 0.09);
    assert_eq!(pose.walk_fit.offsets, [Vec3::ZERO; 2]);
    pose.walk_fit.offsets = [Vec3::Y * 0.09, Vec3::ZERO];
    assert_eq!(pose.take_stance_lift(), 0.);
    pose.weight = 1.;
    pose.walk_fit.offsets = [Vec3::Y * 0.09; 2];
    assert_eq!(pose.take_stance_lift(), 0.);
}
