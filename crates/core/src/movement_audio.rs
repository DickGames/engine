//! Spatial one-shots driven by resolved character motion at the fixed tick.
use crate::{CharacterMotion, EntityKey, World};

/// Audio assets relative to the exported game root. Omit individual cues with None.
#[derive(Clone, Copy, Default)]
pub struct MovementClips<'a> {
    pub footstep: Option<&'a str>,
    pub takeoff: Option<&'a str>,
    pub landing: Option<&'a str>,
}

/// Keep one instance per walking character. Distance is measured in metres.
pub struct MovementAudio {
    pub step_distance: f32,
    distance: f32,
    previous: Option<(EntityKey, bool)>,
}

impl Default for MovementAudio {
    fn default() -> Self {
        Self {
            step_distance: 0.72,
            distance: 0.,
            previous: None,
        }
    }
}

impl MovementAudio {
    /// Call once after resolving the character's movement. At most one cue is queued per tick.
    pub fn update(
        &mut self,
        world: &mut World,
        id: &str,
        motion: CharacterMotion,
        clips: MovementClips<'_>,
    ) {
        let Some(key) = world.key(id) else {
            self.previous = None;
            self.distance = 0.;
            return;
        };
        let prior = self.previous.replace((key, motion.grounded));
        let grounded = prior
            .filter(|(previous_key, _)| *previous_key == key)
            .map(|(_, ground)| ground);
        if grounded.is_none() {
            self.distance = 0.;
        }
        let [x, y, z] = motion.relative_translation();
        let cue = match (grounded, motion.grounded) {
            (Some(true), false) if y > 0. => clips.takeoff,
            (Some(false), true) => {
                self.distance = 0.;
                clips.landing
            }
            (_, true) if self.step_distance.is_finite() && self.step_distance > 0. => {
                self.distance += x.hypot(z);
                if self.distance < self.step_distance {
                    return;
                }
                self.distance %= self.step_distance;
                clips.footstep
            }
            _ => None,
        };
        if let Some(asset) = cue {
            world.play_sound(asset, world.position(id));
        }
    }
}
