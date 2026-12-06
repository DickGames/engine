use super::*;
// Mesh topology avoids assumptions about the template used by offline box exporters.
impl Builder {
    /// Add a rigid upright box. Dimensions are full local XYZ lengths. The
    /// horizontal axis gives the direction of local X in the world XZ plane.
    pub fn upright_box(
        &mut self,
        key: CellKey,
        center: [f32; 3],
        axis: [f32; 2],
        size: [f32; 3],
        color: [f32; 3],
        surface: f32,
    ) -> bool {
        self.section_box(key, center, axis, size, color, surface, 0, &mut Vec::new())
    }
    /// Emit the same box into the renderer and the camera query source.
    pub fn section_box(
        &mut self,
        key: CellKey,
        center: [f32; 3],
        axis: [f32; 2],
        size: [f32; 3],
        color: [f32; 3],
        surface: f32,
        id: u16,
        faces: &mut Vec<(u32, [[f32; 3]; 3])>,
    ) -> bool {
        let Some(x) = Vec3::new(axis[0], 0., axis[1]).try_normalize() else {
            return false;
        };
        let c = Vec3::from(center);
        if !c.is_finite()
            || !size.iter().all(|n| n.is_finite() && *n > 0.)
            || !Vec3::from(color).is_finite()
            || !surface.is_finite()
        {
            return false;
        }
        let axes = [x, Vec3::Y, x.cross(Vec3::Y)];
        let half: [Vec3; 3] = std::array::from_fn(|i| axes[i] * size[i] * 0.5);
        let mut vertices = Vec::with_capacity(36);
        for i in 0..3 {
            for sign in [-1., 1.] {
                let p = c + half[i] * sign;
                let a = half[(i + 1) % 3] * sign;
                let b = half[(i + 2) % 3];
                for v in [
                    p - a - b,
                    p + a - b,
                    p + a + b,
                    p - a - b,
                    p + a + b,
                    p - a + b,
                ] {
                    vertices.push(Vertex {
                        pos: v.to_array(),
                        normal: (axes[i] * sign).to_array(),
                        color,
                        surface,
                        finish: [0., 0.],
                    });
                }
            }
        }
        self.add_sections(key, false, &vertices, &[id; 12]);
        faces.extend(
            vertices
                .chunks_exact(3)
                .map(|t| ((id as u32) << 16, [t[0].pos, t[1].pos, t[2].pos])),
        );
        true
    }
}
#[test]
fn upright() {
    let mut b = Builder::default();
    let k = CellKey {
        layer: 0,
        x: 0,
        z: 0,
        always_visible: false,
    };
    assert!(!b.upright_box(k, [0.; 3], [0.; 2], [1.; 3], [1.; 3], 0.));
    assert!(b.upright_box(k, [0.; 3], [0.6, 0.8], [1., 2., 3.], [1.; 3], 0.));
    b.prepare();
}
