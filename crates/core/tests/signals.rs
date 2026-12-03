use engine_core::{Contact, GameLogic, Input, Runtime, World};

#[derive(Default)]
struct Rules;
impl GameLogic for Rules {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}
#[test]
fn readers_receive_future_signals_in_order_and_are_scoped_to_scene() {
    let mut r = Runtime::<Rules>::from_json(r#"{"version":1}"#).unwrap();
    let mut first = r.world.subscribe::<i32>();
    r.world.emit_signal(12);
    let mut second = r.world.subscribe::<i32>();
    r.world.emit_signal(20);
    r.world.emit_signal(true);
    assert!(r.world.read_signals(&mut first).is_empty());
    r.step_fixed(Input::default());
    assert_eq!(r.world.read_signals(&mut second), [20]);
    assert_eq!(r.world.read_signals(&mut first), [12, 20]);
    assert!(r.world.read_signals(&mut first).is_empty());
    r.world.emit_signal(30);
    r.step_fixed(Input::default());
    r.world.emit_signal(40);
    r.step_fixed(Input::default());
    assert_eq!(r.world.read_signals(&mut second), [40]);
    r.reset();
    r.world.emit_signal(50);
    r.step_fixed(Input::default());
    assert!(r.world.read_signals(&mut first).is_empty());
}
