//! Explicit collision geometry in body-local metres.
use crate::V3;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ColliderPart {
    #[serde(default)]
    pub position: V3,
    #[serde(default = "identity")]
    pub rotation: [f32; 4],
    #[serde(flatten)]
    pub geometry: ColliderGeometry,
}

fn identity() -> [f32; 4] {
    [0., 0., 0., 1.]
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "shape", rename_all = "lowercase", deny_unknown_fields)]
pub enum ColliderGeometry {
    Box {
        size: V3,
    },
    Sphere {
        radius: f32,
    },
    /// Total height includes both hemispherical ends. The long axis is Y.
    Capsule {
        radius: f32,
        height: f32,
    },
}

impl ColliderPart {
    pub(crate) fn is_valid(&self) -> bool {
        let positive = |v: f32| v.is_finite() && v > 0.;
        let norm_squared = self.rotation.iter().map(|v| v * v).sum::<f32>();
        self.position.iter().all(|v| v.is_finite())
            && (norm_squared - 1.).abs() <= 0.002
            && match self.geometry {
                ColliderGeometry::Box { size } => size.into_iter().all(positive),
                ColliderGeometry::Sphere { radius } => positive(radius),
                ColliderGeometry::Capsule { radius, height } => {
                    positive(radius) && positive(height) && height >= 2. * radius
                }
            }
    }

    pub(crate) fn scale_by(&mut self, scale: f32) {
        for v in &mut self.position {
            *v *= scale;
        }
        match &mut self.geometry {
            ColliderGeometry::Box { size } => {
                for v in size {
                    *v *= scale;
                }
            }
            ColliderGeometry::Sphere { radius } => *radius *= scale,
            ColliderGeometry::Capsule { radius, height } => {
                *radius *= scale;
                *height *= scale;
            }
        }
    }
}
