//! Consume the Arena tutorial's seat-specific views through the headless runtime.
use engine_core::{Entity, HostedScene, Scene};
use serde::Deserialize;
#[derive(Deserialize)]
struct Replay {
    version: u32,
    views: [View; 2],
}
#[derive(Deserialize)]
struct View {
    position: [i16; 2],
    seat: u32,
    moves: u32,
}
fn main() {
    let replay: Replay = serde_json::from_reader(std::io::stdin()).unwrap();
    assert_eq!(replay.version, 1);
    let mut scene = HostedScene::new(
        Scene {
            entities: vec![Entity::new("player")],
            ..Default::default()
        },
        (),
    )
    .unwrap();
    for (tick, view) in replay.views.into_iter().enumerate() {
        assert_eq!((view.seat, view.moves), (0, tick as u32));
        let [x, z] = view.position;
        scene.step_fixed(|_, world, _| {
            world.set_position("player", [x.into(), 0., z.into()]);
        });
    }
    assert_eq!(
        scene.world.interpolated_position("player", 0.5),
        Some([0., 0., 0.5])
    );
}
