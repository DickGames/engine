use engine_core::{
    Contact, GameLogic, Input, NavAgent, NavObstacle, NavProfile, NavStatus, NavSurface,
    Navigation, Runtime, Scene, World,
};
use serde_json::json;

fn floor(width: usize, depth: usize) -> NavSurface {
    NavSurface {
        origin: [0.; 3],
        cell_size: 1.,
        rows: vec![vec![Some(0.); width]; depth],
        obstacles: vec![],
        layers: vec![],
        links: vec![],
    }
}
fn gate(min: [f32; 3], max: [f32; 3]) -> NavObstacle {
    NavObstacle {
        id: "door".into(),
        min,
        max,
        enabled: true,
    }
}
#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}
fn runtime(surface: NavSurface, entities: serde_json::Value) -> Runtime<Rules> {
    Runtime::from_json(&json!({"version":1,"navigation":surface,"entities":entities}).to_string())
        .unwrap()
}

#[test]
fn obstacle_sweep_respects_thin_geometry_ceilings_and_clearance() {
    let p = NavProfile::default();
    let mut surface = floor(4, 3);
    surface
        .obstacles
        .push(gate([1.48, 0., -0.5], [1.52, 1.8, 1.48]));
    let mut nav = Navigation::new(surface).unwrap();
    let (start, end) = ([0., 0., 1.], [3.17, 0., 1.]);
    let detour = nav.find_path(start, end, p).unwrap();
    assert!(detour.iter().any(|q| q[2] == 2.));
    assert_eq!(detour.last(), Some(&end));
    assert!(nav.set_obstacle_bounds("door", [1.48, 0., -0.5], [1.52, 1.8, 2.5]));
    assert!(nav.find_path(start, end, p).is_none());
    assert!(nav.set_obstacle_bounds("door", [1.48, 1., -0.5], [1.52, 1.8, 2.5]));
    assert!(nav.find_path(start, end, p).is_none());
    assert!(nav
        .find_path(start, end, NavProfile { height: 1., ..p })
        .is_some());
    assert!(nav.set_obstacle_enabled("door", false));
    assert!(nav.find_path(start, end, p).is_some());
    let revision = nav.revision();
    assert!(!nav.set_obstacle_bounds("door", [0.; 3], [0.; 3]));
    assert!(!nav.set_obstacle_enabled("missing", false));
    assert!(nav.set_obstacle_enabled("door", false));
    assert_eq!(nav.revision(), revision);
}

#[test]
fn radius_holes_cliffs_slopes_and_elevated_endpoints() {
    let p = NavProfile::default();
    let mut s = floor(4, 3);
    s.rows = vec![
        vec![None; 4],
        vec![Some(0.), Some(0.2), Some(0.4), Some(0.6)],
        vec![None; 4],
    ];
    s.origin = [-2., 8., -5.];
    let (start, end) = ([-2., 8., -4.], [1., 8.6, -4.]);
    let nav = Navigation::new(s).unwrap();
    let path = nav
        .find_path(start, end, NavProfile { radius: 0.49, ..p })
        .unwrap();
    assert_eq!(path.last(), Some(&end));
    assert!(nav
        .find_path(start, end, NavProfile { radius: 0.51, ..p })
        .is_none());
    assert!(nav
        .find_path(start, end, NavProfile { max_step: 0.1, ..p })
        .is_none());
    assert!(nav
        .find_path(
            start,
            end,
            NavProfile {
                max_slope_degrees: 8.,
                ..p
            }
        )
        .is_none());
    assert!(nav.find_path(start, [1., 7., -4.], p).is_none());
    assert!(nav.find_path(start, start, p).unwrap().is_empty());
    assert!(nav.find_path(start, [-2., 8., -5.], p).is_none());
    assert!(nav.find_path(start, [f32::NAN, 0., 0.], p).is_none());
    let mut diagonal = floor(2, 2);
    diagonal.rows[0][1] = None;
    diagonal.rows[1][0] = None;
    assert!(Navigation::new(diagonal)
        .unwrap()
        .find_path([0.; 3], [1., 0., 1.], NavProfile { radius: 0., ..p })
        .is_none());
}

#[test]
fn caches_routes_reacts_to_door_and_scene_reset() {
    let mut surface = floor(7, 1);
    let mut door = gate([2.4, -0.1, -0.5], [2.6, 2., 0.5]);
    door.enabled = false;
    surface.obstacles.push(door);
    let mut r = runtime(surface, json!([{"id":"courier","position":[0,0.7,0]}]));
    let mut a = NavAgent::new(NavProfile::default(), 0.7);
    let goal = [6., 0., 0.];
    a.set_target(goal);
    for _ in 0..4 {
        assert_eq!(
            a.advance(&mut r.world, "courier", 1., 0.1),
            NavStatus::Moving
        );
    }
    assert_eq!(a.replans(), 1);
    r.world
        .navigation_mut()
        .unwrap()
        .set_obstacle_enabled("door", true);
    for _ in 0..3 {
        assert_eq!(
            a.advance(&mut r.world, "courier", 1., 0.1),
            NavStatus::Unreachable
        );
    }
    assert_eq!(a.replans(), 2);
    r.world
        .navigation_mut()
        .unwrap()
        .set_obstacle_enabled("door", false);
    assert_eq!(
        a.advance(&mut r.world, "courier", 2., 4.),
        NavStatus::Arrived
    );
    assert_eq!(r.world.position("courier"), Some([6., 0.7, 0.]));
    r.reset();
    assert_eq!(
        a.advance(&mut r.world, "courier", 2., 0.),
        NavStatus::Moving
    );
    assert_eq!(a.replans(), 4);
    a.stop();
    assert_eq!(a.advance(&mut r.world, "courier", 2., 1.), NavStatus::Idle);
}

#[test]
fn two_agents_pass_head_on_and_arrive_without_overlap() {
    let surface = floor(9, 3);
    let mut r = runtime(
        surface,
        json!([{"id":"a","position":[0,0,1]},{"id":"b","position":[8,0,1]}]),
    );
    let mut a = NavAgent::default();
    let mut b = NavAgent::default();
    a.set_target([8., 0., 1.]);
    b.set_target([0., 0., 1.]);
    let mut lateral = false;
    for _ in 0..900 {
        a.advance(&mut r.world, "a", 1.6, 1. / 60.);
        b.advance(&mut r.world, "b", 1.6, 1. / 60.);
        let pa = r.world.position("a").unwrap();
        let pb = r.world.position("b").unwrap();
        assert!((pa[0] - pb[0]).abs() >= 0.44 || (pa[2] - pb[2]).abs() >= 0.44);
        lateral |= (pa[2] - 1.).abs() > 0.3 || (pb[2] - 1.).abs() > 0.3;
        if a.status() == NavStatus::Arrived && b.status() == NavStatus::Arrived {
            break;
        }
    }
    assert!(lateral);
    assert_eq!(r.world.position("a"), Some([8., 0., 1.]));
    assert_eq!(r.world.position("b"), Some([0., 0., 1.]));
}

#[cfg(feature = "physics")]
#[test]
fn kinematic_follower_waits_at_unmapped_body_and_resumes() {
    let mut r = runtime(
        floor(6, 1),
        json!([
            {"id":"walker","position":[0,0.5,0],"scale":[0.4,1,0.4],"body":{"kind":"kinematic"}},
            {"id":"crate","position":[2,0.5,0],"scale":[0.5,1,1],"body":{"kind":"fixed"}}
        ]),
    );
    let mut a = NavAgent::new(NavProfile::default(), 0.5);
    a.set_target([5., 0., 0.]);
    for _ in 0..60 {
        a.advance(&mut r.world, "walker", 2., 0.05);
    }
    assert_eq!(a.status(), NavStatus::Blocked);
    assert!(r.world.position("walker").unwrap()[0] < 1.6);
    r.world.remove("crate");
    for _ in 0..50 {
        a.advance(&mut r.world, "walker", 2., 0.05);
    }
    assert_eq!(a.status(), NavStatus::Arrived);
}

#[test]
fn scene_rejects_invalid_grids_and_duplicate_obstacles() {
    for nav in [
        json!({"origin":[0,0,0],"cell_size":1,"rows":[]}),
        json!({"origin":[0,0,0],"cell_size":1,"rows":[[0,0],[0]]}),
        json!({"origin":[0,0,0],"cell_size":0,"rows":[[0]]}),
        json!({"origin":[0,0,0],"cell_size":1,"rows":[[0]],"obstacles":[{"id":"flat","min":[0,0,0],"max":[1,0,1]}]}),
        json!({"origin":[0,0,0],"cell_size":1,"rows":[[0]],"obstacles":[{"id":"a","min":[0,0,0],"max":[1,1,1]},{"id":"a","min":[0,0,0],"max":[1,1,1]}]}),
    ] {
        assert!(Scene::parse(&json!({"version":1,"navigation":nav}).to_string()).is_err());
    }
}

#[test]
fn waiting_agent_resumes_when_single_file_passage_clears() {
    let mut r = runtime(
        floor(7, 1),
        json!([{"id":"walker"},{"id":"guard","position":[3,0,0]}]),
    );
    let mut guard = NavAgent::default();
    let mut walker = NavAgent::default();
    assert_eq!(
        guard.advance(&mut r.world, "guard", 1., 0.),
        NavStatus::Idle
    );
    walker.set_target([6., 0., 0.]);
    for _ in 0..160 {
        walker.advance(&mut r.world, "walker", 2., 1. / 60.);
    }
    assert_eq!(walker.status(), NavStatus::Blocked);
    assert!(r.world.position("walker").unwrap()[0] <= 2.01);
    assert!(walker.replans() < 20);
    assert!(r.world.remove("guard"));
    for _ in 0..180 {
        walker.advance(&mut r.world, "walker", 2., 1. / 60.);
    }
    assert_eq!(walker.status(), NavStatus::Arrived);
}

#[test]
fn stacked_floors_pick_nearest_height_require_links_and_respect_headroom() {
    let p = NavProfile::default();
    let mut surface = floor(4, 1);
    surface.layers.push(engine_core::NavLayer {
        rows: vec![vec![Some(3.); 4]],
    });
    let nav = Navigation::new(surface.clone()).unwrap();
    assert_eq!(
        nav.find_path([0., 3.1, 0.], [2., 3., 0.], p)
            .unwrap()
            .last(),
        Some(&[2., 3., 0.])
    );
    assert!(nav.find_path([0., 0., 0.], [2., 3., 0.], p).is_none());
    assert!(nav.find_path([0., 0., 0.], [2., 0., 0.], p).is_some());
    surface.layers[0].rows[0][1] = Some(1.3);
    let nav = Navigation::new(surface).unwrap();
    assert!(nav.find_path([0., 0., 0.], [2., 0., 0.], p).is_none());
    assert!(nav
        .find_path([0., 0., 0.], [2., 0., 0.], NavProfile { height: 1.3, ..p })
        .is_some());
}

#[test]
fn walking_link_applies_direction_step_and_slope_across_layers() {
    let json = json!({"origin":[0,0,0],"cell_size":1,"rows":[[0,null,null]],
        "layers":[{"rows":[[null,0.25,0.5]]}],
        "links":[{"from":[0,0,0],"to":[1,1,0],"bidirectional":false}]});
    let nav = Navigation::new(serde_json::from_value(json).unwrap()).unwrap();
    let p = NavProfile::default();
    let (a, b) = ([0.; 3], [2., 0.5, 0.]);
    assert_eq!(nav.find_path(a, b, p).unwrap(), vec![[1., 0.25, 0.], b]);
    assert!(nav.find_path(b, a, p).is_none());
    assert!(nav
        .find_path(a, b, NavProfile { max_step: 0.2, ..p })
        .is_none());
    assert!(nav
        .find_path(
            a,
            b,
            NavProfile {
                max_slope_degrees: 10.,
                ..p
            }
        )
        .is_none());
}

#[test]
fn elevator_routes_through_both_landings_and_checks_the_shaft() {
    let data = json!({"origin":[0,0,0],"cell_size":1,"rows":[[0,0]],
        "layers":[{"rows":[[3,3]]}],
        "links":[{"from":[0,0,0],"to":[1,0,0],"platform":"lift"}]});
    let mut surface: NavSurface = serde_json::from_value(data).unwrap();
    let nav = Navigation::new(surface.clone()).unwrap();
    let (a, b) = ([0.12, 0., 0.], [1., 3., 0.]);
    assert_eq!(
        nav.find_path(a, b, NavProfile::default()).unwrap(),
        vec![[0.; 3], [0., 3., 0.], b]
    );
    assert!(nav.find_path(b, a, NavProfile::default()).is_some());
    surface
        .obstacles
        .push(gate([-0.3, 1.61, -0.3], [0.3, 1.7, 0.3]));
    assert!(Navigation::new(surface)
        .unwrap()
        .find_path(a, b, NavProfile::default())
        .is_none());
}

#[test]
fn rejects_invalid_layer_geometry_and_links() {
    let base = json!({"origin":[0,0,0],"cell_size":1,"rows":[[0,0]],"layers":[{"rows":[[2,2]]}]});
    let bad_links = [
        json!([{"from":[0,0,0],"to":[1,0,0]}]),
        json!([{"from":[0,0,0],"to":[0,1,0]}]),
        json!([{"from":[0,0,0],"to":[2,1,0]}]),
        json!([{"from":[0,0,0],"to":[1,0,2]}]),
        json!([{"from":[0,0,0],"to":[1,1,0],"platform":"lift"}]),
        json!([{"from":[0,0,0],"to":[1,0,0],"platform":" "}]),
        json!([{"from":[0,0,0],"to":[1,1,0]},{"from":[1,1,0],"to":[0,0,0]}]),
    ];
    for links in bad_links {
        let mut nav = base.clone();
        nav["links"] = links;
        assert!(serde_json::from_value::<NavSurface>(nav)
            .unwrap()
            .validate()
            .is_err());
    }
    let mut overlap = base.clone();
    overlap["layers"][0]["rows"] = json!([[1,0]]);
    assert!(serde_json::from_value::<NavSurface>(overlap)
        .unwrap()
        .validate()
        .is_err());
    let mut nav = base;
    nav["layers"][0]["rows"] = json!([[0]]);
    assert!(serde_json::from_value::<NavSurface>(nav)
        .unwrap()
        .validate()
        .is_err());
}

#[test]
fn lift_links_require_a_solid_kinematic_platform_in_the_scene() {
    let mut scene = json!({
        "version": 1,
        "navigation": {
            "origin": [0,0,0], "cell_size": 1, "rows": [[0]],
            "layers": [{"rows": [[3]]}],
            "links": [{"from": [0,0,0], "to": [1,0,0], "platform": "lift"}]
        },
        "entities": []
    });
    assert!(Scene::parse(&scene.to_string()).unwrap_err().contains("lift"));
    for body in [json!({"kind":"fixed"}), json!({"kind":"dynamic"}), json!({"kind":"kinematic","sensor":true})] {
        scene["entities"] = json!([{"id":"lift","body":body}]);
        assert!(Scene::parse(&scene.to_string()).unwrap_err().contains("lift"));
    }
    scene["entities"] = json!([{"id":"lift","body":{"kind":"kinematic"}}]);
    Scene::parse(&scene.to_string()).unwrap();
}

#[cfg(feature = "physics")]
#[test]
fn live_blockers_track_rotation_ignore_sensors_and_replace_atomically() {
    let mut r = runtime(floor(9, 3), json!([
        {"id":"gate","position":[4,1,1],"scale":[0.2,2,4],"body":{"kind":"kinematic"}},
        {"id":"trigger","position":[2,1,1],"scale":[0.2,2,4],"body":{"kind":"fixed","sensor":true}}
    ]));
    let w = &mut r.world;
    let route = |w: &World| w.navigation().unwrap().find_path([0.,0.,1.], [8.,0.,1.], NavProfile::default());
    assert!(w.sync_navigation_bodies(&["gate","trigger"]).unwrap());
    assert!(route(w).is_none());
    let revision = w.navigation().unwrap().revision();
    assert!(!w.sync_navigation_bodies(&["trigger","gate","gate"]).unwrap());
    assert!(w.sync_navigation_bodies(&["missing"]).is_err());
    assert_eq!(w.navigation().unwrap().revision(), revision);
    assert!(route(w).is_none());
    let q = std::f32::consts::FRAC_1_SQRT_2;
    w.set_rotation("gate", [0.,q,0.,q]);
    assert!(w.sync_navigation_bodies(&["gate","trigger"]).unwrap());
    assert!(route(w).unwrap().iter().any(|p| (p[2]-1.).abs() > 0.5));
    w.remove("gate");
    assert!(w.sync_navigation_bodies(&["trigger"]).unwrap());
    assert!(route(w).unwrap().iter().all(|p| p[2] == 1.));
}

#[cfg(feature = "physics")]
#[test]
fn unrelated_motion_preserves_progress_and_compound_gaps_stay_open() {
    let mut r = runtime(floor(10, 7), json!([
        {"id":"walker","position":[1,0,3]},
        {"id":"frame","position":[5,1,3],"body":{"kind":"kinematic","colliders":[
            {"shape":"box","position":[0,0,-2],"size":[0.4,2,3]},
            {"shape":"box","position":[0,0,2],"size":[0.4,2,3]}
        ]}}
    ]));
    let mut agent = NavAgent::new(NavProfile::default(),0.);
    agent.set_target([8.,0.,3.]);
    for i in 0..180 {
        r.world.set_position("frame",[5.+i as f32*0.001,1.,3.]);
        assert!(r.world.sync_navigation_bodies(&["frame"]).unwrap());
        agent.advance(&mut r.world,"walker",3.,1./60.);
    }
    assert_eq!(agent.status(),NavStatus::Arrived);
    assert_eq!(agent.replans(),1);
    assert!(r.world.sync_navigation_bodies(&[]).unwrap());
}
