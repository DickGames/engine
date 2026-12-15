//! Corrections are applied before the two-link solve. They never move the
//! actor root, change game speed, or modify the other planted foot.
use super::{Gait, Pose, Rig};
use glam::{Mat3, Quat, Vec2, Vec3};

#[derive(Default, Clone, Copy, PartialEq, Debug)]
pub struct WalkFit {
    /// Ankle offsets in figure space, negative then positive local X.
    pub offsets: [Vec3; 2],
    /// Upper bound for pelvis motion imposed by the shorter reach.
    reach_limit: Option<f32>,
    stair_rise: Option<f32>,
    /// Fraction of the ordinary arm swing to suppress (0..1).
    pub tuck: f32,
}

impl Pose {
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
            .stair_rise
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
            (
                stance * (s * s * (3. - 2. * s) - 0.5),
                (std::f32::consts::PI * s).sin().powi(2),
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
        let roll = if self.walk_fit.stair_rise.is_some() {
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
    /// correction in figure space. Both descent and horizontal replants are
    /// allowed. The caller applies take_stance_lift to the visual root.
    pub fn fit_steps(
        &self,
        pose: &mut Pose,
        stairs: Option<StairStride>,
        mut probe: impl FnMut(Vec3, Vec2, f32) -> Vec3,
    ) {
        pose.walk_fit.offsets = [Vec3::ZERO; 2];
        pose.walk_fit.reach_limit = None;
        pose.walk_fit.stair_rise = None;
        if pose.seated || pose.seat_weight > 0. {
            return;
        }
        let stairs = stairs.filter(|_| {
            pose.weight > 0.04
                && pose.crouch == 0.
                && !pose.action.is_some_and(|a| a.strike.is_some())
        });
        if let Some(t) = stairs {
            let cycle = t.progress + if t.right_support { 0. } else { 1. };
            pose.phase = cycle * std::f32::consts::PI;
            let u = t.progress - 0.5;
            let slope = if u < 0. { t.down } else { t.up };
            pose.walk_fit.stair_rise = Some(
                t.height + u * slope - 0.23 * slope * (u * std::f32::consts::PI).sin().powi(2),
            );
        }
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
            let offset = if let Some(t) = stairs {
                t.placement(side == 1, bottom, half, pose.weight)
            } else {
                probe(bottom, half, swing)
            };
            if !offset.is_finite() {
                continue;
            }
            pose.walk_fit.offsets[side] = offset;
            // Lower the hips when a planted ankle would be out of reach.
            // Otherwise clamping the IK chain pulls the heel off the tread.
            let [a, b, c] = [hip, knee, ankle].map(|i| self.joints[i].origin);
            let length = a.distance(b) + b.distance(c);
            let d = p + offset - a;
            let limit = (length * length - d.x * d.x - d.z * d.z).max(0.).sqrt() + d.y;
            pose.walk_fit.reach_limit =
                Some(pose.walk_fit.reach_limit.map_or(limit, |r| r.min(limit)));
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
        Vec3::new(0., 0.11, -0.06)
    });
    assert_eq!(
        pose.walk_fit.offsets,
        [Vec3::ZERO, Vec3::new(0., 0.11, -0.06)]
    );
    let mut bones = [Transform::zeroed(); 3];
    rig.sample_part(2, pose, &mut bones);
    assert!((bones[2].shift[2] + 0.06).abs() < 1e-5);
    assert!((bones[2].shift[1] - 0.11).abs() < 1e-5);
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

/// One physical tread sampled at the actor. Local +Z faces forward.
/// Heights are relative to the motor floor, except sole_base (visual
/// root relative to that same floor, including gait and shader offsets).
#[derive(Clone, Copy, Debug)]
pub struct StairStride {
    pub uphill: Vec2,
    pub depth: f32,
    pub progress: f32,
    pub height: f32,
    pub down: f32,
    pub up: f32,
    pub right_support: bool,
    pub sole_base: f32,
}

impl StairStride {
    fn placement(self, right: bool, bottom: Vec3, half: Vec2, weight: f32) -> Vec3 {
        let t = self.progress;
        let ease = |u: f32| {
            let a = u.clamp(0., 1.);
            a * a * (3. - 2. * a)
        };
        let mut along = (0.5 - t) * self.depth;
        let mut y = self.height;
        // A boot can be slightly longer than the tread. Keep the uphill
        // end clear of the next riser and allow the bevel over the drop.
        along -= (half.dot(self.uphill.abs()) + 0.006 - self.depth * 0.5).max(0.);
        if right != self.right_support {
            // Read the same curve backwards on descent. Clear the first
            // riser before travelling, and the second before landing.
            let amount = ease((weight - 0.04) / 0.80);
            let travel = 2. * ease((t - 0.18) / 0.64) - 1.;
            // When slowing down, return the raised foot to the planted
            // tread before setting it down. Keep clearance during transfer.
            along += self.depth * travel * ease((amount - 0.3) / 0.7);
            let lift = (t * std::f32::consts::PI).sin().powi(2) * 0.07;
            let h = -self.down * (1. - ease(t / 0.18)) + self.up * ease((t - 0.23) / 0.23) + lift;
            y += if h < 0. {
                h * ease((amount - 0.97) / 0.03)
            } else {
                h * ease(amount / 0.3)
            };
        }
        let correction = self.uphill * (along - self.uphill.dot(Vec2::new(bottom.x, bottom.z)));
        Vec3::new(correction.x, y - self.sole_base - bottom.y, correction.y)
    }
}
