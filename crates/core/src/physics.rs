use crate::{Entity, Shape, World, V3};
pub use engine_physics::{BodyInput, DynamicBodyState, Physics};
impl Entity {
    pub(crate) fn body_input(&self) -> BodyInput<'_> {
        BodyInput {
            id: &self.id,
            body: self.body.as_ref().expect("body required"),
            position: self.position,
            rotation: self.rotation,
            scale: self.scale,
            sphere: self.shape == Shape::Sphere,
        }
    }
}
impl World {
    pub fn dynamic_body_state(&self, id: &str) -> Result<DynamicBodyState, String> {
        self.physics
            .as_ref()
            .ok_or("physics unavailable")?
            .dynamic_body_state(id)
    }
    pub fn restore_dynamic_body(
        &mut self,
        id: &str,
        state: DynamicBodyState,
    ) -> Result<(), String> {
        let key = *self.names.get(id).ok_or("missing presentation entity")?;
        self.physics
            .as_mut()
            .ok_or("physics unavailable")?
            .restore_dynamic_body(id, state)?;
        self.entities[key].position = state.position;
        self.entities[key].rotation = state.rotation;
        self.previous.remove(&key);
        self.presentation_changes.mark(key);
        Ok(())
    }
    pub fn try_move_kinematic(&mut self, id: &str, destination: V3) -> Result<bool, String> {
        if !self
            .physics
            .as_mut()
            .ok_or("physics unavailable")?
            .can_move_kinematic(id, destination)?
        {
            return Ok(false);
        }
        self.set_position(id, destination)
            .then_some(true)
            .ok_or_else(|| format!("missing presentation entity: {id}"))
    }
}
