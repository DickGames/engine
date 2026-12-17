//! Deterministic 3D two-bone inverse kinematics and masked positional layer blending.

/// Solved 3D two-bone chain pose.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    /// World-space elbow (mid-joint) position.
    pub elbow: [f32; 3],
    /// World-space hand (end-effector) position.
    pub hand: [f32; 3],
    /// Whether `goal` lies within the reachable `[|upper - lower|, upper + lower]` shell.
    pub reached: bool,
}

/// Solve a 3D two-bone IK chain from `root` toward `goal` with bend hint `pole`.
///
/// Preserves exact `upper` and `lower` bone lengths across straight, unreachable,
/// `goal == root`, and collinear-pole configurations. Returns an error if any
/// input is non-finite or if `upper` or `lower` is not strictly positive.
pub fn solve(
    root: [f32; 3],
    goal: [f32; 3],
    pole: [f32; 3],
    upper: f32,
    lower: f32,
) -> Result<Pose, String> {
    if !is_finite_vec3(root) {
        return Err("root must be finite".into());
    }
    if !is_finite_vec3(goal) {
        return Err("goal must be finite".into());
    }
    if !is_finite_vec3(pole) {
        return Err("pole must be finite".into());
    }
    if !upper.is_finite() || upper <= 0.0 {
        return Err("upper length must be finite and > 0".into());
    }
    if !lower.is_finite() || lower <= 0.0 {
        return Err("lower length must be finite and > 0".into());
    }

    let r = to_f64(root);
    let g = to_f64(goal);
    let p = to_f64(pole);
    let u = f64::from(upper);
    let l = f64::from(lower);
    let max_reach = u + l;
    let min_reach = (u - l).abs();
    let reach_tol = 1e-5 * max_reach.max(1.0);
    let zero_tol = 1e-12 * max_reach.max(1.0);

    let to_goal = sub(g, r);
    let dist = len(to_goal);

    if dist <= zero_tol {
        let to_pole = sub(p, r);
        let pole_len = len(to_pole);
        let bend = if pole_len > zero_tol {
            scale(to_pole, 1.0 / pole_len)
        } else {
            [0.0, 1.0, 0.0]
        };
        let (elbow, hand) = if u >= l {
            (add(r, scale(bend, u)), add(r, scale(bend, u - l)))
        } else {
            (add(r, scale(bend, -u)), add(r, scale(bend, l - u)))
        };
        return Ok(Pose {
            elbow: to_f32(elbow),
            hand: to_f32(hand),
            reached: min_reach <= reach_tol,
        });
    }

    let dir = scale(to_goal, 1.0 / dist);

    if dist >= max_reach {
        let elbow = add(r, scale(dir, u));
        let hand = add(r, scale(dir, max_reach));
        return Ok(Pose {
            elbow: to_f32(elbow),
            hand: to_f32(hand),
            reached: (dist - max_reach) <= reach_tol,
        });
    }

    if dist <= min_reach {
        let elbow = if u >= l {
            add(r, scale(dir, u))
        } else {
            add(r, scale(dir, -u))
        };
        let hand = add(r, scale(dir, min_reach));
        return Ok(Pose {
            elbow: to_f32(elbow),
            hand: to_f32(hand),
            reached: (min_reach - dist) <= reach_tol,
        });
    }

    let to_pole = sub(p, r);
    let proj = sub(to_pole, scale(dir, dot(to_pole, dir)));
    let proj_len = len(proj);
    let bend = if proj_len > zero_tol {
        scale(proj, 1.0 / proj_len)
    } else {
        fallback_perp(dir)
    };

    let along = (u * u + dist * dist - l * l) / (2.0 * dist);
    let perp = (u * u - along * along).max(0.0).sqrt();
    let elbow = add(add(r, scale(dir, along)), scale(bend, perp));

    Ok(Pose {
        elbow: to_f32(elbow),
        hand: goal,
        reached: true,
    })
}

/// Blend `layer` joint positions over `base` using per-joint `mask` weights scaled by `weight`.
///
/// Designed for upper-body positional animation layers: joints with `mask[i] == 0.0` keep
/// their exact `base` position, while masked joints linearly interpolate toward `layer` by
/// `mask[i] * weight`. Returns an error if slice lengths differ, if `weight` or any mask
/// weight is outside `0.0..=1.0`, or if any coordinate is non-finite.
pub fn blend_masked(
    base: &[[f32; 3]],
    layer: &[[f32; 3]],
    mask: &[f32],
    weight: f32,
) -> Result<Vec<[f32; 3]>, String> {
    if base.len() != layer.len() || base.len() != mask.len() {
        return Err("base, layer, and mask lengths must match".into());
    }
    if !weight.is_finite() || !(0.0..=1.0).contains(&weight) {
        return Err("weight must be finite and in 0..=1".into());
    }

    let mut out = Vec::with_capacity(base.len());
    for (i, ((&b, &l), &m)) in base.iter().zip(layer.iter()).zip(mask.iter()).enumerate() {
        if !m.is_finite() || !(0.0..=1.0).contains(&m) {
            return Err(format!("mask[{i}] must be finite and in 0..=1"));
        }
        if !is_finite_vec3(b) {
            return Err(format!("base[{i}] must be finite"));
        }
        if !is_finite_vec3(l) {
            return Err(format!("layer[{i}] must be finite"));
        }

        let t = m * weight;
        let pos = if t == 0.0 {
            b
        } else if t == 1.0 {
            l
        } else {
            [
                b[0] + (l[0] - b[0]) * t,
                b[1] + (l[1] - b[1]) * t,
                b[2] + (l[2] - b[2]) * t,
            ]
        };
        out.push(pos);
    }
    Ok(out)
}

fn is_finite_vec3(v: [f32; 3]) -> bool {
    v[0].is_finite() && v[1].is_finite() && v[2].is_finite()
}

fn to_f64(v: [f32; 3]) -> [f64; 3] {
    [f64::from(v[0]), f64::from(v[1]), f64::from(v[2])]
}

fn to_f32(v: [f64; 3]) -> [f32; 3] {
    [v[0] as f32, v[1] as f32, v[2] as f32]
}

fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale(v: [f64; 3], s: f64) -> [f64; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn len(v: [f64; 3]) -> f64 {
    dot(v, v).sqrt()
}

fn fallback_perp(dir: [f64; 3]) -> [f64; 3] {
    let reference = if dir[1].abs() < 0.9 {
        [0.0, 1.0, 0.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let proj = sub(reference, scale(dir, dot(reference, dir)));
    scale(proj, 1.0 / len(proj))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
        let dx = a[0] - b[0];
        let dy = a[1] - b[1];
        let dz = a[2] - b[2];
        (dx * dx + dy * dy + dz * dz).sqrt()
    }

    fn assert_approx(actual: f32, expected: f32, tol: f32) {
        assert!(
            (actual - expected).abs() <= tol,
            "expected {expected} +/- {tol}, got {actual}"
        );
    }

    fn assert_vec3_approx(actual: [f32; 3], expected: [f32; 3], tol: f32) {
        assert_approx(actual[0], expected[0], tol);
        assert_approx(actual[1], expected[1], tol);
        assert_approx(actual[2], expected[2], tol);
    }

    fn assert_bone_lengths(root: [f32; 3], pose: Pose, upper: f32, lower: f32) {
        assert_approx(dist(root, pose.elbow), upper, 1e-4);
        assert_approx(dist(pose.elbow, pose.hand), lower, 1e-4);
    }

    #[test]
    fn solves_general_3d_pose_with_fixed_lengths_and_pole_direction() {
        let root = [1.0, 2.0, -0.5];
        let goal = [2.5, 2.5, 0.5];
        let pole = [1.5, 5.0, -0.5];
        let upper = 1.5;
        let lower = 1.0;

        let pose = solve(root, goal, pole, upper, lower).unwrap();
        assert!(pose.reached);
        assert_vec3_approx(pose.hand, goal, 1e-5);
        assert_bone_lengths(root, pose, upper, lower);
        assert!(pose.elbow[1] > root[1]);
    }

    #[test]
    fn handles_straight_and_unreachable_far() {
        let root = [0.0, 0.0, 0.0];
        let pole = [0.0, 1.0, 0.0];

        let straight = solve(root, [2.5, 0.0, 0.0], pole, 1.5, 1.0).unwrap();
        assert!(straight.reached);
        assert_vec3_approx(straight.elbow, [1.5, 0.0, 0.0], 1e-5);
        assert_vec3_approx(straight.hand, [2.5, 0.0, 0.0], 1e-5);
        assert_bone_lengths(root, straight, 1.5, 1.0);

        let far = solve(root, [6.0, 0.0, 0.0], pole, 1.5, 1.0).unwrap();
        assert!(!far.reached);
        assert_vec3_approx(far.elbow, [1.5, 0.0, 0.0], 1e-5);
        assert_vec3_approx(far.hand, [2.5, 0.0, 0.0], 1e-5);
        assert_bone_lengths(root, far, 1.5, 1.0);
    }

    #[test]
    fn handles_folded_and_unreachable_near() {
        let root = [0.0, 0.0, 0.0];
        let pole = [0.0, 1.0, 0.0];

        let exact_upper_longer = solve(root, [0.5, 0.0, 0.0], pole, 1.5, 1.0).unwrap();
        assert!(exact_upper_longer.reached);
        assert_vec3_approx(exact_upper_longer.hand, [0.5, 0.0, 0.0], 1e-5);
        assert_bone_lengths(root, exact_upper_longer, 1.5, 1.0);

        let near_upper_longer = solve(root, [0.1, 0.0, 0.0], pole, 1.5, 1.0).unwrap();
        assert!(!near_upper_longer.reached);
        assert_vec3_approx(near_upper_longer.hand, [0.5, 0.0, 0.0], 1e-5);
        assert_bone_lengths(root, near_upper_longer, 1.5, 1.0);

        let near_lower_longer = solve(root, [0.1, 0.0, 0.0], pole, 1.0, 1.5).unwrap();
        assert!(!near_lower_longer.reached);
        assert_vec3_approx(near_lower_longer.elbow, [-1.0, 0.0, 0.0], 1e-5);
        assert_vec3_approx(near_lower_longer.hand, [0.5, 0.0, 0.0], 1e-5);
        assert_bone_lengths(root, near_lower_longer, 1.0, 1.5);
    }

    #[test]
    fn handles_target_equal_root() {
        let root = [1.0, -1.0, 2.0];
        let pole = [1.0, 2.0, 2.0];

        let equal = solve(root, root, pole, 1.2, 1.2).unwrap();
        assert!(equal.reached);
        assert_vec3_approx(equal.elbow, [1.0, 0.2, 2.0], 1e-5);
        assert_vec3_approx(equal.hand, root, 1e-5);
        assert_bone_lengths(root, equal, 1.2, 1.2);

        let unequal = solve(root, root, pole, 1.5, 0.5).unwrap();
        assert!(!unequal.reached);
        assert_bone_lengths(root, unequal, 1.5, 0.5);
        assert_approx(dist(root, unequal.hand), 1.0, 1e-5);

        let degenerate_pole = solve(root, root, root, 1.0, 1.0).unwrap();
        assert!(degenerate_pole.reached);
        assert_bone_lengths(root, degenerate_pole, 1.0, 1.0);
        assert_eq!(degenerate_pole, solve(root, root, root, 1.0, 1.0).unwrap());
    }

    #[test]
    fn handles_collinear_pole_deterministically() {
        let root = [0.0, 0.0, 0.0];
        let goal_x = [1.0, 0.0, 0.0];
        let pole_x = [3.0, 0.0, 0.0];

        let a = solve(root, goal_x, pole_x, 1.0, 1.0).unwrap();
        let b = solve(root, goal_x, pole_x, 1.0, 1.0).unwrap();
        assert_eq!(a, b);
        assert!(a.reached);
        assert_vec3_approx(a.hand, goal_x, 1e-5);
        assert_bone_lengths(root, a, 1.0, 1.0);

        let goal_y = [0.0, 1.0, 0.0];
        let pole_y = [0.0, -2.0, 0.0];
        let c = solve(root, goal_y, pole_y, 1.0, 1.0).unwrap();
        assert!(c.reached);
        assert_vec3_approx(c.hand, goal_y, 1e-5);
        assert_bone_lengths(root, c, 1.0, 1.0);
    }

    #[test]
    fn solve_rejects_invalid_inputs() {
        let z = [0.0, 0.0, 0.0];
        let g = [1.0, 0.0, 0.0];
        let p = [0.0, 1.0, 0.0];

        assert!(solve([f32::NAN, 0.0, 0.0], g, p, 1.0, 1.0).is_err());
        assert!(solve(z, [f32::INFINITY, 0.0, 0.0], p, 1.0, 1.0).is_err());
        assert!(solve(z, g, [0.0, f32::NEG_INFINITY, 0.0], 1.0, 1.0).is_err());
        assert!(solve(z, g, p, 0.0, 1.0).is_err());
        assert!(solve(z, g, p, -1.0, 1.0).is_err());
        assert!(solve(z, g, p, f32::NAN, 1.0).is_err());
        assert!(solve(z, g, p, 1.0, 0.0).is_err());
        assert!(solve(z, g, p, 1.0, -0.5).is_err());
        assert!(solve(z, g, p, 1.0, f32::INFINITY).is_err());
    }

    #[test]
    fn blend_masked_blends_upper_body_and_preserves_lower_body() {
        let base = [[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [1.0, 2.0, 0.0]];
        let layer = [[9.0, 9.0, 9.0], [0.0, 3.0, 0.0], [3.0, 4.0, 2.0]];
        let mask = [0.0, 0.5, 1.0];

        let full = blend_masked(&base, &layer, &mask, 1.0).unwrap();
        assert_eq!(full[0], base[0]);
        assert_vec3_approx(full[1], [0.0, 2.0, 0.0], 1e-6);
        assert_eq!(full[2], layer[2]);

        let half = blend_masked(&base, &layer, &mask, 0.5).unwrap();
        assert_eq!(half[0], base[0]);
        assert_vec3_approx(half[1], [0.0, 1.5, 0.0], 1e-6);
        assert_vec3_approx(half[2], [2.0, 3.0, 1.0], 1e-6);

        let zero = blend_masked(&base, &layer, &mask, 0.0).unwrap();
        assert_eq!(zero, base);

        let empty = blend_masked(&[], &[], &[], 0.5).unwrap();
        assert!(empty.is_empty());
    }

    #[test]
    fn blend_masked_rejects_invalid_inputs() {
        let base = [[0.0, 0.0, 0.0]];
        let layer = [[1.0, 1.0, 1.0]];
        let mask = [1.0];

        assert!(blend_masked(&base, &[], &mask, 0.5).is_err());
        assert!(blend_masked(&base, &layer, &[], 0.5).is_err());
        assert!(blend_masked(&base, &layer, &mask, -0.1).is_err());
        assert!(blend_masked(&base, &layer, &mask, 1.1).is_err());
        assert!(blend_masked(&base, &layer, &mask, f32::NAN).is_err());
        assert!(blend_masked(&base, &layer, &[-0.1], 0.5).is_err());
        assert!(blend_masked(&base, &layer, &[1.5], 0.5).is_err());
        assert!(blend_masked(&base, &layer, &[f32::NAN], 0.5).is_err());
        assert!(blend_masked(&[[f32::NAN, 0.0, 0.0]], &layer, &mask, 0.5).is_err());
        assert!(blend_masked(&base, &[[0.0, f32::INFINITY, 0.0]], &mask, 0.5).is_err());
    }
}
