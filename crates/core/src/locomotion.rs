//! Translate resolved character movement into authored animator transitions.
use crate::{CharacterMotion, EntityKey, World, DT};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum LocomotionPhase {
    #[default]
    Idle,
    Walk,
    Takeoff,
    Fall,
    Land,
}

impl LocomotionPhase {
    /// Animator state name. Games map these states to their own clip names.
    pub fn state(self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Walk => "walk",
            Self::Takeoff => "takeoff",
            Self::Fall => "fall",
            Self::Land => "land",
        }
    }
}

/// Keep one driver per animated character. Respawning a mesh resets its history.
#[derive(Default)]
pub struct LocomotionAnimator {
    actor: Option<EntityKey>,
    phase: LocomotionPhase,
    landed_at: u64,
}

impl LocomotionAnimator {
    /// Call once each fixed tick with the displacement returned by the controller.
    /// A grounded character enters walk at 0.12 m/s and leaves it below 0.06 m/s.
    /// Ground contact after flight holds land for eight ticks, unless airborne again.
    pub fn apply(
        &mut self,
        world: &mut World,
        mesh: &str,
        motion: CharacterMotion,
    ) -> Result<LocomotionPhase, String> {
        let key = world
            .key(mesh)
            .ok_or_else(|| format!("missing entity {mesh}"))?;
        let relative = motion.relative_translation();
        if !relative.iter().all(|v| v.is_finite()) {
            return Err("invalid locomotion displacement".into());
        }
        let previous = if self.actor == Some(key) {
            self.phase
        } else {
            LocomotionPhase::Idle
        };
        let [dx, dy, dz] = relative;
        let phase = if !motion.grounded {
            if dy > 0. {
                LocomotionPhase::Takeoff
            } else {
                LocomotionPhase::Fall
            }
        } else if matches!(previous, LocomotionPhase::Takeoff | LocomotionPhase::Fall)
            || (previous == LocomotionPhase::Land && world.tick.saturating_sub(self.landed_at) < 8)
        {
            LocomotionPhase::Land
        } else {
            let threshold = if previous == LocomotionPhase::Walk {
                0.06
            } else {
                0.12
            };
            if dx.hypot(dz) / DT >= threshold {
                LocomotionPhase::Walk
            } else {
                LocomotionPhase::Idle
            }
        };
        world.set_animation_state(mesh, phase.state())?;
        if phase == LocomotionPhase::Land && previous != phase {
            self.landed_at = world.tick;
        }
        self.actor = Some(key);
        self.phase = phase;
        Ok(phase)
    }
}
