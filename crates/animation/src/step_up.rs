//! Visual transfer between two supporting planes. No simulation displacement.
use super::{Gait, Pose, Rig};
use glam::{FloatExt, Quat, Vec2, Vec3};

#[derive(Default, Copy, Clone, Debug)]
pub struct StepUp {
    previous: Option<Vec3>,
    transfer: Option<Transfer>,
}

#[derive(Copy, Clone, Debug)]
struct Transfer {
    origin: Vec3,
    direction: Vec2,
    rise: f32,
    edge: f32,
    lead: usize,
    elapsed: f32,
    duration: f32,
}

fn ease(a: f32, b: f32, t: f32) -> f32 {
    let x = ((t - a) / (b - a)).clamp(0., 1.);
    x * x * (3. - 2. * x)
}

impl Gait {
    /// Choose the shoe already swinging towards the next contact.
    pub fn leading_leg(self) -> usize {
        let pose = Pose {
            phase: self.phase,
            weight: 1.,
            run: self.run,
            ..Default::default()
        };
        let ahead = |sign| pose.foot_target(sign, Vec3::ZERO).0.z;
        usize::from(ahead(1.) > ahead(-1.))
    }
}

impl StepUp {
    /// Supply grounded world positions in metres. Pass None for jumps,
    /// scripted motion and teleports. Small rises use ordinary ground IK.
    /// The margin is the distance from the capsule centre to the real lip
    /// when the motor first accepts the upper plane.
    pub fn advance(
        &mut self,
        ground: Option<Vec3>,
        gait: Gait,
        dt: f32,
        range: std::ops::RangeInclusive<f32>,
        margin: f32,
    ) {
        let previous = self.previous;
        self.previous = ground.filter(|p| p.is_finite());
        let (Some(a), Some(b)) = (previous, self.previous) else {
            self.transfer = None;
            return;
        };
        let travel = Vec2::new(b.x - a.x, b.z - a.z);
        if Gait::is_warp(travel) || !(0.0..=0.15).contains(&dt) || !margin.is_finite() {
            self.transfer = None;
            return;
        }
        let rise = b.y - a.y;
        if rise > 0. && range.contains(&rise) && travel.length() > 0.001 {
            let speed = travel.length() / dt.max(0.001);
            self.transfer = Some(Transfer {
                origin: a,
                edge: margin.max(0.) + travel.length() * 0.5,
                direction: travel.normalize(),
                rise,
                lead: gait.leading_leg(),
                elapsed: 0.,
                duration: ((0.60 + 0.52 * rise) / speed).clamp(0.17, 0.36),
            });
        } else if let Some(s) = &mut self.transfer {
            s.elapsed += dt;
            if s.elapsed >= s.duration
                || (b.y - s.origin.y - s.rise).abs() > 0.055
                || travel.dot(s.direction) < -0.01
            {
                self.transfer = None;
            }
        }
    }
}

impl Transfer {
    fn height(self, t: f32) -> f32 {
        self.origin.y + self.rise * ease(0.21, 0.82, t)
    }

    // Along-path and vertical coordinates of the centres of the soles.
    fn sole(self, lead: bool, t: f32, distance: f32, half: f32) -> Vec2 {
        let edge = self.edge;
        let reach = edge + half * 0.84;
        if lead {
            let up = ease(0., 0.21, t);
            let plant = ease(0.22, 0.36, t);
            Vec2::new(
                (edge - half).max(0.).lerp(reach, ease(0.12, 0.34, t)),
                (self.rise + 0.045) * up - 0.045 * plant,
            )
        } else {
            let swing = ease(0.32, 0.77, t);
            // Hold at the takeoff point until the front foot accepts weight.
            let push = (-0.09f32).max(distance - 0.39).min(edge - half);
            Vec2::new(
                push.lerp((distance + 0.14).max(reach), ease(0.54, 0.94, t)),
                self.rise * swing + 0.096 * (std::f32::consts::PI * ease(0.36, 0.96, t)).sin(),
            )
        }
    }
}

impl<const N: usize> Rig<N> {
    /// Apply after ordinary terrain IK. Return the visual root height,
    /// including the existing gait sink. Render interpolation may lag the
    /// sampled ground, so compute contacts in world space before blending.
    pub fn step_up(
        &self,
        pose: &mut Pose,
        step: StepUp,
        root: Vec3,
        yaw: f32,
        sink: f32,
        clearance: f32,
    ) -> f32 {
        let Some(s) = step.transfer else {
            return root.y;
        };
        if pose.seated
            || pose.seat_weight > 0.
            || pose.crouch > 0.
            || pose.action.is_some_and(|a| a.strike.is_some())
        {
            return root.y;
        }
        let t = s.elapsed / s.duration;
        let blend = 1. - ease(0.70, 1., t);
        let height = root.y.lerp(s.height(t) - sink, blend);
        let d = Vec2::new(root.x - s.origin.x, root.z - s.origin.z);
        let distance = d.dot(s.direction);
        let forward = Quat::from_rotation_y(-yaw) * Vec3::new(s.direction.x, 0., s.direction.y);
        let transfer = ease(0.06, 0.36, t) * (1. - ease(0.52, 0.92, t));
        pose.torso[0] += 0.42 * s.rise * transfer;
        pose.torso[1] += if s.lead == 0 { 0.07 } else { -0.07 } * transfer;
        for &[hip, _, ankle] in &self.legs {
            let x = self.joints[hip].origin.x;
            let i = usize::from(x > 0.);
            let Some((lo, hi)) = self.shape.boots[i] else {
                continue;
            };
            let rest = self.joints[ankle].origin;
            let (p, q, _) = pose.foot_target(x, rest);
            let sole = rest + (lo + hi) * 0.5 - Vec3::Y * (hi.y - lo.y) * 0.5;
            let half = (hi - lo).dot(forward.abs()) * 0.5;
            let goal = s.sole(i == s.lead, t, distance, half);
            let along = goal.x - distance - (sole - rest).dot(forward);
            let delta = rest - p
                + forward * along
                + Vec3::Y * (s.origin.y + goal.y - height - clearance - sole.y);
            let attach = ease(0., 0.13, t) * blend;
            // At takeoff keep the current stride, but immediately remove
            // corrections fitted to the higher plane.
            let fit = &mut pose.walk_fit;
            fit.offsets[i] = fit.offsets[i] * (1. - blend) + delta * attach;
            fit.tilt[i] = fit.tilt[i].slerp(q.inverse(), attach);
        }
        height
    }
}

impl Pose {
    /// Stride through a running leap without cycling the legs in mid-air.
    /// Keep the launch side stable even when the gait clock passes a half turn.
    pub fn running_jump(&mut self, lead: usize, weight: f32) {
        let w = weight.clamp(0., 1.);
        for i in 0..2 {
            let front = i == lead;
            self.walk_fit.offsets[i] = if front {
                Vec3::new(0., 0.21, 0.24)
            } else {
                Vec3::new(0., 0.13, -0.24)
            } * w;
            self.walk_fit.tilt[i] = Quat::from_rotation_x(if front { -0.12 } else { 0.67 } * w);
        }
        self.torso[0] += 0.12 * w;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boot_plants_before_weight_transfer_and_holds_while_body_passes() {
        for rise in [0.23, 0.34] {
            let mut step = StepUp::default();
            for p in [Vec3::ZERO, Vec3::new(0.04, rise, 0.)] {
                step.advance(Some(p), Gait::default(), 1. / 60., 0.22..=0.36, 0.22);
            }
            let s = step.transfer.unwrap();
            assert_eq!(s.height(0.), 0.);
            assert!(s.sole(true, 0.21, 0.16, 0.13).y > rise);
            let planted = s.sole(true, 0.36, 0.28, 0.13);
            assert!((planted.y - rise).abs() < 1e-5);
            assert_eq!(planted, s.sole(true, 0.65, 0.51, 0.13));
            assert!(s.height(0.36) < rise * 0.2 && s.height(0.65) > rise * 0.75);
            assert!(s.sole(false, 0.36, 0.28, 0.13).y < 0.02);
            assert!(s.sole(false, 0.78, 0.60, 0.13).y > rise);
            step.advance(None, Gait::default(), 0.01, 0.22..=0.36, 0.22);
            assert!(step.transfer.is_none());
        }
    }
    #[test]
    fn running_leap_keeps_opposite_legs_apart() {
        for lead in [0, 1] {
            let mut pose = Pose::default();
            pose.running_jump(lead, 1.);
            assert!(pose.walk_fit.offsets[lead].z > 0.2);
            assert!(pose.walk_fit.offsets[1 - lead].z < -0.2);
        }
    }
}
