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
