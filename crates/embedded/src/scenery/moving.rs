//! Repeated, moving section geometry. Immutable triangles and one reusable
//! instance buffer, independent of page residency, picking and static caches.
use super::*;
use crate::packed::{PackedInstance, PackedVertex};

pub struct MovingMesh {
    vertices: wgpu::Buffer,
    instances: wgpu::Buffer,
    vertex_count: u32,
    count: u32,
    capacity: usize,
}
fn flatten(builder: Builder) -> Vec<PackedVertex> {
    let mut vertices = Vec::new();
    for (_, cell) in builder.cells {
        for (kind, batch) in cell.primitives {
            assert!(
                kind == Primitive::Mesh && batch.instances == [UNIT],
                "expected untransformed triangles"
            );
            let v = batch.packed(kind);
            vertices.extend(batch.i.iter().map(|&i| v[i as usize]));
        }
    }
    vertices
}
impl MovingMesh {
    /// Build from untransformed triangle lists (no proxies). Draw instances
    /// after restoring the opaque layer with the scene pipeline bound.
    pub fn new(device: &wgpu::Device, geometry: Builder, capacity: usize) -> Self {
        let data = flatten(geometry);
        assert!(!data.is_empty() && capacity > 0);
        let vertices = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
            label: Some("moving geometry"),
            contents: bytemuck::cast_slice(&data),
            usage: wgpu::BufferUsages::VERTEX,
        });
        let instances = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("moving instances"),
            size: (capacity * std::mem::size_of::<PackedInstance>()) as u64,
            usage: wgpu::BufferUsages::VERTEX | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        Self {
            vertices,
            instances,
            vertex_count: data.len() as u32,
            count: 0,
            capacity,
        }
    }
    pub fn update(&mut self, queue: &wgpu::Queue, items: &[PackedInstance]) {
        assert!(items.len() <= self.capacity);
        self.count = items.len() as u32;
        if !items.is_empty() {
            queue.write_buffer(&self.instances, 0, bytemuck::cast_slice(items));
        }
    }
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>) {
        if self.count == 0 {
            return;
        }
        pass.set_vertex_buffer(0, self.vertices.slice(..));
        pass.set_vertex_buffer(1, self.instances.slice(..));
        pass.draw(0..self.vertex_count, 0..self.count);
    }
}
#[test]
fn moving_box_retains_faces() {
    let mut b = Builder::default();
    b.section_box(
        CellKey {
            layer: 0,
            x: 0,
            z: 0,
            always_visible: true,
        },
        [0.; 3],
        [1., 0.],
        [1.; 3],
        [1.; 3],
        0.,
        7,
        &mut Vec::new(),
    );
    assert_eq!(flatten(b).len(), 36);
}
