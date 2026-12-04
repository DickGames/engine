use super::*;

#[derive(Default)]
pub(super) struct Compact {
    jobs: Vec<usize>,
    output: Option<Buffer>,
    plan: Option<Buffer>,
    group: Option<BindGroup>,
}
impl Compact {
    pub(super) fn scratch_bytes(&self) -> u64 {
        self.output.iter().chain(&self.plan).map(Buffer::size).sum()
    }

    pub(super) fn clear(&mut self) {
        self.jobs.clear();
        self.group = None;
    }
    pub(super) fn prepare(
        &mut self,
        h: &Inputs<'_>,
        bindings: &mut [Binding],
        local: bool,
    ) -> bool {
        self.jobs
            .extend(bindings.iter().enumerate().filter_map(|(i, b)| {
                (!b.early && b.local == local && b.queries.len() > 1).then_some(i)
            }));
        let n = self.jobs.len() as u32;
        if n == 0 {
            return true;
        }
        let first = &bindings[self.jobs[0]];
        let (src, usage) = if local {
            (&first.index, BufferUsages::INDEX)
        } else {
            (&first.instance, BufferUsages::VERTEX)
        };
        let mut words = vec![0u32; 11 * n as usize];
        let slot = usize::from(!local);
        for (i, &id) in self.jobs.iter().enumerate() {
            let b = &bindings[id];
            let range = if local { &b.indices } else { &b.instances };
            let stride = (range.end - range.start) as u32 / 4 / b.counts[slot];
            words[5 * i + 1 - slot] = b.counts[1 - slot];
            let header = 5 * n as usize + 6 * i;
            let lengths = words.len() as u32;
            words[header..header + 6].copy_from_slice(&[
                b.queries.start,
                b.queries.end,
                range.start as u32 / 4,
                stride,
                slot as u32,
                lengths,
            ]);
            words.extend(
                h.queries[b.queries.start as usize..b.queries.end as usize]
                    .iter()
                    .map(|q| q.args[slot]),
            );
        }
        let size = words.len() as u64 * 4;
        let limit = u64::from(h.device.limits().max_storage_buffer_binding_size);
        if n > 65535 || src.size() > limit || size.next_power_of_two() > limit {
            return false;
        }
        let output = ensure(
            h.device,
            &mut self.output,
            src.size(),
            usage | BufferUsages::COPY_SRC,
        );
        let plan = ensure(
            h.device,
            &mut self.plan,
            size.next_power_of_two(),
            BufferUsages::INDIRECT | BufferUsages::COPY_DST | BufferUsages::COPY_SRC,
        );
        h.queue.write_buffer(plan, 0, bytemuck::cast_slice(&words));
        let entries = [h.visibility, src, output, plan]
            .into_iter()
            .enumerate()
            .map(|(i, b)| BindGroupEntry {
                binding: i as u32,
                resource: b.as_entire_binding(),
            })
            .collect::<Vec<_>>();
        self.group = Some(h.device.create_bind_group(&BindGroupDescriptor {
            label: Some("Visible geometry streams"),
            layout: &h.pipeline.get_bind_group_layout(0),
            entries: &entries,
        }));
        for (i, &id) in self.jobs.iter().enumerate() {
            let b = &mut bindings[id];
            if local {
                b.index = output.clone()
            } else {
                b.instance = output.clone()
            }
            b.indirect = Some((plan.clone(), 20 * i as u64));
        }
        true
    }
    pub(super) fn encode(&self, p: &mut ComputePass<'_>) {
        if let Some(group) = &self.group {
            p.set_bind_group(0, group, &[]);
            p.dispatch_workgroups(
                self.jobs.len() as u32,
                if self.jobs.len() < 32 { 8 } else { 1 },
                1,
            );
        }
    }
}
pub(super) struct Inputs<'a> {
    pub device: &'a Device,
    pub queue: &'a Queue,
    pub pipeline: &'a ComputePipeline,
    pub visibility: &'a Buffer,
    pub queries: &'a [Query],
}
fn ensure<'a>(
    d: &Device,
    slot: &'a mut Option<Buffer>,
    size: u64,
    usage: BufferUsages,
) -> &'a Buffer {
    if slot
        .as_ref()
        .is_none_or(|b| b.size() < size || b.size() > size.saturating_mul(4).max(262144))
    {
        *slot = Some(buffer(
            d,
            "Hi-Z compacted geometry",
            size,
            usage | BufferUsages::STORAGE,
        ));
    }
    slot.as_ref().unwrap()
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;
    use wgpu::util::DeviceExt;

    #[test]
    #[ignore = "requires a compute-capable GPU"]
    fn gpu_compacts_indices_and_instances_without_losing_order() {
        let crate::gpu::GraphicsDevice {
            adapter,
            device,
            queue,
            ..
        } = pollster::block_on(crate::gpu::GraphicsDevice::open_with_hiz(
            &Instance::default(),
            None,
            PowerPreference::LowPower,
        ))
        .unwrap();
        let mut h = HiZ::new(&adapter, &device).unwrap();
        assert!(h.begin(Mat4::IDENTITY, &[([-0.85, -0.85, 0.2], [0.85, 0.85, 0.3])]));
        let data = (0..256u32).collect::<Vec<_>>();
        let src = device.create_buffer_init(&util::BufferInitDescriptor {
            label: None,
            contents: bytemuck::cast_slice(&data),
            usage: BufferUsages::STORAGE | BufferUsages::INDEX | BufferUsages::VERTEX,
        });
        let hidden = Some((Vec3::new(-0.1, -0.1, 0.8), Vec3::new(0.1, 0.1, 0.9)));
        // One rejected middle span of a different length in each batch.
        h.push_batch(
            true,
            [12, 1],
            (&src, 0..4),
            (&src, 0..56),
            (&src, 8..56, IndexFormat::Uint32),
            [(None, 3), (hidden, 6), (None, 3)].into_iter(),
        );
        h.push_batch(
            false,
            [3, 4],
            (&src, 0..4),
            (&src, 56..280),
            (&src, 0..12, IndexFormat::Uint32),
            [(None, 1), (hidden, 2), (None, 1)].into_iter(),
        );
        // Independent batch in the same output, entirely rejected.
        h.push_batch(
            true,
            [6, 1],
            (&src, 0..4),
            (&src, 0..56),
            (&src, 56..80, IndexFormat::Uint32),
            [(hidden, 3), (hidden, 3)].into_iter(),
        );
        let mut enc = device.create_command_encoder(&Default::default());
        assert!(h.encode(&queue, &mut enc, Mat4::IDENTITY));
        let read = buffer(
            &device,
            "Compaction test",
            196,
            BufferUsages::COPY_DST | BufferUsages::MAP_READ,
        );
        for (i, b) in h.bindings.iter().enumerate() {
            let (args, offset) = b.indirect.as_ref().unwrap();
            enc.copy_buffer_to_buffer(args, *offset, &read, i as u64 * 20, 20);
        }
        enc.copy_buffer_to_buffer(&h.bindings[0].index, 8, &read, 60, 24);
        enc.copy_buffer_to_buffer(&h.bindings[1].instance, 56, &read, 84, 112);
        queue.submit([enc.finish()]);
        read.map_async(MapMode::Read, .., |r| r.unwrap());
        device.poll(PollType::Wait).unwrap();
        let bytes = read.get_mapped_range(..);
        let result: &[u32] = bytemuck::cast_slice(&bytes);
        assert_eq!(
            &result[..15],
            &[6, 1, 0, 0, 0, 3, 2, 0, 0, 0, 0, 1, 0, 0, 0]
        );
        assert_eq!(&result[15..21], &[2, 3, 4, 11, 12, 13]);
        assert_eq!(&result[21..35], &data[14..28]);
        assert_eq!(&result[35..], &data[56..70]);
    }
}
