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
    /// Emit a smooth 12×8 UV sphere into the renderer and the camera query source.
    /// Pole caps use fans so no triangle collapses at the poles.
    pub fn section_sphere(
        &mut self,
        key: CellKey,
        center: [f32; 3],
        radius: f32,
        color: [f32; 3],
        surface: f32,
        id: u16,
        faces: &mut Vec<(u32, [[f32; 3]; 3])>,
    ) -> bool {
        let c = Vec3::from(center);
        if !c.is_finite()
            || !radius.is_finite()
            || radius <= 0.
            || !Vec3::from(color).is_finite()
            || !surface.is_finite()
        {
            return false;
        }
        const SLICES: usize = 12;
        const STACKS: usize = 8;
        let point = |stack: usize, slice: usize| {
            let phi = stack as f32 / STACKS as f32 * std::f32::consts::PI;
            let theta = slice as f32 / SLICES as f32 * std::f32::consts::TAU;
            let n = Vec3::new(phi.sin() * theta.cos(), phi.cos(), phi.sin() * theta.sin());
            (c + n * radius, n)
        };
        let mut vertices = Vec::with_capacity((SLICES * (STACKS - 2) * 2 + SLICES * 2) * 3);
        let mut tri = |a: (Vec3, Vec3), b: (Vec3, Vec3), d: (Vec3, Vec3)| {
            for (p, n) in [a, b, d] {
                vertices.push(Vertex {
                    pos: p.to_array(),
                    normal: n.to_array(),
                    color,
                    surface,
                    finish: [0., 0.],
                });
            }
        };
        let north = (c + Vec3::Y * radius, Vec3::Y);
        for i in 0..SLICES {
            tri(north, point(1, i + 1), point(1, i));
        }
        for stack in 1..STACKS - 1 {
            for i in 0..SLICES {
                let p00 = point(stack, i);
                let p01 = point(stack, i + 1);
                let p10 = point(stack + 1, i);
                let p11 = point(stack + 1, i + 1);
                tri(p00, p01, p10);
                tri(p01, p11, p10);
            }
        }
        let south = (c - Vec3::Y * radius, -Vec3::Y);
        for i in 0..SLICES {
            tri(point(STACKS - 1, i), point(STACKS - 1, i + 1), south);
        }
        let n = vertices.len() / 3;
        self.add_sections(key, false, &vertices, &vec![id; n]);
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
#[test]
fn sphere_sections() {
    let mut b = Builder::default();
    let k = CellKey {
        layer: 0,
        x: 0,
        z: 0,
        always_visible: false,
    };
    let mut faces = Vec::new();
    assert!(!b.section_sphere(k, [0.; 3], 0., [1.; 3], 0., 1, &mut faces));
    assert!(!b.section_sphere(k, [f32::NAN; 3], 1., [1.; 3], 0., 1, &mut faces));
    assert!(b.section_sphere(k, [1., 2., 3.], 2., [1.; 3], 0.5, 7, &mut faces));
    assert_eq!(faces.len(), 168);
    let c = Vec3::new(1., 2., 3.);
    let tag = (7u32) << 16;
    for &(id, tri) in &faces {
        assert_eq!(id, tag);
        let a = Vec3::from(tri[0]);
        let b = Vec3::from(tri[1]);
        let d = Vec3::from(tri[2]);
        assert!((b - a).cross(d - a).dot((a + b + d) / 3. - c) > 0.);
    }
}
