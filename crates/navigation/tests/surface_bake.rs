use engine_foundation::V3;
use engine_navigation::bake::{bake, bake_dirty, BakeParams};
use engine_navigation::{NavLayer, NavLink, NavObstacle, NavProfile, Navigation};

fn params(cell: f32) -> BakeParams {
    BakeParams {
        cell_size: cell,
        max_slope_degrees: 45.,
        up: [0., 1., 0.],
        support_samples: 2,
        min_clearance: 1.5,
        height_step: 0.25,
    }
}

/// World centre of cell (0, 0) for a mesh covering [0, width] × [0, depth] on Y-up XZ.
fn grid_origin(cell: f32) -> V3 {
    [0.5 * cell, 0., 0.5 * cell]
}

fn flat_tris(w: f32, d: f32, y: f32) -> Vec<[V3; 3]> {
    vec![
        [[0., y, 0.], [w, y, 0.], [w, y, d]],
        [[0., y, 0.], [w, y, d], [0., y, d]],
    ]
}

fn ramp_tris(w: f32, d: f32) -> Vec<[V3; 3]> {
    vec![
        [[0., 0., 0.], [w, 1.5, 0.], [w, 1.5, d]],
        [[0., 0., 0.], [w, 1.5, d], [0., 0., d]],
    ]
}

#[test]
fn planner_detours_after_baked_cutout() {
    let cell = 1.;
    let origin = grid_origin(cell);
    let tris = flat_tris(7., 3., 0.);
    let cutout = [NavObstacle {
        id: "pillar".into(),
        min: [2.45, 0., 0.45],
        max: [3.55, 2., 1.55],
        enabled: true,
    }];
    let surface = bake(origin, 7, 3, &tris, &cutout, params(cell)).expect("bake");
    assert!(surface.rows[1][3].is_none());
    surface.validate().expect("valid surface");
    let nav = Navigation::new(surface).expect("nav");
    let p = NavProfile::default();
    let start = [0.5, 0., 1.5];
    let goal = [6.5, 0., 1.5];
    let path = nav.find_path(start, goal, p).expect("detour");
    assert!(path.iter().any(|w| w[2] != 1.5));
    assert_eq!(path.last().map(|w| w[0]), Some(6.5));
}

#[test]
fn ramp_and_clearance_are_baked() {
    let cell = 1.;
    let origin = grid_origin(cell);
    let surface = bake(origin, 7, 3, &ramp_tris(7., 3.), &[], params(cell)).expect("ramp");
    assert!(surface.rows[0][0].unwrap() >= 0.);
    assert!(surface.rows[0][6].unwrap() > surface.rows[0][0].unwrap() + 1.);
    let nav = Navigation::new(surface).expect("nav");
    let p = NavProfile {
        max_step: 0.5,
        max_slope_degrees: 50.,
        ..NavProfile::default()
    };
    assert!(nav
        .find_path([0.5, 0., 0.5], [6.5, 1.2, 2.5], p)
        .is_some());

    let low_ceiling = [NavObstacle {
        id: "ceiling".into(),
        min: [1., 1.05, 0.],
        max: [2., 1.35, 3.],
        enabled: true,
    }];
    let tight = bake(
        origin,
        4,
        2,
        &flat_tris(4., 2., 0.),
        &low_ceiling,
        params(cell),
    )
    .expect("clearance bake");
    assert!(tight.rows[0][1].is_none());
    assert!(tight.rows[0][0].is_some());
}

#[test]
fn local_dirty_matches_full_and_preserves_links() {
    let cell = 1.;
    let origin = grid_origin(cell);
    let tris = flat_tris(7., 3., 0.);
    let p = params(cell);
    let full = bake(origin, 7, 3, &tris, &[], p).expect("full");
    let mut authored = full.clone();
    authored.layers = vec![NavLayer {
        rows: vec![vec![Some(3.); 7]; 3],
    }];
    authored.links = vec![NavLink {
        from: [0, 2, 1],
        to: [1, 2, 1],
        bidirectional: true,
        platform: Some("lift".into()),
    }];
    authored.validate().expect("authored");
    let dirty = bake_dirty(
        &authored,
        [3., -1., 0.],
        [5., 2., 2.],
        &tris,
        &[],
        p,
    )
    .expect("dirty");
    assert_eq!(dirty.links.len(), 1);
    assert_eq!(dirty.layers.len(), 1);
    dirty.validate().expect("dirty valid");
    for z in 0..3 {
        for x in 0..7 {
            if x < 2 || x > 5 {
                assert_eq!(dirty.rows[z][x], full.rows[z][x], "cell {x},{z}");
            }
        }
    }
    let full_again = bake(origin, 7, 3, &tris, &[], p).expect("full2");
    for z in 0..3 {
        for x in 2..=5 {
            assert_eq!(dirty.rows[z][x], full_again.rows[z][x]);
        }
    }
}

#[test]
fn invalid_inputs_rejected_without_partial_surface() {
    let p = params(1.);
    let origin = grid_origin(1.);
    let good = flat_tris(4., 2., 0.);
    let bad_tri = [[0., 0., 0.], [1., 0., 0.], [0.5, 0., 0.]];
    assert!(bake(origin, 4, 2, &[bad_tri], &[], p).is_err());
    assert!(bake(origin, 4, 2, &[[[f32::NAN; 3]; 3]], &[], p).is_err());
    assert!(bake(origin, 0, 2, &good, &[], p).is_err());
    let huge = good[0];
    let over: Vec<_> = std::iter::repeat(huge)
        .take(engine_navigation::bake::MAX_TRIANGLES.saturating_add(1))
        .collect();
    assert!(bake(origin, 4, 2, &over, &[], p).is_err());
    assert!(BakeParams {
        cell_size: 0.,
        ..p
    }
    .validate()
    .is_err());
    assert!(BakeParams {
        up: [0., 0., 0.],
        ..p
    }
    .validate()
    .is_err());
    let base = bake(origin, 4, 2, &good, &[], p).unwrap();
    assert!(bake_dirty(&base, [1., 0., 0.], [0., 1., 1.], &good, &[], p).is_err());
    assert!(bake_dirty(&base, [0.; 3], [1.; 3], &good, &[], BakeParams { cell_size: 2., ..p }).is_err());
}

#[test]
fn deterministic_triangle_order() {
    let p = params(1.);
    let origin = grid_origin(1.);
    let a = flat_tris(4., 2., 0.);
    let mut b = a.clone();
    b.reverse();
    let s0 = bake(origin, 4, 2, &a, &[], p).unwrap();
    let s1 = bake(origin, 4, 2, &b, &[], p).unwrap();
    assert_eq!(s0.rows, s1.rows);
}

#[test]
fn flipped_winding_matches_ccw_y_up() {
    let p = params(1.);
    let origin = grid_origin(1.);
    let ccw = flat_tris(4., 2., 0.);
    let cw: Vec<[V3; 3]> = ccw
        .iter()
        .map(|t| [t[0], t[2], t[1]])
        .collect();
    let a = bake(origin, 4, 2, &ccw, &[], p).unwrap();
    let b = bake(origin, 4, 2, &cw, &[], p).unwrap();
    assert_eq!(a.rows, b.rows);
    assert!(a.rows.iter().flatten().all(|h| h.is_some()));
}
