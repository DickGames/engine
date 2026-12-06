use super::asset::{Primitive, Vertex};
use glam::Vec3;
fn v(p: Vec3, n: Vec3, uv: [f32; 2]) -> Vertex {
    Vertex {
        position: p.to_array(),
        normal: n.to_array(),
        uv,
        atlas_uv:[-1.;2],
        color: [1.; 4],
        weights: [0.; 4],
        joints: [0; 4],
    }
}
pub fn cube() -> Primitive {
    let mut vertices = Vec::new();
    let mut indices = Vec::new();
    for (n, u, t) in [
        (Vec3::X, -Vec3::Z, Vec3::Y),
        (-Vec3::X, Vec3::Z, Vec3::Y),
        (Vec3::Y, Vec3::X, -Vec3::Z),
        (-Vec3::Y, Vec3::X, Vec3::Z),
        (Vec3::Z, Vec3::X, Vec3::Y),
        (-Vec3::Z, -Vec3::X, Vec3::Y),
    ] {
        let a = vertices.len() as u32;
        for (x, y) in [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)] {
            vertices.push(v(
                (n + u * x + t * y) * 0.5,
                n,
                [(x + 1.) * 0.5, (1. - y) * 0.5],
            ));
        }
        indices.extend([a, a + 1, a + 2, a, a + 2, a + 3]);
    }
    Primitive {
        vertices,
        indices,
        material: 0,
    }
}
pub fn sphere() -> Primitive {
    const R: u32 = 16;
    const C: u32 = 24;
    let mut vertices = Vec::new();
    let mut indices = Vec::new();
    for row in 0..=R {
        let a = row as f32 / R as f32 * std::f32::consts::PI;
        for col in 0..=C {
            let b = col as f32 / C as f32 * std::f32::consts::TAU;
            let n = Vec3::new(a.sin() * b.cos(), a.cos(), a.sin() * b.sin());
            vertices.push(v(
                n * 0.5,
                n,
                [col as f32 / C as f32, row as f32 / R as f32],
            ));
            if row < R && col < C {
                let i = row * (C + 1) + col;
                indices.extend([i, i + 1, i + C + 1, i + 1, i + C + 2, i + C + 1]);
            }
        }
    }
    Primitive {
        vertices,
        indices,
        material: 0,
    }
}
