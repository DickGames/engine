//! On-demand inspection of world-space physics geometry and the latest simulation tick.
use crate::{BodyKind, ColliderGeometry, World, V3};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PhysicsDebugSnapshot {
    pub colliders: Vec<DebugCollider>,
    pub contacts: Vec<DebugContact>,
    pub sweeps: Vec<DebugSweep>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DebugCollider {
    pub entity: String,
    /// Zero-based child within the runtime collider.
    pub part: usize,
    pub body: BodyKind,
    pub collision_layers: u32,
    pub collision_mask: u32,
    pub sensor: bool,
    pub position: V3,
    /// World quaternion in XYZW order.
    pub rotation: [f32; 4],
    #[serde(flatten)]
    pub geometry: ColliderGeometry,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DebugContact {
    pub a: String,
    pub b: String,
    pub sensor: bool,
    /// World-space solver contacts. Sensor overlaps have no solver manifold.
    pub points: Vec<DebugContactPoint>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DebugContactPoint {
    pub position: V3,
    /// World normal directed from a to b.
    pub normal: V3,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DebugSweep {
    /// Kinematic character.
    pub a: String,
    /// Obstacle hit by the controller.
    pub b: String,
    /// World witness and outward normal on the obstacle.
    pub point: V3,
    pub normal: V3,
}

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
