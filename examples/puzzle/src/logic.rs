use engine_core::{Contact, GameLogic, Input, World};

/// A Sokoban-style warehouse. Object roles are authored using scene components.
#[derive(Default)]
pub struct Puzzle {
    next_move: u64,
}
fn cell(p: [f32; 3]) -> [i32; 2] {
    [p[0].round() as i32, p[2].round() as i32]
}
fn at(world: &World, tag: &str, pos: [i32; 2]) -> Option<String> {
    world
        .iter()
        .find(|e| e.components.contains_key(tag) && cell(e.position) == pos)
        .map(|e| e.id.clone())
}
fn place(world: &mut World, id: &str, at: [i32; 2]) {
    if let Some([_, y, _]) = world.position(id) {
        world.set_position(id, [at[0] as f32, y, at[1] as f32]);
    }
}
impl GameLogic for Puzzle {
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        if w.hud.status == "won" && input.interact {
            let next = w
                .iter()
                .find_map(|e| e.components.get("next_scene")?.as_str())
                .map(str::to_owned);
            if let Some(path) = next {
                w.emit("load_scene", &path);
            }
        }
        if w.hud.status != "playing" || w.tick < self.next_move {
            return;
        }
        let dir = if input.x.abs() > input.z.abs() && input.x.abs() > 0.25 {
            [input.x.signum() as i32, 0]
        } else if input.z.abs() > 0.25 {
            [0, input.z.signum() as i32]
        } else {
            return;
        };
        let Some(player) = w.position("player") else {
            return;
        };
        let [x, z] = cell(player);
        let next = [x + dir[0], z + dir[1]];
        if at(w, "wall", next).is_some() {
            return;
        }
        if let Some(id) = at(w, "crate", next) {
            let dest = [next[0] + dir[0], next[1] + dir[1]];
            if at(w, "wall", dest).is_some() || at(w, "crate", dest).is_some() {
                return;
            }
            place(w, &id, dest);
            w.emit("sound", "push");
        }
        place(w, "player", next);
        self.next_move = w.tick + 9;
        let mut filled = 0;
        let mut total = 0;
        let plates: Vec<_> = w
            .iter()
            .filter(|e| e.components.contains_key("plate"))
            .map(|e| (e.id.clone(), cell(e.position)))
            .collect();
        for (id, pos) in plates {
            let pressed = at(w, "crate", pos).is_some();
            w.set_color(
                &id,
                if pressed {
                    [0.2, 1., 0.5, 1.]
                } else {
                    [1., 0.72, 0.16, 1.]
                },
            );
            total += 1;
            filled += i32::from(pressed);
        }
        w.hud.score = filled;
        if filled == total && total > 0 {
            w.hud.status = "won".into();
            w.hud.message = if w.iter().any(|e| e.components.contains_key("next_scene")) {
                w.hud.action_label = "Next level".into();
                "Both circuits powered. Space opens the next level."
            } else {
                "Both levels complete. Press R to replay this level."
            }
            .into();
            w.emit("sound", "complete");
        }
    }
}
