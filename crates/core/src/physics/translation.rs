use super::*;

// A blocked move leaves both presentation and physics at the old pose.
impl World {
    /// Move a solid kinematic body only if its entire straight path is clear.
    /// Returns false on obstruction. Uses the body's actual collider and layers,
    /// ignores sensors and allows separation from an existing contact. Other
    /// bodies are sampled at their current poses. No rotation, sliding or pushing.
    pub fn try_move_kinematic(&mut self, id: &str, destination: V3) -> Result<bool, String> {
        let physics = self.physics.as_mut().ok_or("physics unavailable")?;
        let handle = *physics.by_name.get(id).ok_or("missing physics body")?;
        physics.refresh_query();
        let body = &physics.bodies[handle];
        if !body.is_kinematic() || body.colliders().is_empty() {
            return Err(format!("expected solid kinematic body: {id}"));
        }
        let delta = Vector::from(destination) - body.translation();
        if !delta.norm_squared().is_finite() {
            return Err("non-finite translation".into());
        }
        for &part in body.colliders() {
            let collider = &physics.colliders[part];
            if collider.is_sensor() {
                return Err(format!("expected solid kinematic body: {id}"));
            }
            if delta == Vector::zeros() {
                continue;
            }
            let filter = QueryFilter::default()
                .exclude_rigid_body(handle)
                .exclude_sensors()
                .groups(collider.collision_groups());
            let mut options = rapier3d::parry::query::ShapeCastOptions::with_max_time_of_impact(1.);
            options.stop_at_penetration = false;
            if physics
                .query
                .cast_shape(
                    &physics.bodies,
                    &physics.colliders,
                    collider.position(),
                    &delta,
                    collider.shape(),
                    options,
                    filter,
                )
                .is_some()
            {
                return Ok(false);
            }
        }
        if !self.set_position(id, destination) {
            return Err(format!("missing presentation entity: {id}"));
        }
        Ok(true)
    }
}
