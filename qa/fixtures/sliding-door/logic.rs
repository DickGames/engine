use engine_core::{Contact, GameLogic, Input, World};

#[derive(Default)]
pub struct Blank {
    open: bool,
    phase: u8,
}

impl GameLogic for Blank {
    fn fixed_update(&mut self, world: &mut World, input: Input, _: &[Contact]) {
        if input.interact {
            self.open = !self.open;
        }
        let mut visitor = world.position("visitor").unwrap();
        visitor[2] += input.z * 0.1;
        world.try_move_kinematic("visitor", visitor).unwrap();

        let next = if self.open {
            (self.phase + 1).min(10)
        } else {
            self.phase.saturating_sub(1)
        };
        if next != self.phase {
            let seconds = f32::from(next) / 10.;
            if world.try_move_kinematic("solid", [2.1 * seconds, 0., 0.]).unwrap() {
                world.seek_animation("panel", seconds).unwrap();
                self.phase = next;
            }
        }
    }
}
