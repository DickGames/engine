use glam::{Mat4, Vec3};
use serde::Deserialize;
use std::collections::HashMap;

/// Local offset in an entity frame or in a glTF node frame (original node index).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PosePoint {
    pub entity: String,
    pub node: Option<usize>,
    #[serde(default)]
    pub offset: [f32; 3],
}

#[derive(Default)]
pub(crate) struct Points {
    requests: HashMap<String, Vec<(String, PosePoint)>>,
    positions: HashMap<String, Option<[f32; 3]>>,
    complete: bool,
}
impl Points {
    pub fn replace(&mut self, requests: HashMap<String, PosePoint>) -> Result<(), String> {
        let mut next = Self::default();
        for (name, p) in requests {
            if name.is_empty() || p.entity.is_empty() || !Vec3::from(p.offset).is_finite() {
                return Err("Expected named pose points with entity IDs and finite offsets".into());
            }
            next.positions.insert(name.clone(), None);
            next.requests
                .entry(p.entity.clone())
                .or_default()
                .push((name, p));
        }
        *self = next;
        Ok(())
    }
    pub fn begin(&mut self) {
        self.complete = false;
        for p in self.positions.values_mut() {
            *p = None;
        }
    }
    pub fn record(&mut self, id: &str, world: Mat4, pose: Option<(&[Mat4], &[usize])>) {
        let Some(points) = self.requests.get(id) else {
            return;
        };
        for (name, p) in points {
            let transform = match p.node {
                None => world,
                Some(i) => match pose {
                    Some((matrices, order)) if order.contains(&i) => world * matrices[i],
                    _ => continue,
                },
            };
            let xyz = transform.transform_point3(p.offset.into());
            *self.positions.get_mut(name).unwrap() = xyz.is_finite().then(|| xyz.to_array());
        }
    }
    pub fn finish(&mut self) {
        self.complete = true;
    }
    pub fn read(&self) -> Option<&HashMap<String, Option<[f32; 3]>>> {
        self.complete.then_some(&self.positions)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn points_follow_world_and_node_and_never_survive_missing_frames() {
        let mut p = Points::default();
        p.replace(serde_json::from_str(r#"{"hand":{"entity":"a","node":0,"offset":[1,0,0]},"root":{"entity":"a"},"unused":{"entity":"a","node":1}}"#).unwrap()).unwrap();
        let world = Mat4::from_scale_rotation_translation(
            Vec3::splat(2.),
            glam::Quat::from_rotation_z(std::f32::consts::FRAC_PI_2),
            Vec3::X,
        );
        p.begin();
        p.record(
            "a",
            world,
            Some((&[Mat4::from_translation(Vec3::Y), Mat4::IDENTITY], &[0])),
        );
        assert!(p.read().is_none());
        p.finish();
        let r = p.read().unwrap();
        assert!(Vec3::from(r["hand"].unwrap()).abs_diff_eq(Vec3::new(-1., 2., 0.), 1e-5));
        assert_eq!(r["root"], Some([1., 0., 0.]));
        assert_eq!(r["unused"], None);
        p.begin();
        p.finish();
        assert!(p.read().unwrap().values().all(Option::is_none));
    }
}
