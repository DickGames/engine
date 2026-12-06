use engine_core::{Input, Runtime, SaveDocument};
use relay_game::Relay;
use std::{env, fs};

fn main() -> Result<(), String> {
    let source = fs::read_to_string("cooked/scene.json").unwrap();
    let mut game = Runtime::<Relay>::from_json(&source)?;
    let mut args = env::args().skip(1);
    if let Some(path) = args.next() {
        let text = fs::read_to_string(path).unwrap();
        let mut future = SaveDocument::parse(&text, "relay")?;
        future.version = u32::MAX;
        assert!(Runtime::<Relay>::from_save(&source, "relay", future).is_err());
        game = Runtime::<Relay>::from_save(&source, "relay", SaveDocument::parse(&text, "relay")?)?;
    } else {
        for _ in 0..18 {
            game.step_fixed(Input {
                x: 1.,
                ..Default::default()
            });
        }
        game.step_fixed(Input {
            interact: true,
            ..Default::default()
        });
        fs::write("checkpoint.json", game.save_json("relay", "scene.json")?).unwrap();
    }
    for _ in 0..18 {
        game.step_fixed(Input {
            x: 1.,
            ..Default::default()
        });
    }
    assert_eq!(game.world.hud.status, "won");
    fs::write("finish.json", game.save_json("relay", "scene.json")?).unwrap();
    Ok(())
}
