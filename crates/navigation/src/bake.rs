//! Deterministic triangle-soup bake into [`crate::NavSurface`].
use crate::{NavLink, NavObstacle, NavSurface};
use engine_foundation::V3;
use glam::Vec3;
use std::cmp::Ordering;

pub const MAX_TRIANGLES: usize = 65_536;
pub const MAX_CELLS: usize = 1_048_576;
const MAX_SAMPLES_AXIS: u32 = 8;
const AREA_EPS: f32 = 1e-8;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BakeParams {
    pub cell_size: f32,
    pub max_slope_degrees: f32,
    pub up: V3,
    pub support_samples: u32,
    pub min_clearance: f32,
    pub height_step: f32,
}

impl BakeParams {
    pub fn validate(self) -> Result<(), String> {
        if !self.cell_size.is_finite() || self.cell_size <= 0. {
            return Err("invalid bake cell_size".into());
        }
        if !(0.0..90.0).contains(&self.max_slope_degrees) {
            return Err("invalid bake max_slope_degrees".into());
        }
        if !Vec3::from(self.up).is_finite() || Vec3::from(self.up).length_squared() < AREA_EPS {
            return Err("invalid bake up direction".into());
        }
        if self.support_samples == 0 || self.support_samples > MAX_SAMPLES_AXIS {
            return Err("invalid bake support_samples".into());
        }
        if !self.min_clearance.is_finite() || self.min_clearance < 0. {
            return Err("invalid bake min_clearance".into());
        }
        if !self.height_step.is_finite() || self.height_step <= 0. {
            return Err("invalid bake height_step".into());
        }
        Ok(())
    }
}

/// Full-grid bake. `origin` is the world centre of cell (0, 0), matching [`NavSurface`].
/// `columns` is width along +X, `rows` along +Z. Heights are relative to `origin.y` (Y-up).
pub fn bake(
    origin: V3,
    columns: usize,
    rows: usize,
    triangles: &[[V3; 3]],
    cutouts: &[NavObstacle],
    params: BakeParams,
) -> Result<NavSurface, String> {
    params.validate()?;
    validate_input(columns, rows, triangles, cutouts)?;
    let up = normalize_up(params.up)?;
    let tris = canonical_tris(triangles, up);
    let mut grid = empty_grid(columns, rows);
    fill_region(
        &mut grid,
        origin,
        columns,
        rows,
        &tris,
        cutouts,
        params,
        up,
        0,
        columns,
        0,
        rows,
    )?;
    Ok(finish(origin, params.cell_size, grid, cutouts, &[]))
}

/// Re-bake only cells overlapping `dirty_min`..`dirty_max` (world AABB). Other cells and valid
/// authored links are preserved.
pub fn bake_dirty(
    surface: &NavSurface,
    dirty_min: V3,
    dirty_max: V3,
    triangles: &[[V3; 3]],
    cutouts: &[NavObstacle],
    params: BakeParams,
) -> Result<NavSurface, String> {
    params.validate()?;
    if !valid_bounds(dirty_min, dirty_max) {
        return Err("invalid dirty bounds".into());
    }
    let columns = surface.rows.first().map_or(0, Vec::len);
    let rows = surface.rows.len();
    if columns == 0 || rows == 0 {
        return Err("invalid navigation heightfield geometry".into());
    }
    if surface.cell_size != params.cell_size {
        return Err("bake cell_size mismatch".into());
    }
    validate_input(columns, rows, triangles, cutouts)?;
    let up = normalize_up(params.up)?;
    let tris = canonical_tris(triangles, up);
    let (x0, x1, z0, z1) =
        dirty_cells(surface.origin, params.cell_size, columns, rows, dirty_min, dirty_max);
    let mut grid: Vec<Vec<Option<f32>>> = surface.rows.clone();
    fill_region(
        &mut grid,
        surface.origin,
        columns,
        rows,
        &tris,
        cutouts,
        params,
        up,
        x0,
        x1,
        z0,
        z1,
    )?;
    let links = retain_links(surface, &grid);
    Ok(NavSurface {
        origin: surface.origin,
        cell_size: params.cell_size,
        rows: grid,
        obstacles: cutouts.to_vec(),
        layers: surface.layers.clone(),
        links,
    })
}

fn validate_input(
    columns: usize,
    rows: usize,
    triangles: &[[V3; 3]],
    cutouts: &[NavObstacle],
) -> Result<(), String> {
    validate_grid(columns, rows)?;
    if triangles.len() > MAX_TRIANGLES {
        return Err("too many bake triangles".into());
    }
    for tri in triangles {
        if tri.iter().any(|v| !Vec3::from(*v).is_finite()) {
            return Err("nonfinite bake triangle".into());
        }
        if tri_area(tri) <= AREA_EPS {
            return Err("degenerate bake triangle".into());
        }
    }
    let mut seen = std::collections::HashSet::new();
    for ob in cutouts {
        if ob.id.trim().is_empty() || !seen.insert(&ob.id) || !valid_bounds(ob.min, ob.max) {
            return Err(format!("invalid bake cutout {}", ob.id));
        }
    }
    Ok(())
}

fn validate_grid(columns: usize, rows: usize) -> Result<(), String> {
    if columns == 0 || rows == 0 || columns.saturating_mul(rows) > MAX_CELLS {
        return Err("invalid bake grid size".into());
    }
    Ok(())
}

fn valid_bounds(min: V3, max: V3) -> bool {
    (0..3).all(|i| min[i].is_finite() && max[i].is_finite() && min[i] < max[i])
}

fn normalize_up(up: V3) -> Result<Vec3, String> {
    let w = Vec3::from(up);
    if !w.is_finite() || w.length_squared() < AREA_EPS {
        return Err("invalid bake up direction".into());
    }
    Ok(w.normalize())
}

fn empty_grid(columns: usize, rows: usize) -> Vec<Vec<Option<f32>>> {
    vec![vec![None; columns]; rows]
}

fn finish(
    origin: V3,
    cell_size: f32,
    grid: Vec<Vec<Option<f32>>>,
    cutouts: &[NavObstacle],
    links: &[NavLink],
) -> NavSurface {
    NavSurface {
        origin,
        cell_size,
        rows: grid,
        obstacles: cutouts.to_vec(),
        layers: vec![],
        links: links.to_vec(),
    }
}

fn fill_region(
    grid: &mut [Vec<Option<f32>>],
    origin: V3,
    columns: usize,
    rows: usize,
    tris: &[[Vec3; 3]],
    cutouts: &[NavObstacle],
    params: BakeParams,
    up: Vec3,
    x0: usize,
    x1: usize,
    z0: usize,
    z1: usize,
) -> Result<(), String> {
    let (u, v) = tangent_basis(up);
    let slope_cos = params.max_slope_degrees.to_radians().cos();
    let oy = origin[1];
    for z in z0..z1.min(rows) {
        for x in x0..x1.min(columns) {
            grid[z][x] = cell_height(
                origin, params, up, u, v, slope_cos, oy, x, z, tris, cutouts,
            )?;
        }
    }
    Ok(())
}

fn cell_height(
    origin: V3,
    params: BakeParams,
    up: Vec3,
    u: Vec3,
    v: Vec3,
    slope_cos: f32,
    oy: f32,
    x: usize,
    z: usize,
    tris: &[[Vec3; 3]],
    cutouts: &[NavObstacle],
) -> Result<Option<f32>, String> {
    let cell = params.cell_size;
    let samples = params.support_samples as usize;
    let mut heights = Vec::with_capacity(samples * samples);
    // `origin` is the centre of cell (0, 0); offsets are relative to each cell centre.
    for iz in 0..samples {
        let fz = (iz as f32 + 0.5) / samples as f32 - 0.5;
        for ix in 0..samples {
            let fx = (ix as f32 + 0.5) / samples as f32 - 0.5;
            let wx = origin[0] + (x as f32 + fx) * cell;
            let wz = origin[2] + (z as f32 + fz) * cell;
            let probe = Vec3::new(wx, oy + 4096., wz);
            let Some(world_y) = support_height(tris, up, u, v, slope_cos, probe) else {
                return Ok(None);
            };
            if column_blocked(wx, wz, world_y, params.min_clearance, cutouts) {
                return Ok(None);
            }
            heights.push(world_y);
        }
    }
    let min_h = heights.iter().copied().fold(f32::INFINITY, f32::min);
    let max_h = heights.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    if max_h - min_h > params.height_step {
        return Ok(None);
    }
    let avg = heights.iter().sum::<f32>() / heights.len() as f32;
    quantize_relative(avg, oy, params.height_step)
}

fn quantize_relative(world_y: f32, origin_y: f32, step: f32) -> Result<Option<f32>, String> {
    let rel = world_y - origin_y;
    let q = (rel / step).round() * step;
    if !q.is_finite() || (q + origin_y).abs() > 1e6 {
        return Ok(None);
    }
    Ok(Some(q))
}

/// Vertical clearance probe at the sample point. No lateral cell inflation so neighbouring
/// cells keep their own margins against cutouts.
fn column_blocked(
    wx: f32,
    wz: f32,
    floor_y: f32,
    clearance: f32,
    cutouts: &[NavObstacle],
) -> bool {
    cutouts.iter().any(|ob| {
        if !ob.enabled {
            return false;
        }
        let min = Vec3::from(ob.min);
        let max = Vec3::from(ob.max);
        wx >= min.x
            && wx <= max.x
            && wz >= min.z
            && wz <= max.z
            && floor_y <= max.y
            && floor_y + clearance >= min.y
    })
}

fn support_height(
    tris: &[[Vec3; 3]],
    up: Vec3,
    u: Vec3,
    v: Vec3,
    slope_cos: f32,
    probe: Vec3,
) -> Option<f32> {
    let mut best: Option<f32> = None;
    for tri in tris {
        let Some(n) = walkable_normal(*tri, up) else {
            continue;
        };
        if n.dot(up) < slope_cos {
            continue;
        }
        let Some(y) = height_on_triangle(*tri, up, u, v, probe.x, probe.z) else {
            continue;
        };
        if y <= probe.y + 1e-3 {
            best = Some(best.map_or(y, |b| b.max(y)));
        }
    }
    best
}

fn walkable_normal(tri: [Vec3; 3], up: Vec3) -> Option<Vec3> {
    let e0 = tri[1] - tri[0];
    let e1 = tri[2] - tri[0];
    let mut n = e0.cross(e1);
    if n.length_squared() < AREA_EPS {
        return None;
    }
    n = n.normalize();
    if n.dot(up) < 0. {
        n = -n;
    }
    Some(n)
}

fn height_on_triangle(
    tri: [Vec3; 3],
    up: Vec3,
    u: Vec3,
    v: Vec3,
    wx: f32,
    wz: f32,
) -> Option<f32> {
    let n = walkable_normal(tri, up)?;
    let foot = Vec3::new(wx, 0., wz);
    let a = project(tri[0], u, v);
    let b = project(tri[1], u, v);
    let c = project(tri[2], u, v);
    let p = project(foot, u, v);
    if !point_in_tri_2d(p[0], p[1], a, b, c) {
        return None;
    }
    let denom = n.dot(up);
    if denom.abs() < AREA_EPS {
        return None;
    }
    // Column through (wx, wz) parallel to up (Y-up: world Y).
    let along = n.dot(tri[0] - foot) / denom;
    Some(along)
}

fn project(p: Vec3, u: Vec3, v: Vec3) -> [f32; 2] {
    [p.dot(u), p.dot(v)]
}

fn point_in_tri_2d(px: f32, py: f32, a: [f32; 2], b: [f32; 2], c: [f32; 2]) -> bool {
    let sign = |p1: [f32; 2], p2: [f32; 2], p3: [f32; 2]| {
        (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1])
    };
    let d1 = sign([px, py], a, b);
    let d2 = sign([px, py], b, c);
    let d3 = sign([px, py], c, a);
    let neg = d1 < 0. || d2 < 0. || d3 < 0.;
    let pos = d1 > 0. || d2 > 0. || d3 > 0.;
    !(neg && pos)
}

fn tangent_basis(up: Vec3) -> (Vec3, Vec3) {
    let axis = if up.y.abs() < 0.9 { Vec3::Y } else { Vec3::X };
    let u = up.cross(axis).normalize();
    let v = up.cross(u);
    (u, v)
}

fn tri_area(tri: &[V3; 3]) -> f32 {
    let a = Vec3::from(tri[0]);
    let b = Vec3::from(tri[1]);
    let c = Vec3::from(tri[2]);
    (b - a).cross(c - a).length() * 0.5
}

fn canonical_tris(triangles: &[[V3; 3]], up: Vec3) -> Vec<[Vec3; 3]> {
    let mut out: Vec<[Vec3; 3]> = triangles
        .iter()
        .map(|t| canon_one([Vec3::from(t[0]), Vec3::from(t[1]), Vec3::from(t[2])], up))
        .collect();
    out.sort_by(cmp_tri);
    out
}

/// Rotate to a stable first vertex, then enforce CCW winding when viewed along `up`
/// (geometry module: counterclockwise from above for Y-up).
fn canon_one(mut t: [Vec3; 3], up: Vec3) -> [Vec3; 3] {
    let i = (0..3)
        .min_by(|&a, &b| {
            t[a].x
                .total_cmp(&t[b].x)
                .then_with(|| t[a].y.total_cmp(&t[b].y))
                .then_with(|| t[a].z.total_cmp(&t[b].z))
        })
        .unwrap_or(0);
    t = [t[i], t[(i + 1) % 3], t[(i + 2) % 3]];
    let n = (t[1] - t[0]).cross(t[2] - t[0]);
    if n.dot(up) < 0. {
        t.swap(1, 2);
    }
    t
}

fn cmp_tri(a: &[Vec3; 3], b: &[Vec3; 3]) -> Ordering {
    for i in 0..3 {
        let c = a[i]
            .x
            .total_cmp(&b[i].x)
            .then_with(|| a[i].y.total_cmp(&b[i].y))
            .then_with(|| a[i].z.total_cmp(&b[i].z));
        if c != Ordering::Equal {
            return c;
        }
    }
    Ordering::Equal
}

fn dirty_cells(
    origin: V3,
    cell: f32,
    columns: usize,
    rows: usize,
    dirty_min: V3,
    dirty_max: V3,
) -> (usize, usize, usize, usize) {
    // Cell centres sit at origin + (i, 0, j) * cell; map world XZ with a half-cell bias.
    let to_col = |x: f32| ((x - origin[0]) / cell + 0.5).floor() as isize;
    let to_row = |z: f32| ((z - origin[2]) / cell + 0.5).floor() as isize;
    let mut x0 = to_col(dirty_min[0]).max(0) as usize;
    let mut x1 = (to_col(dirty_max[0]) + 1).max(0) as usize;
    let mut z0 = to_row(dirty_min[2]).max(0) as usize;
    let mut z1 = (to_row(dirty_max[2]) + 1).max(0) as usize;
    if x0 > 0 {
        x0 -= 1;
    }
    if z0 > 0 {
        z0 -= 1;
    }
    x1 = (x1 + 1).min(columns);
    z1 = (z1 + 1).min(rows);
    (x0, x1, z0, z1)
}

fn retain_links(surface: &NavSurface, grid: &[Vec<Option<f32>>]) -> Vec<NavLink> {
    let columns = grid.first().map_or(0, Vec::len);
    let rows = grid.len();
    surface
        .links
        .iter()
        .filter(|link| link_valid(link, surface, grid, columns, rows))
        .cloned()
        .collect()
}

fn link_valid(
    link: &NavLink,
    surface: &NavSurface,
    grid: &[Vec<Option<f32>>],
    columns: usize,
    rows: usize,
) -> bool {
    let layers = surface.layers.len();
    let height_at = |[l, x, z]: [usize; 3]| {
        if l > layers || z >= rows || x >= columns {
            return None;
        }
        if l == 0 {
            grid[z][x]
        } else {
            surface.layers[l - 1].rows[z][x]
        }
    };
    let (Some(ha), Some(hb)) = (height_at(link.from), height_at(link.to)) else {
        return false;
    };
    if link.from[0] == link.to[0] {
        return false;
    }
    let dx = link.from[1].abs_diff(link.to[1]);
    let dz = link.from[2].abs_diff(link.to[2]);
    match &link.platform {
        Some(id) => dx == 0 && dz == 0 && ha != hb && !id.trim().is_empty(),
        None => dx.max(dz) == 1,
    }
}
