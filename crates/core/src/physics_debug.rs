//! On-demand inspection of world-space physics geometry and the latest simulation tick.
use crate::World;

pub use engine_physics::{DebugCollider,DebugContact,DebugContactPoint,DebugSweep,PhysicsDebugSnapshot};
impl World {
    /// Enables recording character controller sweeps until disabled. Repeated calls preserve the current tick.
    pub fn set_physics_debug_enabled(&mut self, enabled: bool) {
        #[cfg(feature = "physics")]
        if enabled {
            self.debug_sweeps.get_or_insert_with(Vec::new);
        } else {
            self.debug_sweeps = None;
        }
        #[cfg(not(feature = "physics"))]
        let _ = enabled;
    }

    pub fn physics_debug_enabled(&self) -> bool {
        #[cfg(feature = "physics")]
        return self.debug_sweeps.is_some();
        #[cfg(not(feature = "physics"))]
        false
    }

    /// Collider poses reflect current bodies, including teleports. Contacts reflect the last physics step.
    pub fn physics_debug(&self) -> PhysicsDebugSnapshot {
        #[cfg(feature = "physics")]
        if let Some(physics) = &self.physics {
            return physics.debug_snapshot(self.debug_sweeps.as_deref().unwrap_or_default());
        }
        PhysicsDebugSnapshot::default()
    }
}
