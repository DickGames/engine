//! Indexed, spatially grouped static geometry for custom render passes.
//! Upload a resident map with distant proxies, then insert and remove detail maps
//! using Scene::insert and Scene::remove. Matching cell keys replace proxies atomically.
//! Pipelines consume the vertex and instance layouts in crate::packed.
use crate::packed::{pack_instance, Vertex};
use glam::{Mat4, Vec3};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::sync::{Arc, Weak};
use wgpu::util::DeviceExt;
mod clusters;
mod fixture;
mod moving;
pub use moving::MovingMesh;
#[cfg(feature = "baking")]
mod refinement;
#[cfg(feature = "baking")]
pub use refinement::Request;
mod shadows;
pub use clusters::ClusterStats;
mod batches;
mod pages;
type Instance = [[f32; 4]; 5];

/// Stable across detail levels. Always-visible cells (e.g. sky) bypass spatial culling.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd, Hash)]
#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
pub struct CellKey {
    pub layer: i32,
    pub x: i32,
    pub z: i32,
    pub always_visible: bool,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub enum Primitive {
    Mesh,
    /// Groups of 36 vertices with the same topology. First triangle defines the local X/Y axes.
    Box,
    /// Groups of six vertices. RG encode card coordinates, B varies per instance.
    Card,
}
pub type Blocker = ([f32; 3], [f32; 3]);

const UNIT: Instance = [
    [1., 0., 0., 0.],
    [0., 1., 0., 0.],
    [0., 0., 1., 0.],
    [0.; 4],
    [1., 1., 1., -1.],
];
#[derive(Default)]
struct Batch {
    v: Vec<Vertex>,
    i: Vec<u32>,
    instances: Vec<Instance>,
    lookup: HashMap<([u32; 12], u16), u32>,
    sections: Vec<u16>,
}
impl Batch {
    fn push(&mut self, v: Vertex) {
        self.tagged(v, 0)
    }
    fn tagged(&mut self, v: Vertex, id: u16) {
        let key = (bytemuck::cast(v), id);
        let id = *self.lookup.entry(key).or_insert_with(|| {
            self.sections.push(id);
            self.v.push(v);
            (self.v.len() - 1) as u32
        });
        self.i.push(id);
    }
    fn packed(&self, kind: Primitive) -> Vec<crate::packed::PackedVertex> {
        if kind == Primitive::Mesh {
            return self
                .v
                .iter()
                .enumerate()
                .map(|(i, v)| v.pack().section(self.sections.get(i).copied().unwrap_or(0)))
                .collect();
        }
        // Generated templates can differ only by the sign of a rounded zero
        // or by a material already supplied by every placement. Keep the
        // original material if even one placement uses the negative sentinel.
        let overridden = self.instances.iter().all(|m| m[4][3] >= 0.);
        self.v
            .iter()
            .map(|&mut_v| {
                let mut v = mut_v;
                v.pos = v.pos.map(|x| if x == 0. { 0. } else { x });
                if overridden {
                    v.surface = 0.;
                }
                v.pack()
            })
            .collect()
    }
    fn add(&mut self, kind: Primitive, src: &[Vertex]) {
        if kind == Primitive::Mesh {
            if self.instances.is_empty() {
                self.instances.push(UNIT)
            }
            for &v in src {
                self.push(v)
            }
            return;
        }
        let card = kind == Primitive::Card;
        for tri in src.chunks_exact(if card { 6 } else { 36 }) {
            let origin = Vec3::from(tri[0].pos);
            let x = Vec3::from(tri[1].pos) - origin;
            let y = Vec3::from(tri[2].pos) - origin;
            let axis = x.cross(y).normalize_or_zero();
            let depth = if card {
                1.
            } else {
                tri.iter()
                    .map(|v| (Vec3::from(v.pos) - origin).dot(axis).abs())
                    .fold(0f32, f32::max)
            };
            let z = axis * depth;
            if x.length_squared() * y.length_squared() * z.length_squared() < 1e-22 {
                continue;
            }
            let tint = if card {
                [1., 1., tri[0].color[2]]
            } else {
                tri[0].color
            };
            self.instances.push([
                x.extend(0.).to_array(),
                y.extend(0.).to_array(),
                z.extend(0.).to_array(),
                origin.extend(1.).to_array(),
                [tint[0], tint[1], tint[2], tri[0].surface],
            ]);
            if !self.v.is_empty() {
                continue;
            }
            for &mut_v in tri {
                let mut v = mut_v;
                let p = Vec3::from(v.pos) - origin;
                let n = Vec3::from(v.normal);
                v.pos = [x, y, z].map(|a| (p.dot(a) / a.length_squared()).round());
                v.normal = [x, y, z].map(|a| n.dot(a.normalize()).round());
                v.color = if card {
                    [v.color[0], v.color[1], 1.]
                } else {
                    [1.; 3]
                };
                self.push(v)
            }
        }
    }
}
// Only solid, closed volumes may occlude. The same convex blocker
// must cover all eight rays, strictly in front of the entire target box.
pub fn hidden(blockers: &[Blocker], eye: Vec3, lo: Vec3, hi: Vec3) -> bool {
    blockers.iter().any(|&(l, h)| {
        let a = Vec3::from(l);
        let b = Vec3::from(h);
        if eye.clamp(a, b) == eye || (lo.cmple(b).all() && hi.cmpge(a).all()) {
            return false;
        }
        [lo.x, hi.x].iter().all(|&x| {
            [lo.y, hi.y].iter().all(|&y| {
                [lo.z, hi.z].iter().all(|&z| {
                    let d = Vec3::new(x, y, z) - eye;
                    let (mut enter, mut exit) = (0f32, 1f32);
                    for i in 0..3 {
                        if d[i].abs() < 1e-6 {
                            if eye[i] < a[i] || eye[i] > b[i] {
                                return false;
                            }
                        } else {
                            let t = (a[i] - eye[i]) / d[i];
                            let u = (b[i] - eye[i]) / d[i];
                            enter = enter.max(t.min(u));
                            exit = exit.min(t.max(u));
                        }
                    }
                    enter < exit
                })
            })
        })
    })
}

#[derive(Clone, Copy)]
#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
struct Bounds {
    lo: Vec3,
    hi: Vec3,
}
impl Default for Bounds {
    fn default() -> Self {
        Self {
            lo: Vec3::splat(f32::INFINITY),
            hi: Vec3::splat(f32::NEG_INFINITY),
        }
    }
}
impl Bounds {
    fn include(&mut self, p: Vec3) {
        self.lo = self.lo.min(p);
        self.hi = self.hi.max(p)
    }
    fn visible(self, planes: &[glam::Vec4; 6]) -> bool {
        let mid = (self.lo + self.hi) * 0.5;
        let half = (self.hi - self.lo) * 0.5;
        !planes
            .iter()
            .any(|p| p.dot(mid.extend(1.)) + p.truncate().abs().dot(half) < -0.01)
    }
    fn distance(self, eye: Vec3) -> f32 {
        eye.distance(eye.clamp(self.lo, self.hi)).max(0.1)
    }
}

#[derive(Clone)]
struct Geometry {
    cluster_id: Option<usize>,
    shared: Option<Arc<Buffers>>,
    vertices: Range<u64>,
    indices: Range<u64>,
    format: wgpu::IndexFormat,
    count: u32,
}
fn append_indices(out: &mut Vec<u8>, indices: &[u32]) -> (Range<u64>, wgpu::IndexFormat) {
    // WebGL has no base-vertex draw. Rebind the vertex slice and keep indices local.
    out.resize(out.len().next_multiple_of(4), 0);
    let start = out.len() as u64;
    let format = if indices.iter().all(|&i| i < u16::MAX as u32) {
        for &i in indices {
            out.extend_from_slice(&(i as u16).to_ne_bytes());
        }
        wgpu::IndexFormat::Uint16
    } else {
        out.extend_from_slice(bytemuck::cast_slice(indices));
        wgpu::IndexFormat::Uint32
    };
    (start..out.len() as u64, format)
}
struct Draw {
    geometry: Geometry,
    instances: Range<u64>,
    count: u32,
}
fn append_draw(
    draws: &mut Vec<Draw>,
    instances: &mut Vec<u8>,
    triangles: &mut u32,
    geometry: Geometry,
    placements: Vec<Instance>,
) {
    let start = instances.len() as u64;
    let count = placements.len() as u32;
    for instance in placements {
        instances.extend_from_slice(bytemuck::bytes_of(&pack_instance(instance)));
    }
    *triangles = triangles.saturating_add((geometry.count / 3).saturating_mul(count));
    draws.push(Draw {
        geometry,
        instances: start..instances.len() as u64,
        count,
    });
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Tier {
    Resident,
    Proxy,
    Detail,
}
fn selected_tier(key: CellKey, near: &HashSet<CellKey>, proxies: &HashSet<CellKey>) -> Tier {
    if near.contains(&key) {
        Tier::Detail
    } else if proxies.contains(&key) {
        Tier::Proxy
    } else {
        Tier::Resident
    }
}
struct Cell {
    key: CellKey,
    bounds: Bounds,
    draws: Vec<Draw>,
}
#[derive(Default)]
struct Group {
    proxy: bool,
    bounds: Bounds,
    cells: Vec<Cell>,
}

fn buffer(
    device: &wgpu::Device,
    label: &str,
    data: &[u8],
    usage: wgpu::BufferUsages,
) -> wgpu::Buffer {
    device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some(label),
        contents: if data.is_empty() { &[0; 4] } else { data },
        usage,
    })
}
struct Buffers {
    vertices: wgpu::Buffer,
    indices: wgpu::Buffer,
}
impl Buffers {
    fn new(device: &wgpu::Device, vertices: &[u8], indices: &[u8]) -> Self {
        Self {
            vertices: buffer(
                device,
                "Static vertices",
                vertices,
                wgpu::BufferUsages::VERTEX,
            ),
            indices: buffer(device, "Static indices", indices, wgpu::BufferUsages::INDEX),
        }
    }
    fn bytes(&self) -> u64 {
        self.vertices.size() + self.indices.size()
    }
}

// The scene owns the lookup table. Only active draws retain GPU buffers.
// Prune on residency changes so neither keys nor GPU allocations accumulate.
type TemplateKey = (Vec<u8>, Vec<u32>);
struct Templates<T> {
    entries: HashMap<Arc<TemplateKey>, Weak<T>>,
    bytes: u64,
}
impl<T> Templates<T> {
    fn new() -> Self {
        Self {
            entries: HashMap::new(),
            bytes: 0,
        }
    }
    fn get(&mut self, key: impl Into<Arc<TemplateKey>>, create: impl FnOnce() -> T) -> Arc<T> {
        let entry = self.entries.entry(key.into()).or_default();
        if let Some(found) = entry.upgrade() {
            return found;
        }
        let value = Arc::new(create());
        *entry = Arc::downgrade(&value);
        value
    }
    fn refresh(&mut self, size: impl Fn(&T) -> u64) {
        self.bytes = 0;
        self.entries.retain(|_, entry| {
            if let Some(value) = entry.upgrade() {
                self.bytes += size(&value);
                true
            } else {
                false
            }
        });
    }
}
pub struct Map {
    dynamic: HashSet<CellKey>,
    local: wgpu::Buffer,
    slot: Option<pages::Slot>,
    clusters: Vec<clusters::Tree>,
    #[cfg(feature = "baking")]
    refinement: Option<refinement::Residency>,
    instances: Vec<u8>,
    groups: Vec<Group>,
    triangles: u32,
    template_bytes: u64,
}
impl Map {
    fn vertex_bytes(&self) -> u64 {
        self.slot
            .as_ref()
            .map_or_else(|| self.local.size(), |s| s.range.end - s.range.start)
    }
    fn local_bytes(&self) -> u64 {
        #[cfg(feature = "baking")]
        let retained = self
            .refinement
            .as_ref()
            .map_or(0, refinement::Residency::retained);
        #[cfg(not(feature = "baking"))]
        let retained = 0;
        retained
            + self.vertex_bytes()
            + self.instances.capacity() as u64
            + (self.clusters.capacity() * std::mem::size_of::<clusters::Tree>()) as u64
            + self.clusters.iter().map(clusters::Tree::bytes).sum::<u64>()
    }
    /// Per-map payload including each referenced template once. Pooled maps
    /// count occupied vertex bytes. Scene::geometry_gpu_bytes counts the full
    /// page capacity once, including unused slots and shared templates.
    pub fn bytes(&self) -> u64 {
        self.local_bytes() + self.template_bytes
    }
}
/// Local-space indexed template shared by all placements with identical packed
/// attributes and winding, even when decoded independently in different maps.
/// Cloning a model only clones a handle. The scene owns GPU residency.
#[derive(Clone)]
pub struct Model {
    key: Arc<TemplateKey>,
    bounds: Bounds,
}
impl Model {
    pub fn from_triangles(vertices: &[Vertex]) -> Result<Self, &'static str> {
        if vertices.is_empty() || !vertices.len().is_multiple_of(3) {
            return Err("A model needs complete triangles");
        }
        let mut bounds = Bounds::default();
        let mut packed = Vec::new();
        let mut lookup = HashMap::new();
        let mut indices = Vec::with_capacity(vertices.len());
        for vertex in vertices {
            let p = Vec3::from(vertex.pos);
            if !p.is_finite() {
                return Err("Non-finite model position");
            }
            bounds.include(p);
            let v = vertex.pack();
            let index = *lookup.entry(v).or_insert_with(|| {
                let i = packed.len() as u32;
                packed.push(v);
                i
            });
            indices.push(index);
        }
        Ok(Self {
            key: Arc::new((bytemuck::cast_slice(&packed).to_vec(), indices)),
            bounds,
        })
    }
}
#[derive(Default)]
struct CellBatches {
    bounds: Bounds,
    primitives: BTreeMap<Primitive, Batch>,
    models: BTreeMap<Arc<TemplateKey>, Vec<Instance>>,
}
#[derive(Default)]
pub struct Builder {
    dynamic: HashSet<CellKey>,
    cells: BTreeMap<(CellKey, bool), CellBatches>,
}
impl Builder {
    /// Exempt vertex-animated cells from tests against their undeformed bounds.
    pub fn mark_dynamic(&mut self, key: CellKey) {
        self.dynamic.insert(key);
    }

    /// Supply triangle lists in world coordinates. Box and card instances share
    /// one template per batch, including normals and finish. For both kinds
    /// shaders must use the instance tint's fourth component as the surface
    /// whenever it is nonnegative, falling back to the vertex surface otherwise.
    pub fn add(&mut self, key: CellKey, kind: Primitive, src: &[Vertex]) {
        self.append(key, kind, src, false);
    }

    /// Optional intermediate geometry for a streamed cell. While this chunk is
    /// resident it replaces the coarse base representation outside the detail
    /// range. Removing the chunk automatically restores the base next frame.
    pub fn add_proxy(&mut self, key: CellKey, kind: Primitive, src: &[Vertex]) {
        self.append(key, kind, src, true);
    }

    /// One ID per triangle. Read round(normal.w * 32767) in the scenery shader.
    /// Zero is permanent. IDs must be stable across detail levels.
    pub fn add_sections(&mut self, key: CellKey, proxy: bool, src: &[Vertex], ids: &[u16]) {
        assert_eq!(src.len(), 3 * ids.len());
        if src.is_empty() {
            return;
        }
        let cell = self.cells.entry((key, proxy)).or_default();
        let batch = cell.primitives.entry(Primitive::Mesh).or_default();
        if batch.instances.is_empty() {
            batch.instances.push(UNIT)
        }
        for (tri, &id) in src.chunks_exact(3).zip(ids) {
            assert!(id <= 32767);
            for &v in tri {
                cell.bounds.include(v.pos.into());
                batch.tagged(v, id);
            }
        }
    }

    fn append(&mut self, key: CellKey, kind: Primitive, src: &[Vertex], proxy: bool) {
        if src.is_empty() {
            return;
        }
        let cell = self.cells.entry((key, proxy)).or_default();
        for v in src {
            cell.bounds.include(v.pos.into());
        }
        cell.primitives.entry(kind).or_default().add(kind, src);
    }

    /// Batch a placement with matching models in the same cell and tier.
    /// The shader multiplies vertex colour by tint and must transform normals
    /// by the inverse transpose of the affine basis. Use a negative material
    /// override to keep per-vertex surface IDs. Mirroring reverses winding.
    pub fn add_model(
        &mut self,
        key: CellKey,
        proxy: bool,
        model: &Model,
        transform: Mat4,
        tint: [f32; 4],
    ) -> Result<(), &'static str> {
        if !transform.is_finite()
            || transform.row(3) != glam::Vec4::W
            || transform.determinant() == 0.
            || !tint.iter().all(|v| v.is_finite())
        {
            return Err("Expected an invertible affine placement and finite tint");
        }
        let cell = self.cells.entry((key, proxy)).or_default();
        let center = (model.bounds.lo + model.bounds.hi) * 0.5;
        let half = (model.bounds.hi - model.bounds.lo) * 0.5;
        let world = transform.transform_point3(center);
        let extent = glam::Mat3::from_mat4(transform).abs() * half;
        cell.bounds.include(world - extent);
        cell.bounds.include(world + extent);
        let [x, y, z, p] = transform.to_cols_array_2d();
        cell.models
            .entry(model.key.clone())
            .or_default()
            .push([x, y, z, p, tint]);
        Ok(())
    }

    fn upload(
        self,
        device: &wgpu::Device,
        templates: &mut Templates<Buffers>,
        pool: Option<(&mut pages::Pool, &wgpu::Queue)>,
    ) -> Map {
        self.prepare().upload(device, templates, pool)
    }

    /// CPU-only. Run in a build tool or on a loading thread, before GPU allocation.
    pub fn prepare(self) -> PreparedPage {
        let stride = std::mem::size_of::<crate::packed::PackedVertex>() as u64;
        let bytes = self
            .cells
            .values()
            .filter_map(|c| c.primitives.get(&Primitive::Mesh))
            .map(|b| b.v.len() as u64 * stride)
            .sum::<u64>();
        let mut vertices = Vec::<u8>::with_capacity(bytes as usize);
        let mut clusters = Vec::new();
        let mut templates = BTreeMap::new();
        let mut cells = Vec::new();
        for (
            (key, proxy),
            CellBatches {
                bounds,
                primitives: batches,
                mut models,
            },
        ) in self.cells
        {
            let mut mesh = None;
            for (kind, b) in batches {
                if b.i.is_empty() {
                    continue;
                }
                let packed = b.packed(kind);
                let bytes: &[u8] = bytemuck::cast_slice(&packed);
                if kind != Primitive::Mesh {
                    models
                        .entry(Arc::new((bytes.to_vec(), b.i)))
                        .or_default()
                        .extend(b.instances);
                    continue;
                }
                let start = vertices.len() as u64;
                vertices.extend_from_slice(bytes);
                let count = b.i.len() as u32;
                let base = start / stride;
                clusters.push(clusters::Tree::build(
                    &b.v,
                    b.i,
                    base as u32,
                    !key.always_visible && !self.dynamic.contains(&key),
                ));
                mesh = Some((
                    start..vertices.len() as u64,
                    clusters.len() - 1,
                    count,
                    b.instances,
                ));
            }
            let models = models
                .into_iter()
                .map(|(key, placements)| {
                    let next = templates.len();
                    (*templates.entry(key).or_insert(next), placements)
                })
                .collect();
            cells.push(PreparedCell {
                key,
                proxy,
                bounds,
                mesh,
                models,
            });
        }
        let mut ordered: Vec<_> = templates.into_iter().collect();
        ordered.sort_unstable_by_key(|(_, id)| *id);
        let templates = ordered
            .into_iter()
            .map(|(key, _)| Arc::unwrap_or_clone(key))
            .collect();
        PreparedPage {
            #[cfg(feature = "baking")]
            detail: None,
            dynamic: self.dynamic.into_iter().collect(),
            vertices,
            clusters,
            cells,
            templates,
        }
    }
}

#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
struct PreparedCell {
    key: CellKey,
    proxy: bool,
    bounds: Bounds,
    mesh: Option<(Range<u64>, usize, u32, Vec<Instance>)>,
    models: Vec<(usize, Vec<Instance>)>,
}

/// Relocatable packed vertices, cluster cuts and a deduplicated template table.
#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
pub struct PreparedPage {
    dynamic: std::collections::BTreeSet<CellKey>,
    #[cfg(feature = "baking")]
    detail: Option<refinement::Descriptor>,
    #[cfg_attr(feature = "baking", serde(with = "serde_bytes"))]
    vertices: Vec<u8>,
    clusters: Vec<clusters::Tree>,
    cells: Vec<PreparedCell>,
    templates: Vec<TemplateKey>,
}

impl PreparedPage {
    fn upload(
        self,
        device: &wgpu::Device,
        templates: &mut Templates<Buffers>,
        pool: Option<(&mut pages::Pool, &wgpu::Queue)>,
    ) -> Map {
        let vertices = self.vertices;
        let bytes = vertices.len() as u64;
        let allocation = pool.and_then(|(pages, queue)| {
            pages
                .reserve(device, bytes)
                .map(|(slot, buffer)| (slot, buffer, queue))
        });
        let offset = allocation.as_ref().map_or(0, |(s, _, _)| s.range.start);
        let mut clusters = self.clusters;
        if offset != 0 {
            let base = (offset / std::mem::size_of::<crate::packed::PackedVertex>() as u64) as u32;
            for tree in &mut clusters {
                tree.relocate(base);
            }
        }
        // The compiler already interned these keys. Resolve GPU buffers and
        // index widths once per distinct template, even across many cells.
        let mut template_bytes = 0;
        let models_by_id: Vec<_> = self
            .templates
            .into_iter()
            .map(|key| {
                let key = Arc::new(key);
                let count = key.1.len() as u32;
                let shared = templates.get(key.clone(), || {
                    let mut encoded = Vec::new();
                    append_indices(&mut encoded, &key.1);
                    Buffers::new(device, &key.0, &encoded)
                });
                template_bytes += shared.bytes();
                let format = if key.1.iter().all(|&i| i < u16::MAX as u32) {
                    wgpu::IndexFormat::Uint16
                } else {
                    wgpu::IndexFormat::Uint32
                };
                Geometry {
                    cluster_id: None,
                    shared: Some(shared),
                    vertices: 0..key.0.len() as u64,
                    indices: 0..u64::from(count) * format.byte_size() as u64,
                    format,
                    count,
                }
            })
            .collect();
        let mut instances = Vec::<u8>::new();
        let mut groups = BTreeMap::new();
        let mut triangles = 0;
        for PreparedCell {
            key,
            proxy,
            bounds,
            mesh,
            models,
        } in self.cells
        {
            let mut draws = Vec::new();
            if let Some((range, id, count, placements)) = mesh {
                let geometry = Geometry {
                    cluster_id: Some(id),
                    shared: None,
                    vertices: range,
                    indices: 0..0,
                    format: wgpu::IndexFormat::Uint32,
                    count,
                };
                append_draw(
                    &mut draws,
                    &mut instances,
                    &mut triangles,
                    geometry,
                    placements,
                );
            }
            for (index, placements) in models {
                let geometry = models_by_id[index].clone();
                append_draw(
                    &mut draws,
                    &mut instances,
                    &mut triangles,
                    geometry,
                    placements,
                );
            }
            if draws.is_empty() {
                continue;
            }
            let group = groups
                .entry((
                    key.x.div_euclid(4),
                    key.z.div_euclid(4),
                    key.always_visible,
                    proxy,
                ))
                .or_insert_with(|| Group {
                    proxy,
                    ..Group::default()
                });
            group.bounds.include(bounds.lo);
            group.bounds.include(bounds.hi);
            group.cells.push(Cell { key, bounds, draws });
        }
        debug_assert_eq!(vertices.len() as u64, bytes);
        let (local, slot) = if let Some((slot, page, queue)) = allocation {
            queue.write_buffer(&page, offset, &vertices);
            (page, Some(slot))
        } else {
            (
                buffer(
                    device,
                    "Static vertices",
                    &vertices,
                    wgpu::BufferUsages::VERTEX,
                ),
                None,
            )
        };
        Map {
            dynamic: self.dynamic.into_iter().collect(),
            local,
            slot,
            clusters,
            #[cfg(feature = "baking")]
            refinement: self.detail.map(Into::into),
            instances,
            template_bytes,
            groups: groups.into_values().collect(),
            triangles,
        }
    }
}

/// Perspective detail thresholds in world units and projected pixels per unit.
/// Separate enter/exit thresholds prevent flicker while moving around a boundary.
#[derive(Clone, Copy, PartialEq)]
pub struct DetailPolicy {
    pub always_near: f32,
    pub enter_distance: f32,
    pub exit_distance: f32,
    pub enter_pixels: f32,
    pub exit_pixels: f32,
    pub reflection_scale: f32,
}
impl Default for DetailPolicy {
    fn default() -> Self {
        Self {
            always_near: 12.,
            enter_distance: 43.,
            exit_distance: 49.,
            enter_pixels: 11.,
            exit_pixels: 9.,
            reflection_scale: 0.45,
        }
    }
}
impl DetailPolicy {
    /// Distance at which the main view can first select detailed cells.
    /// Hosts can add a camera offset or collision margin when prefetching.
    pub fn detail_radius(self, view: Mat4, height: u32, quality: f32) -> f32 {
        let focal = view.row(1).truncate().length() * height as f32 * 0.5;
        self.radius(focal, quality, false)
    }

    fn radius(self, focal: f32, quality: f32, keep: bool) -> f32 {
        let (limit, pixels) = if keep {
            (self.exit_distance, self.exit_pixels)
        } else {
            (self.enter_distance, self.enter_pixels)
        };
        let screen_limit = if pixels > 0. {
            focal * quality / pixels
        } else {
            f32::INFINITY
        };
        self.always_near.max((quality * limit).min(screen_limit))
    }
}

// A permanent page extends the resident silhouette. A district supplies
// replacements. Their IDs are independent even when sharing a GPU page.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
enum PageId {
    Base(usize),
    District(usize),
}

pub struct Scene {
    // Main, reflection, shadow, static, dynamic, Hi-Z each retain independent uploads.
    streams: [Vec<batches::Streams>; 6],
    batch_scratch: batches::Scratch,
    pass_index: [usize; 6],
    selection: Option<(Mat4, Vec3, u32, f32, DetailPolicy)>,
    revision: u64,
    cache_stats: [u32; 3],
    main_work: crate::frame::StaticWork,
    #[cfg(feature = "baking")]
    detail_plan: Option<(Mat4, u32, f32, u64, Vec<Request>)>,
    height: u32,
    base: Map,
    device: wgpu::Device,
    templates: Templates<Buffers>,
    chunks: BTreeMap<PageId, Map>,
    pages: pages::Pool,
    draw_order: Vec<PageId>,
    scratch: [HashSet<CellKey>; 2],
    shadow: shadows::Selection,
    residency_changed: bool,
    near: HashSet<CellKey>,
    reflected: HashSet<CellKey>,
    proxies: HashSet<CellKey>,
    blockers: Vec<Blocker>,
    pub policy: DetailPolicy,
    pub quality: f32,
    /// Per-frame counters in order: main triangles, resident expanded triangles,
    /// resident GPU geometry KiB, detail maps, near cells, frustum rejects, main cells,
    /// main/reflection/shadow draws, repeated instances, reflected triangles,
    /// occlusion rejects, shadow triangles. Counts exclude external passes.
    pub stats: [u32; 14],
    pub cluster_stats: ClusterStats,
    pub main: wgpu::RenderPipeline,
    /// Existing always-reflecting clients may bind this directly. With optional
    /// passes use reflection_pipeline(), since this aliases main when disabled.
    pub mirror: wgpu::RenderPipeline,
    mirror_enabled: bool,
}
impl Scene {
    pub fn new(
        device: &wgpu::Device,
        base: Builder,
        main: wgpu::RenderPipeline,
        mirror: wgpu::RenderPipeline,
        blockers: Vec<Blocker>,
    ) -> Self {
        Self::with_optional_mirror(device, base, main, Some(mirror), blockers)
    }

    /// Switch material pipelines between frames without invalidating geometry,
    /// cluster cuts or streamed maps. None disables the reflection pass.
    pub fn set_pipelines(
        &mut self,
        main: wgpu::RenderPipeline,
        mirror: Option<wgpu::RenderPipeline>,
    ) {
        self.mirror_enabled = mirror.is_some();
        self.mirror = mirror.unwrap_or_else(|| main.clone());
        self.main = main;
        self.revision = self.revision.wrapping_add(1);
    }

    pub fn reflection_pipeline(&self) -> Option<&wgpu::RenderPipeline> {
        self.mirror_enabled.then_some(&self.mirror)
    }

    /// Construct a scene without compiling a disabled reflection pipeline.
    pub fn with_optional_mirror(
        device: &wgpu::Device,
        base: Builder,
        main: wgpu::RenderPipeline,
        mirror: Option<wgpu::RenderPipeline>,
        blockers: Vec<Blocker>,
    ) -> Self {
        Self::from_prepared(device, base.prepare(), main, mirror, blockers)
    }
    /// Start directly from a complete root prepared by the asset compiler.
    pub fn from_prepared(
        device: &wgpu::Device,
        base: PreparedPage,
        main: wgpu::RenderPipeline,
        mirror: Option<wgpu::RenderPipeline>,
        blockers: Vec<Blocker>,
    ) -> Self {
        let mut templates = Templates::new();
        let base = base.upload(device, &mut templates, None);
        templates.refresh(Buffers::bytes);
        Self {
            device: device.clone(),
            templates,
            base,
            mirror_enabled: mirror.is_some(),
            mirror: mirror.unwrap_or_else(|| main.clone()),
            main,
            blockers,
            chunks: BTreeMap::new(),
            pages: Default::default(),
            draw_order: vec![],
            scratch: Default::default(),
            shadow: Default::default(),
            streams: Default::default(),
            batch_scratch: Default::default(),
            pass_index: [0; 6],
            selection: None,
            revision: 0,
            cache_stats: [0; 3],
            main_work: Default::default(),
            #[cfg(feature = "baking")]
            detail_plan: None,
            height: 1,
            residency_changed: true,
            near: HashSet::new(),
            reflected: HashSet::new(),
            proxies: HashSet::new(),
            quality: 1.,
            policy: DetailPolicy::default(),
            stats: [0; 14],
            cluster_stats: ClusterStats::default(),
        }
    }
    /// Replace the root and discard its permanent pages between submitted frames. Districts, their
    /// shared vertex pages and the current detail hysteresis remain valid.
    /// The next selection invalidates dependent view and shadow caches.
    pub fn replace_base(&mut self, builder: Builder) {
        self.base = builder.upload(&self.device, &mut self.templates, None);
        self.chunks.retain(|id, map| {
            if matches!(id, PageId::District(_)) {
                return true;
            }
            if let Some(slot) = map.slot.take() {
                self.pages.release(slot);
            }
            false
        });
        self.draw_order
            .retain(|id| matches!(id, PageId::District(_)));
        self.templates.refresh(Buffers::bytes);
        self.shadow = Default::default();
        self.residency_changed = true;
        self.invalidate();
    }

    pub fn insert(&mut self, id: usize, builder: Builder) {
        let map = builder.upload(&self.device, &mut self.templates, None);
        self.replace(PageId::District(id), map);
    }
    /// Insert between submitted frames. Small streamed meshes share 2 MiB
    /// vertex pages and one draw per visible page before any Hi-Z split.
    /// Submit commands using an evicted map before reusing its slot, since
    /// queue writes execute ahead of commands in the next submission.
    pub fn insert_pooled(&mut self, queue: &wgpu::Queue, id: usize, builder: Builder) {
        self.insert_prepared(queue, id, builder.prepare());
    }

    /// Add or replace part of the permanent base between submitted frames.
    /// This uses the same pooled vertex storage and template cache as districts,
    /// but never participates in distance selection as a detail or proxy map.
    /// A district with the same numeric ID can be evicted independently.
    pub fn insert_base_page(&mut self, queue: &wgpu::Queue, id: usize, builder: Builder) {
        self.insert_prepared_base(queue, id, builder.prepare());
    }

    /// Installed permanent pages, for synchronizing client-side data when
    /// replacing the entire base. The root and districts are excluded.
    pub fn base_pages(&self) -> impl Iterator<Item = usize> + '_ {
        self.chunks.keys().filter_map(|id| match id {
            PageId::Base(i) => Some(*i),
            PageId::District(_) => None,
        })
    }

    pub fn insert_prepared(&mut self, queue: &wgpu::Queue, id: usize, page: PreparedPage) {
        self.upload_page(queue, PageId::District(id), page);
    }
    pub fn insert_prepared_base(&mut self, queue: &wgpu::Queue, id: usize, page: PreparedPage) {
        self.upload_page(queue, PageId::Base(id), page);
    }
    fn upload_page(&mut self, queue: &wgpu::Queue, id: PageId, builder: PreparedPage) {
        let map = builder.upload(
            &self.device,
            &mut self.templates,
            Some((&mut self.pages, queue)),
        );
        self.replace(id, map);
    }
    fn replace(&mut self, id: PageId, map: Map) {
        let changed = match id {
            PageId::District(_) => shadows::Selection::changed,
            PageId::Base(_) => shadows::Selection::base_changed,
        };
        changed(&mut self.shadow, &map.groups);
        if let Some(previous) = self.chunks.insert(id, map) {
            changed(&mut self.shadow, &previous.groups);
            if let Some(slot) = previous.slot {
                self.pages.release(slot);
            }
        }
        // Keep maps sharing a vertex buffer adjacent. The pass builder joins
        // their indices but preserves cell boundaries for GPU occlusion tests.
        self.draw_order.clear();
        self.draw_order.extend(self.chunks.keys().copied());
        self.draw_order
            .sort_unstable_by_key(|&id| (self.chunks[&id].slot.as_ref().map(|s| s.page), id));
        self.templates.refresh(Buffers::bytes);
        self.residency_changed = true;
        self.invalidate();
    }
    pub fn remove(&mut self, id: usize) -> bool {
        let id = PageId::District(id);
        let Some(previous) = self.chunks.remove(&id) else {
            return false;
        };
        self.shadow.changed(&previous.groups);
        if let Some(slot) = previous.slot {
            self.pages.release(slot);
        }
        self.draw_order.retain(|&key| key != id);
        self.templates.refresh(Buffers::bytes);
        self.residency_changed = true;
        self.invalidate();
        true
    }
    pub fn chunk(&self, id: usize) -> Option<&Map> {
        self.chunks.get(&PageId::District(id))
    }
    /// Resident GPU geometry. Kept for existing paging clients.
    pub fn resident_bytes(&self) -> u64 {
        self.geometry_gpu_bytes()
    }
    /// GPU geometry buffer sizes, counting shared templates once. Includes
    /// pass streams, excludes external Hi-Z scratch and driver overhead.
    pub fn geometry_gpu_bytes(&self) -> u64 {
        self.templates.bytes
            + self.base.local.size()
            + self.pages.bytes()
            + self
                .chunks
                .values()
                .filter(|m| m.slot.is_none())
                .map(|m| m.local.size())
                .sum::<u64>()
            + self
                .streams
                .iter()
                .flatten()
                .map(batches::Streams::gpu_bytes)
                .sum::<u64>()
    }
    /// Retained CPU geometry payloads (cluster trees, placements, template
    /// keys and cached uploads). Excludes container overhead and frame scratch.
    pub fn geometry_cpu_bytes(&self) -> u64 {
        std::iter::once(&self.base)
            .chain(self.chunks.values())
            .map(|m| m.local_bytes() - m.vertex_bytes())
            .sum::<u64>()
            + self
                .templates
                .entries
                .keys()
                .map(|key| (key.0.capacity() + 4 * key.1.capacity()) as u64)
                .sum::<u64>()
            + self.batch_scratch.bytes()
            + self
                .streams
                .iter()
                .flatten()
                .map(batches::Streams::cpu_bytes)
                .sum::<u64>()
    }
    /// Geometry, selected tiers, quality and pipeline generation after select.
    /// Callers caching rendered pixels must also track camera and material inputs.
    pub fn revision(&self) -> u64 {
        self.revision
    }
    /// Most recent unsplit main plan, after CPU visibility, LOD, instancing
    /// and batching. Retained across reflections, shadows and layer restores.
    /// GPU Hi-Z may reject additional triangles after these counts are known.
    pub fn main_work(&self) -> crate::frame::StaticWork {
        self.main_work
    }

    /// Cumulative selection hits, draw plan hits and draw plan builds.
    pub fn cache_stats(&self) -> [u32; 3] {
        self.cache_stats
    }
    fn invalidate(&mut self) {
        self.revision = self.revision.wrapping_add(1);
        self.selection = None;
        #[cfg(feature = "baking")]
        {
            self.detail_plan = None;
        }
        for slot in self.streams.iter_mut().flatten() {
            slot.invalidate();
        }
    }
    /// Call once before drawing. Returns whether camera detail or residency changed.
    /// For independent shadow selection use select_shadows to invalidate static depth.
    pub fn select(&mut self, view: Mat4, eye: Vec3, height: u32) -> bool {
        self.pass_index = [0; 6];
        let mut expired = false;
        for pool in &mut self.streams {
            let n = pool.len();
            pool.retain_mut(batches::Streams::recent);
            expired |= pool.len() != n;
        }
        let key = (view, eye, height, self.quality, self.policy);
        if self.selection == Some(key) {
            self.cache_stats[0] = self.cache_stats[0].wrapping_add(1);
            self.stats[0] = 0;
            self.stats[5..].fill(0);
            if expired {
                self.stats[2] = (self.resident_bytes() / 1024) as u32;
            }
            self.cluster_stats = ClusterStats::default();
            return false;
        }
        self.height = height;
        let [mut near, mut reflected] = std::mem::take(&mut self.scratch);
        near.clear();
        reflected.clear();
        let changed_maps = std::mem::take(&mut self.residency_changed);
        if changed_maps {
            self.proxies.clear();
        }
        let bytes = self.resident_bytes();
        let mut tri = self.base.triangles;
        let focal = view.row(1).truncate().length() * height as f32 * 0.5;
        // Compute enter/retain thresholds once for the frame, including
        // the lower-detail reflection cut.
        let radii = |q| [false, true].map(|keep| self.policy.radius(focal, q, keep));
        let main = radii(self.quality);
        let mirror = radii(self.quality * self.policy.reflection_scale);
        let mut districts = 0;
        for (id, map) in &self.chunks {
            tri = tri.saturating_add(map.triangles);
            if matches!(id, PageId::Base(_)) {
                continue;
            }
            districts += 1;
            for group in &map.groups {
                if group.proxy {
                    if changed_maps {
                        self.proxies.extend(group.cells.iter().map(|c| c.key));
                    }
                    continue;
                }
                if group.bounds.distance(eye) >= main[1] {
                    continue;
                }
                for cell in &group.cells {
                    let distance = cell.bounds.distance(eye);
                    let key = cell.key;
                    if distance < main[self.near.contains(&key) as usize] {
                        near.insert(key);
                        if distance < mirror[self.reflected.contains(&key) as usize] {
                            reflected.insert(key);
                        }
                    }
                }
            }
        }
        self.stats = [0; 14];
        self.cluster_stats = ClusterStats::default();
        self.stats[1] = tri;
        self.stats[2] = (bytes / 1024) as u32;
        self.stats[3] = districts;
        self.stats[4] = near.len() as u32;
        let changed = changed_maps || near != self.near;
        if changed
            || reflected != self.reflected
            || self
                .selection
                .is_none_or(|(_, _, h, q, p)| (h, q, p) != (height, self.quality, self.policy))
        {
            self.invalidate();
        }
        self.selection = Some(key);
        self.scratch = [
            std::mem::replace(&mut self.near, near),
            std::mem::replace(&mut self.reflected, reflected),
        ];
        changed
    }

    /// Draw mode 0 (main), 1 (reflection) or 2 (shadow) after binding the pipeline.
    pub fn draw(
        &mut self,
        queue: &wgpu::Queue,
        pass: &mut wgpu::RenderPass<'_>,
        view: Mat4,
        eye: Vec3,
        mode: usize,
    ) {
        assert!(mode <= 2);
        self.submit(queue, Some(pass), None, view, eye, mode);
    }

    /// Draw main cells without Builder::mark_dynamic, for a reusable opaque layer.
    pub fn draw_static(
        &mut self,
        queue: &wgpu::Queue,
        pass: &mut wgpu::RenderPass<'_>,
        view: Mat4,
        eye: Vec3,
    ) {
        self.submit(queue, Some(pass), None, view, eye, 3);
    }

    /// Draw only Builder::mark_dynamic cells over the cached layer.
    pub fn draw_dynamic(
        &mut self,
        queue: &wgpu::Queue,
        pass: &mut wgpu::RenderPass<'_>,
        view: Mat4,
        eye: Vec3,
    ) {
        self.submit(queue, Some(pass), None, view, eye, 4);
    }

    /// Encode current-frame GPU visibility before opening the main pass.
    /// On true use HiZ::draw instead of Scene::draw(mode=0), otherwise draw
    /// normally. Main counters describe candidates before GPU rejection.
    pub fn prepare_hiz(
        &mut self,
        hiz: &mut crate::hiz::HiZ,
        queue: &wgpu::Queue,
        enc: &mut wgpu::CommandEncoder,
        view: Mat4,
        eye: Vec3,
    ) -> bool {
        if !hiz.allow(view, eye, self.revision) {
            return false;
        }
        hiz.set_depth(None);
        if !hiz.begin(view, &self.blockers) {
            return false;
        }
        let old = self.stats;
        let clusters = self.cluster_stats;
        self.submit(queue, None, Some(hiz), view, eye, 5);
        if hiz.encode(queue, enc, view) {
            return true;
        }
        self.stats = old;
        self.cluster_stats = clusters;
        false
    }

    /// Split an opaque frame without drawing geometry twice. The callback must
    /// clear standard depth to 1, call HiZ::draw_early with the supplied main
    /// pipeline, and store both color and depth. Use a full-viewport sampleable
    /// depth attachment. On success load those attachments and call HiZ::draw
    /// for the remainder. On failure the callback never runs, so draw normally.
    #[allow(clippy::too_many_arguments)]
    pub fn prepare_hiz_with_depth(
        &mut self,
        hiz: &mut crate::hiz::HiZ,
        queue: &wgpu::Queue,
        enc: &mut wgpu::CommandEncoder,
        view: Mat4,
        eye: Vec3,
        depth: &wgpu::TextureView,
        early: impl FnOnce(&mut wgpu::CommandEncoder, &wgpu::RenderPipeline, &crate::hiz::HiZ),
    ) -> bool {
        if !hiz.allow(view, eye, self.revision)
            || !depth
                .texture()
                .usage()
                .contains(wgpu::TextureUsages::TEXTURE_BINDING)
        {
            return false;
        }
        hiz.set_depth(Some(depth));
        if !hiz.begin(view, &self.blockers) {
            return false;
        }
        let old = self.stats;
        let clusters = self.cluster_stats;
        self.submit(queue, None, Some(hiz), view, eye, 5);
        if !hiz.prepare(queue, view) {
            self.stats = old;
            self.cluster_stats = clusters;
            return false;
        }
        // One large batch may have been divided into foreground and late ranges.
        self.stats[7] = old[7] + hiz.draw_count();
        early(enc, &self.main, hiz);
        hiz.encode_prepared(enc);
        true
    }

    fn submit(
        &mut self,
        queue: &wgpu::Queue,
        pass: Option<&mut wgpu::RenderPass<'_>>,
        hiz: Option<&mut crate::hiz::HiZ>,
        view: Mat4,
        eye: Vec3,
        pool: usize,
    ) {
        let mode = if pool >= 3 { 0 } else { pool };
        let dynamic = match pool {
            3 => Some(false),
            4 => Some(true),
            _ => None,
        };
        let index = self.pass_index[pool];
        self.pass_index[pool] += 1;
        let slots = &mut self.streams[pool];
        if index == slots.len() {
            slots.push(Default::default());
        }
        let slot = &mut slots[index];
        let key = (view, eye, self.quality);
        // Shadow selection has independent light hysteresis and already caches its depth.
        let hit = mode != 2 && slot.plan == Some(key);
        if hit {
            self.cache_stats[1] = self.cache_stats[1].wrapping_add(1);
        } else {
            self.cache_stats[2] = self.cache_stats[2].wrapping_add(1);
            slot.stats = [0; 14];
            slot.clusters = ClusterStats::default();
            let mut list = batches::List::new(&mut self.batch_scratch);
            let cut = clusters::Cut::new(view, self.height, self.quality);
            let planes = cut.planes;
            let (selected, proxies) = match mode {
                1 => (&self.reflected, &self.proxies),
                2 if self.shadow.enabled() => (&self.shadow.detail, &self.shadow.proxies),
                _ => (&self.near, &self.proxies),
            };
            for (streamed, map) in std::iter::once((false, &self.base)).chain(
                self.draw_order
                    .iter()
                    .map(|id| (matches!(id, PageId::District(_)), &self.chunks[id])),
            ) {
                for group in &map.groups {
                    let tier = if !streamed {
                        Tier::Resident
                    } else if group.proxy {
                        Tier::Proxy
                    } else {
                        Tier::Detail
                    };
                    let active = |cell: &Cell| {
                        selected_tier(cell.key, selected, proxies) == tier
                            && dynamic.is_none_or(|want| map.dynamic.contains(&cell.key) == want)
                    };
                    if !group.cells[0].key.always_visible && !group.bounds.visible(&planes) {
                        if mode == 0 {
                            slot.stats[5] +=
                                group.cells.iter().filter(|c| active(c)).count() as u32;
                        }
                        continue;
                    }
                    for cell in &group.cells {
                        if !active(cell) {
                            continue;
                        }
                        if !cell.key.always_visible {
                            if !cell.bounds.visible(&planes) {
                                if mode == 0 {
                                    slot.stats[5] += 1
                                }
                                continue;
                            }
                            if mode == 0
                                && hiz.is_none()
                                && !map.dynamic.contains(&cell.key)
                                && hidden(&self.blockers, eye, cell.bounds.lo, cell.bounds.hi)
                            {
                                slot.stats[12] += 1;
                                continue;
                            }
                        }
                        if mode == 0 {
                            slot.stats[6] += 1
                        }
                        let animated = map.dynamic.contains(&cell.key);
                        for d in &cell.draws {
                            let g = &d.geometry;
                            let test = !cell.key.always_visible && !animated;
                            let bounds = test.then_some((cell.bounds.lo, cell.bounds.hi));
                            let count = if g.shared.is_some() {
                                list.model(map, d, bounds, animated);
                                g.count
                            } else {
                                list.mesh(&map.local, bounds, animated, |out| {
                                    let stats =
                                        map.append_indices(g, out, (mode == 0).then_some(&cut));
                                    if mode == 0 {
                                        slot.clusters += stats;
                                    }
                                })
                            };
                            slot.stats[[0, 11, 13][mode]] += count / 3 * d.count;
                            if mode == 0 && d.count > 1 {
                                slot.stats[10] += d.count
                            }
                        }
                    }
                }
            }
            slot.stats[7 + mode] =
                list.prepare(&self.device, queue, slot, &mut self.batch_scratch, hiz.is_some());
            slot.plan = Some(key);
        }
        if mode == 0 && dynamic.is_none() {
            self.main_work = slot.work;
        }
        slot.replay(pass, hiz);
        for (total, n) in self.stats.iter_mut().zip(slot.stats) {
            *total += n;
        }
        self.cluster_stats += slot.clusters;
        if !hit {
            self.stats[2] = (self.resident_bytes() / 1024) as u32;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn arbitrary_model_batches_by_content_and_bounds_follow_each_placement() {
        let vertices = [[0., 0., 0.], [1., 0., 0.], [0., 2., 0.]].map(|pos| Vertex {
            pos,
            normal: [0., 0., 1.],
            color: [1.; 3],
            surface: 3.,
            finish: [0.3, 0.1],
        });
        let a = Model::from_triangles(&vertices).unwrap();
        let b = Model::from_triangles(&vertices).unwrap();
        let mut changed = vertices;
        changed[1].finish[0] = 0.7;
        let distinct = Model::from_triangles(&changed).unwrap();
        let mut builder = Builder::default();
        let key = CellKey {
            layer: 1,
            x: 0,
            z: 0,
            always_visible: false,
        };
        let affine = Mat4::from_cols(
            glam::Vec4::Y * 2.,
            -glam::Vec4::X * 3.,
            glam::Vec4::Z,
            glam::vec4(10., 1., -2., 1.),
        );
        builder
            .add_model(key, false, &a, Mat4::IDENTITY, [1.; 4])
            .unwrap();
        builder
            .add_model(key, false, &b, affine, [0.5, 1., 0., 4.])
            .unwrap();
        builder
            .add_model(key, false, &distinct, Mat4::IDENTITY, [1.; 4])
            .unwrap();
        builder
            .add_model(key, true, &a, Mat4::IDENTITY, [1.; 4])
            .unwrap();
        let cell = &builder.cells[&(key, false)];
        assert_eq!(cell.models.len(), 2);
        assert_eq!(cell.models[&a.key].len(), 2);
        assert_eq!(cell.models[&a.key][1][4], [0.5, 1., 0., 4.]);
        assert_eq!(cell.bounds.lo, Vec3::new(0., 0., -2.));
        assert_eq!(cell.bounds.hi, Vec3::new(10., 3., 0.));
        assert_eq!(builder.cells[&(key, true)].models.len(), 1);
        assert!(builder
            .add_model(key, false, &a, Mat4::ZERO, [1.; 4])
            .is_err());
        assert!(Model::from_triangles(&vertices[..2]).is_err());
    }
    #[test]
    fn template_residency_counts_shared_geometry_once_and_releases_last_owner() {
        let mut templates = Templates::new();
        let key = (vec![1, 2], vec![0, 1, 2]);
        let a = templates.get(key.clone(), || 64u64);
        let b = templates.get(key.clone(), || panic!("identical template uploaded twice"));
        assert!(Arc::ptr_eq(&a, &b));
        let different = templates.get((key.0, vec![0, 2, 1]), || 64);
        templates.refresh(|n| *n);
        assert_eq!(templates.bytes, 128);
        drop((a, different));
        templates.refresh(|n| *n);
        assert_eq!(templates.bytes, 64);
        drop(b);
        templates.refresh(|n| *n);
        assert_eq!(templates.bytes, 0);
        assert!(templates.entries.is_empty());
    }
    #[test]
    fn loaded_proxies_replace_only_matching_cells_until_unloaded() {
        let key = CellKey {
            layer: 7,
            x: 1,
            z: 3,
            always_visible: false,
        };
        let legacy = CellKey { layer: 8, ..key };
        let mut proxies = HashSet::from([key]);
        let near = HashSet::from([key, legacy]);
        let far = HashSet::new();
        assert_eq!(selected_tier(key, &far, &proxies), Tier::Proxy);
        assert_eq!(selected_tier(key, &near, &proxies), Tier::Detail);
        assert_eq!(selected_tier(legacy, &far, &proxies), Tier::Resident);
        assert_eq!(selected_tier(legacy, &near, &proxies), Tier::Detail);
        proxies.clear();
        assert_eq!(selected_tier(key, &far, &proxies), Tier::Resident);
    }

    #[test]
    fn small_batches_use_aligned_short_indices_and_large_batches_keep_all_bits() {
        let mut data = vec![];
        assert_eq!(
            append_indices(&mut data, &[0, 1, 2]),
            (0..6, wgpu::IndexFormat::Uint16)
        );
        assert_eq!(
            append_indices(&mut data, &[0, 1, 70000]),
            (8..20, wgpu::IndexFormat::Uint32)
        );
        assert_eq!(u32::from_ne_bytes(data[16..20].try_into().unwrap()), 70000);
    }
    #[test]
    fn detail_has_hysteresis_and_reflection_falls_back_earlier() {
        let p = DetailPolicy::default();
        assert!(45. >= p.detail_radius(Mat4::IDENTITY, 1400, 1.));
        assert!(45. < p.radius(700., 1., true));
        assert!(30. < p.detail_radius(Mat4::IDENTITY, 1400, 1.));
        assert!(30. >= p.radius(700., p.reflection_scale, true));
        assert!(10. < p.detail_radius(Mat4::IDENTITY, 40, p.reflection_scale));
    }
    #[test]
    fn occlusion_requires_complete_coverage_without_intersection() {
        let blockers = [([-1., -1., 2.], [1., 1., 3.])];
        let lo = Vec3::new(-1., -1., 5.);
        let hi = Vec3::new(1., 1., 6.);
        assert!(hidden(&blockers, Vec3::ZERO, lo, hi));
        assert!(!hidden(&blockers, Vec3::ZERO, lo, Vec3::new(5., 1., 6.)));
        assert!(!hidden(&blockers, Vec3::ZERO, Vec3::new(0., 0., 2.5), hi));
        assert!(!hidden(&blockers, Vec3::new(0., 0., 2.5), lo, hi));
    }
}
