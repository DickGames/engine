use engine_core::{Contact, GameLogic, Input, World, DT};

/// Replace this rule with your own. The same Rust runs headless, native and web.
#[derive(Default)]
pub struct Blank;
impl GameLogic for Blank {
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        if let Some(mut p) = w.position("player") {
            p[0] += input.x * DT * 3.;
            p[2] += input.z * DT * 3.;
            w.set_position("player", p);
        }
    }
}
