//! Replay stdin numeric actions. A dot advances one fixed tick.
use island_demo::Game;
use std::io::{self, Read};
fn main() {
    let mut game = Game::new(0);
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    for command in input.split_ascii_whitespace() {
        if command == "." {
            game.tick()
        } else {
            assert!(game.input(command.parse().unwrap()))
        }
        let hash = game.hash();
        let commands = game.frame();
        let checksum = commands
            .iter()
            .flat_map(|v| v.to_le_bytes())
            .fold(2166136261u32, |h, b| (h ^ b as u32).wrapping_mul(16777619));
        println!("{hash} {} {checksum}", commands.len() / 9);
    }
}
