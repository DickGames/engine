//! Fixed-tick walking and jumping for a kinematic character.
use crate::{BodyKind, CharacterMotion, EntityKey, World, V3};

/// Jump integration and input edge state. The receiving scene supplies the motor settings.
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct CharacterMotorState {
    pub vertical_speed: f32,
    pub jump_held: bool,
}

/// Keep one motor per character, and call `step` once per fixed update.
pub struct CharacterMotor {
    /// Initial upward jump speed, in metres per second.
    pub jump_speed: f32,
    /// Downward acceleration, in metres per second squared.
    pub gravity: f32,
    /// Effective character mass for contact impulses. Zero disables pushing.
    pub push_mass: f32,
    vertical_speed: f32,
    held: bool,
    last: Option<(EntityKey, V3)>,
}

impl Default for CharacterMotor {
    fn default() -> Self {
        Self {
            jump_speed: 5.,
            gravity: 9.81,
            push_mass: 0.,
            vertical_speed: 0.,
            held: false,
            last: None,
        }
    }
}

impl CharacterMotor {
    pub fn vertical_speed(&self) -> f32 {
        self.vertical_speed
    }

    pub(crate) fn character(world: &World, id: &str) -> Option<(EntityKey, V3, f32)> {
        let entity = world.get(id)?;
        let body = entity.body.as_ref()?;
        if body.kind != BodyKind::Kinematic || body.sensor || entity.parent.is_some() {
            return None;
        }
        Some((
            world.key(id)?,
            entity.position,
            body.character.unwrap_or_default().max_slope_degrees,
        ))
    }

    /// Capture the state that the next step on this entity would use.
    pub fn checkpoint(&self, world: &World, id: &str) -> Result<CharacterMotorState, String> {
        let (key, position, _) = Self::character(world, id)
            .ok_or_else(|| format!("expected kinematic character: {id}"))?;
        Ok(CharacterMotorState {
            vertical_speed: if self.last == Some((key, position)) {
                self.vertical_speed
            } else {
                0.
            },
            jump_held: self.held && self.last.is_some_and(|(entity, _)| entity == key),
        })
    }

    /// Call after restoring the character pose to bind momentum to its new world and entity.
    pub fn restore(
        &mut self,
        world: &World,
        id: &str,
        state: CharacterMotorState,
    ) -> Result<(), String> {
        let (key, position, _) = Self::character(world, id)
            .ok_or_else(|| format!("expected kinematic character: {id}"))?;
        if !state.vertical_speed.is_finite() {
            return Err(format!("non-finite vertical speed: {id}"));
        }
        self.last = Some((key, position));
        self.vertical_speed = state.vertical_speed;
        self.held = state.jump_held;
        Ok(())
    }

    /// X/Z velocity is in metres per second. A rising jump command is consumed
    /// once, and only takes off from a walkable solid beneath the collider.
    pub fn step(
        &mut self,
        world: &mut World,
        id: &str,
        horizontal_velocity: [f32; 2],
        jump_held: bool,
    ) -> Option<CharacterMotion> {
        use engine_character::{Motor, MotorInput, PhysicsMotor};
        let (key, position, slope) = Self::character(world, id)?;
        let mut motor = PhysicsMotor {
            queries: Queries { world, id, slope },
            vertical_speed: if self.last == Some((key, position)) {
                self.vertical_speed
            } else {
                0.
            },
            jump_held: self.held && self.last.is_some_and(|(entity, _)| entity == key),
            jump_speed: self.jump_speed,
            gravity: self.gravity,
            push_mass: self.push_mass,
        };
        let result = motor.tick(MotorInput {
            velocity: horizontal_velocity,
            jump_held,
        })?;
        self.vertical_speed = result.vertical_speed;
        self.held = jump_held;
        self.last = Some((key, world.position(id)?));
        Some(CharacterMotion {
            translation: result.translation,
            support_translation: result.support_translation,
            grounded: result.grounded,
            hits: result.hits,
        })
    }
}
struct Queries<'a> {
    world: &'a mut World,
    id: &'a str,
    slope: f32,
}
impl engine_character::Kinematics for Queries<'_> {
    fn on_floor(&mut self) -> Option<bool> {
        self.world
            .physics
            .as_mut()?
            .character_on_floor(self.id, self.slope)
    }
    fn sweep(&mut self, delta: V3, mass: f32) -> Option<(CharacterMotion, bool)> {
        self.world.move_character_with_mass(self.id, delta, mass)
    }
}
