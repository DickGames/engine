//! Current-frame hierarchical Z from arbitrary raster depth and optional
//! authored opaque volumes. Requires compute and indexed indirect draws.
//! Visibility never depends on a previous camera image or readback. Authored
//! blockers must be closed and permanently opaque. Exclude moving or deforming
//! cells from static bounds tests.
mod adaptive;
mod compact;
mod depth;
mod seeds;
use bytemuck::{Pod, Zeroable};
use glam::{Mat4, Vec3};
use std::{
    ops::Range,
    sync::{Arc, Mutex},
};
use wgpu::*;

pub(crate) fn limits(adapter: &Adapter) -> Limits {
    let baseline = Limits::downlevel_webgl2_defaults().using_resolution(adapter.limits());
    let mut wanted = baseline.clone();
    wanted.max_storage_buffers_per_shader_stage = 4;
    wanted.max_storage_buffer_binding_size = 16 << 20;
    wanted.max_compute_invocations_per_workgroup = 64;
    wanted.max_compute_workgroup_size_x = 64;
    wanted.max_compute_workgroup_size_y = 8;
    wanted.max_compute_workgroup_size_z = 1;
    wanted.max_compute_workgroups_per_dimension = 65535;
    if adapter
        .get_downlevel_capabilities()
        .flags
        .contains(DownlevelFlags::COMPUTE_SHADERS | DownlevelFlags::INDIRECT_EXECUTION)
        && wanted.check_limits(&adapter.limits())
    {
        wanted
    } else {
        baseline
    }
}
#[derive(Clone, Copy, Pod, Zeroable)]
#[repr(C)]
struct Frame {
    view: [[f32; 4]; 4],
    counts: [u32; 4],
}
#[derive(Clone, Copy, Pod, Zeroable)]
#[repr(C)]
struct Query {
    lo: [f32; 4],
    hi: [f32; 4],
    args: [u32; 4],
}
type Solid = [[f32; 4]; 6];

fn project(inverse_transpose: Mat4, lo: Vec3, hi: Vec3) -> Option<Solid> {
    if !lo.cmplt(hi).all() || !lo.is_finite() || !hi.is_finite() {
        return None;
    }
    let mut planes = Solid::default();
    for (i, axis) in [Vec3::X, Vec3::Y, Vec3::Z].into_iter().enumerate() {
        for (j, plane) in [axis.extend(-lo[i]), (-axis).extend(hi[i])]
            .into_iter()
            .enumerate()
        {
            let p = inverse_transpose * plane;
            let p = p / p.abs().max_element();
            // A plane that excludes every clip-space corner excludes the box.
            if !p.is_finite() || p.x.abs() + p.y.abs() + p.z.max(0.) + p.w < 0. {
                return None;
            }
            planes[2 * i + j] = p.to_array();
        }
    }
    Some(planes)
}

#[derive(Clone)]
struct Binding {
    local: bool,
    counts: [u32; 2],
    queries: Range<u32>,
    early: bool,
    indirect: Option<(Buffer, u64)>,
    vertex: Buffer,
    vertices: Range<u64>,
    instance: Buffer,
    instances: Range<u64>,
    index: Buffer,
    indices: Range<u64>,
    format: IndexFormat,
}
struct Storage {
    solids: Buffer,
    queries: Buffer,
    commands: Buffer,
    group: BindGroup,
}
fn buffer(d: &Device, label: &str, size: u64, usage: BufferUsages) -> Buffer {
    d.create_buffer(&BufferDescriptor {
        label: Some(label),
        size,
        usage,
        mapped_at_creation: false,
    })
}
impl Storage {
    fn new(
        d: &Device,
        layout: &BindGroupLayout,
        frame: &Buffer,
        pyramid: &Buffer,
        boxes: u64,
        draws: u64,
    ) -> Self {
        let upload = BufferUsages::STORAGE | BufferUsages::COPY_DST;
        let solids = buffer(d, "Hi-Z solids", 96 * boxes, upload);
        let queries = buffer(d, "Hi-Z bounds", 48 * draws, upload);
        let commands = buffer(
            d,
            "Hi-Z indexed commands",
            20 * draws,
            BufferUsages::STORAGE | BufferUsages::INDIRECT | BufferUsages::COPY_SRC,
        );
        let mut i = 0;
        let entries = [frame, &solids, &queries, pyramid, &commands].map(|b| {
            let binding = i;
            i += 1;
            BindGroupEntry {
                binding,
                resource: b.as_entire_binding(),
            }
        });
        let group = d.create_bind_group(&BindGroupDescriptor {
            label: Some("Hi-Z"),
            layout,
            entries: &entries,
        });
        Self {
            solids,
            queries,
            commands,
            group,
        }
    }
}
#[derive(Default)]
struct Sample {
    serial: u64,
    epoch: u64,
    triangles: u32,
    busy: bool,
    stats: [u32; 3],
}

/// One instance per view. Encode, draw and submit before preparing another view.
/// Call after_submit after submitting to enable occasional asynchronous telemetry.
pub struct HiZ {
    depth: Option<depth::Depth>,
    device: Device,
    layout: BindGroupLayout,
    cover: ComputePipeline,
    reduce: ComputePipeline,
    classify: ComputePipeline,
    frame: Buffer,
    pyramid: Buffer,
    storage: Storage,
    solids: Vec<Solid>,
    queries: Vec<Query>,
    bindings: Vec<Binding>,
    compact: [compact::Compact; 2],
    pack: ComputePipeline,
    sample: Arc<Mutex<Sample>>,
    pending: Option<(Buffer, u32, u32, u64)>,
    gate: adaptive::Gate,
    /// Opt in to bypassing unproductive views. Requires after_submit for feedback.
    pub adaptive: bool,
    countdown: u8,
    pub enabled: bool,
    /// Allow trusted opaque volumes to supplement raster depth (default true).
    /// Set false for live geometry alone. Without a depth attachment this
    /// causes the caller to fall back to normal drawing.
    pub use_solids: bool,
}
impl HiZ {
    pub fn new(adapter: &Adapter, d: &Device) -> Option<Self> {
        let required = limits(adapter);
        if required.max_storage_buffers_per_shader_stage < 4 || !required.check_limits(&d.limits())
        {
            return None;
        }
        let shader = d.create_shader_module(include_wgsl!("hiz.wgsl"));
        let entries = [0, 1, 2, 3, 4].map(|binding| BindGroupLayoutEntry {
            binding,
            visibility: ShaderStages::COMPUTE,
            ty: BindingType::Buffer {
                ty: if binding == 0 {
                    BufferBindingType::Uniform
                } else {
                    BufferBindingType::Storage {
                        read_only: binding < 3,
                    }
                },
                has_dynamic_offset: false,
                min_binding_size: None,
            },
            count: None,
        });
        let layout = d.create_bind_group_layout(&BindGroupLayoutDescriptor {
            label: Some("Hi-Z"),
            entries: &entries,
        });
        let pipeline = d.create_pipeline_layout(&PipelineLayoutDescriptor {
            label: Some("Hi-Z"),
            bind_group_layouts: &[&layout],
            push_constant_ranges: &[],
        });
        let make = |name: &'static str| {
            d.create_compute_pipeline(&ComputePipelineDescriptor {
                label: Some(name),
                layout: Some(&pipeline),
                module: &shader,
                entry_point: Some(name),
                compilation_options: Default::default(),
                cache: None,
            })
        };
        let frame = buffer(
            d,
            "Hi-Z camera",
            80,
            BufferUsages::UNIFORM | BufferUsages::COPY_DST,
        );
        let pyramid = buffer(d, "Hi-Z max depth", 21845 * 4, BufferUsages::STORAGE);
        let storage = Storage::new(d, &layout, &frame, &pyramid, 64, 512);
        Some(Self {
            depth: None,
            device: d.clone(),
            layout,
            cover: make("cover"),
            reduce: make("reduce"),
            classify: make("classify"),
            frame,
            pyramid,
            storage,
            solids: vec![],
            queries: vec![],
            bindings: vec![],
            compact: Default::default(),
            pack: d.create_compute_pipeline(&ComputePipelineDescriptor {
                label: Some("Compact visible scenery"),
                layout: None,
                module: &d.create_shader_module(include_wgsl!("hiz/compact.wgsl")),
                entry_point: Some("compact"),
                compilation_options: Default::default(),
                cache: None,
            }),
            sample: Default::default(),
            pending: None,
            gate: Default::default(),
            adaptive: false,
            countdown: 0,
            enabled: true,
            use_solids: true,
        })
    }

    /// Persistent GPU buffer capacity in bytes, including both compaction
    /// streams. Excludes the caller's depth attachment and geometry, transient
    /// telemetry readbacks, and driver allocations.
    pub fn scratch_bytes(&self) -> u64 {
        self.frame.size()
            + self.pyramid.size()
            + self.storage.solids.size()
            + self.storage.queries.size()
            + self.storage.commands.size()
            + self
                .compact
                .iter()
                .map(compact::Compact::scratch_bytes)
                .sum::<u64>()
    }

    /// Last asynchronous sample: rejected spans, rejected triangles, candidate spans.
    pub fn sample(&self) -> [u32; 3] {
        self.sample.lock().unwrap().stats
    }
    /// Cumulative skipped passes and periodic probe attempts.
    pub fn adaptive_stats(&self) -> [u32; 2] {
        self.gate.stats
    }
    pub(crate) fn allow(&mut self, view: Mat4, eye: Vec3, revision: u64) -> bool {
        if !self.enabled || !self.adaptive {
            return self.enabled;
        }
        let forward = view.row(2).truncate().normalize_or_zero();
        let allow = self
            .gate
            .allow(eye, forward, revision, &self.sample.lock().unwrap());
        if allow && self.gate.probing() {
            self.countdown = 0;
        }
        allow
    }
    pub(crate) fn draw_count(&self) -> u32 {
        self.bindings.len() as u32
    }
    pub(crate) fn set_depth(&mut self, view: Option<&TextureView>) {
        if self.depth.as_ref().map(|d| &d.view) != view {
            self.depth = view.map(|v| depth::Depth::new(&self.device, v, &self.pyramid));
        }
    }
    pub(crate) fn begin(&mut self, view: Mat4, blockers: &[([f32; 3], [f32; 3])]) -> bool {
        self.bindings.clear();
        self.compact.iter_mut().for_each(compact::Compact::clear);
        self.queries.clear();
        self.solids.clear();
        if !self.enabled || !view.is_finite() {
            return false;
        }
        if !self.use_solids || blockers.is_empty() {
            return self.depth.is_some();
        }
        let inv = view.as_dmat4().inverse().transpose().as_mat4();
        if !inv.is_finite() {
            return false;
        }
        self.solids.extend(
            blockers
                .iter()
                .filter_map(|&(a, b)| project(inv, a.into(), b.into())),
        );
        self.depth.is_some() || !self.solids.is_empty()
    }
    pub(crate) fn push_batch(
        &mut self,
        local: bool,
        counts: [u32; 2],
        vertex: (&Buffer, Range<u64>),
        instance: (&Buffer, Range<u64>),
        index: (&Buffer, Range<u64>, IndexFormat),
        spans: impl Iterator<Item = (Option<(Vec3, Vec3)>, u32)>,
    ) {
        let start = self.queries.len() as u32;
        for (bounds, count) in spans {
            let (lo, hi) = bounds.unwrap_or_default();
            let mut args = [counts[0], counts[1], bounds.is_some() as u32, 0];
            args[usize::from(!local)] = count;
            self.queries.push(Query {
                lo: lo.extend(0.).to_array(),
                hi: hi.extend(0.).to_array(),
                args,
            });
        }
        self.bindings.push(Binding {
            local,
            counts,
            queries: start..self.queries.len() as u32,
            early: false,
            indirect: None,
            vertex: vertex.0.clone(),
            vertices: vertex.1,
            instance: instance.0.clone(),
            instances: instance.1,
            index: index.0.clone(),
            indices: index.1,
            format: index.2,
        });
    }
    pub(crate) fn encode(&mut self, queue: &Queue, enc: &mut CommandEncoder, view: Mat4) -> bool {
        if !self.prepare(queue, view) {
            return false;
        }
        self.encode_prepared(enc);
        true
    }
    pub(crate) fn prepare(&mut self, queue: &Queue, view: Mat4) -> bool {
        let boxes = self.solids.len() as u64;
        let draws = self.queries.len() as u64;
        if draws == 0
            || boxes.next_power_of_two() * 96 > 16 << 20
            || draws.next_power_of_two() * 48 > 16 << 20
        {
            return false;
        }
        if boxes * 96 > self.storage.solids.size() || draws * 48 > self.storage.queries.size() {
            self.storage = Storage::new(
                &self.device,
                &self.layout,
                &self.frame,
                &self.pyramid,
                boxes.next_power_of_two(),
                draws.next_power_of_two(),
            );
        }
        if self.depth.is_some() {
            seeds::select(view, &mut self.bindings, &mut self.queries);
        }
        let inputs = compact::Inputs {
            device: &self.device,
            queue,
            pipeline: &self.pack,
            visibility: &self.storage.commands,
            queries: &self.queries,
        };
        for (i, stream) in self.compact.iter_mut().enumerate() {
            if !stream.prepare(&inputs, &mut self.bindings, i == 0) {
                return false;
            }
        }
        queue.write_buffer(
            &self.frame,
            0,
            bytemuck::bytes_of(&Frame {
                view: view.to_cols_array_2d(),
                counts: [boxes as u32, draws as u32, 0, 0],
            }),
        );
        if boxes > 0 {
            queue.write_buffer(&self.storage.solids, 0, bytemuck::cast_slice(&self.solids));
        }
        queue.write_buffer(
            &self.storage.queries,
            0,
            bytemuck::cast_slice(&self.queries),
        );
        true
    }
    pub(crate) fn encode_prepared(&mut self, enc: &mut CommandEncoder) {
        let draws = self.queries.len() as u64;
        {
            let mut p = enc.begin_compute_pass(&ComputePassDescriptor {
                label: Some("Conservative Hi-Z"),
                timestamp_writes: None,
            });
            p.set_bind_group(0, &self.storage.group, &[]);
            p.set_pipeline(&self.cover);
            p.dispatch_workgroups(16, 16, 1);
            if let Some(depth) = &self.depth {
                depth.merge(&mut p);
                p.set_bind_group(0, &self.storage.group, &[]);
            }
            p.set_pipeline(&self.reduce);
            for w in [64, 32, 16, 8, 4, 2, 1] {
                p.dispatch_workgroups(w, 1, 1);
            }
            p.set_pipeline(&self.classify);
            p.dispatch_workgroups((draws as u32).div_ceil(64), 1, 1);
            p.set_pipeline(&self.pack);
            for stream in &self.compact {
                stream.encode(&mut p);
            }
        }
        self.countdown = self.countdown.saturating_sub(1);
        if self.countdown == 0 && self.pending.is_none() && !self.sample.lock().unwrap().busy {
            let staging = buffer(
                &self.device,
                "Hi-Z telemetry",
                draws * 20,
                BufferUsages::MAP_READ | BufferUsages::COPY_DST,
            );
            enc.copy_buffer_to_buffer(&self.storage.commands, 0, &staging, 0, draws * 20);
            let triangles = self
                .queries
                .iter()
                .map(|q| u64::from(q.args[0] / 3) * u64::from(q.args[1]))
                .sum::<u64>();
            self.pending = Some((
                staging,
                draws as u32,
                triangles.min(u32::MAX.into()) as u32,
                self.gate.epoch,
            ));
            self.countdown = 30;
        }
    }
    /// Render the depth seed once using the normal opaque pipeline.
    pub fn draw_early(&self, pass: &mut RenderPass<'_>) {
        self.render(pass, true)
    }
    pub fn draw(&self, pass: &mut RenderPass<'_>) {
        self.render(pass, false)
    }
    fn render(&self, pass: &mut RenderPass<'_>, early: bool) {
        for b in self.bindings.iter().filter(|b| b.early == early) {
            pass.set_vertex_buffer(0, b.vertex.slice(b.vertices.clone()));
            pass.set_vertex_buffer(1, b.instance.slice(b.instances.clone()));
            pass.set_index_buffer(b.index.slice(b.indices.clone()), b.format);
            if early {
                pass.draw_indexed(0..b.counts[0], 0, 0..b.counts[1]);
            } else if let Some((commands, offset)) = &b.indirect {
                pass.draw_indexed_indirect(commands, *offset);
            } else {
                debug_assert_eq!(b.queries.len(), 1);
                pass.draw_indexed_indirect(&self.storage.commands, u64::from(b.queries.start) * 20);
            }
        }
    }
    pub fn after_submit(&mut self) {
        let Some((staging, total, triangles, epoch)) = self.pending.take() else {
            return;
        };
        let sample = self.sample.clone();
        sample.lock().unwrap().busy = true;
        staging.clone().map_async(MapMode::Read, .., move |result| {
            let mut sample = sample.lock().unwrap();
            sample.busy = false;
            if result.is_err() {
                return;
            }
            let mut hidden = 0;
            let mut visible = 0u64;
            {
                let bytes = staging.get_mapped_range(..);
                for args in bytemuck::cast_slice::<u8, u32>(&bytes).chunks_exact(5) {
                    hidden += u32::from(args[1] == 0);
                    visible += u64::from(args[0] / 3) * u64::from(args[1]);
                }
            }
            staging.unmap();
            sample.serial = sample.serial.wrapping_add(1);
            sample.triangles = triangles;
            sample.epoch = epoch;
            sample.stats = [
                hidden,
                triangles.saturating_sub(visible.min(u32::MAX.into()) as u32),
                total,
            ];
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_and_offscreen_blockers_are_ignored() {
        assert!(project(Mat4::IDENTITY, Vec3::ONE, Vec3::ZERO).is_none());
        assert!(project(Mat4::IDENTITY, Vec3::splat(2.), Vec3::splat(3.)).is_none());
        assert!(project(Mat4::IDENTITY, Vec3::splat(-0.5), Vec3::splat(0.5)).is_some());
    }
    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    #[ignore = "requires a compute-capable GPU"]
    fn gpu_pyramid() {
        let instance = Instance::default();
        let crate::gpu::GraphicsDevice {
            adapter,
            device,
            queue,
            ..
        } = pollster::block_on(crate::gpu::GraphicsDevice::open_with_hiz(
            &instance,
            None,
            PowerPreference::LowPower,
        ))
        .unwrap();
        let mut hiz = HiZ::new(&adapter, &device).expect("compute and indirect draws");
        let boxes = [([-0.85, -0.85, 0.2], [0.85, 0.85, 0.3])];
        assert!(hiz.begin(Mat4::IDENTITY, &boxes));
        for (lo, hi, enabled) in [
            ([-0.4, -0.4, 0.8], [0.4, 0.4, 0.9], true), // fully behind
            ([-0.1, -0.1, 0.1], [0.1, 0.1, 0.15], true), // in front
            ([0.7, 0., 0.8], [0.95, 0.1, 0.9], true),   // partially visible
            ([-0.1, -0.1, -0.1], [0.1, 0.1, 0.9], true), // crosses near
            ([-0.2, -0.2, 0.8], [0.2, 0.2, 0.9], false), // animated
        ] {
            hiz.queries.push(Query {
                lo: Vec3::from(lo).extend(0.).to_array(),
                hi: Vec3::from(hi).extend(0.).to_array(),
                args: [12, 3, enabled as u32, 0],
            });
        }
        let mut encoder = device.create_command_encoder(&Default::default());
        assert!(hiz.encode(&queue, &mut encoder, Mat4::IDENTITY));
        queue.submit([encoder.finish()]);
        hiz.after_submit();
        device.poll(PollType::Wait).unwrap();
        assert_eq!(hiz.sample(), [1, 12, 5]);
    }
}
