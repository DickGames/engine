//! Second modular street with a voxel-arch gateway: [`assemble_grid`] floor modules,
//! [`SolidGrid`] wall union/subtraction for the opening, shared geometry via
//! `indexed_triangles` (floor bake) and [`indexed_mesh`] (physics), optional
//! cosmetic decals via [`engine_render::decal::project`], plus a serializable
//! export payload for GLB conversion.

use engine_render::asset::{Primitive, Vertex};
use engine_render::decal::{self, Projector};
use engine_render::procedural::{
    assemble_grid, indexed_mesh, Error as ProcError, GridCell, IndexedMesh, Palette, QuarterTurn,
    Template,
};
use engine_render::solid_grid::{self, SolidGrid};
use glam::{Mat4, Quat, Vec3};
use serde::Serialize;
use std::fmt;

/// Bounded street constants (deterministic layout).
pub const CELL: f32 = 1.;
pub const GROUND_Y: f32 = 0.25;
pub const NAV_COLUMNS: usize = 7;
pub const NAV_ROWS: usize = 3;
/// SolidGrid material id for the gateway wall (floors use 0 / 1).
pub const ARCH_MATERIAL: usize = 2;
/// Shared with modular arm tiles — cosmetic decal patches only.
pub const DECAL_PATCH_MATERIAL: usize = 1;
const GRID_MAX_VOXELS: usize = 128;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StreetError {
    Grid(solid_grid::Error),
    Procedural(ProcError),
    Decal(decal::Error),
    Navigation(String),
    Physics(String),
}

impl fmt::Display for StreetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Grid(e) => write!(f, "solid grid: {e}"),
            Self::Procedural(e) => write!(f, "procedural: {e}"),
            Self::Decal(e) => write!(f, "decal: {e}"),
            Self::Navigation(msg) => write!(f, "navigation: {msg}"),
            Self::Physics(msg) => write!(f, "physics: {msg}"),
        }
    }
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

fn road_tile() -> Primitive {
    let h = CELL * 0.5;
    Primitive {
        vertices: vec![
            vertex(Vec3::new(-h, GROUND_Y, -h), Vec3::Y, [0., 0.]),
            vertex(Vec3::new(h, GROUND_Y, -h), Vec3::Y, [1., 0.]),
            vertex(Vec3::new(h, GROUND_Y, h), Vec3::Y, [1., 1.]),
            vertex(Vec3::new(-h, GROUND_Y, h), Vec3::Y, [0., 1.]),
        ],
        indices: vec![0, 2, 1, 0, 3, 2],
        material: 0,
    }
}

fn arm_tile() -> Primitive {
    let hx = 0.45;
    let hz = 0.18;
    Primitive {
        vertices: vec![
            vertex(Vec3::new(-hx, GROUND_Y, -hz), Vec3::Y, [0., 0.]),
            vertex(Vec3::new(hx, GROUND_Y, -hz), Vec3::Y, [1., 0.]),
            vertex(Vec3::new(hx, GROUND_Y, hz), Vec3::Y, [1., 1.]),
            vertex(Vec3::new(-hx, GROUND_Y, hz), Vec3::Y, [0., 1.]),
        ],
        indices: vec![0, 2, 1, 0, 3, 2],
        material: 1,
    }
}

/// Template palette for modular street pieces (road + asymmetric arm).
pub fn street_palette() -> Palette {
    let mut palette = Palette::new();
    palette
        .insert_template(Template {
            name: "road".into(),
            primitives: vec![road_tile()],
        })
        .expect("road template");
    palette
        .insert_template(Template {
            name: "block".into(),
            primitives: vec![road_tile(), arm_tile()],
        })
        .expect("block template");
    palette
}

fn cell(template: &str, column: i32, row: i32, turn: QuarterTurn) -> GridCell {
    GridCell {
        template: template.into(),
        column,
        row,
        turn,
    }
}

/// Seven-by-three modular grid with floor holes and one rotated arm (distinct from the
/// five-by-two layout in `district_geometry`). Hole at (2,0); no floor under the arch
/// pier at (3,0) so routes must pass the doorway on row 1.
pub fn arch_street_cells() -> Vec<GridCell> {
    let mut cells = Vec::with_capacity(NAV_COLUMNS * NAV_ROWS - 2);
    for column in 0..NAV_COLUMNS as i32 {
        for row in 0..NAV_ROWS as i32 {
            if row == 0 && (column == 2 || column == 3) {
                continue;
            }
            if column == 5 && row == 2 {
                cells.push(cell("block", column, row, QuarterTurn::Deg90));
            } else {
                cells.push(cell("road", column, row, QuarterTurn::Deg0));
            }
        }
    }
    cells
}

/// Gateway wall at `x = 3`: box union, doorway on the walk row, vault cut, solid lintel above.
pub fn build_arch_wall() -> Result<Vec<Primitive>, StreetError> {
    let mut grid = SolidGrid::new(Vec3::new(3., 0., -1.), CELL, [1, 4, 5], GRID_MAX_VOXELS)
        .map_err(StreetError::Grid)?;
    grid.union_box([0, 0, 0], [1, 4, 5], ARCH_MATERIAL)
        .map_err(StreetError::Grid)?;
    // Doorway centred on nav row z=1 (world Z ∈ [0, 2]); side piers remain at Z < 0 and Z ≥ 2.
    grid.subtract_box([0, 0, 1], [1, 2, 3])
        .map_err(StreetError::Grid)?;
    // Vault opening above the door; leave y ∈ [3, 4) as a solid lintel band.
    grid.subtract_box([0, 2, 1], [1, 3, 3])
        .map_err(StreetError::Grid)?;
    grid.mesh().map_err(StreetError::Grid)
}

/// Modular floor plus voxel arch wall — one primitive list; callers select floor vs full mesh.
pub fn assemble_street() -> Result<Vec<Primitive>, StreetError> {
    let palette = street_palette();
    let cells = arch_street_cells();
    let mut meshes = assemble_grid(&palette, &cells, CELL).map_err(StreetError::Procedural)?;
    let mut wall = build_arch_wall()?;
    meshes.append(&mut wall);
    Ok(meshes)
}

pub fn arch_wall_primitive<'a>(primitives: &'a [Primitive]) -> Result<&'a Primitive, StreetError> {
    primitives
        .iter()
        .find(|p| p.material == ARCH_MATERIAL)
        .ok_or_else(|| StreetError::Physics("arch wall primitive missing".into()))
}

/// Oriented projector for a small patch on the west (−X) face of the lower pier (world z ∈ [−1, 0]).
pub fn west_pillar_decal_projector() -> Projector {
    const PATCH_W: f32 = 0.42;
    const PATCH_H: f32 = 0.85;
    const PATCH_DEPTH: f32 = 0.36;
    Projector {
        world_from_box: Mat4::from_scale_rotation_translation(
            Vec3::new(PATCH_W, PATCH_H, PATCH_DEPTH),
            Quat::from_rotation_y(-std::f32::consts::FRAC_PI_2),
            Vec3::new(3., 1.05, -0.48),
        ),
        max_angle: std::f32::consts::FRAC_PI_2,
        // Projection travels into the pier. Offset toward the camera, outside the solid.
        depth_bias: -0.002,
    }
}

fn project_street_decal(
    receiver: &Primitive,
    projector: Projector,
) -> Result<Option<Primitive>, StreetError> {
    decal::project(receiver, projector, DECAL_PATCH_MATERIAL).map_err(StreetError::Decal)
}

/// Project a contrasting curb-material patch onto the solid arch wall receiver only.
pub fn project_west_pillar_decal(receiver: &Primitive) -> Result<Option<Primitive>, StreetError> {
    project_street_decal(receiver, west_pillar_decal_projector())
}

/// Cosmetic decals projected onto the solid arch mesh; navigation and physics should use [`assemble_street`].
pub fn append_arch_decals(primitives: &mut Vec<Primitive>) -> Result<(), StreetError> {
    let wall = arch_wall_primitive(primitives)?;
    if let Some(p) = project_west_pillar_decal(wall)? {
        primitives.push(p);
    }
    Ok(())
}

/// Full street mesh for export and rendering, including cosmetic arch decals.
pub fn assemble_street_for_export() -> Result<Vec<Primitive>, StreetError> {
    let mut meshes = assemble_street()?;
    append_arch_decals(&mut meshes)?;
    Ok(meshes)
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct ExportPrimitive {
    pub material: usize,
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub uvs: Vec<[f32; 2]>,
    pub indices: Vec<u32>,
}

/// Flat geometry suitable for tooling / later GLB packing (`Asset::load` consumers).
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct StreetExport {
    pub cell_size: f32,
    pub ground_y: f32,
    pub primitives: Vec<ExportPrimitive>,
}

pub fn export_street(primitives: &[Primitive]) -> Result<StreetExport, StreetError> {
    for p in primitives {
        engine_render::procedural::validate_primitive(p).map_err(StreetError::Procedural)?;
    }
    let mut out = Vec::with_capacity(primitives.len());
    for p in primitives {
        out.push(ExportPrimitive {
            material: p.material,
            positions: p.vertices.iter().map(|v| v.position).collect(),
            normals: p.vertices.iter().map(|v| v.normal).collect(),
            uvs: p.vertices.iter().map(|v| v.uv).collect(),
            indices: p.indices.clone(),
        });
    }
    Ok(StreetExport {
        cell_size: CELL,
        ground_y: GROUND_Y,
        primitives: out,
    })
}

pub fn indexed_street_mesh(primitives: &[Primitive]) -> Result<IndexedMesh, StreetError> {
    indexed_mesh(primitives).map_err(StreetError::Procedural)
}

fn main() {
    match assemble_street_for_export().and_then(|m| export_street(&m).map(|e| (m, e))) {
        Ok((meshes, export)) => {
            let _ = meshes;
            match serde_json::to_string(&export) {
                Ok(json) => println!("{json}"),
                Err(err) => {
                    eprintln!("serialize failed: {err}");
                    std::process::exit(1);
                }
            }
        }
        Err(err) => {
            eprintln!("{err}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use engine_navigation::bake::{bake, BakeParams};
    use engine_navigation::{NavProfile, Navigation};
    use engine_physics::{
        Body, BodyInput, BodyKind, ColliderGeometry, ColliderPart, Physics, RayFilter, V3,
    };
    use engine_render::procedural::indexed_triangles;

    fn bake_params() -> BakeParams {
        BakeParams {
            cell_size: CELL,
            max_slope_degrees: 45.,
            up: [0., 1., 0.],
            support_samples: 2,
            min_clearance: 1.5,
            height_step: 0.25,
        }
    }

    fn triangle_mesh_from_primitives(
        primitives: &[Primitive],
    ) -> Result<ColliderPart, StreetError> {
        let IndexedMesh {
            positions,
            triangles,
        } = indexed_street_mesh(primitives)?;
        Ok(ColliderPart {
            position: [0.; 3],
            rotation: [0., 0., 0., 1.],
            geometry: ColliderGeometry::TriangleMesh {
                vertices: positions,
                triangles,
            },
        })
    }

    /// Walkable floor soup only: wall tops/bottoms must not become nav support.
    fn bake_triangles(primitives: &[Primitive]) -> Result<Vec<[V3; 3]>, StreetError> {
        let floors: Vec<Primitive> = primitives
            .iter()
            .filter(|p| p.material != ARCH_MATERIAL)
            .cloned()
            .collect();
        Ok(indexed_triangles(&floors)
            .map_err(StreetError::Procedural)?
            .into_iter()
            .map(|[a, b, c]| [a.to_array(), b.to_array(), c.to_array()])
            .collect())
    }

    fn navigation_from_street(primitives: &[Primitive]) -> Result<Navigation, StreetError> {
        let tris = bake_triangles(primitives)?;
        assert!(!tris.is_empty(), "floor triangles required for bake");
        let surface = bake(
            [0., 0., 0.],
            NAV_COLUMNS,
            NAV_ROWS,
            &tris,
            &[],
            bake_params(),
        )
        .map_err(StreetError::Navigation)?;
        assert!(surface.rows[0][2].is_none(), "hole cell has no support");
        assert!(
            surface.rows[0][3].is_none(),
            "no floor under the solid arch pier"
        );
        assert!(
            surface.rows[1][2].is_some(),
            "detour row covers the hole column"
        );
        assert!(
            surface.rows[1][3].is_some(),
            "doorway cell under the arch stays walkable"
        );
        Navigation::new(surface).map_err(StreetError::Navigation)
    }

    fn arch_bounds(primitives: &[Primitive]) -> (Vec3, Vec3) {
        let wall = arch_wall_primitive(primitives).expect("arch wall material");
        let mut lo = Vec3::splat(f32::INFINITY);
        let mut hi = Vec3::splat(f32::NEG_INFINITY);
        for v in &wall.vertices {
            let p = Vec3::from_array(v.position);
            lo = lo.min(p);
            hi = hi.max(p);
        }
        (lo, hi)
    }

    #[test]
    fn floor_faces_are_visible_from_above() {
        for tile in [road_tile(), arm_tile()] {
            for [a, b, c] in indexed_triangles(&[tile]).unwrap() {
                assert!((b - a).cross(c - a).y > 0.);
            }
        }
    }

    #[test]
    fn arch_street_route_and_rays() {
        let meshes = assemble_street().expect("assemble");
        let (arch_lo, arch_hi) = arch_bounds(&meshes);
        assert!(
            arch_hi.y - arch_lo.y >= 3.5,
            "arch should span a multi-voxel height, got {:?}",
            arch_hi - arch_lo
        );
        assert!(
            (arch_lo.x - 3.).abs() < 0.05 && (arch_hi.x - 4.).abs() < 0.05,
            "gateway stays on column 3: lo={arch_lo:?} hi={arch_hi:?}"
        );

        let nav = navigation_from_street(&meshes).expect("nav bake");
        let profile = NavProfile::default();
        // Start/goal on the hole row so the route must detour via row 1 through the arch.
        let path = nav
            .find_path([0., GROUND_Y, 0.], [6., GROUND_Y, 0.], profile)
            .expect("route through arch and around hole");
        assert!(
            path.iter().any(|w| w[2] > 0.5),
            "route should detour onto row 1 around the hole: {path:?}"
        );
        assert!(
            path.iter()
                .any(|w| w[0] > 2.5 && w[0] < 3.5 && (w[2] - 1.).abs() < 0.6),
            "path should traverse doorway near column 3: {path:?}"
        );
        assert_eq!(path.last().map(|w| w[0]), Some(6.));
        assert!(
            nav.find_path([2., GROUND_Y, 0.], [6., GROUND_Y, 0.], profile)
                .is_none(),
            "start in hole has no path"
        );

        let part = triangle_mesh_from_primitives(&meshes).expect("collider");
        assert!(part.is_valid());
        let body = Body {
            kind: BodyKind::Fixed,
            collision_layers: u32::MAX,
            collision_mask: u32::MAX,
            character: None,
            colliders: Some(vec![part]),
            sensor: false,
            restitution: 0.,
            friction: 0.5,
            velocity: [0.; 3],
            lock_rotation: false,
            ccd: true,
        };
        let mut world = Physics::new([0., -10., 0.]);
        world
            .add(BodyInput {
                id: "street",
                body: &body,
                position: [0.; 3],
                rotation: [0., 0., 0., 1.],
                scale: [1.; 3],
                sphere: false,
            })
            .expect("physics body");

        let hole_hit = world.raycast([2., 2., 0.], [0., -1., 0.], 8., RayFilter::default());
        assert!(
            hole_hit.is_none(),
            "no collision geometry in the street hole: {hole_hit:?}"
        );

        let probe_y = 1.25;
        assert!(
            world
                .raycast([2.2, probe_y, 1.], [1., 0., 0.], 6., RayFilter::default())
                .is_none(),
            "doorway span at z≈1 should let horizontal rays through the arch"
        );

        let solid_low = world
            .raycast(
                [2.2, probe_y, -0.55],
                [1., 0., 0.],
                6.,
                RayFilter::default(),
            )
            .expect("solid wall span should block horizontal rays");
        let (_, dist_solid) = solid_low;
        assert!(
            dist_solid < 1.35,
            "first hit along +X outside the door should be the wall face, got {dist_solid}"
        );
    }

    const UV_EPS: f32 = 1e-5;

    fn is_west_pillar_decal_patch(p: &Primitive) -> bool {
        if p.material != DECAL_PATCH_MATERIAL || p.indices.is_empty() {
            return false;
        }
        p.vertices.iter().all(|v| {
            let pos = Vec3::from_array(v.position);
            pos.x >= 2.98
                && pos.x < 3.
                && pos.z >= -1.02
                && pos.z <= 0.08
                && pos.y >= 0.15
                && pos.y <= 2.25
        })
    }

    fn assert_unit_uvs(p: &Primitive) {
        for v in &p.vertices {
            assert!(v.uv[0] >= -UV_EPS && v.uv[0] <= 1. + UV_EPS);
            assert!(v.uv[1] >= -UV_EPS && v.uv[1] <= 1. + UV_EPS);
        }
    }

    #[test]
    fn west_pillar_decal_is_visible_patch() {
        let meshes = assemble_street().unwrap();
        let wall = arch_wall_primitive(&meshes).unwrap();
        let decal = project_west_pillar_decal(wall)
            .expect("project")
            .expect("non-empty intersection on west pier");
        assert_eq!(decal.material, DECAL_PATCH_MATERIAL);
        assert!(is_west_pillar_decal_patch(&decal));
        assert_unit_uvs(&decal);
        assert!(!decal.indices.is_empty());
    }

    #[test]
    fn west_pillar_decal_surfaces_decal_errors() {
        let meshes = assemble_street().unwrap();
        let wall = arch_wall_primitive(&meshes).unwrap();
        let bad = Projector {
            world_from_box: Mat4::from_scale(Vec3::ZERO),
            max_angle: 1.,
            depth_bias: 0.,
        };
        assert_eq!(
            project_street_decal(wall, bad),
            Err(StreetError::Decal(decal::Error::NonInvertibleTransform))
        );
        assert_eq!(
            project_west_pillar_decal(wall).unwrap(),
            project_west_pillar_decal(wall).unwrap()
        );
    }

    #[test]
    fn arch_decals_are_cosmetic_only() {
        let base = assemble_street().expect("base");
        let mut with = base.clone();
        append_arch_decals(&mut with).expect("decals");
        assert_eq!(with.len(), base.len() + 1);
        assert_eq!(
            indexed_street_mesh(&base).expect("base mesh"),
            indexed_street_mesh(&with[..base.len()]).expect("prefix mesh")
        );
    }

    #[test]
    fn export_is_deterministic_json_shape() {
        let meshes = assemble_street_for_export().unwrap();
        let a = export_street(&meshes).unwrap();
        let b = export_street(&meshes).unwrap();
        assert_eq!(a, b);
        assert!(!a.primitives.is_empty());
        assert!(
            meshes.iter().any(is_west_pillar_decal_patch),
            "export mesh should include west pillar decal"
        );
        let json = serde_json::to_string(&a).expect("json");
        assert!(json.contains("\"cell_size\""));
    }

    #[test]
    fn arch_grid_errors_surface() {
        assert_eq!(
            SolidGrid::new(Vec3::ZERO, 0., [1, 1, 1], GRID_MAX_VOXELS).err(),
            Some(solid_grid::Error::InvalidCellSize)
        );
        let mut grid =
            SolidGrid::new(Vec3::new(3., 0., -1.), CELL, [1, 4, 5], GRID_MAX_VOXELS).unwrap();
        assert_eq!(
            grid.subtract_box([0, 2, 5], [1, 3, 6]).err(),
            Some(solid_grid::Error::InvalidBox)
        );

        let mut palette = street_palette();
        assert!(matches!(
            assemble_grid(&palette, &[cell("missing", 0, 0, QuarterTurn::Deg0)], CELL,),
            Err(ProcError::UnknownTemplate)
        ));
        assert_eq!(
            palette.insert("empty", Vec::new()),
            Err(ProcError::InvalidGeometry)
        );

        let bad = Primitive {
            vertices: road_tile().vertices,
            indices: vec![0, 1, 99],
            material: 0,
        };
        assert_eq!(
            indexed_street_mesh(std::slice::from_ref(&bad)),
            Err(StreetError::Procedural(ProcError::InvalidIndices))
        );
    }

    #[test]
    fn empty_arch_grid_rejected() {
        let mut grid = SolidGrid::new(Vec3::ZERO, CELL, [2, 2, 2], GRID_MAX_VOXELS).unwrap();
        grid.union_box([0, 0, 0], [2, 2, 2], 0).unwrap();
        grid.subtract_box([0, 0, 0], [2, 2, 2]).unwrap();
        assert_eq!(grid.mesh().err(), Some(solid_grid::Error::EmptySolid));
        assert!(!build_arch_wall().unwrap().is_empty());
    }
}
