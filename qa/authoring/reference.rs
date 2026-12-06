use engine_core::{
    actions::{ActionEvent, ActionState},
    Contact, GameLogic, Input, World, DT,
};

#[derive(Default)]
pub struct Blank {
    actions: ActionState,
    seat: Option<(u64, [f32; 3])>,
}

impl GameLogic for Blank {
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        if let Some((generation, origin)) = self.seat {
            if input.interact {
                self.actions.cancel(w, "player", generation);
                w.set_position("player", origin);
                self.seat = None;
                w.hud.message = "Standing".into();
            }
        } else {
            w.move_character("player", [input.x * 3. * DT, -0.015, input.z * 3. * DT])
                .unwrap();
            if input.interact {
                let origin = w.position("player").unwrap();
                for id in ["indoor/seat", "outdoor/seat"] {
                    if let Ok(ActionEvent::Started(hold)) =
                        self.actions.perform(w, "player", id, "sit", |_, _| true)
                    {
                        self.seat = Some((hold.generation, origin));
                        w.set_position("player", hold.position);
                        w.hud.message = format!("Seated at {id}");
                        break;
                    }
                }
            }
        }
        let [x, y, z] = w.position("player").unwrap();
        let seated = self.seat.is_some();
        w.set_position("coat", [x, y + 0.08, z]);
        w.set_position("head", [x, y + 0.59, z]);
        w.set_position("cap", [x, y + 0.76, z]);
        for (id, side) in [("shoe-l", -0.13), ("shoe-r", 0.13)] {
            w.set_position(
                id,
                [
                    x + side,
                    y - if seated { 0.25 } else { 0.47 },
                    z - if seated { 0.27 } else { 0. },
                ],
            );
        }
        let outside = ((z + 1.5) / 4.).clamp(0., 1.);
        let (eye, target) = if seated {
            ([-2.1, 1.22, 1.35], [0., 0.15, -0.3])
        } else {
            (
                [0.35, 1.35 + outside * 1.4, 2.75 + outside * 3.],
                [0., 0.32, -1.45],
            )
        };
        w.follow_camera_collision("player", eye, target, 0.13, u32::MAX);
        w.hud.action_label = if seated { "Stand" } else { "Sit" }.into();
    }
}
