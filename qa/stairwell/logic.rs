use engine_core::{
    CharacterMotor, Contact, GameLogic, Input, LocomotionAnimator, MovementAudio, MovementClips,
    NavAgent, NavProfile, World,
};
#[derive(Default)]
pub struct Blank {
    delivered: bool,
    guide: NavAgent,
    returning: bool,
    motor: CharacterMotor,
    locomotion: LocomotionAnimator,
    audio: MovementAudio,
}
#[derive(serde::Serialize, serde::Deserialize)]
struct Checkpoint {
    player: [f32; 3],
    crate_body: engine_core::DynamicBodyState,
    motor: engine_core::CharacterMotorState,
    delivered: bool,
    animation: String,
}
impl Blank {
    fn show_delivery(&self, w: &mut World) {
        w.hud.score = i32::from(self.delivered);
        w.hud.objective = if self.delivered {
            "Crate delivered"
        } else {
            "Jump the hurdle and push the crate across the gold line."
        }
        .into();
    }
    fn follow(w: &mut World) {
        w.follow_camera_collision("player", [0., 0.4, 3.], [0., 0.4, 0.], 0.16, 1);
    }
}
impl GameLogic for Blank {
    fn start(&mut self, w: &mut World) {
        if w.key("crate").is_some() {
            self.show_delivery(w);
            w.hud
                .values
                .insert("checkpoint_available".into(), true.into());
            Self::follow(w);
        }
        self.motor.push_mass = 1.;
        self.guide = NavAgent::new(
            NavProfile {
                radius: 0.16,
                height: 1.4,
                max_step: 0.22,
                max_slope_degrees: 40.,
            },
            0.7,
        );
        self.guide.set_target([7.3, 3., 6.4 / 18.]);
    }
    fn pre_physics(&mut self, w: &mut World, input: Input) {
        if w.key("crate").is_some() {
            let motion = self
                .motor
                .step(w, "player", [input.x * 3., input.z * 3.], input.interact)
                .unwrap();
            let [x, y, z] = w.position("player").unwrap();
            w.set_position("surveyor", [x, y - 0.7, z]);
            self.locomotion.apply(w, "surveyor", motion).unwrap();
            self.audio.update(
                w,
                "player",
                motion,
                MovementClips {
                    footstep: Some("assets/footstep.wav"),
                    takeoff: Some("assets/takeoff.wav"),
                    landing: Some("assets/landing.wav"),
                },
            );
        }
        if w.key("lift").is_some() {
            let y = ((w.tick as f32 - 15.) * 0.01).clamp(0., 1.8);
            w.set_position("lift", [0., y - 0.15, 0.]);
        }
    }
    fn fixed_update(&mut self, w: &mut World, input: Input, contacts: &[Contact]) {
        if contacts.iter().any(|c| {
            c.started
                && ((c.a == "player" && c.b == "marker") || (c.b == "player" && c.a == "marker"))
        }) {
            w.hud.score += 1;
        }
        if w.key("crate").is_some() {
            if !self.delivered && w.position("crate").is_some_and(|p| p[0] >= 4.) {
                self.delivered = true;
                self.show_delivery(w);
            }
            Self::follow(w);
            return;
        }
        w.move_character("player", [input.x * 0.05, -0.015, 0.])
            .unwrap();
        if w.key("guide").is_some() {
            if input.x < 0. && !self.returning {
                self.returning = true;
                self.guide.set_target([-1., 0., 6.4 / 18.]);
            }
            let status = self.guide.advance(w, "guide", 2.4, 1. / 60.);
            w.hud.message = format!("{status:?}");
        }
    }

    fn save_state(&self, w: &World) -> Result<engine_core::SaveValue, String> {
        let state = Checkpoint {
            crate_body: w.dynamic_body_state("crate")?,
            player: w.position("player").ok_or("Missing player")?,
            motor: self.motor.checkpoint(w, "player")?,
            delivered: self.delivered,
            animation: w
                .animation_state("surveyor")
                .ok_or("Missing surveyor")?
                .into(),
        };
        serde_json::to_value(state).map_err(|e| e.to_string())
    }
    fn load_state(&mut self, w: &mut World, data: engine_core::SaveValue) -> Result<(), String> {
        let state: Checkpoint = serde_json::from_value(data).map_err(|e| e.to_string())?;
        w.restore_dynamic_body("crate", state.crate_body)?;
        let [x, y, z] = state.player;
        if !w.set_position("player", state.player) || !w.set_position("surveyor", [x, y - 0.7, z]) {
            return Err("Invalid saved player position".into());
        }
        self.motor.restore(w, "player", state.motor)?;
        w.set_animation_state("surveyor", &state.animation)?;
        self.delivered = state.delivered;
        self.show_delivery(w);
        Self::follow(w);
        Ok(())
    }
}
