//! Discrete voxel-grid constructive solid geometry (**grid CSG only**).
//!
//! Unions, intersections, and axis-aligned box subtraction operate on a bounded
//! integer voxel lattice. This is not continuous CSG and has no dependency on
//! navigation or physics.
use super::asset::{Primitive, Vertex};
use super::procedural;
use glam::Vec3;
use std::collections::BTreeMap;
use std::fmt;

/// Validation failures for grid CSG construction and meshing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    InvalidOrigin,
    InvalidCellSize,
    InvalidDimensions,
    ExceedsMaxStorage,
    InvalidBox,
    EmptySolid,
    InvalidGeometry,
    InvalidIndices,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidOrigin => "origin must be finite",
            Self::InvalidCellSize => "cell size must be finite and positive",
            Self::InvalidDimensions => "grid dimensions must be positive",
            Self::ExceedsMaxStorage => "voxel count exceeds max storage",
            Self::InvalidBox => "box is inverted, empty, or outside the grid",
            Self::EmptySolid => "grid has no occupied voxels to mesh",
            Self::InvalidGeometry => "non-finite mesh geometry",
            Self::InvalidIndices => "triangle indices overflow or are invalid",
        })
    }
}

/// Bounded voxel volume for grid-only CSG.
///
/// Voxel `(x, y, z)` occupies the world AABB from
/// `origin + cell_size * (x, y, z)` to `origin + cell_size * (x+1, y+1, z+1)`.
/// Box operations use half-open voxel ranges `[min, max)`.
pub struct SolidGrid {
    origin: Vec3,
    cell_size: f32,
    size: [u32; 3],
    /// `0` = empty; otherwise `material + 1`.
    cells: Vec<u32>,
}

impl SolidGrid {
    /// Allocate an empty grid after validating origin, cell size, dimensions,
    /// and that `width * height * depth` fits in `max_storage`.
    pub fn new(
        origin: Vec3,
        cell_size: f32,
        size: [u32; 3],
        max_storage: usize,
    ) -> Result<Self, Error> {
        if !origin.is_finite() {
            return Err(Error::InvalidOrigin);
        }
        if !cell_size.is_finite() || cell_size <= 0. {
            return Err(Error::InvalidCellSize);
        }
        if size[0] == 0 || size[1] == 0 || size[2] == 0 {
            return Err(Error::InvalidDimensions);
        }
        let count = (size[0] as usize)
            .checked_mul(size[1] as usize)
            .and_then(|n| n.checked_mul(size[2] as usize))
            .ok_or(Error::ExceedsMaxStorage)?;
        if count > max_storage {
            return Err(Error::ExceedsMaxStorage);
        }
        Ok(Self {
            origin,
            cell_size,
            size,
            cells: vec![0; count],
        })
    }

    pub fn origin(&self) -> Vec3 {
        self.origin
    }

    pub fn cell_size(&self) -> f32 {
        self.cell_size
    }

    pub fn size(&self) -> [u32; 3] {
        self.size
    }

    /// Mark voxels in `[min, max)` occupied with `material` (union / paint).
    pub fn union_box(
        &mut self,
        min: [i32; 3],
        max: [i32; 3],
        material: usize,
    ) -> Result<(), Error> {
        let material = material_tag(material)?;
        for (x, y, z) in iter_box(self, min, max)? {
            let i = self.index(x, y, z);
            self.cells[i] = material;
        }
        Ok(())
    }

    /// Keep only voxels inside `[min, max)`; clear the rest (box intersection).
    pub fn intersect_box(&mut self, min: [i32; 3], max: [i32; 3]) -> Result<(), Error> {
        let (x0, x1, y0, y1, z0, z1) = clip_box(self, min, max)?;
        for z in 0..self.size[2] {
            for y in 0..self.size[1] {
                for x in 0..self.size[0] {
                    let inside = x >= x0 && x < x1 && y >= y0 && y < y1 && z >= z0 && z < z1;
                    if !inside {
                        let i = self.index(x, y, z);
                        self.cells[i] = 0;
                    }
                }
            }
        }
        Ok(())
    }

    /// Clear voxels in `[min, max)` (rectangular opening / box subtraction).
    pub fn subtract_box(&mut self, min: [i32; 3], max: [i32; 3]) -> Result<(), Error> {
        for (x, y, z) in iter_box(self, min, max)? {
            let i = self.index(x, y, z);
            self.cells[i] = 0;
        }
        Ok(())
    }

    /// Indexed exposed faces only: outward normals, UVs, material; internal
    /// faces between occupied neighbors are omitted. Primitives are grouped by
    /// material in ascending order.
    pub fn mesh(&self) -> Result<Vec<Primitive>, Error> {
        let mut face_counts: BTreeMap<usize, usize> = BTreeMap::new();
        for z in 0..self.size[2] {
            for y in 0..self.size[1] {
                for x in 0..self.size[0] {
                    let tag = self.cells[self.index(x, y, z)];
                    if tag == 0 {
                        continue;
                    }
                    let material = (tag - 1) as usize;
                    for face in 0..6 {
                        if self.neighbor_empty(x, y, z, face) {
                            *face_counts.entry(material).or_insert(0) += 1;
                        }
                    }
                }
            }
        }
        if face_counts.is_empty() {
            return Err(Error::EmptySolid);
        }

        let mut by_material: BTreeMap<usize, Primitive> = BTreeMap::new();
        for (&material, &faces) in &face_counts {
            let verts = faces
                .checked_mul(4)
                .ok_or(Error::ExceedsMaxStorage)?;
            let inds = faces
                .checked_mul(6)
                .ok_or(Error::ExceedsMaxStorage)?;
            if verts > u32::MAX as usize || inds > u32::MAX as usize {
                return Err(Error::InvalidIndices);
            }
            by_material.insert(
                material,
                Primitive {
                    vertices: Vec::with_capacity(verts),
                    indices: Vec::with_capacity(inds),
                    material,
                },
            );
        }

        for z in 0..self.size[2] {
            for y in 0..self.size[1] {
                for x in 0..self.size[0] {
                    let tag = self.cells[self.index(x, y, z)];
                    if tag == 0 {
                        continue;
                    }
                    let material = (tag - 1) as usize;
                    for face in 0..6 {
                        if self.neighbor_empty(x, y, z, face) {
                            let dst = by_material.get_mut(&material).expect("counted material");
                            push_face(dst, self.origin, self.cell_size, x, y, z, face)?;
                        }
                    }
                }
            }
        }

        let out: Vec<_> = by_material.into_values().collect();
        for p in &out {
            procedural::validate_primitive(p).map_err(map_procedural)?;
        }
        Ok(out)
    }

    fn index(&self, x: u32, y: u32, z: u32) -> usize {
        ((z as usize * self.size[1] as usize) + y as usize) * self.size[0] as usize + x as usize
    }

    fn occupied(&self, x: i32, y: i32, z: i32) -> bool {
        if x < 0 || y < 0 || z < 0 {
            return false;
        }
        let (x, y, z) = (x as u32, y as u32, z as u32);
        if x >= self.size[0] || y >= self.size[1] || z >= self.size[2] {
            return false;
        }
        self.cells[self.index(x, y, z)] != 0
    }

    fn neighbor_empty(&self, x: u32, y: u32, z: u32, face: usize) -> bool {
        let (dx, dy, dz) = FACE_DELTA[face];
        !self.occupied(x as i32 + dx, y as i32 + dy, z as i32 + dz)
    }
}

const FACE_DELTA: [(i32, i32, i32); 6] = [
    (1, 0, 0),
    (-1, 0, 0),
    (0, 1, 0),
    (0, -1, 0),
    (0, 0, 1),
    (0, 0, -1),
];

fn material_tag(material: usize) -> Result<u32, Error> {
    u32::try_from(material)
        .ok()
        .and_then(|m| m.checked_add(1))
        .ok_or(Error::InvalidIndices)
}

fn clip_box(
    grid: &SolidGrid,
    min: [i32; 3],
    max: [i32; 3],
) -> Result<(u32, u32, u32, u32, u32, u32), Error> {
    for i in 0..3 {
        if min[i] >= max[i] {
            return Err(Error::InvalidBox);
        }
        if min[i] < 0 || max[i] > grid.size[i] as i32 {
            return Err(Error::InvalidBox);
        }
    }
    Ok((
        min[0] as u32,
        max[0] as u32,
        min[1] as u32,
        max[1] as u32,
        min[2] as u32,
        max[2] as u32,
    ))
}

fn iter_box(
    grid: &SolidGrid,
    min: [i32; 3],
    max: [i32; 3],
) -> Result<impl Iterator<Item = (u32, u32, u32)>, Error> {
    let (x0, x1, y0, y1, z0, z1) = clip_box(grid, min, max)?;
    Ok((z0..z1).flat_map(move |z| {
        (y0..y1).flat_map(move |y| (x0..x1).map(move |x| (x, y, z)))
    }))
}

fn push_face(
    dst: &mut Primitive,
    origin: Vec3,
    cell: f32,
    x: u32,
    y: u32,
    z: u32,
    face: usize,
) -> Result<(), Error> {
    // Same (normal, u, t) basis as `shape::cube`: CCW from outside.
    let (normal, u, t) = match face {
        0 => (Vec3::X, -Vec3::Z, Vec3::Y),
        1 => (-Vec3::X, Vec3::Z, Vec3::Y),
        2 => (Vec3::Y, Vec3::X, -Vec3::Z),
        3 => (-Vec3::Y, Vec3::X, Vec3::Z),
        4 => (Vec3::Z, Vec3::X, Vec3::Y),
        5 => (-Vec3::Z, -Vec3::X, Vec3::Y),
        _ => return Err(Error::InvalidGeometry),
    };
    let center = origin
        + Vec3::new(
            (x as f32 + 0.5) * cell,
            (y as f32 + 0.5) * cell,
            (z as f32 + 0.5) * cell,
        )
        + normal * (cell * 0.5);
    let hu = u * (cell * 0.5);
    let ht = t * (cell * 0.5);

    let base = dst.vertices.len();
    if base > u32::MAX as usize - 4 {
        return Err(Error::InvalidIndices);
    }
    let a = base as u32;
    for (sx, sy) in [(-1., -1.), (1., -1.), (1., 1.), (-1., 1.)] {
        let p = center + hu * sx + ht * sy;
        if !p.is_finite() {
            return Err(Error::InvalidGeometry);
        }
        dst.vertices.push(vertex(
            p,
            normal,
            [(sx + 1.) * 0.5, (1. - sy) * 0.5],
        ));
    }
    dst.indices.extend([a, a + 1, a + 2, a, a + 2, a + 3]);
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

fn map_procedural(err: procedural::Error) -> Error {
    match err {
        procedural::Error::InvalidIndices => Error::InvalidIndices,
        procedural::Error::InvalidGeometry | procedural::Error::InvalidBounds => {
            Error::InvalidGeometry
        }
        _ => Error::InvalidGeometry,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::procedural::indexed_triangles;

    #[test]
    fn wall_minus_door_has_visible_hole() {
        // Wall 5×4×1; door opening 1×2 at (2,0,0).
        let mut grid = SolidGrid::new(Vec3::ZERO, 1., [5, 4, 1], 64).unwrap();
        grid.union_box([0, 0, 0], [5, 4, 1], 0).unwrap();
        grid.subtract_box([2, 0, 0], [3, 2, 1]).unwrap();
        let meshes = grid.mesh().unwrap();
        let tris = indexed_triangles(&meshes).unwrap();
        assert!(!tris.is_empty());

        // Front face of the door cell must not be sealed: no triangle lies fully
        // on z=0 inside the door rectangle x∈[2,3], y∈[0,2].
        let sealed = tris.iter().any(|[a, b, c]| {
            let pts = [*a, *b, *c];
            pts.iter().all(|p| (p.z).abs() < 1e-5)
                && pts.iter().all(|p| p.x >= 2. - 1e-5 && p.x <= 3. + 1e-5)
                && pts.iter().all(|p| p.y >= -1e-5 && p.y <= 2. + 1e-5)
        });
        assert!(!sealed, "door front should stay open");

        // Cavity side faces exist (normals ±X at the door jambs).
        let jamb = tris.iter().any(|[a, b, c]| {
            let n = (*b - *a).cross(*c - *a);
            n.x.abs() > 0.5
                && [*a, *b, *c]
                    .iter()
                    .all(|p| (p.x - 2.).abs() < 1e-5 || (p.x - 3.).abs() < 1e-5)
        });
        assert!(jamb, "expected door jamb faces");
    }

    #[test]
    fn solid_block_omits_interior_faces() {
        let mut grid = SolidGrid::new(Vec3::ZERO, 1., [2, 2, 2], 16).unwrap();
        grid.union_box([0, 0, 0], [2, 2, 2], 0).unwrap();
        let meshes = grid.mesh().unwrap();
        let tris = indexed_triangles(&meshes).unwrap();
        // Outer surface only: 6 faces × 4 voxel quads × 2 tris = 48.
        assert_eq!(tris.len(), 48);
        // No triangle centroid deep inside the 2×2×2 volume.
        for [a, b, c] in &tris {
            let ctd = (*a + *b + *c) / 3.;
            assert!(
                ctd.x <= 0.5 + 1e-4
                    || ctd.x >= 1.5 - 1e-4
                    || ctd.y <= 0.5 + 1e-4
                    || ctd.y >= 1.5 - 1e-4
                    || ctd.z <= 0.5 + 1e-4
                    || ctd.z >= 1.5 - 1e-4,
                "interior face at {ctd:?}"
            );
        }
    }

    #[test]
    fn deterministic_multi_material_mesh() {
        let mut grid = SolidGrid::new(Vec3::new(1., 2., 3.), 0.5, [3, 2, 1], 32).unwrap();
        grid.union_box([0, 0, 0], [2, 2, 1], 2).unwrap();
        grid.union_box([2, 0, 0], [3, 2, 1], 7).unwrap();
        let a = grid.mesh().unwrap();
        let b = grid.mesh().unwrap();
        assert_eq!(a.len(), 2);
        assert_eq!(a[0].material, 2);
        assert_eq!(a[1].material, 7);
        assert_eq!(a[0].vertices.len(), b[0].vertices.len());
        assert_eq!(a[0].indices, b[0].indices);
        assert_eq!(a[1].indices, b[1].indices);
        for (va, vb) in a[0].vertices.iter().zip(&b[0].vertices) {
            assert_eq!(va.position, vb.position);
            assert_eq!(va.normal, vb.normal);
            assert_eq!(va.uv, vb.uv);
        }
        let tris = indexed_triangles(&a).unwrap();
        assert!(!tris.is_empty());
    }

    #[test]
    fn intersection_keeps_overlap_only() {
        let mut grid = SolidGrid::new(Vec3::ZERO, 1., [4, 4, 1], 64).unwrap();
        grid.union_box([0, 0, 0], [4, 4, 1], 0).unwrap();
        grid.intersect_box([1, 1, 0], [3, 3, 1]).unwrap();
        let meshes = grid.mesh().unwrap();
        let tris = indexed_triangles(&meshes).unwrap();
        // 2×2×1 block → 2*(2*2) + 4*(2*1) = 8 + 8 = 16 quads → 32 tris.
        assert_eq!(tris.len(), 32);
    }

    #[test]
    fn rejects_invalid_inputs_before_allocation() {
        assert_eq!(
            SolidGrid::new(Vec3::NAN, 1., [1, 1, 1], 8).err(),
            Some(Error::InvalidOrigin)
        );
        assert_eq!(
            SolidGrid::new(Vec3::ZERO, 0., [1, 1, 1], 8).err(),
            Some(Error::InvalidCellSize)
        );
        assert_eq!(
            SolidGrid::new(Vec3::ZERO, 1., [0, 1, 1], 8).err(),
            Some(Error::InvalidDimensions)
        );
        assert_eq!(
            SolidGrid::new(Vec3::ZERO, 1., [3, 3, 3], 8).err(),
            Some(Error::ExceedsMaxStorage)
        );
        let mut grid = SolidGrid::new(Vec3::ZERO, 1., [2, 2, 2], 16).unwrap();
        assert_eq!(
            grid.union_box([0, 0, 0], [0, 1, 1], 0).err(),
            Some(Error::InvalidBox)
        );
        assert_eq!(
            grid.subtract_box([-1, 0, 0], [1, 1, 1]).err(),
            Some(Error::InvalidBox)
        );
        assert_eq!(
            grid.intersect_box([0, 0, 0], [3, 1, 1]).err(),
            Some(Error::InvalidBox)
        );
        assert_eq!(grid.mesh().err(), Some(Error::EmptySolid));
    }
}
