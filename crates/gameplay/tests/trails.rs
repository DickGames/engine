use mauri_gameplay::constraints::{self, Aabb, Params, Particle};
use mauri_gameplay::trails::{Config, Trails};

fn config() -> Config {
    Config {
        max_per_particle: 16,
        max_total: 64,
        lifetime: 5.0,
        max_distance: 20.0,
        teleport_distance: 0.75,
    }
}

fn params() -> Params {
    Params {
        gravity: [0.0, -9.81, 0.0],
        damping: 0.02,
        iterations: 10,
    }
}

fn free_particle(position: [f32; 3]) -> Particle {
    Particle {
        position,
        velocity: [0.0, 0.0, 0.0],
        pinned: false,
    }
}

#[test]
fn replay_matches_identical_runs() {
    let run = || {
        let (mut particles, links) = constraints::chain(5, 0.3, true, false).unwrap();
        let mut trails = Trails::new(particles.len(), config()).unwrap();
        let dt = 1.0 / 60.0;
        for _ in 0..45 {
            trails
                .tick(&mut particles, &links, &[], &params(), dt)
                .unwrap();
        }
        (particles, trails.samples(), trails.tick_count())
    };
    let (a_p, a_s, a_t) = run();
    let (b_p, b_s, b_t) = run();
    assert_eq!(a_t, b_t);
    assert_eq!(a_p, b_p);
    assert_eq!(a_s, b_s);
    assert!(!a_s.is_empty());
    for window in a_s.windows(2) {
        let (x, y) = (&window[0], &window[1]);
        assert!(
            x.particle < y.particle || (x.particle == y.particle && x.tick <= y.tick),
            "samples must stay sorted by particle then tick"
        );
    }
}

#[test]
fn collision_settles_on_aabb_and_records_samples() {
    let mut particles = vec![free_particle([0.0, 1.2, 0.0])];
    let floor = Aabb {
        min: [-1.0, -0.2, -1.0],
        max: [1.0, 0.15, 1.0],
    };
    let mut trails = Trails::new(1, config()).unwrap();
    let dt = 1.0 / 60.0;
    for _ in 0..180 {
        trails
            .tick(&mut particles, &[], &[floor], &params(), dt)
            .unwrap();
    }
    assert!(
        particles[0].position[1] >= floor.max[1] - 1e-3,
        "particle y {} below collider top {}",
        particles[0].position[1],
        floor.max[1]
    );
    let samples = trails.samples();
    assert!(!samples.is_empty());
    let last = samples.last().unwrap();
    assert_eq!(last.particle, 0);
    assert_eq!(last.tick, trails.tick_count());
    for s in &samples {
        assert!(s.position[0].is_finite());
        assert!(s.position[1].is_finite());
        assert!(s.position[2].is_finite());
        assert!(s.age.is_finite() && s.age >= 0.0);
    }
}

#[test]
fn teleport_starts_new_segment_without_bridge() {
    let mut particles = vec![free_particle([0.0, 0.0, 0.0])];
    let mut trails = Trails::new(
        1,
        Config {
            teleport_distance: 0.5,
            ..config()
        },
    )
    .unwrap();
    let quiet = Params {
        gravity: [0.0, 0.0, 0.0],
        damping: 0.0,
        iterations: 1,
    };
    let dt = 1.0 / 60.0;
    particles[0].position = [0.0, 0.0, 0.0];
    trails.tick(&mut particles, &[], &[], &quiet, dt).unwrap();
    particles[0].position = [0.1, 0.0, 0.0];
    trails.tick(&mut particles, &[], &[], &quiet, dt).unwrap();
    particles[0].position = [5.0, 0.0, 0.0];
    trails.tick(&mut particles, &[], &[], &quiet, dt).unwrap();
    let samples = trails.samples();
    assert!(samples.len() >= 3);
    assert!(samples[0].segment_start);
    assert!(!samples[1].segment_start);
    assert!(
        samples[2].segment_start,
        "teleport must break the polyline"
    );
}

#[test]
fn recycle_clears_slot_without_bridging_next_occupant() {
    let mut particles = vec![
        free_particle([0.0, 0.0, 0.0]),
        free_particle([1.0, 0.0, 0.0]),
    ];
    let quiet = Params {
        gravity: [0.0, 0.0, 0.0],
        damping: 0.0,
        iterations: 1,
    };
    let mut trails = Trails::new(
        2,
        Config {
            teleport_distance: 10.0,
            ..config()
        },
    )
    .unwrap();
    let dt = 1.0 / 60.0;
    for i in 0..5 {
        particles[0].position = [i as f32 * 0.1, 0.0, 0.0];
        trails.tick(&mut particles, &[], &[], &quiet, dt).unwrap();
    }
    assert!(trails.samples().iter().any(|s| s.particle == 0));
    trails.recycle(0).unwrap();
    assert!(trails.samples().iter().all(|s| s.particle != 0));
    particles[0].position = [50.0, 0.0, 0.0];
    trails.tick(&mut particles, &[], &[], &quiet, dt).unwrap();
    let slot0: Vec<_> = trails
        .samples()
        .into_iter()
        .filter(|s| s.particle == 0)
        .collect();
    assert_eq!(slot0.len(), 1);
    assert!(slot0[0].segment_start);
    assert_eq!(slot0[0].position, [50.0, 0.0, 0.0]);
}

#[test]
fn lifetime_and_caps_drop_oldest() {
    let mut particles = vec![free_particle([0.0, 0.0, 0.0])];
    let quiet = Params {
        gravity: [0.0, 0.0, 0.0],
        damping: 0.0,
        iterations: 1,
    };
    let mut trails = Trails::new(
        1,
        Config {
            max_per_particle: 3,
            max_total: 3,
            lifetime: 0.05,
            max_distance: 100.0,
            teleport_distance: 10.0,
        },
    )
    .unwrap();
    let dt = 1.0 / 60.0;
    for i in 0..12 {
        particles[0].position = [i as f32 * 0.01, 0.0, 0.0];
        trails.tick(&mut particles, &[], &[], &quiet, dt).unwrap();
        assert!(trails.sample_count() <= 3);
    }
    // Advance ages without adding long travel until lifetime expires old tips.
    for _ in 0..20 {
        trails.tick(&mut particles, &[], &[], &quiet, dt).unwrap();
    }
    for s in trails.samples() {
        assert!(s.age <= 0.05 + dt);
    }
}

#[test]
fn public_errors_for_config_recycle_and_step() {
    assert!(Trails::new(
        1,
        Config {
            max_total: 0,
            ..config()
        }
    )
    .is_err());
    let mut trails = Trails::new(1, config()).unwrap();
    assert!(trails.recycle(3).is_err());
    let mut particles = vec![free_particle([0.0, 0.0, 0.0])];
    let bad = Params {
        damping: 2.0,
        ..Params::default()
    };
    assert!(trails
        .tick(&mut particles, &[], &[], &bad, 0.01)
        .is_err());
    assert!(trails
        .tick(&mut particles, &[], &[], &params(), 0.0)
        .is_err());
    let inverted = Aabb {
        min: [1.0, 0.0, 0.0],
        max: [0.0, 1.0, 1.0],
    };
    assert!(trails
        .tick(&mut particles, &[], &[inverted], &params(), 0.01)
        .is_err());
}
