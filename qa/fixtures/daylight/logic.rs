use engine_core::{
    actions::{catalog, ActionEvent, ActionState},
    Contact, GameLogic, Input, World, DT,
};

#[derive(Default)]
pub struct Blank {
    actions: ActionState,
    seated: Option<(u64, [f32; 3])>,
}

impl GameLogic for Blank {
    fn save_state(&self, w: &World) -> Result<engine_core::SaveValue, String> {
        use engine_core::SaveValue;
        let origin = self
            .seated
            .map(|(_, p)| p)
            .or_else(|| w.position("player"))
            .ok_or("Missing player")?;
        let chair = self.actions.snapshot().next().map(|p| p.object.clone());
        Ok(SaveValue::Array(vec![origin.to_vec().into(), chair.into()]))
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
        if !values[1].is_null() {
            let id = values[1].as_str().ok_or("Invalid chair")?;
            let ActionEvent::Started(hold) =
                self.actions.perform(w, "player", id, "sit", |_, _| true)?
            else {
                return Err("Chair no longer supports sitting".into());
            };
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
        let mut choices = Vec::new();
        for e in w.iter() {
            let Ok(actions) = catalog(w, &e.id) else {
                continue;
            };
            let Some(sit) = actions.get("sit") else {
                continue;
            };
            let Ok(target) = ActionState::approach(w, &e.id, sit) else {
                continue;
            };
            let distance = (0..3).map(|i| (target[i] - p[i]).powi(2)).sum::<f32>();
            choices.push((distance, e.id.clone()));
        }
        choices.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for (_, id) in choices {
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
