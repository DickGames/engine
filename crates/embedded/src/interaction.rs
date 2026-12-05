//! Frame-space interaction with rigid animated meshes. Keep each submitted
//! model transform and pose until the next frame, including temporary offsets.
use crate::animation::Transform;
use glam::{Mat4, Quat, Vec2, Vec3};
use rapier3d::parry::{
    query::{Ray, RayCast},
    shape::TriMesh,
    transformation::try_convex_hull,
};
use std::collections::BTreeMap;

/// A reversible presentation offset. Neither participant's simulation moves.
/// Separation is forward and lateral, measured in the first actor's frame.
#[derive(Clone, Copy)]
pub struct Alignment {
    pub partner: u32,
    pub elapsed: f32,
    pub duration: f32,
    pub separation: Option<Vec2>,
    pub fallback: Vec2,
}
impl Alignment {
    pub fn advance(mut self, dt: f32) -> Option<Self> {
        self.elapsed += dt;
        (dt >= 0. && self.elapsed < self.duration).then_some(self)
    }
    pub fn sample(self, origin: Vec3, yaw: f32, target: Vec3) -> (Vec3, f32) {
        let phase = (self.elapsed / self.duration).clamp(0., 1.);
        let smooth = |x: f32| {
            let x = x.clamp(0., 1.);
            x * x * (3. - 2. * x)
        };
        let edge = phase.min(1. - phase);
        let delta = Vec2::new(target.x - origin.x, target.z - origin.z);
        let forward = if delta.length_squared() > 0.0001 {
            delta.normalize()
        } else {
            self.fallback
        };
        let angle = forward.x.atan2(forward.y) - yaw;
        let facing = yaw + angle.sin().atan2(angle.cos()) * smooth(edge / 0.16);
        let Some(gap) = self.separation else {
            return (origin, facing);
        };
        let offset = forward * gap.x + Vec2::new(forward.y, -forward.x) * gap.y;
        let contact = (origin + target - Vec3::new(offset.x, 0., offset.y)) * 0.5;
        (origin.lerp(contact, smooth((edge - 0.04) / 0.26)), facing)
    }
}

/// Normalized viewport coordinates start at the top left. Depth is WebGPU 0..1.
pub fn project(view: Mat4, p: Vec3) -> Option<Vec2> {
    let h = view * p.extend(1.);
    if !h.is_finite() || h.w <= 0. || h.z < 0. || h.z > h.w {
        return None;
    }
    Some(Vec2::new(0.5 + 0.5 * h.x / h.w, 0.5 - 0.5 * h.y / h.w))
}
#[derive(Clone, Copy)]
pub struct SightRay {
    start: Vec3,
    dir: Vec3,
}
impl SightRay {
    pub fn screen(view: Mat4, uv: Vec2) -> Option<Self> {
        if !uv.is_finite() || uv.min_element() < 0. || uv.max_element() > 1. {
            return None;
        }
        let inv = view.inverse();
        let p = Vec3::new(2. * uv.x - 1., 1. - 2. * uv.y, 0.);
        let start = inv.project_point3(p);
        let dir = (inv.project_point3(p + Vec3::Z * 0.5) - start).try_normalize()?;
        Some(Self { start, dir })
    }
    pub fn at(self, d: f32) -> Vec3 {
        self.start + self.dir * d
    }
}
struct Piece {
    joint: Option<usize>,
    mesh: TriMesh,
}
/// One acceleration structure per rigid joint. The anchor hull preserves the
/// projected silhouette's extrema without projecting every face each frame.
pub struct PickMesh {
    pieces: Vec<Piece>,
    anchor: Option<usize>,
    hull: Vec<Vec3>,
}
fn matrix(model: Mat4, palette: &[Transform], joint: Option<usize>) -> Option<Mat4> {
    let Some(i) = joint else { return Some(model) };
    let t = palette.get(i)?;
    Some(
        model
            * Mat4::from_rotation_translation(
                Quat::from_array(t.rotation),
                Vec3::from_slice(&t.shift),
            ),
    )
}
impl PickMesh {
    /// Supply bind-space triangles, each attached to one zero-based palette
    /// entry, or None for rigid geometry attached directly to the model.
    pub fn new(
        triangles: impl IntoIterator<Item = (Option<usize>, [Vec3; 3])>,
        anchor: Option<usize>,
    ) -> Result<Self, String> {
        let mut groups = BTreeMap::new();
        for (joint, tri) in triangles {
            if !tri.iter().all(|v| v.is_finite()) {
                return Err("Invalid picking triangle".into());
            }
            groups
                .entry(joint)
                .or_insert_with(Vec::new)
                .extend(tri.map(|v| rapier3d::na::Point3::from(v.to_array())));
        }
        let mut pieces = Vec::new();
        let mut hull = Vec::new();
        for (joint, points) in groups {
            if joint == anchor {
                let mut unique: Vec<rapier3d::na::Point3<f32>> = points.clone();
                unique.sort_unstable_by(|a, b| {
                    a.coords
                        .as_slice()
                        .partial_cmp(b.coords.as_slice())
                        .unwrap()
                });
                unique.dedup();
                let vertices = try_convex_hull(&unique).map(|v| v.0).unwrap_or(unique);
                hull = vertices
                    .into_iter()
                    .map(|v| Vec3::new(v.x, v.y, v.z))
                    .collect();
            }
            let indices = (0..points.len() as u32)
                .step_by(3)
                .map(|i| [i, i + 1, i + 2])
                .collect();
            pieces.push(Piece {
                joint,
                mesh: TriMesh::new(points, indices),
            });
        }
        if hull.is_empty() {
            return Err("Missing anchor geometry".into());
        }
        Ok(Self {
            pieces,
            anchor,
            hull,
        })
    }
    /// Top centre of the projected anchor silhouette, plus a world-space
    /// visibility probe inside its bounds. Caller handles scene occlusion.
    pub fn anchor(&self, view: Mat4, model: Mat4, palette: &[Transform]) -> Option<(Vec2, Vec3)> {
        let transform = matrix(model, palette, self.anchor)?;
        let mut lo = Vec2::splat(f32::INFINITY);
        let mut hi = -lo;
        let mut min = Vec3::splat(f32::INFINITY);
        let mut max = -min;
        for &v in &self.hull {
            let p = transform.transform_point3(v);
            min = min.min(p);
            max = max.max(p);
            if let Some(uv) = project(view, p) {
                lo = lo.min(uv);
                hi = hi.max(uv)
            }
        }
        if !lo.is_finite() || hi.min_element() < 0. || lo.max_element() > 1. {
            return None;
        }
        Some((Vec2::new((lo.x + hi.x) * 0.5, lo.y), (min + max) * 0.5))
    }
    pub fn hit(
        &self,
        ray: SightRay,
        model: Mat4,
        palette: &[Transform],
        limit: f32,
    ) -> Option<f32> {
        let mut best = None;
        for piece in &self.pieces {
            let inv = matrix(model, palette, piece.joint)?.inverse();
            let local = Ray::new(
                inv.transform_point3(ray.start).to_array().into(),
                inv.transform_vector3(ray.dir).to_array().into(),
            );
            if let Some(d) = piece
                .mesh
                .cast_local_ray(&local, best.unwrap_or(limit), false)
            {
                best = Some(d)
            }
        }
        best
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paired_offsets_are_symmetric_and_return_to_origin() {
        let a = Alignment {
            partner: 1,
            elapsed: 1.,
            duration: 3.,
            separation: Some(Vec2::new(0.5, 0.2)),
            fallback: Vec2::Y,
        };
        let (x, _) = a.sample(Vec3::ZERO, 0., Vec3::Z * 2.);
        let (y, _) = a.sample(Vec3::Z * 2., 0., Vec3::ZERO);
        assert!((y - x - Vec3::new(0.2, 0., 0.5)).length() < 1e-5);
        assert_eq!(
            Alignment { elapsed: 3., ..a }
                .sample(Vec3::ZERO, 0., Vec3::Z)
                .0,
            Vec3::ZERO
        );
        assert!(a.advance(2.).is_none());
    }
    #[test]
    fn animated_triangle_tracks_the_same_camera_and_joint() {
        let mesh = PickMesh::new(
            [(
                Some(0),
                [
                    Vec3::new(-0.2, -0.2, 0.),
                    Vec3::new(0.2, -0.2, 0.),
                    Vec3::new(0., 0.2, 0.),
                ],
            )],
            Some(0),
        )
        .unwrap();
        let pose = [Transform {
            rotation: Quat::IDENTITY.to_array(),
            shift: [0.5, 0., 0.5, 0.],
        }];
        let view = Mat4::IDENTITY;
        let (anchor, _) = mesh.anchor(view, view, &pose).unwrap();
        assert!(anchor.distance(Vec2::new(0.75, 0.4)) < 1e-5);
        let ray = SightRay::screen(view, Vec2::new(0.75, 0.5)).unwrap();
        assert_eq!(mesh.hit(ray, view, &pose, 1.), Some(0.5));
        assert!(mesh.hit(ray, view, &pose, 0.4).is_none());
        assert!(mesh
            .hit(
                SightRay::screen(view, Vec2::splat(0.5)).unwrap(),
                view,
                &pose,
                1.
            )
            .is_none());
    }
}
