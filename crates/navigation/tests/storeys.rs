use engine_foundation::V3;
use engine_navigation::bake::{bake, bake_dirty, BakeParams};
use engine_navigation::{NavLayer, NavLink, NavObstacle, NavProfile, NavSurface, Navigation};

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

fn grid_origin(cell: f32) -> V3 {
    [0.5 * cell, 0., 0.5 * cell]
}

fn flat_tris(w: f32, d: f32, y: f32) -> Vec<[V3; 3]> {
    vec![
        [[0., y, 0.], [w, y, 0.], [w, y, d]],
        [[0., y, 0.], [w, y, d], [0., y, d]],
    ]
}

/// Dock (layer 0) and cafe (layer 1) from independent triangle bakes, joined by one door link.
fn compose_dock_cafe(cell: f32) -> NavSurface {
    let origin = grid_origin(cell);
    let p = params(cell);
    let dock = bake(origin, 7, 3, &flat_tris(7., 3., 0.), &[], p).expect("dock bake");
    let cafe = bake(origin, 7, 3, &flat_tris(7., 3., 3.), &[], p).expect("cafe bake");
    let mut surface = dock;
    surface.layers = vec![NavLayer { rows: cafe.rows }];
    surface.links = vec![NavLink {
        from: [0, 3, 1],
        to: [1, 3, 1],
        bidirectional: true,
        platform: Some("door".into()),
    }];
    surface.validate().expect("composed storeys");
    surface
}

fn door_cutout() -> NavObstacle {
    NavObstacle {
        id: "door".into(),
        min: [2.45, 0., 0.45],
        max: [3.55, 2., 1.55],
        enabled: true,
    }
}

fn same_surface(a: &NavSurface, b: &NavSurface) {
    assert_eq!(a.origin, b.origin);
    assert_eq!(a.cell_size, b.cell_size);
    assert_eq!(a.rows, b.rows);
    assert_eq!(a.layers.len(), b.layers.len());
    for (la, lb) in a.layers.iter().zip(b.layers.iter()) {
        assert_eq!(la.rows, lb.rows);
    }
    assert_eq!(a.links.len(), b.links.len());
    for (la, lb) in a.links.iter().zip(b.links.iter()) {
        assert_eq!(la.from, lb.from);
        assert_eq!(la.to, lb.to);
        assert_eq!(la.bidirectional, lb.bidirectional);
        assert_eq!(la.platform, lb.platform);
    }
}

#[test]
fn dock_cafe_routes_both_ways_door_block_and_reopen() {
    let cell = 1.;
    let origin = grid_origin(cell);
    let p = params(cell);
    let tris = flat_tris(7., 3., 0.);
    let profile = NavProfile::default();
    let dock_start = [0.5, 0., 1.5];
    let cafe_goal = [6.5, 3., 1.5];

    let open = compose_dock_cafe(cell);
    assert_eq!(open.layers.len(), 1);
    assert_eq!(open.links.len(), 1);
    assert!(open.rows[1][3].is_some());
    assert_eq!(open.layers[0].rows[1][3], Some(3.));

    let nav = Navigation::new(open.clone()).expect("open nav");
    let up = nav
        .find_path(dock_start, cafe_goal, profile)
        .expect("dock to cafe");
    assert_eq!(up.last().map(|w| w[1]), Some(3.));
    let down = nav
        .find_path(cafe_goal, dock_start, profile)
        .expect("cafe to dock");
    assert_eq!(down.last().map(|w| w[1]), Some(0.));

    let blocked = bake_dirty(
        &open,
        [2., -0.5, 0.],
        [4., 2.5, 2.],
        &tris,
        &[door_cutout()],
        p,
    )
    .expect("dirty block");
    assert!(blocked.rows[1][3].is_none(), "door landing cleared");
    assert!(
        blocked.links.is_empty(),
        "connector dropped when dock landing is gone"
    );
    blocked.validate().expect("blocked surface");
    let nav_blocked = Navigation::new(blocked).expect("blocked nav");
    assert!(
        nav_blocked
            .find_path(dock_start, cafe_goal, profile)
            .is_none(),
        "cross-storey route denied with door closed"
    );
    assert!(nav_blocked
        .find_path(cafe_goal, dock_start, profile)
        .is_none());
    assert!(
        nav_blocked
            .find_path([0.5, 0., 1.5], [6.5, 0., 1.5], profile)
            .is_some(),
        "same-floor dock path still open beside the cutout"
    );

    let reopened = bake_dirty(&open, [2., -0.5, 0.], [4., 2.5, 2.], &tris, &[], p)
        .expect("dirty reopen");
    assert_eq!(reopened.rows[1][3], open.rows[1][3]);
    assert_eq!(reopened.links.len(), 1);
    assert_eq!(reopened.layers.len(), 1);
    reopened.validate().expect("reopened");
    let full = bake(origin, 7, 3, &tris, &[], p).expect("full dock");
    for z in 0..3 {
        for x in 2..=4 {
            assert_eq!(reopened.rows[z][x], full.rows[z][x], "cell {x},{z}");
        }
    }
    let nav_open = Navigation::new(reopened).expect("reopened nav");
    let again = nav_open
        .find_path(dock_start, cafe_goal, profile)
        .expect("original route restored");
    assert_eq!(again.last().map(|w| [w[0], w[1]]), Some([6.5, 3.]));
}

#[test]
fn repeated_compose_is_deterministic() {
    let cell = 1.;
    let a = compose_dock_cafe(cell);
    let b = compose_dock_cafe(cell);
    let c = compose_dock_cafe(cell);
    same_surface(&a, &b);
    same_surface(&b, &c);

    let profile = NavProfile::default();
    let start = [0.5, 0., 1.5];
    let goal = [6.5, 3., 1.5];
    let paths: Vec<_> = [&a, &b, &c]
        .into_iter()
        .map(|s| {
            Navigation::new(s.clone())
                .expect("nav")
                .find_path(start, goal, profile)
                .expect("path")
        })
        .collect();
    assert_eq!(paths[0], paths[1]);
    assert_eq!(paths[1], paths[2]);
}

#[test]
fn storey_composition_errors() {
    let cell = 1.;
    let origin = grid_origin(cell);
    let p = params(cell);
    let dock = bake(origin, 5, 2, &flat_tris(5., 2., 0.), &[], p).expect("dock");
    let cafe = bake(origin, 5, 2, &flat_tris(5., 2., 0.), &[], p).expect("cafe same height");

    let mut shared = dock.clone();
    shared.layers = vec![NavLayer {
        rows: cafe.rows.clone(),
    }];
    assert!(
        shared.validate().is_err(),
        "overlapping floors at the same height"
    );
    assert!(Navigation::new(shared).is_err());

    let mut bad_link = dock.clone();
    bad_link.layers = vec![NavLayer {
        rows: bake(origin, 5, 2, &flat_tris(5., 2., 3.), &[], p)
            .expect("upper")
            .rows,
    }];
    bad_link.links = vec![NavLink {
        from: [0, 1, 0],
        to: [0, 2, 0],
        bidirectional: true,
        platform: None,
    }];
    assert!(
        bad_link.validate().is_err(),
        "same-layer walking link rejected"
    );

    bad_link.links = vec![NavLink {
        from: [0, 1, 0],
        to: [1, 3, 0],
        bidirectional: true,
        platform: None,
    }];
    assert!(
        bad_link.validate().is_err(),
        "non-adjacent storey connector rejected"
    );

    bad_link.links = vec![NavLink {
        from: [0, 1, 0],
        to: [1, 1, 0],
        bidirectional: true,
        platform: Some("door".into()),
    }];
    bad_link.validate().expect("valid door");
    assert!(bake_dirty(
        &bad_link,
        [2., 0., 0.],
        [1., 1., 1.],
        &flat_tris(5., 2., 0.),
        &[],
        p,
    )
    .is_err());
    assert!(bake_dirty(
        &bad_link,
        [0.; 3],
        [1.; 3],
        &flat_tris(5., 2., 0.),
        &[],
        BakeParams {
            cell_size: 2.,
            ..p
        },
    )
    .is_err());
}
