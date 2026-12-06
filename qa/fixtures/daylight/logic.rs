use engine_core::{
    actions::{ActionEvent, ActionState, Effect},
    Contact, GameLogic, Input, World, DT,
};

#[derive(Default)]
pub struct Blank {
    actions: ActionState,
    seated: Option<(u64, [f32; 3])>,
}

impl GameLogic for Blank {
    const SAVE_VERSION: u32 = 2;
    fn migrate_save(
        from: u32,
        state: engine_core::SaveValue,
    ) -> Result<engine_core::SaveValue, String> {
        use engine_core::SaveValue as V;
        if from != 1 {
            return Err("Unknown daylight save".into());
        }
        let old = state
            .as_array()
            .filter(|v| v.len() == 2)
            .ok_or("Invalid old checkpoint")?;
        let mut actions = ActionState::default().checkpoint();
        if !old[1].is_null() {
            let mut hold = V::Object(Default::default());
            hold["actor"] = "player".into();
            hold["object"] = old[1].clone();
            hold["action"] = "sit".into();
            hold["slot"] = "seat".into();
            actions["holds"] = V::Array(vec![hold]);
        }
        Ok(V::Array(vec![old[0].clone(), actions]))
    }

    fn save_state(&self, w: &World) -> Result<engine_core::SaveValue, String> {
        use engine_core::SaveValue;
        let origin = self
            .seated
            .map(|(_, p)| p)
            .or_else(|| w.position("player"))
            .ok_or("Missing player")?;
        Ok(SaveValue::Array(vec![
            origin.to_vec().into(),
            self.actions.checkpoint(),
        ]))
    }

    fn load_state(&mut self, w: &mut World, state: engine_core::SaveValue) -> Result<(), String> {
        let values = state
            .as_array()
            .filter(|v| v.len() == 2)
            .ok_or("Invalid checkpoint")?;
        let coords = values[0]
            .as_array()
            .filter(|v| v.len() == 3)
            .ok_or("Invalid origin")?;
        let mut origin = [0.; 3];
        for (out, v) in origin.iter_mut().zip(coords) {
            *out = v.as_f64().ok_or("Invalid coordinate")? as f32;
            if !out.is_finite() {
                return Err("Invalid coordinate".into());
            }
        }
        if !w.set_position("player", origin) {
            return Err("Missing player".into());
        }
        self.actions
            .restore(w, values[1].clone(), |_, actor, _, name, _| {
                actor == "player" && name == "sit"
            })?;
        if let Some(hold) = self.actions.snapshot().next() {
            let id = &hold.object;
            self.seated = Some((hold.generation, origin));
            w.set_position("player", hold.position);
            w.hud.message = format!("Seated at {id}");
        }
        Ok(())
    }

    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        let interact = input.interact || w.ui_actions().iter().any(|name| name == "interact");
        self.actions.reconcile(w);
        if let Some((generation, origin)) = self.seated {
            if interact || self.actions.snapshot().next().is_none() {
                self.actions.cancel(w, "player", generation);
                w.set_position("player", origin);
                w.hud.message = "Standing".into();
                self.seated = None;
            }
            return;
        }
        let Some(mut p) = w.position("player") else {
            return;
        };
        p[0] += input.x * DT * 3.;
        p[2] += input.z * DT * 3.;
        w.set_position("player", p);
        if !interact {
            return;
        }
        let Ok(choices) = self.actions.choices(w, "player", |_, name, a| {
            name == "sit" && matches!(a.effect, Effect::Hold { .. })
        }) else {
            return;
        };
        for choice in choices {
            let id = choice.object;
            if let Ok(ActionEvent::Started(hold)) =
                self.actions.perform(w, "player", &id, "sit", |_, _| true)
            {
                self.seated = Some((hold.generation, p));
                w.set_position("player", hold.position);
                w.hud.message = format!("Seated at {id}");
                break;
            }
        }
    }
}
