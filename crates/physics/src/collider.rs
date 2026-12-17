//! Explicit collision geometry in body-local metres.
use crate::V3;
use glam::Vec3;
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
#[serde(tag = "shape", rename_all = "snake_case", deny_unknown_fields)]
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
    /// Convex hull computed from body-local vertices. Requires non-coplanar volume.
    ConvexHull {
        vertices: Vec<V3>,
    },
    /// Indexed triangle mesh in body-local metres. Fixed or kinematic bodies only.
    TriangleMesh {
        vertices: Vec<V3>,
        triangles: Vec<[u32; 3]>,
    },
}

fn finite_vertices(vertices: &[V3]) -> bool {
    vertices.iter().all(|v| v.iter().all(|c| c.is_finite()))
}

fn valid_convex_hull(vertices: &[V3]) -> bool {
    if vertices.len() < 4 || !finite_vertices(vertices) {
        return false;
    }
    let v0 = Vec3::from(vertices[0]);
    let mut best_e1 = Vec3::ZERO;
    let mut best_d1_sq = 0.0_f32;
    for &v in &vertices[1..] {
        let e = Vec3::from(v) - v0;
        let d_sq = e.length_squared();
        if !d_sq.is_finite() {
            return false;
        }
        if d_sq > best_d1_sq {
            best_d1_sq = d_sq;
            best_e1 = e;
        }
    }
    let d1 = best_d1_sq.sqrt();
    if !d1.is_finite() || d1 <= 1e-6 {
        return false;
    }
    let dir1 = best_e1 / d1;
    let mut best_n = Vec3::ZERO;
    let mut best_d2_sq = 0.0_f32;
    for &v in &vertices[1..] {
        let n = dir1.cross(Vec3::from(v) - v0);
        let d_sq = n.length_squared();
        if !d_sq.is_finite() {
            return false;
        }
        if d_sq > best_d2_sq {
            best_d2_sq = d_sq;
            best_n = n;
        }
    }
    let d2 = best_d2_sq.sqrt();
    if !d2.is_finite() || d2 <= 1e-6 {
        return false;
    }
    let normal = best_n / d2;
    let mut best_d3 = 0.0_f32;
    for &v in &vertices[1..] {
        let h = (Vec3::from(v) - v0).dot(normal).abs();
        if !h.is_finite() {
            return false;
        }
        if h > best_d3 {
            best_d3 = h;
        }
    }
    best_d3 > 1e-6 && (d1 * d2 * best_d3).is_finite()
}

fn valid_triangle_mesh(vertices: &[V3], triangles: &[[u32; 3]]) -> bool {
    if vertices.len() < 3 || triangles.is_empty() || !finite_vertices(vertices) {
        return false;
    }
    let count = vertices.len();
    for &[a, b, c] in triangles {
        if a == b || b == c || c == a {
            return false;
        }
        let (ia, ib, ic) = (a as usize, b as usize, c as usize);
        if ia >= count || ib >= count || ic >= count {
            return false;
        }
        let va = Vec3::from(vertices[ia]);
        let vb = Vec3::from(vertices[ib]);
        let vc = Vec3::from(vertices[ic]);
        let area_sq = (vb - va).cross(vc - va).length_squared();
        if !area_sq.is_finite() || area_sq <= 1e-14 {
            return false;
        }
    }
    true
}

impl ColliderGeometry {
    pub fn supports_dynamic(&self) -> bool {
        !matches!(self, Self::TriangleMesh { .. })
    }
}

impl ColliderPart {
    pub fn supports_dynamic(&self) -> bool {
        self.geometry.supports_dynamic()
    }

    pub fn is_valid(&self) -> bool {
        let positive = |v: f32| v.is_finite() && v > 0.;
        let norm_squared = self.rotation.iter().map(|v| v * v).sum::<f32>();
        self.position.iter().all(|v| v.is_finite())
            && (norm_squared - 1.).abs() <= 0.002
            && match &self.geometry {
                ColliderGeometry::Box { size } => size.iter().copied().all(positive),
                ColliderGeometry::Sphere { radius } => positive(*radius),
                ColliderGeometry::Capsule { radius, height } => {
                    positive(*radius) && positive(*height) && *height >= 2. * *radius
                }
                ColliderGeometry::ConvexHull { vertices } => valid_convex_hull(vertices),
                ColliderGeometry::TriangleMesh {
                    vertices,
                    triangles,
                } => valid_triangle_mesh(vertices, triangles),
            }
    }

    pub fn scale_by(&mut self, scale: f32) {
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
            ColliderGeometry::ConvexHull { vertices }
            | ColliderGeometry::TriangleMesh { vertices, .. } => {
                for vertex in vertices {
                    for c in vertex {
                        *c *= scale;
                    }
                }
            }
        }
    }
}
