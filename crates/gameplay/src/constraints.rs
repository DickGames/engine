//! Position-based distance constraints for rope/bone chains and cloth (std-only).
//!
//! Particles integrate under 3D gravity, then distance links are projected for a
//! fixed iteration count. Optional AABB colliders push particles out along the
//! shallowest axis. Velocity damping runs after constraint projection. Pinned
//! particles keep a fixed position and zero velocity each step.
//!
//! # Public API
//! - [`Particle`] — world position, velocity, and pin flag
//! - [`Link`] — distance constraint between two particle indices
//! - [`Aabb`] — axis-aligned solid used for collision projection
//! - [`Params`] — gravity, damping in `[0, 1]`, and solver iterations
//! - [`chain`] — linear rope/bone strip with optional end pins
//! - [`cloth`] — grid with structural and diagonal links; optional top-corner pins
//! - [`validate`] — finite checks, pin consistency, and link index bounds
//! - [`step`] — one integrate → project → collide → damp cycle
//! - [`max_stretch`] — largest `|current - rest|` over links (diagnostics)

/// One simulated point mass.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Particle {
    /// World-space position.
    pub position: [f32; 3],
    /// World-space velocity (m/s).
    pub velocity: [f32; 3],
    /// When true, position is held and velocity forced to zero each step.
    pub pinned: bool,
}

/// Equality distance constraint between two particles.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Link {
    /// First particle index.
    pub a: usize,
    /// Second particle index.
    pub b: usize,
    /// Target separation (must be finite and `> 0`).
    pub rest: f32,
}

/// Inclusive solid AABB; particles inside are pushed to the nearest face.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Aabb {
    /// Inclusive minimum corner.
    pub min: [f32; 3],
    /// Inclusive maximum corner (`max[i] >= min[i]`).
    pub max: [f32; 3],
}

/// Per-step solver settings.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params {
    /// World gravity acceleration (m/s²), typically `[0, -g, 0]`.
    pub gravity: [f32; 3],
    /// Post-solve velocity scale factor in `[0, 1]` (`0` = none, `1` = freeze).
    pub damping: f32,
    /// Number of distance + collision projection passes (`>= 1`).
    pub iterations: usize,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            gravity: [0.0, -9.81, 0.0],
            damping: 0.01,
            iterations: 8,
        }
    }
}

/// Build a straight chain of `count` particles along +X with segment length `spacing`.
///
/// Particles start at rest. `pin_start` / `pin_end` pin the first and last nodes.
/// Errors when `count < 2`, `spacing` is not finite and `> 0`, or inputs are non-finite.
pub fn chain(
    count: usize,
    spacing: f32,
    pin_start: bool,
    pin_end: bool,
) -> Result<(Vec<Particle>, Vec<Link>), String> {
    if count < 2 {
        return Err("count must be >= 2".into());
    }
    require_positive(spacing, "spacing")?;

    let mut particles = Vec::with_capacity(count);
    for i in 0..count {
        particles.push(Particle {
            position: [i as f32 * spacing, 0.0, 0.0],
            velocity: [0.0, 0.0, 0.0],
            pinned: (i == 0 && pin_start) || (i + 1 == count && pin_end),
        });
    }

    let mut links = Vec::with_capacity(count - 1);
    for i in 0..count - 1 {
        links.push(Link {
            a: i,
            b: i + 1,
            rest: spacing,
        });
    }
    Ok((particles, links))
}

/// Build a `cols`×`rows` cloth grid in the XZ plane at `y = 0` with spacing `spacing`.
///
/// Structural (row/column) and diagonal links share rest length derived from
/// `spacing`. When `pin_top_corners` is set, particles at `(0, rows-1)` and
/// `(cols-1, rows-1)` are pinned (row index increases with +Z).
/// Errors when `cols < 2`, `rows < 2`, or `spacing` is not finite and `> 0`.
pub fn cloth(
    cols: usize,
    rows: usize,
    spacing: f32,
    pin_top_corners: bool,
) -> Result<(Vec<Particle>, Vec<Link>), String> {
    if cols < 2 {
        return Err("cols must be >= 2".into());
    }
    if rows < 2 {
        return Err("rows must be >= 2".into());
    }
    require_positive(spacing, "spacing")?;

    let n = cols * rows;
    let mut particles = Vec::with_capacity(n);
    for r in 0..rows {
        for c in 0..cols {
            let pinned = pin_top_corners && r + 1 == rows && (c == 0 || c + 1 == cols);
            particles.push(Particle {
                position: [c as f32 * spacing, 0.0, r as f32 * spacing],
                velocity: [0.0, 0.0, 0.0],
                pinned,
            });
        }
    }

    let idx = |c: usize, r: usize| r * cols + c;
    let mut links = Vec::new();
    let diag = spacing * std::f32::consts::SQRT_2;

    for r in 0..rows {
        for c in 0..cols {
            if c + 1 < cols {
                links.push(Link {
                    a: idx(c, r),
                    b: idx(c + 1, r),
                    rest: spacing,
                });
            }
            if r + 1 < rows {
                links.push(Link {
                    a: idx(c, r),
                    b: idx(c, r + 1),
                    rest: spacing,
                });
            }
            if c + 1 < cols && r + 1 < rows {
                links.push(Link {
                    a: idx(c, r),
                    b: idx(c + 1, r + 1),
                    rest: diag,
                });
                links.push(Link {
                    a: idx(c + 1, r),
                    b: idx(c, r + 1),
                    rest: diag,
                });
            }
        }
    }
    Ok((particles, links))
}

/// Check particles and links for finite values, pin flags, and in-range indices.
///
/// Rejects empty particle lists, non-finite positions/velocities, links with
/// `a == b`, out-of-range indices, and non-positive or non-finite rest lengths.
pub fn validate(particles: &[Particle], links: &[Link]) -> Result<(), String> {
    if particles.is_empty() {
        return Err("particles must not be empty".into());
    }
    for (i, p) in particles.iter().enumerate() {
        require_vec3(p.position, &format!("particles[{i}].position"))?;
        require_vec3(p.velocity, &format!("particles[{i}].velocity"))?;
    }
    for (i, link) in links.iter().enumerate() {
        if link.a == link.b {
            return Err(format!("links[{i}] endpoints must differ"));
        }
        if link.a >= particles.len() || link.b >= particles.len() {
            return Err(format!("links[{i}] index out of range"));
        }
        require_positive(link.rest, &format!("links[{i}].rest"))?;
    }
    Ok(())
}

/// Advance the system by `dt` seconds.
///
/// Order: apply gravity and integrate free particles → pin restore → `iterations`
/// of distance projection then AABB collision → rebuild velocities from
/// displacement → apply damping → pin restore. Errors on invalid `dt`, params,
/// colliders, or [`validate`] failures.
pub fn step(
    particles: &mut [Particle],
    links: &[Link],
    colliders: &[Aabb],
    params: &Params,
    dt: f32,
) -> Result<(), String> {
    validate(particles, links)?;
    if !dt.is_finite() || dt <= 0.0 {
        return Err("dt must be finite and > 0".into());
    }
    require_vec3(params.gravity, "gravity")?;
    if !params.damping.is_finite() || !(0.0..=1.0).contains(&params.damping) {
        return Err("damping must be finite and in 0..=1".into());
    }
    if params.iterations == 0 {
        return Err("iterations must be >= 1".into());
    }
    for (i, box_) in colliders.iter().enumerate() {
        require_aabb(box_, i)?;
    }

    let prev: Vec<[f32; 3]> = particles.iter().map(|p| p.position).collect();

    for p in particles.iter_mut() {
        if p.pinned {
            p.velocity = [0.0, 0.0, 0.0];
            continue;
        }
        p.velocity = [
            p.velocity[0] + params.gravity[0] * dt,
            p.velocity[1] + params.gravity[1] * dt,
            p.velocity[2] + params.gravity[2] * dt,
        ];
        p.position = [
            p.position[0] + p.velocity[0] * dt,
            p.position[1] + p.velocity[1] * dt,
            p.position[2] + p.velocity[2] * dt,
        ];
    }
    restore_pins(particles, &prev);

    for _ in 0..params.iterations {
        for link in links {
            project_link(particles, link);
        }
        for box_ in colliders {
            for p in particles.iter_mut() {
                if !p.pinned {
                    resolve_aabb(&mut p.position, box_);
                }
            }
        }
        restore_pins(particles, &prev);
    }

    let inv_dt = 1.0 / dt;
    let keep = 1.0 - params.damping;
    for (i, p) in particles.iter_mut().enumerate() {
        if p.pinned {
            p.position = prev[i];
            p.velocity = [0.0, 0.0, 0.0];
            continue;
        }
        p.velocity = [
            (p.position[0] - prev[i][0]) * inv_dt * keep,
            (p.position[1] - prev[i][1]) * inv_dt * keep,
            (p.position[2] - prev[i][2]) * inv_dt * keep,
        ];
    }
    Ok(())
}

/// Largest absolute stretch `|length - rest|` across `links`, or `0` when empty.
pub fn max_stretch(particles: &[Particle], links: &[Link]) -> Result<f32, String> {
    validate(particles, links)?;
    let mut max = 0.0_f32;
    for link in links {
        let d = dist(particles[link.a].position, particles[link.b].position);
        let err = (d - link.rest).abs();
        if err > max {
            max = err;
        }
    }
    Ok(max)
}

fn restore_pins(particles: &mut [Particle], prev: &[[f32; 3]]) {
    for (i, p) in particles.iter_mut().enumerate() {
        if p.pinned {
            p.position = prev[i];
            p.velocity = [0.0, 0.0, 0.0];
        }
    }
}

fn project_link(particles: &mut [Particle], link: &Link) {
    let (i, j) = (link.a, link.b);
    let (pi, pj) = (particles[i].position, particles[j].position);
    let delta = [pj[0] - pi[0], pj[1] - pi[1], pj[2] - pi[2]];
    let len = length(delta);
    if len <= 1e-12 {
        return;
    }
    let corr = (len - link.rest) / len;
    let (wi, wj) = match (particles[i].pinned, particles[j].pinned) {
        (true, true) => return,
        (true, false) => (0.0, 1.0),
        (false, true) => (1.0, 0.0),
        (false, false) => (0.5, 0.5),
    };
    particles[i].position = [
        pi[0] + delta[0] * corr * wi,
        pi[1] + delta[1] * corr * wi,
        pi[2] + delta[2] * corr * wi,
    ];
    particles[j].position = [
        pj[0] - delta[0] * corr * wj,
        pj[1] - delta[1] * corr * wj,
        pj[2] - delta[2] * corr * wj,
    ];
}

fn resolve_aabb(p: &mut [f32; 3], box_: &Aabb) {
    if p[0] < box_.min[0]
        || p[0] > box_.max[0]
        || p[1] < box_.min[1]
        || p[1] > box_.max[1]
        || p[2] < box_.min[2]
        || p[2] > box_.max[2]
    {
        return;
    }
    let dmin = [p[0] - box_.min[0], p[1] - box_.min[1], p[2] - box_.min[2]];
    let dmax = [box_.max[0] - p[0], box_.max[1] - p[1], box_.max[2] - p[2]];
    let mut best_axis = 0usize;
    let mut best = dmin[0];
    let mut sign = -1.0_f32;
    for axis in 0..3 {
        if dmin[axis] < best {
            best = dmin[axis];
            best_axis = axis;
            sign = -1.0;
        }
        if dmax[axis] < best {
            best = dmax[axis];
            best_axis = axis;
            sign = 1.0;
        }
    }
    p[best_axis] += sign * best;
}

fn require_positive(v: f32, name: &str) -> Result<(), String> {
    if !v.is_finite() || v <= 0.0 {
        return Err(format!("{name} must be finite and > 0"));
    }
    Ok(())
}

fn require_vec3(v: [f32; 3], name: &str) -> Result<(), String> {
    if !v[0].is_finite() || !v[1].is_finite() || !v[2].is_finite() {
        return Err(format!("{name} must be finite"));
    }
    Ok(())
}

fn require_aabb(box_: &Aabb, i: usize) -> Result<(), String> {
    require_vec3(box_.min, &format!("colliders[{i}].min"))?;
    require_vec3(box_.max, &format!("colliders[{i}].max"))?;
    for axis in 0..3 {
        if box_.max[axis] < box_.min[axis] {
            return Err(format!("colliders[{i}] max must be >= min"));
        }
    }
    Ok(())
}

fn length(v: [f32; 3]) -> f32 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    length([a[0] - b[0], a[1] - b[1], a[2] - b[2]])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn params(iterations: usize) -> Params {
        Params {
            gravity: [0.0, -9.81, 0.0],
            damping: 0.02,
            iterations,
        }
    }

    #[test]
    fn hanging_chain_sags_under_gravity() {
        let (mut particles, mut links) = chain(8, 0.25, true, true).unwrap();
        // A cable longer than the span can sag without stretching.
        for link in &mut links {
            link.rest *= 1.06;
        }
        let dt = 1.0 / 60.0;
        for _ in 0..120 {
            step(&mut particles, &links, &[], &params(10), dt).unwrap();
        }
        let mid = particles.len() / 2;
        assert!(
            particles[mid].position[1] < -0.15,
            "midpoint y = {}",
            particles[mid].position[1]
        );
        assert_eq!(particles[0].position, [0.0, 0.0, 0.0]);
        assert_eq!(
            particles[particles.len() - 1].position,
            [(particles.len() - 1) as f32 * 0.25, 0.0, 0.0]
        );
    }

    #[test]
    fn cloth_rests_on_aabb_collider() {
        let (mut particles, links) = cloth(4, 4, 0.2, true).unwrap();
        // Drop free particles above a solid box so the sheet settles on top.
        for p in particles.iter_mut() {
            p.position[1] = 0.35;
        }
        let floor = Aabb {
            min: [-0.5, -0.2, -0.5],
            max: [1.5, 0.1, 1.5],
        };
        let dt = 1.0 / 60.0;
        for _ in 0..180 {
            step(&mut particles, &links, &[floor], &params(12), dt).unwrap();
        }
        for p in &particles {
            if p.pinned {
                continue;
            }
            assert!(
                p.position[1] >= floor.max[1] - 1e-3,
                "particle y {} below collider top {}",
                p.position[1],
                floor.max[1]
            );
        }
    }

    #[test]
    fn bone_chain_preserves_segment_lengths() {
        let spacing = 0.4;
        let (mut particles, links) = chain(5, spacing, true, false).unwrap();
        // Bend the free tip so constraints must correct stretch.
        let last = particles.len() - 1;
        particles[last].position = [0.1, -0.8, 0.2];
        let dt = 1.0 / 60.0;
        for _ in 0..90 {
            step(&mut particles, &links, &[], &params(16), dt).unwrap();
        }
        let stretch = max_stretch(&particles, &links).unwrap();
        assert!(
            stretch < 0.02,
            "max bone stretch {stretch} exceeds tolerance"
        );
        for link in &links {
            let d = dist(particles[link.a].position, particles[link.b].position);
            assert!(
                (d - link.rest).abs() < 0.02,
                "segment {}-{} length {d}, rest {}",
                link.a,
                link.b,
                link.rest
            );
        }
    }

    #[test]
    fn validate_rejects_bad_pins_and_links() {
        let (mut particles, mut links) = chain(3, 1.0, true, true).unwrap();
        links[0].a = 99;
        assert!(validate(&particles, &links).is_err());
        links[0].a = 0;
        particles[0].position[0] = f32::NAN;
        assert!(validate(&particles, &links).is_err());
        assert!(chain(1, 1.0, true, false).is_err());
        assert!(cloth(1, 2, 1.0, false).is_err());
        let (mut ok_p, ok_l) = chain(3, 1.0, false, false).unwrap();
        let bad = Params {
            damping: 2.0,
            ..Params::default()
        };
        assert!(step(&mut ok_p, &ok_l, &[], &bad, 0.01).is_err());
        let inverted = Aabb {
            min: [1.0, 0.0, 0.0],
            max: [0.0, 1.0, 1.0],
        };
        assert!(step(&mut ok_p, &ok_l, &[inverted], &Params::default(), 0.01).is_err());
    }
}
