//! Constrain combined rowing effort by wet blade fraction and static-support push.
//! Map-agnostic: the host supplies availability and confirmed push flags.

/// Small drive added on a side only when `push` is set and the driver has input.
const PUSH: f32 = 0.18;

/// Constrain `[surge, turn]` from [`super::rowing::Rowing::pull`].
///
/// Side drives are `left = surge - turn`, `right = surge + turn`.
/// `available` is each blade's wet usable fraction in `0..1`.
/// `push` is true only for a confirmed static-support push from rest in the
/// requested direction — never inferred from jamming or dry blades alone.
pub fn constrained(
    force: [f32; 2],
    available: [f32; 2],
    push: [bool; 2],
    thrust: f32,
    steer: f32,
) -> [f32; 2] {
    let a = [available[0].clamp(0., 1.), available[1].clamp(0., 1.)];
    if a == [1.; 2] && (!push.contains(&true) || (thrust == 0. && steer == 0.)) {
        return force;
    }
    let mut left = (force[0] - force[1]) * a[0];
    let mut right = (force[0] + force[1]) * a[1];
    temper(&mut left, &mut right, a, steer);
    let input = thrust.abs().max(steer.abs()) > 1e-4;
    if input {
        let want = [
            (thrust - steer).clamp(-1., 1.),
            (thrust + steer).clamp(-1., 1.),
        ];
        if push[0] && want[0].abs() > 1e-4 {
            left += PUSH * want[0];
        }
        if push[1] && want[1].abs() > 1e-4 {
            right += PUSH * want[1];
        }
    }
    [0.5 * (left + right), 0.5 * (right - left)]
}

/// Limit yaw into the more-blocked side for forward and reverse, while keeping
/// commanded steering away — including reverse on the free wet blade.
fn temper(left: &mut f32, right: &mut f32, a: [f32; 2], steer: f32) {
    // Positive turn (right > left) yaws toward +X / left.
    if a[0] + 1e-6 < a[1] && *right > *left && steer <= 1e-4 && *right > 0. {
        let t = a[0] / a[1];
        *right *= 0.16 + 0.84 * t;
    }
    if a[1] + 1e-6 < a[0] && *left > *right && steer >= -1e-4 && *left > 0. {
        let t = a[1] / a[0];
        *left *= 0.16 + 0.84 * t;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neutral_is_zero() {
        assert_eq!(
            constrained([0., 0.], [1., 1.], [false; 2], 0., 0.),
            [0., 0.]
        );
        assert_eq!(
            constrained([0.5, 0.2], [1., 1.], [true; 2], 0., 0.),
            [0.5, 0.2]
        );
    }

    #[test]
    fn signs_match_surge_and_steer() {
        let forward = constrained([0.8, 0.], [1., 1.], [false; 2], 1., 0.);
        assert!(forward[0] > 0. && forward[1].abs() < 1e-5);
        let left_turn = constrained([0., 0.6], [1., 1.], [false; 2], 0., 1.);
        assert!(left_turn[0].abs() < 1e-5 && left_turn[1] > 0.);
        let right_turn = constrained([0., -0.6], [1., 1.], [false; 2], 0., -1.);
        assert!(right_turn[0].abs() < 1e-5 && right_turn[1] < 0.);
    }

    #[test]
    fn both_blocked_kills_blade_thrust() {
        let f = constrained([0.9, 0.4], [0., 0.], [false; 2], 1., 0.5);
        assert_eq!(f, [0., 0.]);
        // Jammed dry blades do not invent thrust; push flags false → still zero.
        let jammed = constrained([1., 0.], [0., 0.], [false; 2], 1., 0.);
        assert_eq!(jammed, [0., 0.]);
    }

    #[test]
    fn reverse_keeps_sign_and_tempers_into_block() {
        let rev = constrained([-0.7, 0.], [1., 1.], [false; 2], -1., 0.);
        assert!(rev[0] < 0. && rev[1].abs() < 1e-5);
        // Left dry, forward on right alone would yaw into left — reduce effort.
        let into = constrained([0.8, 0.], [0., 1.], [false; 2], 1., 0.);
        assert!(into[0] > 0. && into[1] < 0.08);
        // Steer away: free wet right may reverse; negative turn retained.
        let away = constrained([0., -0.5], [0., 1.], [false; 2], 0., -1.);
        assert!(away[1] < 0.);
    }

    #[test]
    fn push_only_with_input_and_flag() {
        assert_eq!(constrained([0., 0.], [0., 0.], [true; 2], 0., 0.), [0., 0.]);
        let p = constrained([0., 0.], [0., 0.], [true, false], 1., 0.);
        assert!(p[0] > 0. && p[0] <= PUSH + 1e-5);
        let none = constrained([0., 0.], [0., 0.], [false; 2], 1., 0.);
        assert_eq!(none, [0., 0.]);
    }
}
