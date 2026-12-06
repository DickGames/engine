// Two rigid links. Solve in model space so entity rotation and scale apply
// exactly once. The cached animation remains untouched when a target moves.
use crate::{asset::Skeleton, Entity};
use glam::{Mat4, Quat, Vec3};
use serde::Deserialize;
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Reach {
    pub upper: usize,
    pub lower: usize,
    pub tip: [f32; 3],
    pub target: String,
    #[serde(default)]
    pub offset: [f32; 3],
    pub pole: [f32; 3],
    #[serde(default = "full")]
    pub weight: f32,
}
fn full() -> f32 {
    1.
}

fn unit(v: Vec3) -> Option<Vec3> {
    if v.length_squared() < 1e-14 {
        None
    } else {
        v.try_normalize()
    }
}
fn arc(a: Vec3, b: Vec3) -> Quat {
    let axis = a.cross(b);
    let dot = a.dot(b).clamp(-1., 1.);
    match unit(axis) {
        Some(n) => Quat::from_axis_angle(n, axis.length().atan2(dot)),
        None if dot < 0. => Quat::from_axis_angle(a.any_orthonormal_vector(), std::f32::consts::PI),
        None => Quat::IDENTITY,
    }
}
fn around(p: Vec3, q: Quat) -> Mat4 {
    Mat4::from_rotation_translation(q, p - q * p)
}
fn solve(a: Vec3, b: Vec3, c: Vec3, goal: Vec3, pole: Vec3, weight: f32) -> Option<(Mat4, Mat4)> {
    let u = b - a;
    let v = c - b;
    let (l, r) = (u.length(), v.length());
    let (first, second) = (unit(u)?, unit(v)?);
    let axis = unit(goal - a).or_else(|| unit(c - a)).unwrap_or(first);
    let project = |p: Vec3| unit(p - axis * p.dot(axis));
    let side = project(pole - a)
        .or_else(|| project(u))
        .unwrap_or_else(|| axis.any_orthonormal_vector());
    let d = (goal - a).length().clamp((l - r).abs(), l + r);
    let along = if d <= 1e-7 {
        0.
    } else {
        ((l - r) * (l + r) + d * d) / (2. * d)
    };
    let elbow = axis * along + side * (l * l - along * along).max(0.).sqrt();
    let upper = arc(first, unit(elbow)?);
    let lower = arc(upper * second, unit(axis * d - elbow)?);
    let q = Quat::IDENTITY.slerp(upper, weight).normalize();
    // Express the lower correction in the original parent frame before
    // blending, keeping both links attached for fractional weights.
    let local = upper.conjugate() * lower * upper;
    let top = around(a, q);
    let bottom = top * around(b, Quat::IDENTITY.slerp(local, weight).normalize());
    (top.is_finite() && bottom.is_finite()).then_some((top, bottom))
}

#[derive(Default)]
pub(crate) struct Reaches {
    chains: HashMap<String, Vec<Reach>>,
    targets: HashMap<String, Option<Mat4>>,
    poses: Vec<Mat4>,
    branches: Vec<u8>,
    pub applied: usize,
    pub skipped: usize,
}
impl Reaches {
    pub fn replace(&mut self, chains: HashMap<String, Vec<Reach>>) -> Result<(), String> {
        for (id, list) in &chains {
            for r in list {
                if id.is_empty()
                    || r.target.is_empty()
                    || r.upper == r.lower
                    || !(0.0..=1.).contains(&r.weight)
                    || ![r.tip, r.offset, r.pole]
                        .into_iter()
                        .all(|p| Vec3::from(p).is_finite())
                    || unit(r.tip.into()).is_none()
                {
                    return Err("Invalid reach chain, target, tip, pole or weight".into());
                }
            }
        }
        self.targets = chains
            .values()
            .flatten()
            .map(|r| (r.target.clone(), None))
            .collect();
        self.chains = chains;
        Ok(())
    }
    pub fn begin(&mut self, entities: &[Entity]) {
        if !self.targets.is_empty() {
            for target in self.targets.values_mut() {
                *target = None;
            }
            for e in entities.iter().filter(|e| e.visible) {
                let Some(slot) = self.targets.get_mut(&e.id) else {
                    continue;
                };
                let q = Quat::from_array(e.rotation);
                if q.length_squared() >= 1e-6 && e.scale.iter().all(|v| v.abs() >= 1e-10) {
                    *slot = Some(Mat4::from_scale_rotation_translation(
                        e.scale.into(),
                        q.normalize(),
                        e.position.into(),
                    ));
                }
            }
        }
        self.applied = 0;
        self.skipped = 0;
    }
    pub fn apply<'a>(
        &'a mut self,
        id: &str,
        world: Mat4,
        sk: &Skeleton,
        source: &'a [Mat4],
    ) -> &'a [Mat4] {
        let Some(list) = self.chains.get(id) else {
            return source;
        };
        let inverse = world.inverse();
        self.poses.clear();
        self.poses.extend_from_slice(source);
        self.branches.resize(source.len(), 0);
        for r in list {
            if r.weight == 0. {
                continue;
            }
            self.skipped += 1;
            if !sk.order.contains(&r.lower) || sk.nodes[r.lower].parent != Some(r.upper) {
                continue;
            }
            let Some(target) = self.targets[&r.target] else {
                continue;
            };
            let goal = target.transform_point3(r.offset.into());
            let Some((upper, lower)) = solve(
                self.poses[r.upper].transform_point3(Vec3::ZERO),
                self.poses[r.lower].transform_point3(Vec3::ZERO),
                self.poses[r.lower].transform_point3(r.tip.into()),
                inverse.transform_point3(goal),
                inverse.transform_point3(r.pole.into()),
                r.weight,
            ) else {
                continue;
            };
            for &i in &sk.order {
                let branch = if i == r.upper {
                    1
                } else if i == r.lower {
                    2
                } else {
                    sk.nodes[i].parent.map_or(0, |p| self.branches[p])
                };
                self.branches[i] = branch;
                if branch != 0 {
                    self.poses[i] = (if branch == 1 { upper } else { lower }) * self.poses[i];
                }
            }
            self.applied += 1;
            self.skipped -= 1;
        }
        &self.poses
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reachable_pole_weight_and_limits() {
        let (a, b, c) = (Vec3::ZERO, Vec3::X, Vec3::X * 2.);
        for weight in [0., 0.25, 0.5, 1.] {
            let (u, v) = solve(a, b, c, Vec3::X, Vec3::Y, weight).unwrap();
            let elbow = u.transform_point3(b);
            let tip = v.transform_point3(c);
            assert!(elbow.abs_diff_eq(v.transform_point3(b), 1e-5));
            assert!((elbow.length() - 1.).abs() < 1e-5 && (tip.distance(elbow) - 1.).abs() < 1e-5);
            if weight == 1. {
                assert!(elbow.y > 0.8 && tip.abs_diff_eq(Vec3::X, 1e-5));
            }
            if weight == 0. {
                assert_eq!(tip, c);
            }
        }
        for (goal, expected) in [
            (Vec3::ZERO, Vec3::ZERO),
            (-5. * Vec3::X, -c),
            (Vec3::Z * 4., Vec3::Z * 2.),
        ] {
            let (_, v) = solve(a, b, c, goal, goal, 1.).unwrap();
            assert!(v.transform_point3(c).abs_diff_eq(expected, 1e-5));
        }
        let (_, v) = solve(a, 2. * b, 3. * b, a, Vec3::Y, 1.).unwrap();
        assert!((v.transform_point3(3. * b).length() - 1.).abs() < 1e-5);
        assert!(solve(a, a, c, b, c, 1.).is_none());
    }
}
