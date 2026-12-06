// Copied into the generated host alongside main.rs. Keep one simulation alive
// while the shared route evaluator supplies input and checks each checkpoint.
use engine_core::{Input, Runtime};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::path::Path;

pub fn serve(mut game: Runtime<rules::ProjectRules>, root: &Path) -> Result<(), String> {
    let mut camera = Value::Null;
    for line in io::stdin().lock().lines() {
        let line = line.map_err(|e| e.to_string())?;
        let cmd: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
        let mut completed = 0;
        let reply = (|| -> Result<Value, String> {
            let actor = cmd["actor"].as_str().unwrap_or_default();
            match cmd["op"].as_str() {
                Some("step") | Some("state") => {
                    if cmd["op"] == "step" {
                        let mut input: Input = serde_json::from_value(cmd["input"].clone())
                            .map_err(|e| e.to_string())?;
                        if let Some(commands) = cmd["input"]["commands"].as_array() {
                            for action in commands {
                                game.command(action.as_str().ok_or("Invalid command")?)?;
                            }
                        }
                        let ticks = cmd["ticks"]
                            .as_u64()
                            .filter(|n| (1..=3600).contains(n))
                            .ok_or("Invalid tick count")?;
                        for _ in 0..ticks {
                            game.step_fixed(input);
                            completed += 1;
                            if let Some(event) = game.world.game_events.iter().find(|e| {
                                matches!(e.kind.as_str(), "load_scene" | "load_game" | "save_game")
                            }) {
                                return Err(format!(
                                    "Unsupported native route event {} at tick {}",
                                    event.kind, game.world.tick
                                ));
                            }
                            input.interact = false;
                            input.restart = false;
                        }
                    }
                    // Root actors already have world coordinates. Preserve composed
                    // transforms for parented actors by falling back to the full frame.
                    if let Some(entity) = game.world.get(actor).filter(|e| e.parent.is_none()) {
                        return Ok(json!({"entities":[{"id":actor,"position":entity.position}]}));
                    }
                    serde_json::from_str(&game.frame_json()).map_err(|e| e.to_string())
                }
                Some("floor") => Ok(json!(game.world.character_on_floor(actor))),
                Some("physics") => {
                    game.world.set_physics_debug_enabled(cmd["enabled"] == true);
                    Ok(Value::Null)
                }
                Some("sweeps") => {
                    let hits: Vec<_> = game
                        .world
                        .physics_debug()
                        .sweeps
                        .into_iter()
                        .filter(|hit| hit.a == actor)
                        .collect();
                    Ok(json!({"count":hits.len(),"hits":&hits[..hits.len().min(16)]}))
                }
                Some("camera") => {
                    camera = cmd["camera"].clone();
                    Ok(Value::Null)
                }
                Some("capture") => {
                    let mut frame: Value =
                        serde_json::from_str(&game.frame_json()).map_err(|e| e.to_string())?;
                    if !camera.is_null() {
                        frame["camera"] = json!({"eye":camera["eye"],"target":camera["target"],
                            "fov":camera["fov"].as_f64().unwrap_or(50.)});
                    }
                    let size = |key: &str| {
                        cmd[key]
                            .as_u64()
                            .filter(|n| (1..=4096).contains(n))
                            .map(|n| n as u32)
                            .ok_or("Invalid capture size")
                    };
                    let backend = game_viewer::native::capture(
                        &frame.to_string(),
                        root,
                        &root.join("route.png"),
                        size("width")?,
                        size("height")?,
                        game.world.tick as f32 * engine_core::DT,
                    )?;
                    Ok(json!(backend))
                }
                _ => Err("Unknown native route operation".into()),
            }
        })();
        let packet = match reply {
            Ok(value) => json!({"value":value}),
            Err(error) => json!({"error":error,"completed":completed}),
        };
        println!("SDK_ROUTE {}", packet);
        io::stdout().flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}
