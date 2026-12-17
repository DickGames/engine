//! Deterministic 3D steering and group coordination (std-only).
//!
//! Provides formation anchor slots, arrival steering, yield priorities for
//! converging agents, and stuck detection with a recovery direction hint.

/// One agent considered for yield ordering at a convergence.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Agent<'a> {
    /// Stable identifier; breaks ties lexicographically.
    pub id: &'a str,
    /// Current world position.
    pub position: [f32; 3],
    /// Current goal / destination.
    pub goal: [f32; 3],
}

/// Suggested recovery move when an agent is stuck short of its goal.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RecoveryHint {
    /// Unit horizontal sidestep (or backup when forward is undefined).
    pub direction: [f32; 3],
}

/// World-space formation anchors for `count` followers behind a leader.
///
/// Heading is projected onto the XZ plane. Slots form a deterministic V:
/// alternating left/right, each pair one `spacing` further back and out.
/// Slot order is stable for the same inputs. Errors on non-finite inputs,
/// non-positive `spacing`, or a near-zero horizontal heading.
pub fn formation_slots(
    leader: [f32; 3],
    heading: [f32; 3],
    spacing: f32,
    count: usize,
) -> Result<Vec<[f32; 3]>, String> {
    require_vec3(leader, "leader")?;
    require_vec3(heading, "heading")?;
    if !spacing.is_finite() || spacing <= 0.0 {
        return Err("spacing must be finite and > 0".into());
    }

    let (forward, right) = horizontal_basis(heading)?;
    let mut slots = Vec::with_capacity(count);
    for i in 0..count {
        let pair = (i / 2) as f32 + 1.0;
        let side = if i % 2 == 0 { -1.0 } else { 1.0 };
        let back = pair * spacing;
        let lateral = side * pair * spacing;
        slots.push([
            leader[0] - forward[0] * back + right[0] * lateral,
            leader[1],
            leader[2] - forward[2] * back + right[2] * lateral,
        ]);
    }
    Ok(slots)
}

/// Arrival steering force toward `target`.
///
/// Desired speed scales down inside `slowing_radius` and is zero inside
/// `stopping_radius`. Returns `desired_velocity - velocity`. Errors on
/// non-finite inputs, non-positive `max_speed`, negative radii, or
/// `stopping_radius > slowing_radius`.
pub fn arrival(
    position: [f32; 3],
    velocity: [f32; 3],
    target: [f32; 3],
    max_speed: f32,
    slowing_radius: f32,
    stopping_radius: f32,
) -> Result<[f32; 3], String> {
    require_vec3(position, "position")?;
    require_vec3(velocity, "velocity")?;
    require_vec3(target, "target")?;
    if !max_speed.is_finite() || max_speed <= 0.0 {
        return Err("max_speed must be finite and > 0".into());
    }
    if !slowing_radius.is_finite() || slowing_radius < 0.0 {
        return Err("slowing_radius must be finite and >= 0".into());
    }
    if !stopping_radius.is_finite() || stopping_radius < 0.0 {
        return Err("stopping_radius must be finite and >= 0".into());
    }
    if stopping_radius > slowing_radius {
        return Err("stopping_radius must be <= slowing_radius".into());
    }

    let offset = sub(target, position);
    let dist = length(offset);
    let desired = if dist <= stopping_radius || dist == 0.0 {
        [0.0, 0.0, 0.0]
    } else {
        let mut speed = max_speed;
        if slowing_radius > 0.0 && dist < slowing_radius {
            speed *= dist / slowing_radius;
        }
        scale(offset, speed / dist)
    };
    Ok(sub(desired, velocity))
}

/// Indices of `agents` ordered so earlier entries proceed first.
///
/// Priority is smaller distance to goal, then lexicographically smaller `id`.
/// Equal inputs always produce the same order.
pub fn yield_priorities(agents: &[Agent<'_>]) -> Result<Vec<usize>, String> {
    for (i, agent) in agents.iter().enumerate() {
        if agent.id.is_empty() {
            return Err(format!("agents[{i}].id must be non-empty"));
        }
        require_vec3(agent.position, &format!("agents[{i}].position"))?;
        require_vec3(agent.goal, &format!("agents[{i}].goal"))?;
    }

    let mut order: Vec<usize> = (0..agents.len()).collect();
    order.sort_by(|&a, &b| {
        let da = length(sub(agents[a].goal, agents[a].position));
        let db = length(sub(agents[b].goal, agents[b].position));
        da.total_cmp(&db)
            .then_with(|| agents[a].id.cmp(agents[b].id))
            .then_with(|| a.cmp(&b))
    });
    Ok(order)
}

/// Whether `self_agent` should yield to `other` at a convergence.
///
/// Equivalent to `other` appearing before `self_agent` in [`yield_priorities`].
pub fn yields_to(self_agent: Agent<'_>, other: Agent<'_>) -> Result<bool, String> {
    let order = yield_priorities(&[self_agent, other])?;
    Ok(order[0] == 1)
}

/// Detect being stuck from a recent position history and suggest recovery.
///
/// Requires at least two samples. Returns `None` when already inside
/// `stopping_radius`, when net progress toward `goal` exceeds
/// `progress_epsilon`, or when the agent moved farther than `progress_epsilon`.
/// Otherwise returns a unit sidestep to the right of the path to the goal
/// (or `+X` when the path is undefined).
pub fn stuck_recovery(
    positions: &[[f32; 3]],
    goal: [f32; 3],
    progress_epsilon: f32,
    stopping_radius: f32,
) -> Result<Option<RecoveryHint>, String> {
    require_vec3(goal, "goal")?;
    if !progress_epsilon.is_finite() || progress_epsilon < 0.0 {
        return Err("progress_epsilon must be finite and >= 0".into());
    }
    if !stopping_radius.is_finite() || stopping_radius < 0.0 {
        return Err("stopping_radius must be finite and >= 0".into());
    }
    if positions.len() < 2 {
        return Err("positions must contain at least two samples".into());
    }
    for (i, &p) in positions.iter().enumerate() {
        require_vec3(p, &format!("positions[{i}]"))?;
    }

    let first = positions[0];
    let last = *positions.last().unwrap();
    let dist_now = length(sub(goal, last));
    if dist_now <= stopping_radius {
        return Ok(None);
    }

    let dist_then = length(sub(goal, first));
    let progress = dist_then - dist_now;
    let drifted = length(sub(last, first));
    if progress > progress_epsilon || drifted > progress_epsilon {
        return Ok(None);
    }

    let to_goal = sub(goal, last);
    let forward_xz = [to_goal[0], 0.0, to_goal[2]];
    let direction = if length(forward_xz) > 1e-8 {
        let (_, right) = horizontal_basis(forward_xz)?;
        right
    } else {
        [1.0, 0.0, 0.0]
    };
    Ok(Some(RecoveryHint { direction }))
}

fn require_vec3(v: [f32; 3], label: &str) -> Result<(), String> {
    if v[0].is_finite() && v[1].is_finite() && v[2].is_finite() {
        Ok(())
    } else {
        Err(format!("{label} must be finite"))
    }
}

fn horizontal_basis(heading: [f32; 3]) -> Result<([f32; 3], [f32; 3]), String> {
    let flat = [heading[0], 0.0, heading[2]];
    let len = length(flat);
    if len <= 1e-8 {
        return Err("heading horizontal length must be > 0".into());
    }
    let forward = scale(flat, 1.0 / len);
    // Y-up right-handed: right = cross(up, forward) with up = (0,1,0)
    let right = [forward[2], 0.0, -forward[0]];
    Ok((forward, right))
}

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale(v: [f32; 3], s: f32) -> [f32; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}

fn length(v: [f32; 3]) -> f32 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_approx(actual: f32, expected: f32, tol: f32) {
        assert!(
            (actual - expected).abs() <= tol,
            "expected {expected} +/- {tol}, got {actual}"
        );
    }

    fn assert_vec3(actual: [f32; 3], expected: [f32; 3], tol: f32) {
        assert_approx(actual[0], expected[0], tol);
        assert_approx(actual[1], expected[1], tol);
        assert_approx(actual[2], expected[2], tol);
    }

    #[test]
    fn formation_slots_are_deterministic_v_behind_heading() {
        let leader = [0.0, 1.0, 0.0];
        let heading = [0.0, 0.0, 1.0];
        let a = formation_slots(leader, heading, 2.0, 3).unwrap();
        let b = formation_slots(leader, heading, 2.0, 3).unwrap();
        assert_eq!(a, b);
        // heading +Z → forward +Z, right +X; slot0 left-back, slot1 right-back
        assert_vec3(a[0], [-2.0, 1.0, -2.0], 1e-5);
        assert_vec3(a[1], [2.0, 1.0, -2.0], 1e-5);
        assert_vec3(a[2], [-4.0, 1.0, -4.0], 1e-5);
    }

    #[test]
    fn formation_rejects_zero_heading_and_bad_spacing() {
        assert!(formation_slots([0.0; 3], [0.0, 1.0, 0.0], 1.0, 1).is_err());
        assert!(formation_slots([0.0; 3], [1.0, 0.0, 0.0], 0.0, 1).is_err());
        assert!(formation_slots([0.0; 3], [f32::NAN, 0.0, 0.0], 1.0, 1).is_err());
    }

    #[test]
    fn arrival_slows_inside_radius_and_stops() {
        let steer = arrival(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 0.0],
            [10.0, 0.0, 0.0],
            4.0,
            8.0,
            0.5,
        )
        .unwrap();
        assert_vec3(steer, [4.0, 0.0, 0.0], 1e-5);

        let slow = arrival(
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 0.0],
            [4.0, 0.0, 0.0],
            4.0,
            8.0,
            0.5,
        )
        .unwrap();
        assert_vec3(slow, [2.0, 0.0, 0.0], 1e-5);

        let stop = arrival(
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.2, 0.0, 0.0],
            4.0,
            8.0,
            0.5,
        )
        .unwrap();
        assert_vec3(stop, [-1.0, 0.0, 0.0], 1e-5);
    }

    #[test]
    fn arrival_rejects_inverted_radii() {
        assert!(arrival([0.0; 3], [0.0; 3], [1.0, 0.0, 0.0], 1.0, 1.0, 2.0).is_err());
    }

    #[test]
    fn yield_priorities_prefer_closer_then_id() {
        let agents = [
            Agent {
                id: "b",
                position: [0.0, 0.0, 0.0],
                goal: [5.0, 0.0, 0.0],
            },
            Agent {
                id: "a",
                position: [0.0, 0.0, 0.0],
                goal: [5.0, 0.0, 0.0],
            },
            Agent {
                id: "c",
                position: [0.0, 0.0, 0.0],
                goal: [2.0, 0.0, 0.0],
            },
        ];
        assert_eq!(yield_priorities(&agents).unwrap(), vec![2, 1, 0]);
        assert!(yields_to(agents[0], agents[2]).unwrap());
        assert!(!yields_to(agents[2], agents[0]).unwrap());
    }

    #[test]
    fn stuck_recovery_sidesteps_when_progress_stalls() {
        let positions = [[0.0, 0.0, 0.0], [0.01, 0.0, 0.0], [0.02, 0.0, 0.0]];
        let hint = stuck_recovery(&positions, [10.0, 0.0, 0.0], 0.1, 0.5)
            .unwrap()
            .expect("stuck");
        // path +X → right is -Z
        assert_vec3(hint.direction, [0.0, 0.0, -1.0], 1e-5);

        let moving = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]];
        assert!(stuck_recovery(&moving, [10.0, 0.0, 0.0], 0.1, 0.5)
            .unwrap()
            .is_none());

        let arrived = [[9.8, 0.0, 0.0], [9.9, 0.0, 0.0]];
        assert!(stuck_recovery(&arrived, [10.0, 0.0, 0.0], 0.1, 0.5)
            .unwrap()
            .is_none());
    }
}
