//! Deterministic procedural meshes: modular street grids, road ribbons,
//! oriented trail ribbons, and shared indexed geometry for navigation and
//! collision.
use super::asset::{Primitive, Vertex};
use glam::{Mat4, Quat, Vec3};
use std::collections::BTreeMap;
use std::fmt;

/// Validation and assembly failures.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    InvalidCellSize,
    UnknownTemplate,
    InvalidGeometry,
    InvalidIndices,
    InvalidBounds,
    DegeneratePath,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidCellSize => "cell size must be finite and positive",
            Self::UnknownTemplate => "grid cell references an unknown template",
            Self::InvalidGeometry => "non-finite or empty mesh geometry",
            Self::InvalidIndices => "triangle indices out of range or not a multiple of three",
            Self::InvalidBounds => "mesh bounds are non-finite or inverted",
            Self::DegeneratePath => {
                "path needs at least two distinct finite samples, or is vertical/u-turn"
            }
        })
    }
}

/// Yaw about +Y in 90° steps.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum QuarterTurn {
    Deg0,
    Deg90,
    Deg180,
    Deg270,
}

impl QuarterTurn {
    pub fn radians(self) -> f32 {
        match self {
            Self::Deg0 => 0.,
            Self::Deg90 => std::f32::consts::FRAC_PI_2,
            Self::Deg180 => std::f32::consts::PI,
            Self::Deg270 => std::f32::consts::FRAC_PI_2 * 3.,
        }
    }

    pub fn rotation(self) -> Quat {
        Quat::from_rotation_y(self.radians())
    }
}

/// Named mesh piece stored in a [`Palette`].
pub struct Template {
    pub name: String,
    pub primitives: Vec<Primitive>,
}

/// Lookup table of named templates. Names are sorted so material merges stay
/// deterministic across runs.
#[derive(Default)]
pub struct Palette {
    templates: BTreeMap<String, Vec<Primitive>>,
}

impl Palette {
    pub fn new() -> Self {
        Self::default()
    }

    /// Replace or insert a named template after validating every primitive.
    pub fn insert(
        &mut self,
        name: impl Into<String>,
        primitives: Vec<Primitive>,
    ) -> Result<(), Error> {
        let name = name.into();
        if name.is_empty() || primitives.is_empty() {
            return Err(Error::InvalidGeometry);
        }
        for p in &primitives {
            validate_primitive(p)?;
        }
        self.templates.insert(name, primitives);
        Ok(())
    }

    pub fn insert_template(&mut self, template: Template) -> Result<(), Error> {
        self.insert(template.name, template.primitives)
    }

    pub fn get(&self, name: &str) -> Option<&[Primitive]> {
        self.templates.get(name).map(|p| p.as_slice())
    }
}

/// One modular instance on an orthogonal street grid.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GridCell {
    pub template: String,
    pub column: i32,
    pub row: i32,
    pub turn: QuarterTurn,
}

/// Place modular templates on a grid. Cell centers sit at
/// `(column * cell_size, 0, row * cell_size)`. Primitives are transformed
/// (positions, normals, UVs carried, indices remapped) and merged by material.
pub fn assemble_grid(
    palette: &Palette,
    cells: &[GridCell],
    cell_size: f32,
) -> Result<Vec<Primitive>, Error> {
    if !cell_size.is_finite() || cell_size <= 0. {
        return Err(Error::InvalidCellSize);
    }
    let mut by_material: BTreeMap<usize, Primitive> = BTreeMap::new();
    for cell in cells {
        let Some(templates) = palette.get(&cell.template) else {
            return Err(Error::UnknownTemplate);
        };
        let translation = Vec3::new(
            cell.column as f32 * cell_size,
            0.,
            cell.row as f32 * cell_size,
        );
        let transform = Mat4::from_rotation_translation(cell.turn.rotation(), translation);
        for src in templates {
            append_transformed(&mut by_material, src, transform)?;
        }
    }
    let out: Vec<_> = by_material.into_values().collect();
    for p in &out {
        validate_primitive(p)?;
    }
    Ok(out)
}

/// Catmull-Rom ribbon along `controls` for a curving road surface.
/// Samples eight segments per span; rejects non-finite input and degenerate paths.
/// Sharp bends clamp local half-width from curvature so the concave edge does not
/// fold; vertical tangents and u-turns are rejected instead of flipping indices.
pub fn spline_ribbon(
    controls: &[Vec3],
    half_width: f32,
    material: usize,
) -> Result<Primitive, Error> {
    if controls.len() < 2
        || !half_width.is_finite()
        || half_width <= 0.
        || controls.iter().any(|p| !p.is_finite())
    {
        return Err(Error::DegeneratePath);
    }
    let points = distinct_path_points(sample_catmull(controls))?;

    let mut rights = Vec::with_capacity(points.len());
    for i in 0..points.len() {
        rights.push(ribbon_right(&points, i)?);
    }
    for i in 1..rights.len() {
        if rights[i - 1].dot(rights[i]) < -0.2 {
            return Err(Error::DegeneratePath);
        }
    }

    let mut widths = vec![half_width; points.len()];
    clamp_widths_for_curvature(&points, &rights, &mut widths)?;
    ensure_upward_strip(&points, &rights, &mut widths)?;

    let normals = vec![Vec3::Y; points.len()];
    build_ribbon_primitive(&points, &rights, &widths, &normals, material)
}

/// Camera-facing ribbon along arbitrary 3D sample points (particle trails).
///
/// Unlike [`spline_ribbon`], accepts vertical paths and sharp reversals. The
/// strip is oriented with `view_direction`; when a tangent is parallel to the
/// view axis a stable fallback normal keeps the frame finite (no NaNs). Local
/// half-width is clamped so the strip does not fold on itself. Near-parallel
/// samples, tight bends, and bounce reversals split the strip or skip only
/// fully zero-extent runs instead of rejecting the whole path.
pub fn trail_ribbon(
    points: &[Vec3],
    half_width: f32,
    material: usize,
    view_direction: Vec3,
) -> Result<Primitive, Error> {
    if points.len() < 2
        || !half_width.is_finite()
        || half_width <= 0.
        || !view_direction.is_finite()
        || view_direction.length_squared() < 1e-14
    {
        return Err(Error::DegeneratePath);
    }
    let view = view_direction.normalize();
    let facing = -view;
    if !facing.is_finite() {
        return Err(Error::DegeneratePath);
    }
    let points = distinct_path_points(points.iter().copied())?;

    let mut vertices = Vec::new();
    let mut indices = Vec::new();
    let mut v_length = 0_f32;
    let emitted = emit_trail_run(
        &mut vertices,
        &mut indices,
        &points,
        half_width,
        view,
        facing,
        &mut v_length,
    )?;
    if !emitted || vertices.is_empty() || indices.is_empty() {
        return Err(Error::DegeneratePath);
    }
    let primitive = Primitive {
        vertices,
        indices,
        material,
    };
    validate_primitive(&primitive)?;
    Ok(primitive)
}

/// Positions and remapped `u32` triangle indices merged across primitives.
#[derive(Clone, Debug, PartialEq)]
pub struct IndexedMesh {
    pub positions: Vec<[f32; 3]>,
    pub triangles: Vec<[u32; 3]>,
}

/// Validate primitives and merge them into one indexed mesh.
/// Vertex bases are remapped; out-of-range indices and `u32` overflow are rejected.
pub fn indexed_mesh(primitives: &[Primitive]) -> Result<IndexedMesh, Error> {
    let mut positions = Vec::new();
    let mut triangles = Vec::new();
    for p in primitives {
        validate_primitive(p)?;
        let base = u32::try_from(positions.len()).map_err(|_| Error::InvalidIndices)?;
        for v in &p.vertices {
            positions.push(v.position);
        }
        for tri in p.indices.chunks_exact(3) {
            triangles.push([
                base.checked_add(tri[0]).ok_or(Error::InvalidIndices)?,
                base.checked_add(tri[1]).ok_or(Error::InvalidIndices)?,
                base.checked_add(tri[2]).ok_or(Error::InvalidIndices)?,
            ]);
        }
    }
    Ok(IndexedMesh {
        positions,
        triangles,
    })
}

/// Expand indexed triangle lists into position triples for navigation and collision.
pub fn indexed_triangles(primitives: &[Primitive]) -> Result<Vec<[Vec3; 3]>, Error> {
    let IndexedMesh {
        positions,
        triangles,
    } = indexed_mesh(primitives)?;
    Ok(triangles
        .into_iter()
        .map(|[i, j, k]| {
            [
                Vec3::from_array(positions[i as usize]),
                Vec3::from_array(positions[j as usize]),
                Vec3::from_array(positions[k as usize]),
            ]
        })
        .collect())
}

/// Reject non-finite attributes, bad indices, and inverted or non-finite bounds.
pub fn validate_primitive(p: &Primitive) -> Result<(), Error> {
    if p.vertices.is_empty() || p.indices.is_empty() {
        return Err(Error::InvalidGeometry);
    }
    if p.indices.len() % 3 != 0 {
        return Err(Error::InvalidIndices);
    }
    let n = p.vertices.len();
    for &i in &p.indices {
        if i as usize >= n {
            return Err(Error::InvalidIndices);
        }
    }
    let mut lo = Vec3::splat(f32::INFINITY);
    let mut hi = Vec3::splat(f32::NEG_INFINITY);
    for v in &p.vertices {
        let pos = Vec3::from_array(v.position);
        let normal = Vec3::from_array(v.normal);
        if !pos.is_finite()
            || !normal.is_finite()
            || !v.uv[0].is_finite()
            || !v.uv[1].is_finite()
            || !v.color.iter().all(|c| c.is_finite())
        {
            return Err(Error::InvalidGeometry);
        }
        lo = lo.min(pos);
        hi = hi.max(pos);
    }
    if !lo.is_finite() || !hi.is_finite() || lo.cmpgt(hi).any() {
        return Err(Error::InvalidBounds);
    }
    Ok(())
}

fn vertex(p: Vec3, n: Vec3, uv: [f32; 2]) -> Vertex {
    Vertex {
        position: p.to_array(),
        normal: n.to_array(),
        uv,
        atlas_uv: [-1.; 2],
        color: [1.; 4],
        weights: [0.; 4],
        joints: [0; 4],
    }
}

fn append_transformed(
    by_material: &mut BTreeMap<usize, Primitive>,
    src: &Primitive,
    transform: Mat4,
) -> Result<(), Error> {
    validate_primitive(src)?;
    let dst = by_material
        .entry(src.material)
        .or_insert_with(|| Primitive {
            vertices: Vec::new(),
            indices: Vec::new(),
            material: src.material,
        });
    let base = dst.vertices.len() as u32;
    for v in &src.vertices {
        let p = transform.transform_point3(Vec3::from_array(v.position));
        let n = transform
            .transform_vector3(Vec3::from_array(v.normal))
            .normalize_or_zero();
        if !p.is_finite() || !n.is_finite() {
            return Err(Error::InvalidGeometry);
        }
        dst.vertices.push(Vertex {
            position: p.to_array(),
            normal: n.to_array(),
            uv: v.uv,
            atlas_uv: v.atlas_uv,
            color: v.color,
            joints: v.joints,
            weights: v.weights,
        });
    }
    dst.indices.extend(src.indices.iter().map(|i| base + *i));
    Ok(())
}

fn sample_catmull(controls: &[Vec3]) -> Vec<Vec3> {
    const SEGMENTS: usize = 8;
    if controls.len() == 2 {
        let mut out = Vec::with_capacity(SEGMENTS + 1);
        for i in 0..=SEGMENTS {
            let t = i as f32 / SEGMENTS as f32;
            out.push(controls[0].lerp(controls[1], t));
        }
        return out;
    }
    let mut padded = Vec::with_capacity(controls.len() + 2);
    padded.push(controls[0] * 2. - controls[1]);
    padded.extend_from_slice(controls);
    padded.push(controls[controls.len() - 1] * 2. - controls[controls.len() - 2]);
    let spans = controls.len() - 1;
    let mut out = Vec::with_capacity(spans * SEGMENTS + 1);
    for span in 0..spans {
        let p0 = padded[span];
        let p1 = padded[span + 1];
        let p2 = padded[span + 2];
        let p3 = padded[span + 3];
        let start = if span == 0 { 0 } else { 1 };
        for i in start..=SEGMENTS {
            let t = i as f32 / SEGMENTS as f32;
            out.push(catmull(p0, p1, p2, p3, t));
        }
    }
    out
}

fn catmull(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: f32) -> Vec3 {
    let t2 = t * t;
    let t3 = t2 * t;
    0.5 * ((2. * p1)
        + (-p0 + p2) * t
        + (2. * p0 - 5. * p1 + 4. * p2 - p3) * t2
        + (-p0 + 3. * p1 - 3. * p2 + p3) * t3)
}

fn path_tangent(points: &[Vec3], i: usize) -> Vec3 {
    if i == 0 {
        points[1] - points[0]
    } else if i + 1 == points.len() {
        points[i] - points[i - 1]
    } else {
        points[i + 1] - points[i - 1]
    }
}

fn path_tangent_normalized(points: &[Vec3], i: usize) -> Result<Vec3, Error> {
    let tangent = path_tangent(points, i);
    if tangent.length_squared() < 1e-14 {
        return Err(Error::DegeneratePath);
    }
    let tangent = tangent.normalize();
    if !tangent.is_finite() {
        return Err(Error::DegeneratePath);
    }
    Ok(tangent)
}

/// Drop non-finite or duplicate samples; require at least two distinct points.
fn distinct_path_points<I>(samples: I) -> Result<Vec<Vec3>, Error>
where
    I: IntoIterator<Item = Vec3>,
{
    let mut points = Vec::new();
    for p in samples {
        if !p.is_finite() {
            return Err(Error::DegeneratePath);
        }
        if points
            .last()
            .is_none_or(|prev: &Vec3| prev.distance_squared(p) > 1e-12)
        {
            points.push(p);
        }
    }
    if points.len() < 2 {
        return Err(Error::DegeneratePath);
    }
    Ok(points)
}

/// Horizontal +X/+Z frame right vector; rejects near-vertical tangents.
fn ribbon_right(points: &[Vec3], i: usize) -> Result<Vec3, Error> {
    let tangent = path_tangent_normalized(points, i)?;
    let flat = Vec3::new(tangent.x, 0., tangent.z);
    // Road ribbons need a stable +Y frame; reject near-vertical samples.
    if flat.length_squared() < 0.0025 {
        return Err(Error::DegeneratePath);
    }
    let flat = flat.normalize();
    Ok(flat.cross(Vec3::Y).normalize())
}

/// Side vector for a camera-facing trail; falls back when view ∥ tangent.
fn trail_side(tangent: Vec3, view: Vec3) -> Vec3 {
    let mut side = view.cross(tangent);
    if side.length_squared() < 1e-10 {
        side = stable_perpendicular(tangent);
    } else {
        side = side.normalize();
    }
    if !side.is_finite() || side.length_squared() < 1e-14 {
        // Last-resort axis so callers never see NaN frames.
        side = stable_perpendicular(tangent);
    }
    side
}

fn stable_perpendicular(dir: Vec3) -> Vec3 {
    let axis = if dir.x.abs() < 0.9 { Vec3::X } else { Vec3::Y };
    let mut side = dir.cross(axis);
    if side.length_squared() < 1e-10 {
        side = dir.cross(Vec3::Z);
    }
    let n = side.normalize_or_zero();
    if n.length_squared() > 1e-14 {
        n
    } else {
        // Pathological zero tangent: pick a finite axis and keep going.
        Vec3::X
    }
}

/// Per-sample tangents that survive bounce zigzags where the central
/// difference cancels (common after AABB settle / short reversals).
fn trail_tangents(points: &[Vec3]) -> Result<Vec<Vec3>, Error> {
    let n = points.len();
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let mut t = path_tangent(points, i);
        if t.length_squared() < 1e-14 {
            if i + 1 < n {
                t = points[i + 1] - points[i];
            }
            if t.length_squared() < 1e-14 && i > 0 {
                t = points[i] - points[i - 1];
            }
        }
        if t.length_squared() < 1e-14 {
            t = if i > 0 {
                out[i - 1]
            } else if n > 1 {
                points[1] - points[0]
            } else {
                Vec3::X
            };
        }
        if t.length_squared() < 1e-14 {
            t = Vec3::X;
        } else {
            t = t.normalize();
        }
        if !t.is_finite() {
            return Err(Error::DegeneratePath);
        }
        out.push(t);
    }
    Ok(out)
}

fn oriented_trail_rights(points: &[Vec3], view: Vec3) -> Result<Vec<Vec3>, Error> {
    let tangents = trail_tangents(points)?;
    let mut rights = Vec::with_capacity(points.len());
    for (i, tangent) in tangents.iter().enumerate() {
        let mut side = trail_side(*tangent, view);
        if i > 0 && side.dot(rights[i - 1]) < 0. {
            side = -side;
        }
        if !side.is_finite() || side.length_squared() < 1e-14 {
            side = stable_perpendicular(*tangent);
        }
        rights.push(side);
    }
    Ok(rights)
}

const TRAIL_ZERO_EXTENT: f32 = 1e-8;
const TRAIL_MIN_WIDTH: f32 = 1e-5;

fn trail_edge_max_width(ds: f32, right0: Vec3, right1: Vec3, half_width: f32) -> f32 {
    let mut max_w = half_width;
    let dot = right0.dot(right1).clamp(-1., 1.);
    let theta = right0.angle_between(right1);
    if theta > 1e-5 {
        max_w = max_w.min(0.9 * ds / theta);
    }
    if dot < 0.999 {
        let tan_half = ((1. - dot) / (1. + dot).max(1e-6)).sqrt();
        if tan_half > 1e-6 {
            max_w = max_w.min(0.5 * ds / tan_half);
        }
    }
    max_w
}

fn emit_trail_run(
    vertices: &mut Vec<Vertex>,
    indices: &mut Vec<u32>,
    points: &[Vec3],
    half_width: f32,
    view: Vec3,
    facing: Vec3,
    v_length: &mut f32,
) -> Result<bool, Error> {
    if points.len() < 2 {
        return Ok(false);
    }
    let rights = oriented_trail_rights(points, view)?;
    if let Some((local_vertices, local_indices, local_length)) =
        try_trail_run_geometry(points, &rights, half_width, facing, *v_length)
    {
        let base = vertices.len() as u32;
        indices.extend(local_indices.iter().map(|i| i + base));
        vertices.extend(local_vertices);
        *v_length = local_length;
        return Ok(true);
    }
    if points.len() == 2 {
        return Ok(false);
    }
    let mid = tightest_trail_split(points, &rights);
    let left = emit_trail_run(
        vertices,
        indices,
        &points[..=mid],
        half_width,
        view,
        facing,
        v_length,
    )?;
    let right = emit_trail_run(
        vertices,
        indices,
        &points[mid..],
        half_width,
        view,
        facing,
        v_length,
    )?;
    Ok(left || right)
}

fn try_trail_run_geometry(
    points: &[Vec3],
    rights: &[Vec3],
    half_width: f32,
    facing: Vec3,
    v_base: f32,
) -> Option<(Vec<Vertex>, Vec<u32>, f32)> {
    let mut widths = vec![half_width; points.len()];
    clamp_trail_widths(points, rights, &mut widths).ok()?;
    ensure_trail_strip(points, rights, &mut widths).ok()?;
    let normals = vec![facing; points.len()];
    let mut local_vertices = Vec::with_capacity(points.len() * 2);
    let mut local_indices = Vec::with_capacity((points.len() - 1) * 6);
    let mut local_length = v_base;
    append_ribbon_geometry(
        &mut local_vertices,
        &mut local_indices,
        points,
        rights,
        &widths,
        &normals,
        &mut local_length,
    )
    .ok()?;
    Some((local_vertices, local_indices, local_length))
}

fn tightest_trail_split(points: &[Vec3], rights: &[Vec3]) -> usize {
    let mut best_i = 1;
    let mut best_w = f32::INFINITY;
    for i in 1..points.len() {
        let ds = points[i].distance(points[i - 1]).max(TRAIL_ZERO_EXTENT);
        let max_w = trail_edge_max_width(ds, rights[i - 1], rights[i], f32::INFINITY);
        if max_w < best_w {
            best_w = max_w;
            best_i = i;
        }
    }
    // Both sides keep at least one edge when the run has three or more samples.
    let max_mid = points.len().saturating_sub(2).max(1);
    best_i.clamp(1, max_mid)
}

fn clamp_trail_widths(points: &[Vec3], rights: &[Vec3], widths: &mut [f32]) -> Result<(), Error> {
    for i in 1..points.len() {
        let ds = points[i].distance(points[i - 1]);
        if ds < TRAIL_ZERO_EXTENT {
            continue;
        }
        let max_w = trail_edge_max_width(ds, rights[i - 1], rights[i], widths[i]);
        widths[i - 1] = widths[i - 1].min(max_w);
        widths[i] = widths[i].min(max_w);
        if widths[i - 1] < TRAIL_MIN_WIDTH || widths[i] < TRAIL_MIN_WIDTH {
            return Err(Error::DegeneratePath);
        }
    }
    Ok(())
}

/// Shrink widths until each strip quad has coherent winding; trails split
/// upstream instead of treating fold as a hard path error.
fn ensure_trail_strip(points: &[Vec3], rights: &[Vec3], widths: &mut [f32]) -> Result<(), Error> {
    for _ in 0..24 {
        let mut folded = false;
        for i in 1..points.len() {
            let (l0, r0) = edge_points(points, rights, widths, i - 1);
            let (l1, r1) = edge_points(points, rights, widths, i);
            if quad_coherent(l0, r0, l1, r1) {
                continue;
            }
            folded = true;
            widths[i - 1] *= 0.5;
            widths[i] *= 0.5;
            if widths[i - 1] < TRAIL_MIN_WIDTH || widths[i] < TRAIL_MIN_WIDTH {
                return Err(Error::DegeneratePath);
            }
        }
        if !folded {
            return Ok(());
        }
    }
    Err(Error::DegeneratePath)
}

/// Limit half-width by local frame rotation so the inner offset stays outside
/// the curvature singularity (`w < ~ds/θ`). Road paths also reject u-turns.
fn clamp_widths_for_curvature(
    points: &[Vec3],
    rights: &[Vec3],
    widths: &mut [f32],
) -> Result<(), Error> {
    clamp_widths_inner(points, rights, widths, true)
}

fn clamp_widths_inner(
    points: &[Vec3],
    rights: &[Vec3],
    widths: &mut [f32],
    reject_uturn: bool,
) -> Result<(), Error> {
    for i in 1..points.len() {
        let ds = points[i].distance(points[i - 1]);
        if ds < 1e-8 {
            return Err(Error::DegeneratePath);
        }
        let dot = rights[i - 1].dot(rights[i]).clamp(-1., 1.);
        if reject_uturn && dot < -0.2 {
            return Err(Error::DegeneratePath);
        }
        let theta = if reject_uturn {
            let sin_y = rights[i - 1].cross(rights[i]).y;
            sin_y.atan2(dot).abs()
        } else {
            rights[i - 1].angle_between(rights[i])
        };
        if theta > 1e-5 {
            // Centerline radius ≈ ds/θ; keep a margin so the concave edge
            // cannot pass through the centerline and fold the strip.
            let max_w = 0.9 * ds / theta;
            widths[i - 1] = widths[i - 1].min(max_w);
            widths[i] = widths[i].min(max_w);
        }
        // Bevel-style chord limit from the turn between consecutive frames.
        if dot < 0.999 {
            let tan_half = ((1. - dot) / (1. + dot).max(1e-6)).sqrt();
            if tan_half > 1e-6 {
                let chord_limit = 0.5 * ds / tan_half;
                widths[i - 1] = widths[i - 1].min(chord_limit);
                widths[i] = widths[i].min(chord_limit);
            }
        }
        if widths[i - 1] < 1e-6 || widths[i] < 1e-6 {
            return Err(Error::DegeneratePath);
        }
    }
    Ok(())
}

fn quad_winding_up(l0: Vec3, r0: Vec3, l1: Vec3, r1: Vec3) -> bool {
    let n0 = (r0 - l0).cross(r1 - l0);
    let n1 = (r1 - l0).cross(l1 - l0);
    n0.y > 0. && n1.y > 0.
}

fn quad_coherent(l0: Vec3, r0: Vec3, l1: Vec3, r1: Vec3) -> bool {
    let n0 = (r0 - l0).cross(r1 - l0);
    let n1 = (r1 - l0).cross(l1 - l0);
    n0.dot(n1) > 0. && n0.length_squared() > 1e-20 && n1.length_squared() > 1e-20
}

fn edge_points(points: &[Vec3], rights: &[Vec3], widths: &[f32], i: usize) -> (Vec3, Vec3) {
    let left = points[i] - rights[i] * widths[i];
    let right_p = points[i] + rights[i] * widths[i];
    (left, right_p)
}

/// Iteratively shrink local widths until every strip quad has +Y winding.
fn ensure_upward_strip(points: &[Vec3], rights: &[Vec3], widths: &mut [f32]) -> Result<(), Error> {
    ensure_strip(points, rights, widths, true)
}

fn ensure_strip(
    points: &[Vec3],
    rights: &[Vec3],
    widths: &mut [f32],
    road_up: bool,
) -> Result<(), Error> {
    for _ in 0..24 {
        let mut folded = false;
        for i in 1..points.len() {
            let (l0, r0) = edge_points(points, rights, widths, i - 1);
            let (l1, r1) = edge_points(points, rights, widths, i);
            let ok = if road_up {
                quad_winding_up(l0, r0, l1, r1)
            } else {
                quad_coherent(l0, r0, l1, r1)
            };
            if ok {
                continue;
            }
            folded = true;
            widths[i - 1] *= 0.5;
            widths[i] *= 0.5;
            if widths[i - 1] < 1e-6 || widths[i] < 1e-6 {
                return Err(Error::DegeneratePath);
            }
        }
        if !folded {
            return Ok(());
        }
    }
    Err(Error::DegeneratePath)
}

fn append_ribbon_geometry(
    vertices: &mut Vec<Vertex>,
    indices: &mut Vec<u32>,
    points: &[Vec3],
    rights: &[Vec3],
    widths: &[f32],
    normals: &[Vec3],
    length: &mut f32,
) -> Result<(), Error> {
    let base = vertices.len() as u32;
    let mut emitted = 0_u32;
    for i in 0..points.len() {
        if i > 0 {
            let ds = points[i].distance(points[i - 1]);
            // Skip only fully zero-extent runs; do not bridge them.
            if ds < TRAIL_ZERO_EXTENT {
                continue;
            }
            *length += ds;
        }
        let v = *length;
        let (left, right_p) = edge_points(points, rights, widths, i);
        let n = normals[i];
        if !left.is_finite() || !right_p.is_finite() || !n.is_finite() {
            return Err(Error::DegeneratePath);
        }
        if i > 0 && emitted > 0 {
            let prev = (emitted - 1) as usize;
            let (l0, r0) = (
                Vec3::from_array(vertices[base as usize + prev * 2].position),
                Vec3::from_array(vertices[base as usize + prev * 2 + 1].position),
            );
            // Validate winding per emitted segment.
            if !quad_coherent(l0, r0, left, right_p) {
                return Err(Error::DegeneratePath);
            }
            let a = base + (emitted - 1) * 2;
            let b = a + 1;
            let c = base + emitted * 2;
            let d = c + 1;
            // left0, right0, right1 / left0, right1, left1.
            indices.extend([a, b, d, a, d, c]);
        }
        vertices.push(vertex(left, n, [0., v]));
        vertices.push(vertex(right_p, n, [1., v]));
        emitted += 1;
    }
    if emitted < 2 {
        return Err(Error::DegeneratePath);
    }
    Ok(())
}

fn build_ribbon_primitive(
    points: &[Vec3],
    rights: &[Vec3],
    widths: &[f32],
    normals: &[Vec3],
    material: usize,
) -> Result<Primitive, Error> {
    let mut vertices = Vec::with_capacity(points.len() * 2);
    let mut indices = Vec::with_capacity((points.len() - 1) * 6);
    let mut length = 0_f32;
    append_ribbon_geometry(
        &mut vertices,
        &mut indices,
        points,
        rights,
        widths,
        normals,
        &mut length,
    )?;
    let primitive = Primitive {
        vertices,
        indices,
        material,
    };
    validate_primitive(&primitive)?;
    Ok(primitive)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn road_tile() -> Primitive {
        // Unit square on XZ centered at origin, facing +Y.
        let h = 0.5;
        Primitive {
            vertices: vec![
                vertex(Vec3::new(-h, 0., -h), Vec3::Y, [0., 0.]),
                vertex(Vec3::new(h, 0., -h), Vec3::Y, [1., 0.]),
                vertex(Vec3::new(h, 0., h), Vec3::Y, [1., 1.]),
                vertex(Vec3::new(-h, 0., h), Vec3::Y, [0., 1.]),
            ],
            indices: vec![0, 1, 2, 0, 2, 3],
            material: 0,
        }
    }

    fn curb_tile() -> Primitive {
        Primitive {
            vertices: vec![
                vertex(Vec3::new(-0.5, 0., 0.4), Vec3::Y, [0., 0.]),
                vertex(Vec3::new(0.5, 0., 0.4), Vec3::Y, [1., 0.]),
                vertex(Vec3::new(0.5, 0.1, 0.5), Vec3::Y, [1., 1.]),
                vertex(Vec3::new(-0.5, 0.1, 0.5), Vec3::Y, [0., 1.]),
            ],
            indices: vec![0, 1, 2, 0, 2, 3],
            material: 1,
        }
    }

    #[test]
    fn two_block_street_groups_materials_and_spans_cells() {
        let mut palette = Palette::new();
        palette
            .insert_template(Template {
                name: "block".into(),
                primitives: vec![road_tile(), curb_tile()],
            })
            .unwrap();
        let cells = [
            GridCell {
                template: "block".into(),
                column: 0,
                row: 0,
                turn: QuarterTurn::Deg0,
            },
            GridCell {
                template: "block".into(),
                column: 1,
                row: 0,
                turn: QuarterTurn::Deg0,
            },
        ];
        let meshes = assemble_grid(&palette, &cells, 1.).unwrap();
        assert_eq!(meshes.len(), 2);
        assert_eq!(meshes[0].material, 0);
        assert_eq!(meshes[1].material, 1);
        assert_eq!(meshes[0].indices.len(), 12);
        let tris = indexed_triangles(&meshes).unwrap();
        assert_eq!(tris.len(), 8);
        let mut lo = Vec3::splat(f32::INFINITY);
        let mut hi = Vec3::splat(f32::NEG_INFINITY);
        for p in &meshes {
            for v in &p.vertices {
                let pos = Vec3::from_array(v.position);
                lo = lo.min(pos);
                hi = hi.max(pos);
            }
        }
        assert!(lo.x < -0.4 && hi.x > 1.4);
        assert!((hi.x - lo.x - 2.).abs() < 1e-4);
    }

    #[test]
    fn quarter_turn_rotates_normals() {
        let mut palette = Palette::new();
        let mut side = road_tile();
        for v in &mut side.vertices {
            v.normal = Vec3::X.to_array();
        }
        palette.insert("side", vec![side]).unwrap();
        let meshes = assemble_grid(
            &palette,
            &[GridCell {
                template: "side".into(),
                column: 0,
                row: 0,
                turn: QuarterTurn::Deg90,
            }],
            1.,
        )
        .unwrap();
        let n = Vec3::from_array(meshes[0].vertices[0].normal);
        assert!(n.abs_diff_eq(-Vec3::Z, 1e-5), "{n:?}");
    }

    #[test]
    fn winding_stays_counterclockwise_from_above() {
        let ribbon =
            spline_ribbon(&[Vec3::ZERO, Vec3::X * 2., Vec3::new(2., 0., 2.)], 0.5, 0).unwrap();
        let tris = indexed_triangles(std::slice::from_ref(&ribbon)).unwrap();
        assert!(!tris.is_empty());
        for [a, b, c] in tris {
            let n = (b - a).cross(c - a);
            assert!(n.y > 0., "expected upward winding, got {n:?}");
        }
    }

    fn assert_ribbon_upward(controls: &[Vec3], half_width: f32) {
        let ribbon = spline_ribbon(controls, half_width, 0).unwrap();
        let tris = indexed_triangles(std::slice::from_ref(&ribbon)).unwrap();
        assert!(!tris.is_empty());
        for [a, b, c] in tris {
            let n = (b - a).cross(c - a);
            assert!(n.y > 0., "expected upward winding, got {n:?}");
        }
    }

    #[test]
    fn winding_holds_across_several_turns_and_widths() {
        assert_ribbon_upward(&[Vec3::ZERO, Vec3::X * 2., Vec3::new(2., 0., 2.)], 0.5);
        assert_ribbon_upward(&[Vec3::ZERO, Vec3::X * 2., Vec3::new(2., 0., 2.)], 1.25);
        assert_ribbon_upward(
            &[
                Vec3::ZERO,
                Vec3::X * 2.,
                Vec3::new(2., 0., 1.5),
                Vec3::new(3.5, 0., 1.5),
                Vec3::new(3.5, 0., 3.),
            ],
            0.6,
        );
        assert_ribbon_upward(
            &[
                Vec3::ZERO,
                Vec3::new(1.5, 0., 0.),
                Vec3::new(2., 0., 1.2),
                Vec3::new(3.2, 0., 1.5),
                Vec3::new(3.5, 0., 3.),
            ],
            0.75,
        );
        assert_ribbon_upward(
            &[
                Vec3::ZERO,
                Vec3::X * 3.,
                Vec3::new(3., 0., -2.),
                Vec3::new(5., 0., -2.),
            ],
            0.5,
        );
    }

    #[test]
    fn vertical_and_uturn_paths_are_rejected() {
        assert!(matches!(
            spline_ribbon(&[Vec3::ZERO, Vec3::Y * 2.], 0.5, 0),
            Err(Error::DegeneratePath)
        ));
        assert!(matches!(
            spline_ribbon(&[Vec3::ZERO, Vec3::new(0., 1., 0.0001)], 0.5, 0),
            Err(Error::DegeneratePath)
        ));
        assert!(matches!(
            spline_ribbon(&[Vec3::ZERO, Vec3::X * 2., Vec3::new(0.05, 0., 0.)], 0.5, 0),
            Err(Error::DegeneratePath)
        ));
        assert!(matches!(
            spline_ribbon(&[Vec3::ZERO, Vec3::X * 3., Vec3::X], 0.5, 0),
            Err(Error::DegeneratePath)
        ));
    }

    #[test]
    fn trail_ribbon_accepts_vertical_and_reversals() {
        let view = -Vec3::Z;
        let vertical =
            trail_ribbon(&[Vec3::ZERO, Vec3::Y * 2.], 0.1, 0, view).expect("vertical trail");
        validate_primitive(&vertical).unwrap();
        assert!(vertical.vertices.len() >= 4);
        for v in &vertical.vertices {
            assert!(v.position.iter().all(|c| c.is_finite()));
            assert!(v.normal.iter().all(|c| c.is_finite()));
        }

        let bounce = trail_ribbon(&[Vec3::ZERO, Vec3::X * 2., Vec3::X * 1.2], 0.1, 0, view)
            .expect("reversal trail");
        validate_primitive(&bounce).unwrap();
    }

    #[test]
    fn trail_ribbon_stable_when_view_parallel_to_path() {
        let along_x = [Vec3::ZERO, Vec3::X * 3., Vec3::X * 5.];
        let ribbon = trail_ribbon(&along_x, 0.15, 1, Vec3::X).expect("parallel view");
        validate_primitive(&ribbon).unwrap();
        for v in &ribbon.vertices {
            assert!(v.position.iter().all(|c| !c.is_nan()));
            assert!(v.normal.iter().all(|c| !c.is_nan()));
        }

        let vertical = [Vec3::ZERO, Vec3::Y, Vec3::Y * 2.];
        let up_view = trail_ribbon(&vertical, 0.1, 0, Vec3::Y).expect("vertical∥view");
        validate_primitive(&up_view).unwrap();
    }

    #[test]
    fn trail_ribbon_handles_settle_zigzag_and_short_steps() {
        let view = -Vec3::Z;
        // Approach, then AABB-style settle with cancelled central tangents and
        // short reversed steps where half-width would exceed local ds/θ.
        let trauma = [
            Vec3::new(-0.5, 0., 0.),
            Vec3::new(0.0, 0., 0.),
            Vec3::new(0.5, 0., 0.),
            Vec3::new(0.9, 0., 0.),
            Vec3::new(1.0, 0., 0.),
            Vec3::new(0.995, 0., 0.0),
            Vec3::new(1.0, 0., 0.),
            Vec3::new(0.997, 0., 0.),
            Vec3::new(1.0, 0., 0.),
            Vec3::new(1.0, 0., 1e-9),
            Vec3::new(1.0, 0., 0.),
            Vec3::new(1.002, 0., 0.),
        ];
        let ribbon = trail_ribbon(&trauma, 0.08, 0, view).expect("trauma settle trail");
        validate_primitive(&ribbon).unwrap();
        assert!(ribbon.indices.len() >= 6);

        let hairpin = [
            Vec3::ZERO,
            Vec3::X * 0.04,
            Vec3::new(0.02, 0., 0.04),
            Vec3::new(0.0, 0., 0.08),
        ];
        let tight = trail_ribbon(&hairpin, 0.08, 0, view).expect("tight bend trail");
        validate_primitive(&tight).unwrap();

        let repeated = [
            Vec3::ZERO,
            Vec3::X,
            Vec3::X,
            Vec3::X,
            Vec3::X * 2.,
            Vec3::X * 2. + Vec3::Y * 1e-10,
            Vec3::X * 3.,
        ];
        let deduped = trail_ribbon(&repeated, 0.1, 0, view).expect("repeated points");
        validate_primitive(&deduped).unwrap();
    }

    #[test]
    fn trail_ribbon_span_when_middle_samples_coincide() {
        let view = -Vec3::Z;
        let ribbon = trail_ribbon(
            &[
                Vec3::new(0.5, 0., 0.),
                Vec3::ONE,
                Vec3::ONE,
                Vec3::new(1.0 + 1e-7, 0., 0.),
                Vec3::ONE,
                Vec3::new(1.05, 0., 0.),
            ],
            0.08,
            0,
            view,
        )
        .expect("coincident middle with visible span");
        validate_primitive(&ribbon).unwrap();

        assert_eq!(
            trail_ribbon(&[Vec3::ONE, Vec3::ONE, Vec3::ONE], 0.08, 0, view),
            Err(Error::DegeneratePath)
        );
    }

    #[test]
    fn trail_ribbon_rejects_degenerate_inputs() {
        let view = -Vec3::Z;
        assert_eq!(
            trail_ribbon(&[Vec3::ZERO], 0.1, 0, view),
            Err(Error::DegeneratePath)
        );
        assert_eq!(
            trail_ribbon(&[Vec3::ZERO, Vec3::ZERO], 0.1, 0, view),
            Err(Error::DegeneratePath)
        );
        assert_eq!(
            trail_ribbon(&[Vec3::ZERO, Vec3::X], 0., 0, view),
            Err(Error::DegeneratePath)
        );
        assert_eq!(
            trail_ribbon(&[Vec3::ZERO, Vec3::X], 0.1, 0, Vec3::ZERO),
            Err(Error::DegeneratePath)
        );
        assert_eq!(
            trail_ribbon(&[Vec3::ZERO, Vec3::NAN], 0.1, 0, view),
            Err(Error::DegeneratePath)
        );
        assert_eq!(
            trail_ribbon(&[Vec3::ZERO, Vec3::X], 0.1, 0, Vec3::NAN),
            Err(Error::DegeneratePath)
        );
        // Road spline stays strict on the same vertical / u-turn inputs.
        assert_eq!(
            spline_ribbon(&[Vec3::ZERO, Vec3::Y * 2.], 0.1, 0),
            Err(Error::DegeneratePath)
        );
        assert_eq!(
            spline_ribbon(&[Vec3::ZERO, Vec3::X * 2., Vec3::new(0.05, 0., 0.)], 0.5, 0),
            Err(Error::DegeneratePath)
        );
    }

    #[test]
    fn bad_template_reference_and_bad_indices_are_rejected() {
        let mut palette = Palette::new();
        palette.insert("road", vec![road_tile()]).unwrap();
        let err = assemble_grid(
            &palette,
            &[GridCell {
                template: "missing".into(),
                column: 0,
                row: 0,
                turn: QuarterTurn::Deg0,
            }],
            1.,
        )
        .err()
        .expect("missing template");
        assert_eq!(err, Error::UnknownTemplate);

        let bad = Primitive {
            vertices: road_tile().vertices,
            indices: vec![0, 1, 99],
            material: 0,
        };
        assert_eq!(validate_primitive(&bad), Err(Error::InvalidIndices));
        assert_eq!(
            indexed_mesh(std::slice::from_ref(&bad)),
            Err(Error::InvalidIndices)
        );
        assert_eq!(
            indexed_triangles(std::slice::from_ref(&bad)),
            Err(Error::InvalidIndices)
        );

        let short = Primitive {
            vertices: road_tile().vertices,
            indices: vec![0, 1],
            material: 0,
        };
        assert_eq!(
            indexed_mesh(std::slice::from_ref(&short)),
            Err(Error::InvalidIndices)
        );
    }

    #[test]
    fn indexed_mesh_merges_materials_with_remapped_indices() {
        let road = road_tile();
        let curb = curb_tile();
        assert_ne!(road.material, curb.material);
        let mesh = indexed_mesh(&[road, curb]).unwrap();
        assert_eq!(mesh.positions.len(), 8);
        assert_eq!(mesh.triangles.len(), 4);
        assert_eq!(mesh.triangles[0], [0, 1, 2]);
        assert_eq!(mesh.triangles[1], [0, 2, 3]);
        assert_eq!(mesh.triangles[2], [4, 5, 6]);
        assert_eq!(mesh.triangles[3], [4, 6, 7]);
        let tris = indexed_triangles(&[road_tile(), curb_tile()]).unwrap();
        assert_eq!(tris.len(), 4);
        assert_eq!(tris[2][0], Vec3::from_array(mesh.positions[4]));
    }

    #[test]
    fn degenerate_paths_and_cell_size_fail() {
        assert!(matches!(
            spline_ribbon(&[Vec3::ZERO], 1., 0),
            Err(Error::DegeneratePath)
        ));
        assert!(matches!(
            spline_ribbon(&[Vec3::ZERO, Vec3::ZERO], 1., 0),
            Err(Error::DegeneratePath)
        ));
        assert!(matches!(
            spline_ribbon(&[Vec3::ZERO, Vec3::X], 0., 0),
            Err(Error::DegeneratePath)
        ));
        assert!(matches!(
            spline_ribbon(&[Vec3::ZERO, Vec3::NAN], 1., 0),
            Err(Error::DegeneratePath)
        ));
        let mut palette = Palette::new();
        palette.insert("road", vec![road_tile()]).unwrap();
        assert!(matches!(
            assemble_grid(
                &palette,
                &[GridCell {
                    template: "road".into(),
                    column: 0,
                    row: 0,
                    turn: QuarterTurn::Deg0,
                }],
                0.,
            ),
            Err(Error::InvalidCellSize)
        ));
    }
}
