//! One procedural street mesh drives navigation bake and triangle collision.
use engine_navigation::bake::{bake, BakeParams};
use engine_navigation::{NavProfile, Navigation};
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

/// Full cell floor at [`GROUND_Y`], sized for [`CELL`].
fn road_tile() -> Primitive {
    let h = CELL * 0.5;
    Primitive {
        vertices: vec![
            vertex(Vec3::new(-h, GROUND_Y, -h), Vec3::Y, [0., 0.]),
            vertex(Vec3::new(h, GROUND_Y, -h), Vec3::Y, [1., 0.]),
            vertex(Vec3::new(h, GROUND_Y, h), Vec3::Y, [1., 1.]),
            vertex(Vec3::new(-h, GROUND_Y, h), Vec3::Y, [0., 1.]),
        ],
        indices: vec![0, 1, 2, 0, 2, 3],
        material: 0,
    }
}

/// Asymmetric strip so a quarter-turn changes world extents.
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
        indices: vec![0, 1, 2, 0, 2, 3],
        material: 1,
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
        .insert_template(Template {
            name: "block".into(),
            primitives: vec![road_tile(), arm_tile()],
        })
        .unwrap();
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

/// Second modular street: five-by-two grid with a hole and one rotated block.
fn second_street_cells() -> Vec<GridCell> {
    let mut cells = Vec::new();
    for column in 0..5 {
        for row in 0..2 {
            if column == 2 && row == 0 {
                continue; // hole
            }
            if column == 4 && row == 1 {
                cells.push(cell("block", column, row, QuarterTurn::Deg90));
            } else {
                cells.push(cell("road", column, row, QuarterTurn::Deg0));
            }
        }
    }
    cells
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

/// Collision uses the same indexed extraction as render — no parallel mesh.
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

#[test]
fn second_modular_street_shares_mesh_for_route_and_raycast() {
    let palette = street_palette();
    let cells = second_street_cells();
    let meshes = assemble_grid(&palette, &cells, CELL).expect("assemble street");
    assert!(meshes.len() >= 2, "road and rotated arm materials");

    let arm = meshes
        .iter()
        .find(|p| p.material == 1)
        .expect("rotated arm material");
    let mut arm_lo = Vec3::splat(f32::INFINITY);
    let mut arm_hi = Vec3::splat(f32::NEG_INFINITY);
    for v in &arm.vertices {
        let p = Vec3::from_array(v.position);
        arm_lo = arm_lo.min(p);
        arm_hi = arm_hi.max(p);
    }
    // Deg90 maps local ±X extent onto ±Z around cell (4, 1).
    assert!(
        arm_hi.z - arm_lo.z > 0.85,
        "rotated arm should stretch on Z, got {:?}",
        arm_hi - arm_lo
    );
    assert!(((arm_lo.x + arm_hi.x) * 0.5 - 4.).abs() < 0.2);

    let tris = bake_triangles(&meshes).expect("indexed triangles");
    assert!(!tris.is_empty());
    let surface = bake([0., 0., 0.], 5, 2, &tris, &[], bake_params()).expect("bake");
    assert!(surface.rows[0][2].is_none(), "hole cell has no support");
    assert!(surface.rows[0][0].is_some());
    assert!(surface.rows[1][2].is_some(), "detour row covers hole column");
    let floor = surface.rows[0][0].unwrap();
    assert!(
        (floor - GROUND_Y).abs() < 0.05,
        "baked height {floor} vs ground {GROUND_Y}"
    );

    let nav = Navigation::new(surface).expect("nav");
    let profile = NavProfile::default();
    let path = nav
        .find_path([0., GROUND_Y, 0.], [4., GROUND_Y, 0.], profile)
        .expect("pedestrian route around hole");
    assert!(
        path.iter().any(|w| w[2] > 0.5),
        "route should use row 1 detour: {path:?}"
    );
    assert_eq!(path.last().map(|w| w[0]), Some(4.));

    assert!(
        nav.find_path([2., GROUND_Y, 0.], [4., GROUND_Y, 0.], profile)
            .is_none(),
        "start in hole has no path"
    );

    let part = triangle_mesh_from_primitives(&meshes).expect("triangle mesh");
    assert!(part.is_valid());
    let body = fixed_body(vec![part]);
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
        .expect("triangle mesh collider");

    let probe_y = 2.;
    let (entity, distance) = world
        .raycast(
            [0., probe_y, 0.],
            [0., -1., 0.],
            8.,
            RayFilter::default(),
        )
        .expect("ground raycast");
    assert_eq!(entity, "street");
    let expected = probe_y - GROUND_Y;
    assert!(
        (distance - expected).abs() < 0.05,
        "distance={distance} expected={expected}"
    );

    let hole_hit = world.raycast(
        [2., probe_y, 0.],
        [0., -1., 0.],
        8.,
        RayFilter::default(),
    );
    assert!(
        hole_hit.is_none(),
        "no collision geometry in the street hole: {hole_hit:?}"
    );
}

#[test]
fn assemble_and_mesh_errors_are_reported() {
    let mut palette = street_palette();
    assert!(matches!(
        assemble_grid(
            &palette,
            &[cell("missing", 0, 0, QuarterTurn::Deg0)],
            CELL,
        ),
        Err(Error::UnknownTemplate)
    ));
    assert!(matches!(
        assemble_grid(
            &palette,
            &[cell("road", 0, 0, QuarterTurn::Deg0)],
            0.,
        ),
        Err(Error::InvalidCellSize)
    ));

    let bad = Primitive {
        vertices: road_tile().vertices,
        indices: vec![0, 1, 99],
        material: 0,
    };
    assert_eq!(
        indexed_mesh(std::slice::from_ref(&bad)),
        Err(Error::InvalidIndices)
    );
    assert_eq!(
        indexed_triangles(std::slice::from_ref(&bad)),
        Err(Error::InvalidIndices)
    );
    assert!(matches!(
        triangle_mesh_from_primitives(std::slice::from_ref(&bad)),
        Err(Error::InvalidIndices)
    ));

    let road = road_tile();
    let arm = arm_tile();
    assert_ne!(road.material, arm.material);
    let merged = indexed_mesh(&[road, arm]).expect("multi-material extract");
    assert_eq!(merged.positions.len(), 8);
    assert_eq!(
        merged.triangles,
        vec![[0, 1, 2], [0, 2, 3], [4, 5, 6], [4, 6, 7]]
    );

    assert_eq!(
        palette.insert("empty", Vec::new()),
        Err(Error::InvalidGeometry)
    );
}
