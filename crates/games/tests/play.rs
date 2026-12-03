use engine_core::{Input, Runtime};
use engine_games::{Arcade, Puzzle};

const PUZZLE: &str = include_str!("../../../examples/puzzle/scene.json");
const ARCADE: &str = include_str!("../../../examples/arcade/scene.json");
#[test]
fn solve_without_modifying_state() {
    let mut game = Runtime::<Puzzle>::from_json(PUZZLE).unwrap();
    for (x, z) in [
        (-1., 0.),
        (0., -1.),
        (0., 1.),
        (1., 0.),
        (1., 0.),
        (0., -1.),
    ] {
        game.step_fixed(Input {
            x,
            z,
            ..Default::default()
        });
        for _ in 0..8 {
            game.step_fixed(Input::default());
        }
    }
    assert_eq!(game.world.hud.status, "won");
    assert_eq!(game.world.hud.score, 2);
    game.step_fixed(Input {
        interact: true,
        ..Default::default()
    });
    let transition = game
        .world
        .game_events
        .iter()
        .find(|e| e.kind == "load_scene")
        .unwrap();
    assert_eq!(transition.name, "assets/next.json");
    game.replace_scene(include_str!("../../../examples/puzzle/assets/next.json"))
        .unwrap();
    for (x, z) in [
        (0., -1.),
        (1., 0.),
        (1., 0.),
        (-1., 0.),
        (-1., 0.),
        (0., 1.),
        (0., 1.),
        (1., 0.),
        (1., 0.),
    ] {
        for _ in 0..9 {
            game.step_fixed(Input {
                x,
                z,
                ..Default::default()
            });
        }
    }
    assert_eq!(game.world.hud.status, "won");
    assert!(game.world.hud.message.contains("Both levels complete"));
    game.step_fixed(Input {
        interact: true,
        ..Default::default()
    });
    assert!(game
        .world
        .game_events
        .iter()
        .all(|e| e.kind != "load_scene"));
    game.reset();
    assert_eq!(game.world.hud.score, 0);
    assert_eq!(game.world.hud.status, "playing");
}
#[test]
fn play_arcade_through_win_and_loss() {
    let mut game = Runtime::<Arcade>::from_json(ARCADE).unwrap();
    for _ in 0..18000 {
        let ball = game.world.position("ball").unwrap();
        let bat = game.world.position("paddle").unwrap();
        let desired = ball[0] + 0.43 * ((game.world.tick as f32 * 0.018).sin());
        let x = ((desired - bat[0]) * 11.).clamp(-1., 1.);
        game.step_fixed(Input {
            x,
            interact: game.world.tick % 45 == 0,
            ..Default::default()
        });
        if game.world.hud.status != "playing" {
            break;
        }
    }
    assert_eq!(
        game.world.hud.status, "won",
        "score {}, remaining lives {}",
        game.world.hud.score, game.world.hud.lives
    );
    assert_eq!(game.world.hud.score, 100);
    game.reset();
    for i in 0..7000 {
        game.step_fixed(Input {
            x: if game.world.position("ball").unwrap()[0] >= 0. {
                -1.
            } else {
                1.
            },
            interact: i % 50 == 0,
            ..Default::default()
        });
        if game.world.hud.status != "playing" {
            break;
        }
    }
    assert_eq!(game.world.hud.status, "lost");
}
