use engine_core::{Entity, HostedScene, Scene};

#[test]
fn hosted_game_ticks_interpolate_and_accept_authoritative_corrections() {
    let scene = Scene {
        entities: vec![Entity::new("hero")],
        ..Default::default()
    };
    let mut runtime = HostedScene::new(scene, Vec::new()).unwrap();
    runtime.step_fixed(|ticks, world, _| {
        ticks.push(world.tick);
        world.set_position("hero", [1., 2., 3.]);
    });
    assert_eq!(runtime.game, [1]);
    assert_eq!(
        runtime.world.interpolated_position("hero", 0.5),
        Some([0.5, 1., 1.5])
    );
    assert!(runtime
        .world
        .set_position_history("hero", [3., 2., 3.], [4., 4., 6.]));
    assert_eq!(
        runtime.world.interpolated_position("hero", 0.5),
        Some([3.5, 3., 4.5])
    );
    runtime.step_fixed(|_, _, _| {});
    assert_eq!(
        runtime.world.interpolated_position("hero", 0.),
        Some([4., 4., 6.])
    );
    assert!(!runtime
        .world
        .set_position_history("hero", [0.; 3], [f32::NAN; 3]));
    assert_eq!(runtime.world.position("hero"), Some([4., 4., 6.]));
}
