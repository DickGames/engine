//! Static geometry for indexed, instanced draws. Positions and affine transforms
//! stay full precision so neighbouring batches agree on shared world edges.
//! Vertex fetch expands normalized normals and half colours to ordinary WGSL
//! floats, including on WebGL2. No shader-f16 or optional GPU feature is needed.
use bytemuck::{Pod, Zeroable};
use half::f16;

#[derive(Clone, Copy, Debug, Pod, Zeroable)]
#[repr(C)]
pub struct Vertex {
    pub pos: [f32; 3],
    pub normal: [f32; 3],
    pub color: [f32; 3],
    /// Material channel. Half floats represent all integer IDs through 2048.
    pub surface: f32,
    pub finish: [f32; 2],
}

#[derive(Clone, Copy, Debug, Pod, Zeroable, PartialEq, Eq, Hash)]
#[repr(C)]
pub struct PackedVertex {
    pos: [u32; 3],
    normal: [i16; 4],
    color_surface: [u16; 4],
    finish: [u16; 2],
}

impl PackedVertex {
    pub(crate) fn section(mut self, id: u16) -> Self {
        self.normal[3] = i16::try_from(id).expect("section must fit positive snorm16");
        self
    }
}

fn half_bits(value: f32) -> u16 {
    f16::from_f32(value).to_bits()
}

impl Vertex {
    /// Input normals should be unit length. Colour and finish may be signed
    /// or exceed one, but must fit the finite binary16 range.
    pub fn pack(self) -> PackedVertex {
        let [x, y, z] = self
            .normal
            .map(|v| (v.clamp(-1., 1.) * 32767.).round() as i16);
        let [r, g, b] = self.color;
        PackedVertex {
            pos: self.pos.map(f32::to_bits),
            normal: [x, y, z, 0],
            color_surface: [r, g, b, self.surface].map(half_bits),
            finish: self.finish.map(half_bits),
        }
    }
}

#[derive(Clone, Copy, Debug, Pod, Zeroable)]
#[repr(C)]
pub struct PackedInstance {
    affine: [[f32; 3]; 4],
    tint: [u16; 4],
}

/// Pack three basis columns, translation and RGBA tint (or RGB + material
/// override). The homogeneous row of the affine transform is implicit.
pub fn pack_instance([x, y, z, p, tint]: [[f32; 4]; 5]) -> PackedInstance {
    PackedInstance {
        affine: [x, y, z, p].map(|[a, b, c, _]| [a, b, c]),
        tint: tint.map(half_bits),
    }
}

/// Vertex locations 0,1,2,5 are position, normal, colour + surface, finish.
/// Instance locations 8–12 are the three axes, translation and tint.
pub fn layouts() -> [wgpu::VertexBufferLayout<'static>; 2] {
    const V: [wgpu::VertexAttribute; 4] =
        wgpu::vertex_attr_array![0=>Float32x3,1=>Snorm16x4,2=>Float16x4,5=>Float16x2];
    const I: [wgpu::VertexAttribute; 5] = wgpu::vertex_attr_array![8=>Float32x3,9=>Float32x3,10=>Float32x3,11=>Float32x3,12=>Float16x4];
    [
        wgpu::VertexBufferLayout {
            array_stride: std::mem::size_of::<PackedVertex>() as u64,
            step_mode: wgpu::VertexStepMode::Vertex,
            attributes: &V,
        },
        wgpu::VertexBufferLayout {
            array_stride: std::mem::size_of::<PackedInstance>() as u64,
            step_mode: wgpu::VertexStepMode::Instance,
            attributes: &I,
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn layout_matches_buffers() {
        let [v, i] = layouts();
        assert_eq!((v.array_stride, i.array_stride), (32, 56));
        assert_eq!(
            v.attributes.iter().map(|a| a.offset).collect::<Vec<_>>(),
            [0, 12, 20, 28]
        );
        assert_eq!(
            i.attributes.iter().map(|a| a.offset).collect::<Vec<_>>(),
            [0, 12, 24, 36, 48]
        );
    }
    #[test]
    fn preserves_seams_normals_hdr_and_material_ids() {
        let src = Vertex {
            pos: [238.00012, -0.00005, 7.9],
            normal: [-0.6, 0.8, 0.],
            color: [-0.25, 1.75, 0.173],
            surface: 113.,
            finish: [0.36, 0.8],
        };
        let v = src.pack();
        assert_eq!(v.pos.map(f32::from_bits), src.pos);
        for (n, m) in src.normal.iter().zip(v.normal) {
            assert!((n - m as f32 / 32767.).abs() < 0.000016)
        }
        let unpack = |x| f16::from_bits(x).to_f32();
        for (a, b) in [-0.25, 1.75, 0.173, 113., 0.36, 0.8]
            .into_iter()
            .zip(v.color_surface.into_iter().chain(v.finish).map(unpack))
        {
            assert!((a - b).abs() < 0.00025);
        }
        let p = pack_instance([
            [1., 0., 0., 0.],
            [0., 1., 0., 0.],
            [0., 0., 1., 0.],
            [238.00012, -0.00005, 7.9, 1.],
            [1., 1., 1., -1.],
        ]);
        assert_eq!(p.affine[3], src.pos);
        assert_eq!(p.tint.map(unpack), [1., 1., 1., -1.]);
    }
}
