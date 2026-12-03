use engine_core::{
    CharacterMotion, Contact, GameLogic, Input, MovementAudio, MovementClips, Runtime, World,
};

#[derive(Default)]
struct Game;
impl GameLogic for Game {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

#[test]
fn relative_travel_and_ground_edges_drive_spatial_cues() {
    let mut game = Runtime::<Game>::from_json(
        r#"{"version":1,"entities":[{"id":"walker","position":[2,0,3]}]}"#,
    )
    .unwrap();
    let mut audio = MovementAudio::default();
    let clips = MovementClips {
        footstep: Some("step.wav"),
        takeoff: Some("up.wav"),
        landing: Some("down.wav"),
    };
    let mut update = |translation, support_translation, grounded| {
        audio.update(
            &mut game.world,
            "walker",
            CharacterMotion {
                translation,
                support_translation,
                grounded,
                hits: 0,
            },
            clips,
        );
    };
    // An idle passenger on a moving platform covers no distance on the deck.
    for _ in 0..30 {
        update([0.08, 0., 0.], [0.08, 0., 0.], true);
    }
    for _ in 0..8 {
        update([0., 0., 0.1], [0.; 3], true);
    }
    update([0., 0.1, 0.], [0.; 3], false);
    update([0., -0.1, 0.], [0.; 3], false);
    update([0.; 3], [0.; 3], true);
    update([0.; 3], [0.; 3], true);
    assert_eq!(
        game.world
            .game_events
            .iter()
            .map(|event| event.name.as_str())
            .collect::<Vec<_>>(),
        ["step.wav", "up.wav", "down.wav"]
    );
    assert!(game
        .world
        .game_events
        .iter()
        .all(|e| e.kind == "play_sound" && e.position == Some([2., 0., 3.])));
}
