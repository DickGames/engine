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
        self.sample_turn(origin, yaw, target, 0.)
    }
    /// Rotate the shared contact pose about its midpoint during the hold.
    /// A full turn brings both actors back to their approach side.
    pub fn sample_turn(self, origin: Vec3, yaw: f32, target: Vec3, turns: f32) -> (Vec3, f32) {
        self.sample_anchored(origin, yaw, [origin, target], turns)
    }
    /// Both participants use the same accepted endpoints in opposite order.
    /// Live presentation positions only influence approach and departure.
    pub fn sample_anchored(
        self,
        origin: Vec3,
        yaw: f32,
        endpoints: [Vec3; 2],
        turns: f32,
    ) -> (Vec3, f32) {
        let [base, target] = endpoints;
        let phase = (self.elapsed / self.duration).clamp(0., 1.);
        let smooth = |x: f32| {
            let x = x.clamp(0., 1.);
            x * x * (3. - 2. * x)
        };
        let edge = phase.min(1. - phase);
        let delta = Vec2::new(target.x - base.x, target.z - base.z);
        let forward = if delta.length_squared() > 0.0001 {
            delta.normalize()
        } else {
            self.fallback
        };
        let angle = forward.x.atan2(forward.y) - yaw;
        let orbit = turns * std::f32::consts::TAU * smooth((phase - 0.30) / 0.40);
        let facing = yaw + angle.sin().atan2(angle.cos()) * smooth(edge / 0.16) + orbit;
        let forward = Vec2::from_angle(-orbit).rotate(forward);
        let Some(gap) = self.separation else {
            return (origin, facing);
        };
        let offset = forward * gap.x + Vec2::new(forward.y, -forward.x) * gap.y;
        let contact = (base + target - Vec3::new(offset.x, 0., offset.y)) * 0.5;
        (origin.lerp(contact, smooth((edge - 0.04) / 0.26)), facing)
    }
}

/// Presentation-only side-by-side formation. Both participants supply the
/// same midpoint and opposite signed lateral offsets. Heading follows actual
/// travel, including backing up, without steering either simulation body.
#[derive(Clone, Copy)]
pub struct Formation {
    pub partner: u32,
    pub lateral: f32,
    heading: f32,
    midpoint: Vec3,
    offset: Vec3,
    amount: f32,
    releasing: bool,
}
impl Formation {
    pub fn new(partner: u32, lateral: f32, heading: f32, midpoint: Vec3) -> Self {
        Self {
            partner,
            lateral,
            heading,
            midpoint,
            offset: Vec3::ZERO,
            amount: 0.,
            releasing: false,
        }
    }
    pub fn release(&mut self) {
        self.releasing = true
    }
    pub fn active(&self) -> bool {
        !self.releasing
    }
    pub fn weight(&self) -> f32 {
        self.amount * self.amount * (3. - 2. * self.amount)
    }
    pub fn advance(
        mut self,
        origin: Vec3,
        target: Option<Vec3>,
        dt: f32,
        fade: f32,
        turn_rate: f32,
    ) -> Option<Self> {
        if !dt.is_finite() || dt < 0. || fade <= 0. {
            return None;
        }
        if target.is_none() {
            self.release()
        }
        if self.releasing {
            self.amount = (self.amount - dt / fade).max(0.);
            return (self.amount > 0.).then_some(self);
        }
        let midpoint = (origin + target?) * 0.5;
        let travel = midpoint - self.midpoint;
        if travel.x * travel.x + travel.z * travel.z > 1e-9 {
            let angle = travel.x.atan2(travel.z) - self.heading;
            let limit = turn_rate.abs() * dt;
            self.heading += angle.sin().atan2(angle.cos()).clamp(-limit, limit);
        }
        self.midpoint = midpoint;
        let right = Vec3::new(self.heading.cos(), 0., -self.heading.sin());
        self.offset = midpoint - origin + right * self.lateral;
        self.amount = (self.amount + dt / fade).min(1.);
        Some(self)
    }
    pub fn sample(&self, origin: Vec3, yaw: f32) -> (Vec3, f32) {
        let angle = self.heading - yaw;
        (
            origin + self.offset * self.weight(),
            yaw + angle.sin().atan2(angle.cos()) * self.weight(),
        )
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
    fn formation_follows_motion_then_fades_on_disconnect() {
        let mut left = Formation::new(1, -0.5, 0., Vec3::ZERO);
        let mut right = Formation::new(0, 0.5, 0., Vec3::ZERO);
        for i in 1..=100 {
            let a = Vec3::new(-0.8, 0., i as f32 * 0.03);
            let b = a + 1.6 * Vec3::X;
            left = left.advance(a, Some(b), 0.02, 0.4, 6.).unwrap();
            right = right.advance(b, Some(a), 0.02, 0.4, 6.).unwrap();
            if i > 21 {
                assert!((right.sample(b, 0.).0 - left.sample(a, 0.).0 - Vec3::X).length() < 1e-5)
            }
        }
        let fading = left.advance(Vec3::ZERO, None, 0.2, 0.4, 6.).unwrap();
        assert!(!fading.active());
        assert!((fading.weight() - 0.5).abs() < 1e-5);
        assert!(fading.advance(Vec3::ZERO, None, 0.21, 0.4, 6.).is_none());
    }
    #[test]
    fn accepted_endpoints_keep_contact_when_observers_disagree() {
        let a = Alignment {
            partner: 1,
            elapsed: 3.,
            duration: 6.,
            separation: Some(Vec2::new(0.8, 0.)),
            fallback: Vec2::Y,
        };
        let anchors = [Vec3::ZERO, Vec3::Z * 2.];
        let left = a.sample_anchored(Vec3::X, 0., anchors, 1.).0;
        let other = a.sample_anchored(-Vec3::X, 1., anchors, 1.).0;
        let right = a
            .sample_anchored(Vec3::Z, 0., [anchors[1], anchors[0]], 1.)
            .0;
        assert!((left - other).length() < 1e-5);
        assert!(((left + right) * 0.5 - Vec3::Z).length() < 1e-5);
        assert!(((left - right).length() - 0.8).abs() < 1e-5);
        assert_eq!(
            Alignment { elapsed: 6., ..a }
                .sample_anchored(Vec3::X, 0., anchors, 1.)
                .0,
            Vec3::X
        );
    }
    #[test]
    fn orbit_preserves_contact_distance() {
        let a = Alignment {
            partner: 1,
            elapsed: 3.,
            duration: 6.,
            separation: Some(Vec2::new(0.8, 0.)),
            fallback: Vec2::Y,
        };
        let x = a.sample_turn(Vec3::ZERO, 0., Vec3::Z * 2., 1.).0;
        let y = a.sample_turn(Vec3::Z * 2., 0., Vec3::ZERO, 1.).0;
        assert!((x.z - y.z - 0.8).abs() < 1e-5);
    }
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
