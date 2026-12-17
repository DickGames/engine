//! One modular street tile is removed and restored: visual mesh, nav patch, and
//! Rapier static triangle registration stay in agreement before, during, and after.
use engine_navigation::bake::{bake, bake_dirty, BakeParams};
use engine_navigation::{NavObstacle, NavProfile, NavSurface, Navigation};
use engine_physics::{
    Body, BodyInput, BodyKind, ColliderGeometry, ColliderPart, Physics, RayFilter, V3,
};
use engine_render::asset::{Primitive, Vertex};
use engine_render::procedural::{
    assemble_grid, indexed_mesh, indexed_triangles, Error, GridCell, IndexedMesh, Palette,
    QuarterTurn, Template,
};
use glam::Vec3;

const CELL: f32 = 1.;
const GROUND_Y: f32 = 0.25;
const COLUMNS: usize = 5;
const ROWS: usize = 1;
const STREET_ID: &str = "street";
/// Walk tile that will be pulled (column centre at world x = 2).
const BLOCK_COLUMN: i32 = 2;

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

fn street_palette() -> Palette {
    let mut palette = Palette::new();
    palette
        .insert_template(Template {
            name: "road".into(),
            primitives: vec![road_tile()],
        })
        .unwrap();
    palette
}

fn cell(column: i32, row: i32) -> GridCell {
    GridCell {
        template: "road".into(),
        column,
        row,
        turn: QuarterTurn::Deg0,
    }
}

/// Continuous one-row corridor; every column walkable until a tile is removed.
fn open_street_cells() -> Vec<GridCell> {
    (0..COLUMNS as i32).map(|column| cell(column, 0)).collect()
}

fn blocked_street_cells() -> Vec<GridCell> {
    open_street_cells()
        .into_iter()
        .filter(|c| c.column != BLOCK_COLUMN)
        .collect()
}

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

fn triangle_mesh_from_primitives(primitives: &[Primitive]) -> Result<ColliderPart, Error> {
    let IndexedMesh {
        positions,
        triangles,
    } = indexed_mesh(primitives)?;
    Ok(ColliderPart {
        position: [0.; 3],
        rotation: [0., 0., 0., 1.],
        geometry: ColliderGeometry::TriangleMesh {
            vertices: positions,
            triangles,
        },
    })
}

fn bake_triangles(primitives: &[Primitive]) -> Result<Vec<[V3; 3]>, Error> {
    let IndexedMesh {
        positions,
        triangles,
    } = indexed_mesh(primitives)?;
    Ok(triangles
        .into_iter()
        .map(|[i, j, k]| {
            [
                positions[i as usize],
                positions[j as usize],
                positions[k as usize],
            ]
        })
        .collect())
}

fn fixed_body(colliders: Vec<ColliderPart>) -> Body {
    Body {
        kind: BodyKind::Fixed,
        collision_layers: u32::MAX,
        collision_mask: u32::MAX,
        character: None,
        colliders: Some(colliders),
        sensor: false,
        restitution: 0.,
        friction: 0.5,
        velocity: [0.; 3],
        lock_rotation: false,
        ccd: true,
    }
}

fn register_street(world: &mut Physics, meshes: &[Primitive]) {
    world.remove(STREET_ID);
    let part = triangle_mesh_from_primitives(meshes).expect("triangle mesh");
    assert!(part.is_valid());
    let body = fixed_body(vec![part]);
    world
        .add(BodyInput {
            id: STREET_ID,
            body: &body,
            position: [0.; 3],
            rotation: [0., 0., 0., 1.],
            scale: [1.; 3],
            sphere: false,
        })
        .expect("static street collider");
}

fn floor_near(meshes: &[Primitive], x: f32, z: f32) -> bool {
    // Adjacent tiles share corners. Test actual triangle interiors at the probe.
    let p = Vec3::new(x, GROUND_Y, z);
    indexed_triangles(meshes).unwrap().iter().any(|&[a, b, c]| {
        let n = (b - a).cross(c - a);
        n.y > 0.
            && [(a, b), (b, c), (c, a)]
                .iter()
                .all(|&(u, v)| (v - u).cross(p - u).dot(n) >= -1e-6)
    })
}

fn vertex_count(meshes: &[Primitive]) -> usize {
    meshes.iter().map(|p| p.vertices.len()).sum()
}

fn dirty_bounds_for_block() -> (V3, V3) {
    let cx = BLOCK_COLUMN as f32 * CELL;
    (
        [cx - CELL * 0.5, -1., -CELL * 0.5],
        [cx + CELL * 0.5, 2., CELL * 0.5],
    )
}

fn assert_open_agreement(
    meshes: &[Primitive],
    surface: &NavSurface,
    nav: &Navigation,
    world: &mut Physics,
    profile: NavProfile,
) {
    assert_eq!(meshes.len(), 1, "single road material");
    assert_eq!(vertex_count(meshes), COLUMNS * 4);
    assert!(
        floor_near(meshes, BLOCK_COLUMN as f32, 0.),
        "walk tile present at blocked column"
    );

    let path = nav
        .find_path([0., GROUND_Y, 0.], [4., GROUND_Y, 0.], profile)
        .expect("open corridor path");
    assert_eq!(path.last().map(|w| w[0]), Some(4.));
    assert!(
        surface.rows[0][BLOCK_COLUMN as usize].is_some(),
        "blocked column still walkable"
    );

    let probe_y = 2.;
    let (entity, distance) = world
        .raycast(
            [BLOCK_COLUMN as f32, probe_y, 0.],
            [0., -1., 0.],
            8.,
            RayFilter::default(),
        )
        .expect("ground ray on walk tile");
    assert_eq!(entity, STREET_ID);
    let expected = probe_y - GROUND_Y;
    assert!(
        (distance - expected).abs() < 0.05,
        "distance={distance} expected={expected}"
    );
}

fn assert_blocked_agreement(
    meshes: &[Primitive],
    surface: &NavSurface,
    nav: &Navigation,
    world: &mut Physics,
    profile: NavProfile,
) {
    assert_eq!(meshes.len(), 1);
    assert_eq!(vertex_count(meshes), (COLUMNS - 1) * 4);
    assert!(
        !floor_near(meshes, BLOCK_COLUMN as f32, 0.),
        "removed walk tile must leave the visual mesh"
    );
    assert!(
        surface.rows[0][BLOCK_COLUMN as usize].is_none(),
        "nav cell cleared under the gap"
    );
    assert!(
        nav.find_path([0., GROUND_Y, 0.], [4., GROUND_Y, 0.], profile)
            .is_none(),
        "single-row street blocked with middle tile gone"
    );
    assert!(
        world
            .raycast(
                [BLOCK_COLUMN as f32, 2., 0.],
                [0., -1., 0.],
                8.,
                RayFilter::default(),
            )
            .is_none(),
        "no static triangles in the gap"
    );
    // Neighbours still solid.
    let (entity, _) = world
        .raycast([1., 2., 0.], [0., -1., 0.], 8., RayFilter::default())
        .expect("adjacent tile");
    assert_eq!(entity, STREET_ID);
}

#[test]
fn remove_and_restore_walk_tile_keeps_mesh_nav_and_ray_aligned() {
    let palette = street_palette();
    let profile = NavProfile::default();
    let params = bake_params();
    let (dirty_min, dirty_max) = dirty_bounds_for_block();

    let open_cells = open_street_cells();
    let open_meshes = assemble_grid(&palette, &open_cells, CELL).expect("open assemble");
    let open_tris = bake_triangles(&open_meshes).expect("open tris");
    let open_surface = bake([0., 0., 0.], COLUMNS, ROWS, &open_tris, &[], params).expect("bake");
    assert!(open_surface.rows[0].iter().all(|h| h.is_some()));
    let open_nav = Navigation::new(open_surface.clone()).expect("open nav");

    let mut world = Physics::new([0., -10., 0.]);
    register_street(&mut world, &open_meshes);
    assert_open_agreement(&open_meshes, &open_surface, &open_nav, &mut world, profile);

    let blocked_cells = blocked_street_cells();
    assert_eq!(blocked_cells.len(), COLUMNS - 1);
    let blocked_meshes = assemble_grid(&palette, &blocked_cells, CELL).expect("blocked assemble");
    let blocked_tris = bake_triangles(&blocked_meshes).expect("blocked tris");
    let blocked_surface = bake_dirty(
        &open_surface,
        dirty_min,
        dirty_max,
        &blocked_tris,
        &[],
        params,
    )
    .expect("dirty remove");
    let blocked_nav = Navigation::new(blocked_surface.clone()).expect("blocked nav");
    register_street(&mut world, &blocked_meshes);
    assert_blocked_agreement(
        &blocked_meshes,
        &blocked_surface,
        &blocked_nav,
        &mut world,
        profile,
    );

    let restored_meshes = assemble_grid(&palette, &open_cells, CELL).expect("restore assemble");
    let restored_tris = bake_triangles(&restored_meshes).expect("restore tris");
    let restored_surface = bake_dirty(
        &open_surface,
        dirty_min,
        dirty_max,
        &restored_tris,
        &[],
        params,
    )
    .expect("dirty restore");
    assert_eq!(restored_surface.rows, open_surface.rows);
    let restored_nav = Navigation::new(restored_surface.clone()).expect("restored nav");
    register_street(&mut world, &restored_meshes);
    assert_open_agreement(
        &restored_meshes,
        &restored_surface,
        &restored_nav,
        &mut world,
        profile,
    );
    assert_eq!(vertex_count(&restored_meshes), vertex_count(&open_meshes));
}

#[test]
fn barrier_cutout_blocks_then_clears_with_physics_body() {
    let palette = street_palette();
    let profile = NavProfile::default();
    let params = bake_params();
    let cells = open_street_cells();
    let meshes = assemble_grid(&palette, &cells, CELL).expect("assemble");
    let tris = bake_triangles(&meshes).expect("tris");
    let open = bake([0., 0., 0.], COLUMNS, ROWS, &tris, &[], params).expect("bake");
    let open_nav = Navigation::new(open.clone()).expect("open");
    assert!(open_nav
        .find_path([0., GROUND_Y, 0.], [4., GROUND_Y, 0.], profile)
        .is_some());

    let barrier = NavObstacle {
        id: "gate".into(),
        min: [1.45, 0., -0.55],
        max: [2.55, 2., 0.55],
        enabled: true,
    };
    let (dirty_min, dirty_max) = dirty_bounds_for_block();
    let blocked = bake_dirty(
        &open,
        dirty_min,
        dirty_max,
        &tris,
        &[barrier.clone()],
        params,
    )
    .expect("dirty barrier");
    assert!(blocked.rows[0][BLOCK_COLUMN as usize].is_none());
    let blocked_nav = Navigation::new(blocked).expect("blocked");
    assert!(blocked_nav
        .find_path([0., GROUND_Y, 0.], [4., GROUND_Y, 0.], profile)
        .is_none());

    // Real fixed box at the same span — world ray must hit it while the floor mesh stays intact.
    assert!(floor_near(&meshes, BLOCK_COLUMN as f32, 0.));
    let gate = Body {
        kind: BodyKind::Fixed,
        collision_layers: u32::MAX,
        collision_mask: u32::MAX,
        character: None,
        colliders: Some(vec![ColliderPart {
            position: [BLOCK_COLUMN as f32, 1., 0.],
            rotation: [0., 0., 0., 1.],
            geometry: ColliderGeometry::Box { size: [1., 2., 1.] },
        }]),
        sensor: false,
        restitution: 0.,
        friction: 0.5,
        velocity: [0.; 3],
        lock_rotation: false,
        ccd: true,
    };
    let mut world = Physics::new([0., -10., 0.]);
    register_street(&mut world, &meshes);
    world
        .add(BodyInput {
            id: "gate",
            body: &gate,
            position: [0.; 3],
            rotation: [0., 0., 0., 1.],
            scale: [1.; 3],
            sphere: false,
        })
        .expect("barrier body");
    let (hit, dist) = world
        .raycast(
            [BLOCK_COLUMN as f32, 3., 0.],
            [0., -1., 0.],
            8.,
            RayFilter::default(),
        )
        .expect("barrier ray");
    assert_eq!(hit, "gate");
    assert!(dist < 1.1, "hit near top of cuboid, got {dist}");

    world.remove("gate");
    let cleared = bake_dirty(&open, dirty_min, dirty_max, &tris, &[], params).expect("clear");
    assert_eq!(
        cleared.rows[0][BLOCK_COLUMN as usize],
        open.rows[0][BLOCK_COLUMN as usize]
    );
    let cleared_nav = Navigation::new(cleared).expect("cleared");
    assert!(cleared_nav
        .find_path([0., GROUND_Y, 0.], [4., GROUND_Y, 0.], profile)
        .is_some());
    let (entity, distance) = world
        .raycast(
            [BLOCK_COLUMN as f32, 2., 0.],
            [0., -1., 0.],
            8.,
            RayFilter::default(),
        )
        .expect("floor again");
    assert_eq!(entity, STREET_ID);
    assert!((distance - (2. - GROUND_Y)).abs() < 0.05);
}

#[test]
fn assemble_bake_and_physics_errors_surface() {
    let mut palette = street_palette();
    assert!(matches!(
        assemble_grid(&palette, &[cell(0, 0)], 0.,),
        Err(Error::InvalidCellSize)
    ));
    assert!(matches!(
        assemble_grid(
            &palette,
            &[GridCell {
                template: "missing".into(),
                column: 0,
                row: 0,
                turn: QuarterTurn::Deg0,
            }],
            CELL,
        ),
        Err(Error::UnknownTemplate)
    ));
    assert_eq!(
        palette.insert("empty", Vec::new()),
        Err(Error::InvalidGeometry)
    );

    let bad = Primitive {
        vertices: road_tile().vertices,
        indices: vec![0, 1, 99],
        material: 0,
    };
    assert_eq!(
        indexed_mesh(std::slice::from_ref(&bad)),
        Err(Error::InvalidIndices)
    );
    assert!(matches!(
        triangle_mesh_from_primitives(std::slice::from_ref(&bad)),
        Err(Error::InvalidIndices)
    ));

    let params = bake_params();
    let open = assemble_grid(&palette, &open_street_cells(), CELL).unwrap();
    let tris = bake_triangles(&open).unwrap();
    let surface = bake([0., 0., 0.], COLUMNS, ROWS, &tris, &[], params).unwrap();
    assert!(bake_dirty(&surface, [2., 0., 0.], [1., 1., 1.], &tris, &[], params,).is_err());
    assert!(bake_dirty(
        &surface,
        dirty_bounds_for_block().0,
        dirty_bounds_for_block().1,
        &tris,
        &[],
        BakeParams {
            cell_size: 2.,
            ..params
        },
    )
    .is_err());
    assert!(bake(
        [0., 0., 0.],
        COLUMNS,
        ROWS,
        &tris,
        &[
            NavObstacle {
                id: "dup".into(),
                min: [0., 0., 0.],
                max: [1., 1., 1.],
                enabled: true,
            },
            NavObstacle {
                id: "dup".into(),
                min: [1., 0., 0.],
                max: [2., 1., 1.],
                enabled: true,
            },
        ],
        params,
    )
    .is_err());

    let mut world = Physics::new([0., -10., 0.]);
    let invalid = Body {
        kind: BodyKind::Fixed,
        collision_layers: u32::MAX,
        collision_mask: u32::MAX,
        character: None,
        colliders: Some(vec![ColliderPart {
            position: [0.; 3],
            rotation: [0., 0., 0., 1.],
            geometry: ColliderGeometry::TriangleMesh {
                vertices: vec![],
                triangles: vec![],
            },
        }]),
        sensor: false,
        restitution: 0.,
        friction: 0.5,
        velocity: [0.; 3],
        lock_rotation: false,
        ccd: true,
    };
    assert!(world
        .add(BodyInput {
            id: "bad",
            body: &invalid,
            position: [0.; 3],
            rotation: [0., 0., 0., 1.],
            scale: [1.; 3],
            sphere: false,
        })
        .is_err());
}
