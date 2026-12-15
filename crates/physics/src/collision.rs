//! Read-only broad phase for static scenery. Build once for an immutable level.
use rapier3d::prelude::*;

pub struct StaticCollision {
    colliders: ColliderSet,
    bodies: RigidBodySet,
    query: QueryPipeline,
}

impl StaticCollision {
    /// Each pair contains a world-space centre and three positive half extents.
    pub fn from_boxes(
        boxes: impl IntoIterator<Item = ([f32; 3], [f32; 3])>,
    ) -> Result<Self, String> {
        let mut colliders = ColliderSet::new();
        for (centre, half) in boxes {
            if !centre.into_iter().all(f32::is_finite)
                || !half.into_iter().all(|v| v.is_finite() && v > 0.)
            {
                return Err("Invalid static collider dimensions".into());
            }
            colliders.insert(
                ColliderBuilder::cuboid(half[0], half[1], half[2])
                    .translation(centre.into())
                    .build(),
            );
        }
        let mut query = QueryPipeline::new();
        query.update(&colliders);
        Ok(Self {
            colliders,
            bodies: RigidBodySet::new(),
            query,
        })
    }
    pub fn overlaps_ball(&self, centre: [f32; 3], radius: f32) -> bool {
        if !centre.into_iter().all(f32::is_finite) || !radius.is_finite() || radius <= 0. {
            return false;
        }
        self.query
            .intersection_with_shape(
                &self.bodies,
                &self.colliders,
                &Isometry::translation(centre[0], centre[1], centre[2]),
                &Ball::new(radius),
                QueryFilter::default(),
            )
            .is_some()
    }
}

/// One independently resident triangle mesh. Reject distant pages against
/// their bounds before entering the mesh BVH for a sight or camera query.
#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
pub struct TrianglePage {
    shape: SharedShape,
    bounds: Aabb,
}

// Preserve exact endpoints, winding and face IDs in both the wire mesh and BVH.
#[derive(Default)]
pub struct Positions {
    pub values: Vec<[f32; 3]>,
    indices: std::collections::HashMap<[u32; 3], u32>,
}
impl Positions {
    pub fn index(&mut self, triangle: [[f32; 3]; 3]) -> Option<[u32; 3]> {
        let mut face = [0; 3];
        for (slot, p) in face.iter_mut().zip(triangle) {
            let next = u32::try_from(self.values.len()).ok()?;
            *slot = *self.indices.entry(p.map(f32::to_bits)).or_insert_with(|| {
                self.values.push(p);
                next
            });
        }
        Some(face)
    }
}

impl TrianglePage {
    pub fn intersects_bounds(&self, low: [f32; 3], high: [f32; 3]) -> bool {
        (0..3).all(|i| self.bounds.mins[i] <= high[i] && self.bounds.maxs[i] >= low[i])
    }

    pub fn contains_bounds(&self, point: [f32; 3]) -> bool {
        (0..3).all(|i| point[i] >= self.bounds.mins[i] && point[i] <= self.bounds.maxs[i])
    }
    pub fn build(triangles: impl IntoIterator<Item = [[f32; 3]; 3]>) -> Option<Self> {
        let mut points = Positions::default();
        let mut faces = Vec::new();
        for tri in triangles {
            let [a, b, c] = tri.map(Point::from);
            let area = (b - a).cross(&(c - a)).norm_squared();
            if !area.is_finite() || area < 1e-14 {
                continue;
            }
            faces.push(points.index(tri)?);
        }
        if faces.is_empty() {
            return None;
        }
        let shape =
            SharedShape::trimesh(points.values.into_iter().map(Point::from).collect(), faces);
        Some(Self {
            bounds: shape.compute_local_aabb(),
            shape,
        })
    }

    /// Direction must be normalized. Distances are in world units.
    pub fn blocks(&self, start: [f32; 3], dir: [f32; 3], length: f32) -> bool {
        let ray = Ray::new(start.into(), dir.into());
        self.bounds.cast_local_ray(&ray, length, true).is_some()
            && self.shape.cast_local_ray(&ray, length, false).is_some()
    }

    /// Check a resting camera volume, including sweeps that started in contact.
    pub fn overlaps_sphere(&self, center: [f32; 3], radius: f32) -> bool {
        if (0..3).any(|i| {
            center[i] < self.bounds.mins[i] - radius || center[i] > self.bounds.maxs[i] + radius
        }) {
            return false;
        }
        rapier3d::parry::query::intersection_test(
            &Isometry::translation(center[0], center[1], center[2]),
            &Ball::new(radius),
            &Isometry::identity(),
            self.shape.as_ref(),
        )
        .unwrap_or(false)
    }

    /// First contact for a moving sphere, or the original limit if clear.
    /// Expanding the page bounds keeps grazing contacts conservative.
    pub fn clearance(&self, start: [f32; 3], dir: [f32; 3], limit: f32, radius: f32) -> f32 {
        use rapier3d::parry::query::{cast_shapes, ShapeCastOptions};
        let ray = Ray::new(start.into(), dir.into());
        let pad = Vector::repeat(radius);
        let bounds = Aabb::new(self.bounds.mins - pad, self.bounds.maxs + pad);
        if bounds.cast_local_ray(&ray, limit, true).is_none() {
            return limit;
        }
        let options = ShapeCastOptions {
            max_time_of_impact: limit,
            compute_impact_geometry_on_penetration: false,
            stop_at_penetration: false,
            ..Default::default()
        };
        cast_shapes(
            &Isometry::translation(start[0], start[1], start[2]),
            &ray.dir,
            &Ball::new(radius),
            &Isometry::identity(),
            &Vector::zeros(),
            self.shape.as_ref(),
            options,
        )
        .ok()
        .flatten()
        .map_or(limit, |hit| limit.min(hit.time_of_impact))
    }
}

#[cfg(test)]
mod page_tests {
    use super::*;
    #[test]
    fn sight_and_swept_radius_have_different_page_bounds() {
        let p = TrianglePage::build([[[0., 0., 2.], [2., 0., 2.], [0., 2., 2.]]]).unwrap();
        let z = [0., 0., 1.];
        assert!(p.blocks([0.5, 0.5, 0.], z, 3.));
        assert!(!p.blocks([1.9, 1.9, 0.], z, 3.));
        assert!(!p.blocks([0.5, 0.5, 0.], z, 1.));
        assert!(!p.blocks([-0.1, 0.5, 0.], z, 3.));
        assert!(p.clearance([-0.1, 0.5, 0.], z, 3., 0.2) < 2.);
        assert_eq!(p.clearance([-2., 0.5, 0.], z, 3., 0.2), 3.);
        assert!(TrianglePage::build([[[0.; 3]; 3]]).is_none());
    }
}

mod sweep;
pub use sweep::{parts_touch, slide_group, sweep_part, MotionHit};
