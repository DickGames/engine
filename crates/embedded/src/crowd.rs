//! Batch modular characters by mesh. Append camera-hidden actors last so
//! the colour pass can use prefixes while shadow/reflection passes use all.
use crate::animation::{Rig, Transform};
use bytemuck::Zeroable;

pub use crate::animation::Pose;

#[derive(Default)]
struct Batch {
    poses: Vec<Pose>,
    uploaded: Vec<Pose>,
    part: Option<usize>,
}

/// Keeps only high-water scratch storage and the last pose inputs per mesh.
/// Invalidate after replacing a rig or its persistent GPU buffer.
pub struct Crowd<const B: usize, const J: usize> {
    batches: [Batch; B],
    visible: [usize; B],
    scratch: Vec<[Transform; J]>,
}
impl<const B: usize, const J: usize> Default for Crowd<B, J> {
    fn default() -> Self {
        Self {
            batches: std::array::from_fn(|_| Batch::default()),
            visible: [0; B],
            scratch: Vec::new(),
        }
    }
}
impl<const B: usize, const J: usize> Crowd<B, J> {
    pub fn begin(&mut self) {
        for b in &mut self.batches {
            b.poses.clear();
        }
        self.visible.fill(0);
    }
    pub fn invalidate(&mut self, slot: usize) {
        self.batches[slot].part = None;
    }
    pub fn counts(&self) -> ([usize; B], [usize; B]) {
        (
            std::array::from_fn(|i| self.batches[i].poses.len()),
            self.visible,
        )
    }
    /// Write all parts together or skip the entire actor on overflow.
    pub fn push<T: Copy, const N: usize>(
        &mut self,
        slots: &[usize],
        pose: Pose,
        instance: T,
        actors: &mut [[T; N]; B],
        visible: bool,
    ) -> bool {
        for (index, &i) in slots.iter().enumerate() {
            let Some(batch) = self.batches.get(i) else {
                return false;
            };
            if batch.poses.len() >= N
                || slots[..index].contains(&i)
                || (visible && self.visible[i] != batch.poses.len())
            {
                return false;
            }
        }
        for &i in slots {
            let batch = &mut self.batches[i];
            actors[i][batch.poses.len()] = instance;
            batch.poses.push(pose);
            self.visible[i] += usize::from(visible);
        }
        true
    }
    /// Each mesh has a persistent palette buffer. Reuse unchanged ranges even
    /// across frames where the mesh was absent. Return whether GPU data changed.
    pub fn upload(
        &mut self,
        slot: usize,
        part: usize,
        rig: &Rig<J>,
        write: impl FnOnce(&[u8]),
    ) -> bool {
        let batch = &mut self.batches[slot];
        if batch.poses.is_empty() || (batch.part == Some(part) && batch.uploaded == batch.poses) {
            return false;
        }
        self.scratch
            .resize(batch.poses.len(), [Transform::zeroed(); J]);
        let palette = &mut self.scratch[..];
        for (bones, p) in palette.iter_mut().zip(&batch.poses) {
            bones.fill(Transform::zeroed());
            rig.sample_part(part, *p, bones);
        }
        write(bytemuck::cast_slice(palette.as_flattened()));
        batch.uploaded.clone_from(&batch.poses);
        batch.part = Some(part);
        true
    }
}

/// Allocate one uniform block per mesh. Reject batches too large for the adapter.
#[cfg(feature = "gpu")]
pub fn palettes<const B: usize, const J: usize, const N: usize>(
    device: &wgpu::Device,
) -> Result<(wgpu::BindGroupLayout, [(wgpu::Buffer, wgpu::BindGroup); B]), String> {
    let size = std::mem::size_of::<[[Transform; J]; N]>() as u64;
    if size == 0 || size > u64::from(device.limits().max_uniform_buffer_binding_size) {
        return Err("Joint palette exceeds the uniform binding capacity".into());
    }
    let palette_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("Rigid joints"),
        entries: &[wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::VERTEX,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Uniform,
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        }],
    });
    let palettes = std::array::from_fn(|_| {
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Joint palettes"),
            size: size,
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: None,
            layout: &palette_layout,
            entries: &[wgpu::BindGroupEntry {
                binding: 0,
                resource: buffer.as_entire_binding(),
            }],
        });
        (buffer, group)
    });

    Ok((palette_layout, palettes))
}

#[cfg(feature = "gpu")]
pub struct MeshSet<'a, R> {
    pub resident: &'a wgpu::Buffer,
    pub ends: &'a [u32],
    pub parts: &'a std::collections::HashMap<usize, (wgpu::Buffer, u32, R)>,
    pub fallback: (usize, &'a wgpu::Buffer, u32),
    pub palettes: &'a [(wgpu::Buffer, wgpu::BindGroup)],
    pub group: u32,
}
#[cfg(feature = "gpu")]
impl<R> MeshSet<'_, R> {
    pub fn ready(&self, i: usize) -> bool {
        self.parts.contains_key(&i) || self.ends[i] != self.ends[i + 1]
    }
    pub fn draw(&self, pass: &mut wgpu::RenderPass<'_>, i: usize, count: u32) {
        let (buffer, vertices) = if i == self.fallback.0 {
            (self.fallback.1, 0..self.fallback.2)
        } else if let Some((buffer, n, _)) = self.parts.get(&i) {
            (buffer, 0..*n)
        } else {
            (self.resident, self.ends[i]..self.ends[i + 1])
        };
        pass.set_bind_group(self.group, &self.palettes[i].1, &[]);
        pass.set_vertex_buffer(0, buffer.slice(..));
        pass.draw(vertices, 0..count);
    }
    pub fn draw_all(&self, pass: &mut wgpu::RenderPass<'_>, counts: &[usize]) {
        for (i, &n) in counts.iter().enumerate() {
            if n > 0 {
                self.draw(pass, i, n as u32);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hidden_tail_and_overflow_keep_complete_outfits() {
        let mut crowd = Crowd::<3, 2>::default();
        let mut actors = [[0; 2]; 3];
        let pose = Pose::default();
        assert!(crowd.push(&[0, 1], pose, 1, &mut actors, true));
        assert!(crowd.push(&[0, 2], pose, 2, &mut actors, false));
        assert!(!crowd.push(&[1, 0], pose, 3, &mut actors, false));
        assert!(!crowd.push(&[2], pose, 4, &mut actors, true));
        assert_eq!(crowd.counts(), ([2, 1, 1], [1, 1, 0]));
        assert_eq!(actors[0], [1, 2]);
        crowd.begin();
        assert_eq!(crowd.counts(), ([0; 3], [0; 3]));
    }
}
