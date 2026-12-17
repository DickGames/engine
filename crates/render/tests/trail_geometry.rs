//! Compose [`mauri_gameplay::trails::Trails`] samples with
//! [`engine_render::procedural::trail_ribbon`] into validated ribbon primitives.
use engine_render::asset::Primitive;
use engine_render::procedural::{spline_ribbon, trail_ribbon, validate_primitive, Error};
use glam::Vec3;
use mauri_gameplay::constraints::{Aabb, Params, Particle};
use mauri_gameplay::trails::{Config, Sample, Trails};

const HALF_WIDTH: f32 = 0.08;
const DT: f32 = 1.0 / 60.0;
/// Fixed look direction so ribbon composition stays deterministic across runs.
const VIEW: Vec3 = Vec3::new(0.0, 0.0, -1.0);

fn trail_config() -> Config {
    Config {
        max_per_particle: 48,
        max_total: 96,
        lifetime: 8.0,
        max_distance: 40.0,
        teleport_distance: 0.6,
    }
}

fn quiet() -> Params {
    Params {
        gravity: [0.0, 0.0, 0.0],
        damping: 0.01,
        iterations: 8,
    }
}

fn free_particle(position: [f32; 3], velocity: [f32; 3]) -> Particle {
    Particle {
        position,
        velocity,
        pinned: false,
    }
}

fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    (dx * dx + dy * dy + dz * dz).sqrt()
}

/// Split flat trail history into contiguous polylines using `segment_start`.
fn contiguous_controls(samples: &[Sample]) -> Vec<Vec<Vec3>> {
    let mut segments = Vec::new();
    let mut current: Vec<Vec3> = Vec::new();
    let mut last_particle: Option<usize> = None;
    for s in samples {
        let particle_changed = last_particle.is_some_and(|p| p != s.particle);
        if (s.segment_start || particle_changed) && !current.is_empty() {
            segments.push(std::mem::take(&mut current));
        }
        last_particle = Some(s.particle);
        current.push(Vec3::from_array(s.position));
    }
    if !current.is_empty() {
        segments.push(current);
    }
    segments
}

fn ribbons_from_segments(segments: &[Vec<Vec3>]) -> Result<Vec<Primitive>, Error> {
    let mut out = Vec::new();
    for controls in segments {
        if controls.len() < 2 {
            continue;
        }
        let ribbon = trail_ribbon(controls, HALF_WIDTH, 0, VIEW)?;
        validate_primitive(&ribbon)?;
        out.push(ribbon);
    }
    Ok(out)
}

fn assert_finite_samples(samples: &[Sample]) {
    for s in samples {
        assert!(
            s.position[0].is_finite() && s.position[1].is_finite() && s.position[2].is_finite(),
            "non-finite sample position {:?}",
            s.position
        );
        assert!(s.age.is_finite() && s.age >= 0.0, "bad age {}", s.age);
    }
}

/// Within a contiguous run, consecutive samples must stay within teleport gap.
fn assert_no_bridged_gaps(samples: &[Sample], teleport: f32) {
    for window in samples.windows(2) {
        let (a, b) = (&window[0], &window[1]);
        if a.particle != b.particle || b.segment_start {
            continue;
        }
        let gap = dist(a.position, b.position);
        assert!(
            gap <= teleport,
            "bridged gap {gap} exceeds teleport {teleport} between {:?} and {:?}",
            a.position,
            b.position
        );
    }
}

fn assert_segments_have_no_teleport_steps(segments: &[Vec<Vec3>], teleport: f32) {
    for seg in segments {
        for p in seg {
            assert!(p.is_finite(), "non-finite control {p:?}");
        }
        for pair in seg.windows(2) {
            let step = pair[0].distance(pair[1]);
            assert!(
                step <= teleport + 1e-4,
                "contiguous segment contains teleport-sized step {step}"
            );
        }
    }
}

fn assert_ribbons_match(a: &[Primitive], b: &[Primitive]) {
    assert_eq!(a.len(), b.len());
    for (pa, pb) in a.iter().zip(b.iter()) {
        assert_eq!(pa.material, pb.material);
        assert_eq!(pa.indices, pb.indices);
        assert_eq!(pa.vertices.len(), pb.vertices.len());
        for (va, vb) in pa.vertices.iter().zip(pb.vertices.iter()) {
            assert_eq!(va.position, vb.position);
            assert_eq!(va.normal, vb.normal);
            assert_eq!(va.uv, vb.uv);
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
struct TrailRibbonTrace {
    after_impact: Vec<Sample>,
    after_teleport: Vec<Sample>,
    after_recycle: Vec<Sample>,
    impact_ribbons: Vec<Primitive>,
    teleport_ribbons: Vec<Primitive>,
    recycle_ribbons: Vec<Primitive>,
    tick_count: u64,
}

/// Drive a free particle into a wall AABB, then teleport and recycle.
fn impact_teleport_recycle_run() -> TrailRibbonTrace {
    let teleport = trail_config().teleport_distance;
    let wall = Aabb {
        min: [1.0, -0.5, -0.5],
        max: [1.25, 0.5, 0.5],
    };
    let mut particles = vec![free_particle([-0.5, 0.0, 0.0], [2.5, 0.0, 0.0])];
    // Keep the approach to the wall in history after 20 more samples.
    // A 48-sample window would only retain 28 identical resting points and the new run.
    let mut trails = Trails::new(
        1,
        Config {
            max_per_particle: 96,
            ..trail_config()
        },
    )
    .unwrap();
    let params = quiet();

    for _ in 0..90 {
        trails
            .tick(&mut particles, &[], &[wall], &params, DT)
            .unwrap();
    }
    assert!(
        (particles[0].position[0] - wall.min[0]).abs() < 1e-2,
        "expected settle on wall face, x={} wall.min.x={}",
        particles[0].position[0],
        wall.min[0]
    );

    let after_impact = trails.samples();
    assert_finite_samples(&after_impact);
    assert_no_bridged_gaps(&after_impact, teleport);
    let impact_segments = contiguous_controls(&after_impact);
    assert_segments_have_no_teleport_steps(&impact_segments, teleport);
    let impact_ribbons =
        ribbons_from_segments(&impact_segments).expect("ribbons after AABB impact");
    assert!(
        !impact_ribbons.is_empty(),
        "impact trail must yield at least one ribbon"
    );
    for r in &impact_ribbons {
        validate_primitive(r).unwrap();
    }

    // Teleport far away — must start a new segment, not bridge the wall trail.
    particles[0].position = [4.0, 0.0, 0.0];
    particles[0].velocity = [1.2, 0.0, 0.0];
    for _ in 0..20 {
        trails
            .tick(&mut particles, &[], &[wall], &params, DT)
            .unwrap();
    }

    let after_teleport = trails.samples();
    assert_finite_samples(&after_teleport);
    assert_no_bridged_gaps(&after_teleport, teleport);
    assert!(
        after_teleport.iter().filter(|s| s.segment_start).count() >= 2,
        "teleport must introduce a new segment_start"
    );
    let teleport_segments = contiguous_controls(&after_teleport);
    assert!(
        teleport_segments.len() >= 2,
        "teleport must not bridge into one polyline (got {} segments)",
        teleport_segments.len()
    );
    assert_segments_have_no_teleport_steps(&teleport_segments, teleport);
    // The approach and departure each have nonzero length.
    let teleport_ribbons =
        ribbons_from_segments(&teleport_segments).expect("ribbons after teleport split");
    assert!(
        teleport_ribbons.len() >= 2,
        "each post-teleport contiguous run with enough points must ribbon separately"
    );
    for r in &teleport_ribbons {
        validate_primitive(r).unwrap();
    }

    trails.recycle(0).unwrap();
    assert_eq!(
        trails.sample_count(),
        0,
        "recycle must clear history so the next occupant cannot bridge"
    );

    particles[0].position = [-1.0, 0.0, 0.15];
    particles[0].velocity = [1.5, 0.0, 0.0];
    for _ in 0..25 {
        trails
            .tick(&mut particles, &[], &[wall], &params, DT)
            .unwrap();
    }

    let after_recycle = trails.samples();
    assert_finite_samples(&after_recycle);
    assert_no_bridged_gaps(&after_recycle, teleport);
    assert!(
        after_recycle.first().is_some_and(|s| s.segment_start),
        "first sample after recycle must start a new segment"
    );
    assert!(
        after_recycle.iter().all(|s| {
            // Cleared history: no leftover points from the pre-recycle tip near x=4.
            (s.position[0] - 4.0).abs() > 0.5
        }),
        "recycle must not retain pre-recycle teleport samples"
    );
    let recycle_segments = contiguous_controls(&after_recycle);
    assert_segments_have_no_teleport_steps(&recycle_segments, teleport);
    let recycle_ribbons = ribbons_from_segments(&recycle_segments).expect("ribbons after recycle");
    assert!(
        !recycle_ribbons.is_empty(),
        "post-recycle motion must still compose a ribbon"
    );
    for r in &recycle_ribbons {
        validate_primitive(r).unwrap();
    }

    TrailRibbonTrace {
        after_impact,
        after_teleport,
        after_recycle,
        impact_ribbons,
        teleport_ribbons,
        recycle_ribbons,
        tick_count: trails.tick_count(),
    }
}

#[test]
fn trails_after_aabb_impact_compose_spline_ribbons_deterministically() {
    let a = impact_teleport_recycle_run();
    let b = impact_teleport_recycle_run();

    assert_eq!(a.tick_count, b.tick_count);
    assert_eq!(a.after_impact, b.after_impact);
    assert_eq!(a.after_teleport, b.after_teleport);
    assert_eq!(a.after_recycle, b.after_recycle);
    assert_ribbons_match(&a.impact_ribbons, &b.impact_ribbons);
    assert_ribbons_match(&a.teleport_ribbons, &b.teleport_ribbons);
    assert_ribbons_match(&a.recycle_ribbons, &b.recycle_ribbons);
}

#[test]
fn trauma_settle_polyline_ribbons_without_silencing_errors() {
    // Mirrors post-impact samples: long approach, then micro reversals at the
    // wall where central tangents cancel and half-width exceeds ds/θ.
    let trauma = [
        Vec3::new(-0.5, 0.0, 0.0),
        Vec3::new(0.0, 0.0, 0.0),
        Vec3::new(0.5, 0.0, 0.0),
        Vec3::new(0.9, 0.0, 0.0),
        Vec3::new(1.0, 0.0, 0.0),
        Vec3::new(0.994, 0.0, 0.0),
        Vec3::new(1.0, 0.0, 0.0),
        Vec3::new(0.996, 0.0, 0.0),
        Vec3::new(1.0, 0.0, 0.0),
        Vec3::new(1.0, 0.0, 0.0),
        Vec3::new(1.001, 0.0, 0.0),
    ];
    let ribbon = trail_ribbon(&trauma, HALF_WIDTH, 0, VIEW).expect("trauma settle");
    validate_primitive(&ribbon).unwrap();
    assert!(ribbon.indices.len() >= 6);

    // Strict road spline still rejects vertical / u-turn trauma-shaped inputs.
    assert_eq!(
        spline_ribbon(&[Vec3::ZERO, Vec3::Y * 2.0], HALF_WIDTH, 0),
        Err(Error::DegeneratePath)
    );
    assert_eq!(
        spline_ribbon(
            &[Vec3::ZERO, Vec3::X * 2.0, Vec3::new(0.05, 0.0, 0.0)],
            HALF_WIDTH,
            0
        ),
        Err(Error::DegeneratePath)
    );
}

#[test]
fn ribbon_and_trail_errors_surface_through_public_apis() {
    assert!(Trails::new(
        1,
        Config {
            max_per_particle: 0,
            ..trail_config()
        }
    )
    .is_err());

    let mut trails = Trails::new(1, trail_config()).unwrap();
    assert!(trails.recycle(9).is_err());

    let mut particles = vec![free_particle([0.0, 0.0, 0.0], [0.0, 0.0, 0.0])];
    let inverted = Aabb {
        min: [1.0, 0.0, 0.0],
        max: [0.0, 1.0, 1.0],
    };
    assert!(trails
        .tick(&mut particles, &[], &[inverted], &quiet(), DT)
        .is_err());

    assert_eq!(
        spline_ribbon(&[Vec3::ZERO], HALF_WIDTH, 0),
        Err(Error::DegeneratePath)
    );
    assert_eq!(
        spline_ribbon(&[Vec3::ZERO, Vec3::Y * 2.0], HALF_WIDTH, 0),
        Err(Error::DegeneratePath)
    );
    assert_eq!(
        spline_ribbon(&[Vec3::ZERO, Vec3::X], 0.0, 0),
        Err(Error::DegeneratePath)
    );
    assert_eq!(
        trail_ribbon(&[Vec3::ZERO], HALF_WIDTH, 0, VIEW),
        Err(Error::DegeneratePath)
    );
    assert_eq!(
        trail_ribbon(&[Vec3::ZERO, Vec3::X], 0.0, 0, VIEW),
        Err(Error::DegeneratePath)
    );
    assert_eq!(
        trail_ribbon(&[Vec3::ZERO, Vec3::X], HALF_WIDTH, 0, Vec3::ZERO),
        Err(Error::DegeneratePath)
    );
    // Vertical trajectories are valid for trails, not roads.
    assert!(trail_ribbon(&[Vec3::ZERO, Vec3::Y * 2.0], HALF_WIDTH, 0, VIEW).is_ok());

    // Single-sample segment after recycle is skipped, not forced into a ribbon.
    let mut short = Trails::new(1, trail_config()).unwrap();
    particles[0].position = [0.0, 0.0, 0.0];
    short.tick(&mut particles, &[], &[], &quiet(), DT).unwrap();
    short.recycle(0).unwrap();
    particles[0].position = [3.0, 0.0, 0.0];
    short.tick(&mut particles, &[], &[], &quiet(), DT).unwrap();
    let segs = contiguous_controls(&short.samples());
    assert!(segs.iter().any(|s| s.len() == 1));
    let ribbons = ribbons_from_segments(&segs).unwrap();
    assert!(
        ribbons.is_empty(),
        "singleton post-recycle samples must not invent a ribbon"
    );
}
