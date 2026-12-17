//! Zone-trip frames: hinged dock door, +Z ray, and nav obstacle on the lane crossing.

#[cfg(not(target_arch = "wasm32"))]
mod trip;
#[cfg(target_arch = "wasm32")]
fn main() {}
#[cfg(not(target_arch = "wasm32"))]
fn main() -> Result<(), String> {
    let path = trip::trip_path(&std::env::args().skip(1).collect::<Vec<_>>())?;
    for frame in trip::load_trip_path(&path)? {
        let guard = trip::guard_world_position(&frame)?;
        probe::exercise_guard_door(guard)?;
        println!("Guard {guard:?}: closed, open, closed");
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
mod probe {
    const DOOR_ID: &str = "door";
    const ANCHOR_ID: &str = "anchor";
    const LANE_ROWS: usize = 5;
    const CELL: f32 = 1.;

    use engine_navigation::bake::{bake, BakeParams};
    use engine_navigation::{NavObstacle, NavProfile, Navigation};
    use engine_physics::*;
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

    fn door_cutout(g: V3) -> NavObstacle {
        let z = g[2] + 2.;
        NavObstacle {
            id: DOOR_ID.into(),
            min: [g[0] - 0.7, g[1], z - 0.06],
            max: [g[0] + 0.7, g[1] + 2., z + 0.06],
            enabled: true,
        }
    }

    fn lane_triangles(g: V3) -> Vec<[V3; 3]> {
        let y = g[1];
        let h = CELL * 0.5;
        (0..LANE_ROWS)
            .flat_map(|i| {
                let z = g[2] + i as f32;
                let (a, b, c, d) = (
                    [g[0] - h, y, z - h],
                    [g[0] + h, y, z - h],
                    [g[0] + h, y, z + h],
                    [g[0] - h, y, z + h],
                );
                [[a, c, b], [a, d, c]]
            })
            .collect()
    }

    fn body(kind: BodyKind) -> Body {
        Body {
            kind,
            collision_layers: u32::MAX,
            collision_mask: u32::MAX,
            character: None,
            colliders: None,
            sensor: false,
            restitution: 0.,
            friction: 0.5,
            velocity: [0.; 3],
            lock_rotation: false,
            ccd: true,
        }
    }

    fn door_hinge(target: f32) -> Hinge {
        Hinge {
            parent_anchor: [0.; 3],
            child_anchor: [-0.7, 0., 0.],
            axis: [0., 1., 0.],
            limits: [0., std::f32::consts::FRAC_PI_2],
            motor_target: target,
            motor_max_force: 200.,
        }
    }

    fn spawn_door_world(g: V3) -> Result<(Physics, Constraint), String> {
        let mut world = Physics::new([0.; 3]);
        let mount = [g[0], g[1], g[2] + 2.];
        world
            .add(BodyInput {
                id: ANCHOR_ID,
                body: &body(BodyKind::Fixed),
                position: [g[0] - 0.7, g[1], mount[2]],
                rotation: [0., 0., 0., 1.],
                scale: [0.12, 1., 0.12],
                sphere: false,
            })
            .map_err(|e| e.to_string())?;
        world
            .add(BodyInput {
                id: DOOR_ID,
                body: &body(BodyKind::Dynamic),
                position: mount,
                rotation: [0., 0., 0., 1.],
                scale: [1.4, 2., 0.12],
                sphere: false,
            })
            .map_err(|e| e.to_string())?;
        world
            .hinge(ANCHOR_ID, DOOR_ID, door_hinge(0.))
            .map(|h| (world, h))
            .map_err(|e| e.to_string())
    }

    fn ray_hits_door(world: &mut Physics, from: V3) -> bool {
        world
            .raycast(
                from,
                [0., 0., 1.],
                8.,
                RayFilter {
                    exclude: Some(ANCHOR_ID),
                    ..Default::default()
                },
            )
            .is_some_and(|(id, _)| id == DOOR_ID)
    }

    fn step(world: &mut Physics, ticks: usize) {
        let mut contacts = Vec::new();
        for _ in 0..ticks {
            world.step(&mut contacts);
        }
    }

    /// Hinged door at the lane crossing: nav follows the physics ray.
    pub fn exercise_guard_door(g: V3) -> Result<(), String> {
        let cutout = door_cutout(g);
        let mut surface = bake(
            [g[0], g[1], g[2]],
            1,
            LANE_ROWS,
            &lane_triangles(g),
            &[],
            bake_params(),
        )?;
        // Dynamic blockers change independently of the baked floor.
        surface.obstacles.push(cutout);
        let mut nav = Navigation::new(surface)?;
        let profile = NavProfile::default();
        let (start, end) = ([g[0], g[1], g[2]], [g[0], g[1], g[2] + 4.]);
        let (mut world, hinge) = spawn_door_world(g)?;

        for (target, closed) in [(0., true), (std::f32::consts::FRAC_PI_2, false), (0., true)] {
            world.set_hinge_target(hinge, target)?;
            step(&mut world, 240);
            let blocked = ray_hits_door(&mut world, g);
            if blocked != closed {
                return Err(format!(
                    "unexpected ray at target {target}, blocked={blocked}"
                ));
            }
            if !nav.set_obstacle_enabled(DOOR_ID, blocked) {
                return Err("nav missing door obstacle".into());
            }
            if nav.find_path(start, end, profile).is_some() == blocked {
                return Err(format!("route disagrees with physics at target {target}"));
            }
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn guard_door_lane_blocks_then_opens() {
            exercise_guard_door([0., 1., 0.]).expect("door nav cycle");
        }

        #[test]
        fn set_obstacle_enabled_reports_missing_id() {
            let g = [0., 1., 0.];
            let surface = bake(
                [g[0], g[1], g[2]],
                1,
                LANE_ROWS,
                &lane_triangles(g),
                &[],
                bake_params(),
            )
            .unwrap();
            let mut nav = Navigation::new(surface).unwrap();
            assert!(!nav.set_obstacle_enabled("missing", false));
        }
    }
}
