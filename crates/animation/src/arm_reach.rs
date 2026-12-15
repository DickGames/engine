use super::{Rig, Transform};
use glam::{Quat, Vec3};

/// Target in rig space. Positive side selects the arm on the positive X side.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct HandReach {
    pub target: Vec3,
    pub positive: bool,
    pub weight: f32,
    pub grasp: Option<super::Grasp>,
}

fn elbow_point(a: Vec3, target: Vec3, upper: f32, lower: f32, side: f32, braced: bool) -> Vec3 {
    let delta = target - a;
    let axis = delta.normalize_or(Vec3::Z);
    let d = delta
        .length()
        .clamp((upper - lower).abs().max(0.0001), upper + lower);
    let along = (upper * upper - lower * lower + d * d) / (2. * d);
    // A planted palm bears weight. Its elbow must stay on the approach
    // side of the rim, clear of both the tread and the rising knee.
    let pole = if braced {
        Vec3::new(side * 0.91, 0.12, -1.)
    } else {
        Vec3::new(side * 0.45, -1., -0.25)
    };
    let bend = (pole - axis * axis.dot(pole)).normalize_or(axis.any_orthonormal_vector());
    a + axis * along + bend * (upper * upper - along * along).max(0.).sqrt()
}
impl<const N: usize> Rig<N> {
    pub(super) fn reach(&self, goal: HandReach, palette: &mut [Transform; N], end: usize) {
        self.reach_with_support(goal, palette, end, false);
    }
    pub(super) fn reach_with_support(
        &self,
        goal: HandReach,
        palette: &mut [Transform; N],
        end: usize,
        braced: bool,
    ) {
        let weight = goal.weight.clamp(0., 1.);
        if weight == 0. {
            return;
        }
        for (i, e) in self.joints.iter().take(end).enumerate() {
            if !e.elbow || (e.origin.x > 0.) != goal.positive {
                continue;
            }
            let Some(s) = e.parent else { continue };
            let shoulder = self.joints[s].origin;
            let wrist = self
                .joints
                .iter()
                .find(|j| j.parent == Some(i))
                .map(|j| j.origin)
                .unwrap_or(e.origin + (e.origin - shoulder) * 0.88);
            let point = |t: Transform, p: Vec3| {
                Quat::from_array(t.rotation) * p + Vec3::from_slice(&t.shift)
            };
            let a = point(palette[s], shoulder);
            let b = point(palette[i], e.origin);
            let c = point(palette[i], wrist);
            let mut goal = goal;
            if braced {
                let span = shoulder.x.abs().clamp(0.15, 0.19);
                goal.target.x += shoulder.x.signum() * (span - 0.19);
            }
            let mid = elbow_point(
                a,
                goal.target,
                a.distance(b),
                b.distance(c),
                if goal.positive { 1. } else { -1. },
                braced,
            );
            let turn = |from: Vec3, to: Vec3| {
                Quat::IDENTITY.slerp(
                    Quat::from_rotation_arc(from.normalize_or(Vec3::Y), to.normalize_or(Vec3::Y)),
                    weight,
                )
            };
            let upper = turn(b - a, mid - a);
            let joint = a + upper * (b - a);
            let lower = turn(upper * (c - b), goal.target - joint);
            for j in s..end.min(self.joints.len()) {
                let mut k = j;
                while k != s && k != i {
                    let Some(parent) = self.joints[k].parent else {
                        break;
                    };
                    k = parent;
                }
                if k != s && k != i {
                    continue;
                }
                let t = &mut palette[j];
                let mut q = upper * Quat::from_array(t.rotation);
                let mut v = a + upper * (Vec3::from_slice(&t.shift) - a);
                if k == i {
                    q = lower * q;
                    v = joint + lower * (v - joint);
                }
                t.rotation = q.to_array();
                t.shift = v.extend(0.).to_array();
            }
            if let Some(grip) = goal.grasp {
                self.grasp(i, grip, weight, palette, end);
            }
        }
    }
}
#[test]
fn reachable_target_preserves_lengths() {
    let t = Vec3::new(0.12, -0.22, 0.32);
    let b = elbow_point(Vec3::ZERO, t, 0.26, 0.23, 1., false);
    assert!((b.length() - 0.26).abs() < 1e-5);
    assert!((b.distance(t) - 0.23).abs() < 1e-5);
}
