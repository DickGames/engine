// Reconstruct each rigid part's local sphere from actual vertices. The marker
// opts in to the tighter shadow fit, but supplies no trusted dimensions.
use crate::asset::Asset;
use glam::{Mat4, Vec3};
use std::collections::HashMap;
type Sphere = (usize, Vec3, f32);
#[derive(Default)]
pub(super) struct Bounds(HashMap<(usize, usize), Vec<Sphere>>);
impl Bounds {
    pub fn build(asset: &Asset, marked: &[usize]) -> Self {
        let mut result = Self::default();
        let sk = &asset.skeleton;
        if marked.is_empty() {
            return result;
        }
        for node in &sk.nodes {
            let (Some(mi), Some(si)) = (node.mesh, node.skin) else {
                continue;
            };
            if !marked.contains(&mi) {
                continue;
            }
            let skin = &sk.skins[si];
            for &pi in &sk.roots_meshes[mi] {
                if result.0.contains_key(&(si, pi)) {
                    continue;
                }
                let mut boxes = vec![
                    (Vec3::splat(f32::INFINITY), Vec3::splat(f32::NEG_INFINITY));
                    skin.joints.len()
                ];
                let valid = asset.primitives[pi].vertices.iter().all(|v| {
                    let j = v.joints[0] as usize;
                    if v.weights != [1., 0., 0., 0.] || j >= boxes.len() {
                        return false;
                    }
                    let p = skin.inverse[j].transform_point3(v.position.into());
                    if !p.is_finite() {
                        return false;
                    }
                    let (lo, hi) = &mut boxes[j];
                    *lo = lo.min(p);
                    *hi = hi.max(p);
                    true
                });
                if valid {
                    let spheres: Vec<_> = boxes
                        .into_iter()
                        .enumerate()
                        .filter(|(_, (lo, _))| lo.is_finite())
                        .map(|(j, (lo, hi))| {
                            (skin.joints[j], (lo + hi) * 0.5, (hi - lo).length() * 0.5)
                        })
                        .collect();
                    if !spheres.is_empty() {
                        result.0.insert((si, pi), spheres);
                    }
                }
            }
        }
        result
    }
    pub fn world(
        &self,
        skin: usize,
        primitive: usize,
        world: Mat4,
        poses: &[Mat4],
    ) -> Option<(Vec3, Vec3)> {
        let parts = self.0.get(&(skin, primitive))?;
        let mut lo = Vec3::splat(f32::INFINITY);
        let mut hi = -lo;
        for &(joint, center, radius) in parts {
            let m = world * poses[joint];
            let c = m.transform_point3(center);
            let r =
                (m.x_axis.truncate().abs() + m.y_axis.truncate().abs() + m.z_axis.truncate().abs())
                    * radius;
            lo = lo.min(c - r);
            hi = hi.max(c + r);
        }
        Some((lo, hi))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opt_in_tracks_joint_motion_and_falls_back_for_blended_weights() {
        let mut asset = Asset::load(include_bytes!(
            "../../../examples/switchpost/assets/surveyor.glb"
        ))
        .unwrap();
        let sk = &mut asset.skeleton;
        let joint = sk.skins[0].joints[0];
        sk.skins[0].inverse[0] = Mat4::IDENTITY;
        let mut poses = vec![Mat4::IDENTITY; sk.nodes.len()];
        for v in &mut asset.primitives[0].vertices {
            v.weights = [1., 0., 0., 0.];
            v.joints = [0; 4];
        }
        assert!(Bounds::build(&asset, &[]).0.is_empty());
        let bounds = Bounds::build(&asset, &[0]);
        let (lo, hi) = bounds.world(0, 0, Mat4::IDENTITY, &poses).unwrap();
        poses[joint] = Mat4::from_translation(Vec3::Y * 3.);
        let (a, b) = bounds
            .world(0, 0, Mat4::from_translation(Vec3::X), &poses)
            .unwrap();
        let delta = Vec3::new(1., 3., 0.);
        assert!(a.abs_diff_eq(lo + delta, 1e-5) && b.abs_diff_eq(hi + delta, 1e-5));
        asset.primitives[0].vertices[0].weights = [0.5, 0.5, 0., 0.];
        assert!(Bounds::build(&asset, &[0]).0.is_empty());
    }
}
