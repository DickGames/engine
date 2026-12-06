use engine_core::{Contact, GameLogic, Input, NavAgent, NavProfile, World, DT};

#[derive(Default)]
pub struct Blank {
    walker: NavAgent,
    sideways: f32,
    unsupported: u32,
}

impl GameLogic for Blank {
    fn start(&mut self, _: &mut World) {
        self.walker = NavAgent::new(NavProfile {
            radius: 0.24,
            height: 1.4,
            max_step: 0.22,
            max_slope_degrees: 40.,
        }, 0.7);
        self.walker.set_target([5., 0., 0.]);
    }

    fn fixed_update(&mut self, w: &mut World, _: Input, _: &[Contact]) {
        let z = if w.key("narrow").is_some() {
            // No side path. Wait for the gate to open.
            ((w.tick as f32 - 60.) * 0.12).clamp(0., 4.)
        } else {
            (3. - w.tick as f32 * 0.12).max(0.)
        };
        w.set_position("gate", [2., 1., z]);
        w.sync_navigation_bodies(&["gate"]).unwrap();
        let status = self.walker.advance(w, "player", 3., DT);
        self.sideways = self.sideways.max(w.position("player").unwrap()[2].abs());
        if w.character_on_floor("player") != Some(true) {
            self.unsupported += 1;
        }
        w.hud.message = format!("{status:?}");
        w.hud.score = self.walker.replans() as i32;
        w.hud.values.insert("sideways".into(), self.sideways.into());
        w.hud.values.insert("unsupported".into(), self.unsupported.into());
    }
}
