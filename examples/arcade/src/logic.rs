use engine_core::{Contact, GameLogic, Input, World, DT};

/// The ball uses Rapier contacts for the bat, bumper rails and destructible blocks.
#[derive(Default)]
pub struct Arcade {
    in_flight: bool,
}
impl GameLogic for Arcade {
    fn start(&mut self, w: &mut World) {
        w.hud.lives = 3;
    }
    fn fixed_update(&mut self, w: &mut World, input: Input, events: &[Contact]) {
        if w.hud.status != "playing" {
            return;
        }
        let Some(mut bat) = w.position("paddle") else {
            return;
        };
        bat[0] = (bat[0] + input.x * 9. * DT).clamp(-3.45, 3.45);
        w.set_position("paddle", bat);
        if !self.in_flight {
            w.set_position("ball", [bat[0], bat[1], bat[2] - 0.52]);
            w.set_velocity("ball", [0.; 3]);
            if input.interact {
                self.in_flight = true;
                w.set_velocity("ball", [2.3, 0., -6.2]);
                w.hud.message = "Move the bat to aim each return.".into();
                w.emit("sound", "launch");
            }
            return;
        }
        for contact in events.iter().filter(|e| e.started) {
            let Some(other) = contact.other("ball") else {
                continue;
            };
            if w.get(other)
                .is_some_and(|e| e.components.contains_key("brick"))
            {
                w.remove(other);
                w.hud.score += 10;
                w.emit("sound", "brick");
            } else if other == "paddle" {
                let ball = w.position("ball").unwrap();
                let offset = ((ball[0] - bat[0]) / 0.92).clamp(-1., 1.);
                let angle = offset * 0.92;
                w.set_velocity("ball", [angle.sin() * 6.7, 0., -angle.cos() * 6.7]);
                w.emit("sound", "bounce");
            }
        }
        if !w.iter().any(|e| e.components.contains_key("brick")) {
            w.set_velocity("ball", [0.; 3]);
            w.hud.status = "won".into();
            w.hud.message = "All blocks cleared. Press R to restart.".into();
            w.emit("sound", "complete");
            return;
        }
        if w.position("ball").is_some_and(|p| p[2] > 5.7) {
            self.in_flight = false;
            w.hud.lives -= 1;
            w.hud.message = "Space to serve.".into();
            if w.hud.lives == 0 {
                w.set_velocity("ball", [0.; 3]);
                w.hud.status = "lost".into();
                w.hud.message = "Out of balls. Press R to restart.".into();
            }
            w.emit("sound", "miss");
        }
    }
}
