//! Headless 25-step win replay (same path as qa/continued-games.mjs).
use beacon_run::{Game, WIN_ACTIONS};

fn main() {
    let mut game = Game::new(0);
    for &action in WIN_ACTIONS {
        assert!(game.input(action), "action {action}");
    }
    let hash = game.hash();
    println!("{hash}");
    assert_eq!(game.save()[8], 1, "expected win");
}
