//! Corrections are applied before the two-link solve. They never move the
//! actor root, change game speed, or modify the other planted foot.
use super::{Gait, Pose, Rig};
use glam::{Mat3, Quat, Vec2, Vec3};

#[derive(Default, Clone, Copy, PartialEq, Debug)]
pub struct WalkFit {
    /// Upward corrections for the negative and positive local X sides.
    pub lift: [f32; 2],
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
        let [a, b] = self.walk_fit.lift;
        let rise = a.min(b).max(0.) * (1. - self.weight.clamp(0., 1.));
        self.walk_fit.lift = [a - rise, b - rise];
        rise
    }

    pub(super) fn foot_target(self, side: f32, ankle: Vec3) -> (Vec3, Quat) {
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
        let roll = Quat::from_axis_angle(
            Vec3::new(cos, 0., -sin),
            self.weight * lift * 0.4 * self.run,
        );
        (target, roll)
    }
}

impl<const N: usize> Rig<N> {
    /// Probe the measured, animated shoe in figure space. Callback receives
    /// the bottom centre and horizontal half sizes and returns extra lift in m.
    pub fn fit_steps(&self, pose: &mut Pose, mut probe: impl FnMut(Vec3, Vec2) -> f32) {
        pose.walk_fit.lift = [0.; 2];
        if pose.seated || pose.seat_weight > 0. {
            return;
        }
        for &[hip, _, ankle] in &self.legs {
            let x = self.joints[hip].origin.x;
            let side = usize::from(x > 0.);
            let Some((lo, hi)) = self.shape.boots[side] else {
                continue;
            };
            let (p, q) = pose.foot_target(x, self.joints[ankle].origin);
            let center = p + q * ((lo + hi) * 0.5);
            let h = Mat3::from_quat(q).abs() * ((hi - lo) * 0.5);
            let lift = probe(center - Vec3::Y * h.y, Vec2::new(h.x, h.z));
            if lift.is_finite() {
                pose.walk_fit.lift[side] = lift.max(0.);
            }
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
    rig.fit_steps(&mut pose, |p, h| {
        assert!(
            p.distance(Vec3::new(0.14, 0., 0.05)) < 1e-5
                && h.distance(Vec2::new(0.09, 0.15)) < 1e-5
        );
        0.11
    });
    assert_eq!(pose.walk_fit.lift, [0., 0.11]);
    let mut bones = [Transform::zeroed(); 3];
    rig.sample_part(2, pose, &mut bones);
    assert!((bones[2].shift[1] - 0.11).abs() < 1e-5);
}

#[test]
fn shared_support_does_not_make_the_character_squat() {
    let mut pose = Pose::default();
    pose.walk_fit.lift = [0.09, 0.09];
    assert_eq!(pose.take_stance_lift(), 0.09);
    assert_eq!(pose.walk_fit.lift, [0., 0.]);
    pose.walk_fit.lift = [0.09, 0.];
    assert_eq!(pose.take_stance_lift(), 0.);
    pose.weight = 1.;
    pose.walk_fit.lift = [0.09, 0.09];
    assert_eq!(pose.take_stance_lift(), 0.);
}
