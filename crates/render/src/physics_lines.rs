//! Portable line-list overlay. All coordinates come from the physics world.
use bytemuck::{Pod, Zeroable};
use engine_core::{ColliderGeometry, PhysicsDebugSnapshot};
use glam::{Quat, Vec3};
use std::collections::HashSet;
use wgpu::*;

#[repr(C)]
#[derive(Clone, Copy, Pod, Zeroable)]
struct Vertex {
    position: [f32; 3],
    color: [f32; 3],
}

#[derive(Default)]
pub(crate) struct PhysicsLines {
    pipeline: Option<RenderPipeline>,
    buffer: Option<Buffer>,
    vertices: Vec<Vertex>,
}

impl PhysicsLines {
    pub fn update(
        &mut self,
        snapshot: &PhysicsDebugSnapshot,
        device: &Device,
        queue: &Queue,
        format: TextureFormat, samples:u32,
        camera: &BindGroupLayout,
    ) -> Result<(), String> {
        self.vertices.clear();
        let overlaps: HashSet<_> = snapshot
            .contacts
            .iter()
            .filter(|p| p.sensor)
            .flat_map(|p| [p.a.as_str(), p.b.as_str()])
            .collect();
        for collider in &snapshot.colliders {
            let position = Vec3::from(collider.position);
            let rotation = Quat::from_array(collider.rotation);
            let color = if collider.sensor && overlaps.contains(collider.entity.as_str()) {
                [0., 0., 1.]
            } else if collider.sensor {
                [0., 1., 1.]
            } else {
                [0., 1., 0.]
            };
            let mut line =
                |a, b| self.line(position + rotation * a, position + rotation * b, color);
            match &collider.geometry {
                ColliderGeometry::Box { size } => {
                    let half = Vec3::from(*size) * 0.5;
                    draw_aabb(&mut line, -half, half);
                }
                ColliderGeometry::Sphere { radius } => {
                    let radius = *radius;
                    for (u, v) in [(Vec3::X, Vec3::Z), (Vec3::X, Vec3::Y), (Vec3::Z, Vec3::Y)] {
                        arc(&mut line, Vec3::ZERO, u * radius, v * radius, 32);
                    }
                }
                ColliderGeometry::Capsule { radius, height } => {
                    let (radius, height) = (*radius, *height);
                    let cap = Vec3::Y * (height * 0.5 - radius);
                    for sign in [-1., 1.] {
                        let center = cap * sign;
                        arc(&mut line, center, Vec3::X * radius, Vec3::Z * radius, 32);
                        for axis in [Vec3::X, Vec3::Z] {
                            arc(
                                &mut line,
                                center,
                                axis * radius,
                                Vec3::Y * (sign * radius),
                                16,
                            );
                        }
                    }
                    for axis in [Vec3::X, -Vec3::X, Vec3::Z, -Vec3::Z] {
                        line(axis * radius - cap, axis * radius + cap);
                    }
                }
                ColliderGeometry::ConvexHull { vertices } => {
                    draw_convex_hull(&mut line, vertices);
                }
                ColliderGeometry::TriangleMesh {
                    vertices,
                    triangles,
                } => {
                    draw_triangle_mesh(&mut line, vertices, triangles);
                }
            }
        }
        for pair in &snapshot.contacts {
            for point in &pair.points {
                self.marker(
                    point.position.into(),
                    point.normal.into(),
                    [1., 0., 0.],
                    [1., 1., 0.],
                );
            }
        }
        for sweep in &snapshot.sweeps {
            self.marker(
                sweep.point.into(),
                sweep.normal.into(),
                [1., 0., 1.],
                [1., 0., 1.],
            );
        }
        if self.vertices.is_empty() {
            return Ok(());
        }
        let bytes = bytemuck::cast_slice(&self.vertices);
        let limit = device.limits().max_buffer_size;
        if bytes.len() as u64 > limit || self.vertices.len() > u32::MAX as usize {
            self.vertices.clear();
            return Err("Physics debug geometry exceeds GPU buffer limits".into());
        }
        self.pipeline
            .get_or_insert_with(|| pipeline(device, format, samples, camera));
        if self
            .buffer
            .as_ref()
            .is_none_or(|b| b.size() < bytes.len() as u64)
        {
            self.buffer = Some(device.create_buffer(&BufferDescriptor {
                label: Some("Physics debug lines"),
                size: (bytes.len() as u64).next_power_of_two().min(limit),
                usage: BufferUsages::VERTEX | BufferUsages::COPY_DST,
                mapped_at_creation: false,
            }));
        }
        queue.write_buffer(self.buffer.as_ref().unwrap(), 0, bytes);
        Ok(())
    }
    pub fn len(&self) -> usize {
        self.vertices.len() / 2
    }

    pub fn draw(&self, pass: &mut RenderPass, camera: &BindGroup) {
        if self.vertices.is_empty() {
            return;
        }
        pass.set_pipeline(self.pipeline.as_ref().unwrap());
        pass.set_bind_group(0, camera, &[]);
        pass.set_vertex_buffer(0, self.buffer.as_ref().unwrap().slice(..));
        pass.draw(0..self.vertices.len() as u32, 0..1);
    }
    fn line(&mut self, a: Vec3, b: Vec3, color: [f32; 3]) {
        self.vertices.extend([a, b].map(|p| Vertex {
            position: p.to_array(),
            color,
        }));
    }
    fn marker(&mut self, point: Vec3, normal: Vec3, color: [f32; 3], normal_color: [f32; 3]) {
        for axis in [Vec3::X, Vec3::Y, Vec3::Z] {
            self.line(point - axis * 0.09, point + axis * 0.09, color);
        }
        self.line(point, point + normal * 0.5, normal_color);
    }
}

fn draw_aabb(line: &mut impl FnMut(Vec3, Vec3), mins: Vec3, maxs: Vec3) {
    for corner in 0..8 {
        let mut point = mins;
        for axis in 0..3 {
            if corner & (1 << axis) != 0 {
                point[axis] = maxs[axis];
            }
        }
        for axis in 0..3 {
            if corner & (1 << axis) == 0 {
                let mut end = point;
                end[axis] = maxs[axis];
                line(point, end);
            }
        }
    }
}

fn draw_triangle_mesh(
    line: &mut impl FnMut(Vec3, Vec3),
    vertices: &[[f32; 3]],
    triangles: &[[u32; 3]],
) {
    let mut edges = HashSet::with_capacity(triangles.len() * 3 / 2);
    for &[a, b, c] in triangles {
        for (i, j) in [(a, b), (b, c), (c, a)] {
            let key = if i < j { (i, j) } else { (j, i) };
            if edges.insert(key) {
                if let (Some(&va), Some(&vb)) =
                    (vertices.get(i as usize), vertices.get(j as usize))
                {
                    line(Vec3::from(va), Vec3::from(vb));
                }
            }
        }
    }
}

fn draw_convex_hull(line: &mut impl FnMut(Vec3, Vec3), vertices: &[[f32; 3]]) {
    let Some(&first) = vertices.first() else {
        return;
    };
    let mut mins = Vec3::from(first);
    let mut maxs = mins;
    for &v in &vertices[1..] {
        let p = Vec3::from(v);
        mins = mins.min(p);
        maxs = maxs.max(p);
    }
    let extent = (maxs - mins).length();
    if !extent.is_finite() || extent <= 1e-6 {
        return;
    }
    if vertices.len() <= 24 {
        let eps = extent * 1e-4;
        let mut edges = HashSet::new();
        for i in 0..vertices.len() {
            let a = Vec3::from(vertices[i]);
            for j in (i + 1)..vertices.len() {
                let b = Vec3::from(vertices[j]);
                for k in (j + 1)..vertices.len() {
                    let c = Vec3::from(vertices[k]);
                    let n = (b - a).cross(c - a);
                    let len = n.length();
                    if !len.is_finite() || len <= 1e-6 {
                        continue;
                    }
                    let dir = n / len;
                    let mut pos = false;
                    let mut neg = false;
                    for (m, &v) in vertices.iter().enumerate() {
                        if m == i || m == j || m == k {
                            continue;
                        }
                        let d = (Vec3::from(v) - a).dot(dir);
                        if d > eps {
                            pos = true;
                        } else if d < -eps {
                            neg = true;
                        }
                        if pos && neg {
                            break;
                        }
                    }
                    if !(pos && neg) {
                        for (u, v) in [(i, j), (j, k), (k, i)] {
                            let key = if u < v { (u, v) } else { (v, u) };
                            if edges.insert(key) {
                                line(Vec3::from(vertices[u]), Vec3::from(vertices[v]));
                            }
                        }
                    }
                }
            }
        }
        if !edges.is_empty() {
            return;
        }
    }
    draw_aabb(line, mins, maxs);
}

fn arc(line: &mut impl FnMut(Vec3, Vec3), center: Vec3, u: Vec3, v: Vec3, segments: usize) {
    let mut previous = center + u;
    for i in 1..=segments {
        let (sin, cos) = (std::f32::consts::TAU * i as f32 / 32.).sin_cos();
        let point = center + u * cos + v * sin;
        line(previous, point);
        previous = point;
    }
}

fn pipeline(device: &Device, format: TextureFormat, samples:u32, camera: &BindGroupLayout) -> RenderPipeline {
    let module = device.create_shader_module(include_wgsl!("physics_lines.wgsl"));
    let layout = device.create_pipeline_layout(&PipelineLayoutDescriptor {
        label: Some("Physics diagnostics"),
        bind_group_layouts: &[camera],
        push_constant_ranges: &[],
    });
    device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some("Physics diagnostics"),
        layout: Some(&layout),
        vertex: VertexState {
            module: &module,
            entry_point: Some("vs"),
            compilation_options: Default::default(),
            buffers: &[VertexBufferLayout {
                array_stride: std::mem::size_of::<Vertex>() as u64,
                step_mode: VertexStepMode::Vertex,
                attributes: &vertex_attr_array![0 => Float32x3, 1 => Float32x3],
            }],
        },
        fragment: Some(FragmentState {
            module: &module,
            entry_point: Some("fs"),
            compilation_options: Default::default(),
            targets: &[Some(format.into())],
        }),
        primitive: PrimitiveState {
            topology: PrimitiveTopology::LineList,
            ..Default::default()
        },
        depth_stencil: Some(DepthStencilState {
            format: TextureFormat::Depth24Plus,
            depth_compare: CompareFunction::Always,
            depth_write_enabled: false,
            stencil: Default::default(),
            bias: Default::default(),
        }),
        multisample: MultisampleState {count:samples,..Default::default()},
        multiview: None,
        cache: None,
    })
}
