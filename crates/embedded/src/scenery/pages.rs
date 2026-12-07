//! Streamed maps share vertex buffers. Slots stay fixed until eviction so the
//! cluster tree can bake absolute indices once, even on WebGL without baseVertex.
use super::*;
use wgpu::{Buffer, BufferUsages};

const PAGE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug)]
pub(super) struct Slot {
    pub page: u64,
    pub range: Range<u64>,
}

#[derive(Default)]
struct Free(Vec<Range<u64>>);
impl Free {
    fn take(&mut self, bytes: u64) -> Option<Range<u64>> {
        let i = self.0.iter().position(|r| r.end - r.start >= bytes)?;
        let start = self.0[i].start;
        self.0[i].start += bytes;
        if self.0[i].is_empty() {
            self.0.remove(i);
        }
        Some(start..start + bytes)
    }
    fn release(&mut self, mut range: Range<u64>) {
        let i = self.0.partition_point(|r| r.start < range.start);
        if self.0.get(i).is_some_and(|r| r.start == range.end) {
            range.end = self.0.remove(i).end;
        }
        if i > 0 && self.0[i - 1].end == range.start {
            self.0[i - 1].end = range.end;
        } else {
            self.0.insert(i, range);
        }
    }
}

#[derive(Default)]
pub(super) struct Pool {
    next: u64,
    pages: BTreeMap<u64, (Buffer, Free)>,
}
impl Pool {
    pub fn bytes(&self) -> u64 {
        self.pages.len() as u64 * PAGE_BYTES
    }
    pub fn reserve(&mut self, device: &wgpu::Device, bytes: u64) -> Option<(Slot, Buffer)> {
        // Empty maps and oversized maps keep the exact-size standalone path.
        if bytes == 0 || bytes > PAGE_BYTES || PAGE_BYTES > device.limits().max_buffer_size {
            return None;
        }
        for (&page, (buffer, free)) in &mut self.pages {
            if let Some(range) = free.take(bytes) {
                return Some((Slot { page, range }, buffer.clone()));
            }
        }
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Streamed scenery vertex page"),
            size: PAGE_BYTES,
            usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
            mapped_at_creation: false,
        });
        let page = self.next;
        self.next += 1;
        let mut free = Free::default();
        if bytes < PAGE_BYTES {
            free.0.push(bytes..PAGE_BYTES);
        }
        self.pages.insert(page, (buffer.clone(), free));
        Some((
            Slot {
                page,
                range: 0..bytes,
            },
            buffer,
        ))
    }
    pub fn release(&mut self, slot: Slot) {
        let free = &mut self.pages.get_mut(&slot.page).unwrap().1;
        free.release(slot.range);
        if free.0.len() == 1 && free.0[0] == (0..PAGE_BYTES) {
            self.pages.remove(&slot.page);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fragmented_slots_coalesce_both_neighbours_without_moving_live_maps() {
        let mut free = Free::default();
        free.release(0..128);
        let a = free.take(32).unwrap();
        let b = free.take(32).unwrap();
        let c = free.take(32).unwrap();
        free.release(a);
        free.release(c);
        assert_eq!(free.take(96), None);
        assert_eq!(free.take(32), Some(0..32));
        free.release(0..32);
        free.release(b);
        assert_eq!(free.take(128), Some(0..128));
        assert!(free.0.is_empty());
    }

    fn triangle(surface: f32) -> [Vertex; 3] {
        [[0., 0., 0.], [1., 0., 0.], [0., 1., 0.]].map(|pos| Vertex {
            pos,
            normal: [0., 0., 1.],
            color: [1.; 3],
            surface,
            finish: [0.4, 0.1],
        })
    }

    #[test]
    fn templates_ignore_only_redundant_material_and_signed_zero() {
        let mut a = Batch::default();
        a.v.extend(triangle(1.));
        let mut b = Batch::default();
        b.v.extend(triangle(2.));
        b.v[0].pos[0] = -0.;
        let mut placement = UNIT;
        placement[4][3] = 5.;
        a.instances.push(placement);
        b.instances.push(placement);
        assert_eq!(a.packed(Primitive::Box), b.packed(Primitive::Box));
        assert_ne!(a.packed(Primitive::Mesh), b.packed(Primitive::Mesh));
        b.v[0].finish[0] = 0.7;
        assert_ne!(a.packed(Primitive::Box), b.packed(Primitive::Box));
        b.v[0].finish[0] = 0.4;
        a.instances.push(UNIT);
        b.instances.push(UNIT);
        assert_ne!(a.packed(Primitive::Box), b.packed(Primitive::Box));
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    #[ignore = "requires a graphics adapter"]
    fn permanent_pages_share_draws_and_survive_district_replacement() {
        let crate::gpu::GraphicsDevice { device, queue, .. } =
            pollster::block_on(crate::gpu::GraphicsDevice::open(
                &wgpu::Instance::default(),
                None,
                wgpu::PowerPreference::LowPower,
            ))
            .unwrap();
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: None,
            source: wgpu::ShaderSource::Wgsl(
                "@vertex fn vs()->@builtin(position) vec4f{return vec4f(0.,0.,0.,1.);}".into(),
            ),
        });
        let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: None,
            layout: None,
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("vs"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: None,
            primitive: Default::default(),
            depth_stencil: Some(wgpu::DepthStencilState {
                format: wgpu::TextureFormat::Depth32Float,
                depth_write_enabled: true,
                depth_compare: wgpu::CompareFunction::Less,
                stencil: Default::default(),
                bias: Default::default(),
            }),
            multisample: Default::default(),
            multiview: None,
            cache: None,
        });
        let mut scene =
            Scene::with_optional_mirror(&device, Builder::default(), pipeline, None, vec![]);
        let build = |x, n| {
            let mut b = Builder::default();
            b.add(
                CellKey {
                    layer: 0,
                    x,
                    z: 0,
                    always_visible: false,
                },
                Primitive::Mesh,
                &triangle(1.).repeat(n),
            );
            b
        };
        let check = |scene: &mut Scene, triangles, districts, draws| {
            scene.select(Mat4::IDENTITY, Vec3::ZERO, 720);
            scene.submit(&queue, None, None, Mat4::IDENTITY, Vec3::ZERO, 0);
            assert_eq!(
                (scene.stats[0], scene.stats[3], scene.stats[7]),
                (triangles, districts, draws)
            );
            queue.submit([]);
        };
        scene.insert_base_page(&queue, 0, build(0, 1));
        scene.insert_base_page(&queue, 1, build(1, 1));
        scene.insert_base_page(&queue, 1, build(1, 1)); // retry
        assert_eq!(scene.base_pages().collect::<Vec<_>>(), [0, 1]);
        assert!(scene.chunk(0).is_none());
        check(&mut scene, 2, 0, 1);
        let revision = scene.revision();
        check(&mut scene, 2, 0, 1);
        assert_eq!(scene.cache_stats(), [1, 1, 1]);
        assert_eq!(scene.revision(), revision);
        #[cfg(feature = "baking")]
        {
            assert!(scene.plan_detail(Mat4::IDENTITY, 128).is_empty());
            assert!(!scene.needs_detail_plan(Mat4::IDENTITY, 128));
            assert!(scene.needs_detail_plan(Mat4::IDENTITY, 256));
        }
        scene.quality = 0.8;
        check(&mut scene, 2, 0, 1);
        assert_eq!(scene.cache_stats(), [1, 1, 2]);
        assert_ne!(scene.revision(), revision);
        #[cfg(feature = "baking")]
        assert!(scene.needs_detail_plan(Mat4::IDENTITY, 128));
        scene.insert_pooled(&queue, 0, build(0, 3));
        check(&mut scene, 4, 1, 1);
        assert!(scene.remove(0));
        assert!(!scene.remove(0));
        check(&mut scene, 2, 0, 1);
        scene.insert_pooled(&queue, 1, build(0, 3));
        scene.replace_base(Builder::default());
        assert_eq!(scene.base_pages().count(), 0);
        check(&mut scene, 3, 1, 1);
        assert!(scene.remove(1));
        assert_eq!(scene.pages.bytes(), 0);

        let mut animated = build(1, 2);
        animated.mark_dynamic(CellKey {
            layer: 0,
            x: 1,
            z: 0,
            always_visible: false,
        });
        scene.insert_base_page(&queue, 0, build(0, 1));
        scene.insert_base_page(&queue, 1, animated);
        for _ in 0..2 {
            scene.select(Mat4::IDENTITY, Vec3::ZERO, 720);
            scene.submit(&queue, None, None, Mat4::IDENTITY, Vec3::ZERO, 0);
            let work = scene.main_work();
            assert_eq!((work.static_triangles, work.dynamic_triangles), (1, 2));
            assert_eq!(work.static_draws + work.dynamic_draws, scene.stats[7]);
            assert!(work.dynamic_draws > 0);
            scene.select(Mat4::IDENTITY, Vec3::ZERO, 720);
            scene.submit(&queue, None, None, Mat4::IDENTITY, Vec3::ZERO, 3);
            assert_eq!(scene.stats[0], 1);
            scene.submit(&queue, None, None, Mat4::IDENTITY, Vec3::ZERO, 4);
            assert_eq!(scene.stats[0], 3);
            assert_eq!(scene.main_work(), work);
            queue.submit([]);
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    #[ignore = "requires a graphics adapter"]
    fn pooled_maps_share_draw_and_keep_absolute_indices_after_eviction() {
        let crate::gpu::GraphicsDevice { device, queue, .. } =
            pollster::block_on(crate::gpu::GraphicsDevice::open(
                &wgpu::Instance::default(),
                None,
                wgpu::PowerPreference::LowPower,
            ))
            .unwrap();
        let mut pool = Pool::default();
        let mut templates = Templates::new();
        let mut upload = |pool: &mut Pool, x| {
            let mut builder = Builder::default();
            builder.add(
                CellKey {
                    layer: 0,
                    x,
                    z: 0,
                    always_visible: false,
                },
                Primitive::Mesh,
                &triangle(x as f32),
            );
            builder.upload(&device, &mut templates, Some((pool, &queue)))
        };
        let a = upload(&mut pool, 1);
        let b = upload(&mut pool, 2);
        assert_eq!(pool.bytes(), PAGE_BYTES);
        assert_eq!(a.vertex_bytes(), 96);
        assert_eq!(a.local, b.local);
        pool.release(a.slot.unwrap());
        let c = upload(&mut pool, 3);
        assert_eq!(c.slot.as_ref().unwrap().range.start, 0);
        let mut scratch = batches::Scratch::default();
        let mut streams = batches::Streams::default();
        for _ in 0..3 {
            let mut list = batches::List::new(&mut scratch);
            for (map, expected) in [(&b, [3, 4, 5]), (&c, [0, 1, 2])] {
                let geometry = &map.groups[0].cells[0].draws[0].geometry;
                list.mesh(&map.local, None, false, |out| {
                    let start = out.len();
                    map.append_indices(geometry, out, None);
                    assert_eq!(out[start..], expected);
                });
            }
            assert_eq!(
                list.prepare(&device, &queue, &mut streams, &mut scratch, false),
                1
            );
            assert_eq!(streams.work.static_triangles, 2);
        }
        assert!(scratch.bytes() > 0);
        queue.submit([]);
        pool.release(b.slot.unwrap());
        pool.release(c.slot.unwrap());
        assert_eq!(pool.bytes(), 0);
    }
}
