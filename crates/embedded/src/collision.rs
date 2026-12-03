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
