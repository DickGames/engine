use engine_core::{Contact, GameLogic, HostedScene, Input, Runtime, Scene, SignalReader, World};

#[derive(Default)]
struct Phases {
    signals: Option<SignalReader<u64>>,
}

impl GameLogic for Phases {
    fn start(&mut self, world: &mut World) {
        self.signals = Some(world.subscribe());
    }
    fn pre_physics(&mut self, world: &mut World, input: Input) {
        let tick = world.tick;
        let signals = world.read_signals(self.signals.as_mut().unwrap());
        if tick == 1 {
            assert!(signals.is_empty());
        } else {
            assert_eq!(signals, &[tick - 1]);
        }
        world.emit_signal(tick);
        record(world, input, "pre");
    }
    fn fixed_update(&mut self, world: &mut World, input: Input, _: &[Contact]) {
        assert!(world
            .read_signals(self.signals.as_mut().unwrap())
            .is_empty());
        record(world, input, "fixed");
    }
    fn post_update(&mut self, world: &mut World, input: Input, _: &[Contact]) {
        record(world, input, "post");
    }
}

fn record(world: &mut World, input: Input, phase: &str) {
    assert_eq!(
        world.ui_actions().first().map(String::as_str),
        (world.tick == 1).then_some("open")
    );
    assert_eq!(input.interact, world.tick == 1);
    world.emit(phase, &world.tick.to_string());
}

#[test]
fn batched_ticks_and_fixed_steps_keep_phase_and_input_order() {
    let mut batched = Runtime::<Phases>::new(Scene::default()).unwrap();
    let mut fixed = Runtime::<Phases>::new(Scene::default()).unwrap();
    let input = Input {
        interact: true,
        ..Default::default()
    };
    batched.command("open").unwrap();
    fixed.command("open").unwrap();
    batched.step(0., input);
    assert!(batched.world.game_events.is_empty());
    batched.step(3. / 60., Input::default());
    let observed = |w: &World| {
        w.game_events
            .iter()
            .map(|e| (e.kind.clone(), e.name.clone()))
            .collect::<Vec<_>>()
    };
    let mut expected = Vec::new();
    for tick in 1..=3 {
        fixed.step_fixed(input);
        expected.extend(observed(&fixed.world));
        assert_eq!(fixed.world.tick, tick);
    }
    assert_eq!(observed(&batched.world), expected);
    assert_eq!(expected.len(), 9);
    for (i, (kind, name)) in expected.iter().enumerate() {
        assert_eq!(kind, ["pre", "fixed", "post"][i % 3]);
        assert_eq!(name, &(i / 3 + 1).to_string());
    }
}

#[cfg(feature = "physics")]
#[test]
fn velocity_affects_this_tick_and_later_hooks_share_the_contact_batch() {
    #[derive(Default)]
    struct Rules;
    impl GameLogic for Rules {
        fn pre_physics(&mut self, w: &mut World, _: Input) {
            assert_eq!(w.position("body").unwrap()[0], 0.);
            w.set_velocity("body", [6., 0., 0.]);
        }
        fn fixed_update(&mut self, w: &mut World, _: Input, contacts: &[Contact]) {
            assert!(w.position("body").unwrap()[0] > 0.09);
            assert!(contacts
                .iter()
                .any(|c| c.other("zone") == Some("body") && c.started));
            w.hud.score = contacts.len() as i32;
        }
        fn post_update(&mut self, w: &mut World, _: Input, contacts: &[Contact]) {
            assert_eq!(w.hud.score, contacts.len() as i32);
            assert!(contacts
                .iter()
                .any(|c| c.other("zone") == Some("body") && c.started));
        }
    }
    let scene = r#"{"version":1,"gravity":[0,0,0],"entities":[{"id":"body","body":{"kind":"dynamic"}},{"id":"zone","body":{"kind":"fixed","sensor":true}}]}"#;
    Runtime::<Rules>::from_json(scene)
        .unwrap()
        .step_fixed(Input::default());
}

#[test]
fn hosted_callback_observes_new_tick_without_implementing_game_logic() {
    let mut host = HostedScene::new(Scene::default(), Vec::<u64>::new()).unwrap();
    let mut reader = host.world.subscribe::<u8>();
    host.world.emit_signal(7_u8);
    host.step_fixed(|state, world, _| {
        assert_eq!(world.read_signals(&mut reader), [7]);
        state.push(world.tick);
    });
    host.step_fixed(|state, world, _| state.push(world.tick));
    assert_eq!(host.game, [1, 2]);
}
