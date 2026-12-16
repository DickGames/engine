//! Rider transition paths between a seat, water, and dock standing.
//! Hosts supply endpoints; curves are generic and carry no scene data.

use super::difference;

/// Shape of a rider boarding or leaving path.
#[derive(Clone, Copy, Debug)]
pub enum Kind {
    /// Seat to swim: rise, clear the hull, then submerge.
    Jump,
    /// Swim to seat: pull up on the side before bringing the legs aboard.
    Climb,
    /// Seat to dock standing, or the reverse, phased by relative height.
    Step,
}

/// Sample a transition at normalized time `t` (clamped). Endpoints are exact.
/// Components are world X, Y, Z and yaw in radians (shortest arc).
pub fn sample(kind: Kind, from: [f32; 4], to: [f32; 4], t: f32) -> [f32; 4] {
    let t = if t.is_finite() { t.clamp(0., 1.) } else { 0. };
    if t == 0. {
        return from;
    }
    if t == 1. {
        return to;
    }
    match kind {
        Kind::Jump => jump(from, to, t),
        Kind::Climb => {
            // Reach the rail, pull with the arms, then swing the feet over.
            // Turn into the seat only once the hands can release the rail.
            let horizontal = 0.23 * smooth(t / 0.3) + 0.77 * smooth((t - 0.41) / 0.52);
            let height = lerp(from[1], to[1], smooth((t - 0.10) / 0.62))
                + 0.15 * smooth((t - 0.49) / 0.21) * (1. - smooth((t - 0.72) / 0.28));
            [
                lerp(from[0], to[0], horizontal),
                height,
                lerp(from[2], to[2], horizontal),
                yaw_at(from[3], to[3], smooth((t - 0.65) / 0.35)),
            ]
        }
        Kind::Step => step(from, to, t),
    }
}

fn smooth(t: f32) -> f32 {
    let t = t.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

fn yaw_at(from: f32, to: f32, t: f32) -> f32 {
    from + difference(to, from) * t
}

/// Clearance above the higher endpoint, scaled only by span between ends.
fn clearance_y(from: [f32; 4], to: [f32; 4]) -> f32 {
    let hi = from[1].max(to[1]);
    let drop = (from[1] - to[1]).abs();
    let horiz = (to[0] - from[0]).hypot(to[2] - from[2]);
    hi + (drop * 0.35 + horiz * 0.2).max(drop * 0.2)
}

/// Rise over the seat, translate clear of the hull, then drop into the water.
fn jump(from: [f32; 4], to: [f32; 4], t: f32) -> [f32; 4] {
    let clear = clearance_y(from, to);
    // Short take-off, ballistic descent and water entry. Finish the
    // horizontal move before sinking to the swimming waterline.
    let xz_t = smooth((t - 0.06) / 0.81);
    let crest = 0.36;
    let y = if t < crest {
        clear - (clear - from[1]) * (1. - t / crest).powi(2)
    } else {
        clear - (clear - to[1]) * ((t - crest) / (1. - crest)).powi(2)
    };
    [
        lerp(from[0], to[0], xz_t),
        y,
        lerp(from[2], to[2], xz_t),
        yaw_at(from[3], to[3], smooth(t)),
    ]
}

/// Height-aware step: rise before travel when ascending, settle after when descending.
fn step(from: [f32; 4], to: [f32; 4], t: f32) -> [f32; 4] {
    let dy = to[1] - from[1];
    let s = smooth(t);
    let (xz_t, y_t) = if dy > 1e-4 {
        (
            smooth(((t - 0.28) / 0.72).clamp(0., 1.)),
            smooth((t / 0.48).clamp(0., 1.)),
        )
    } else if dy < -1e-4 {
        (
            smooth((t / 0.72).clamp(0., 1.)),
            smooth(((t - 0.52) / 0.48).clamp(0., 1.)),
        )
    } else {
        (s, s)
    };
    [
        lerp(from[0], to[0], xz_t),
        lerp(from[1], to[1], y_t),
        lerp(from[2], to[2], xz_t),
        yaw_at(from[3], to[3], s),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEAT: [f32; 4] = [0., 1.2, 0., 0.1];
    const SWIM: [f32; 4] = [2., -0.4, 0.5, 1.2];
    const DOCK: [f32; 4] = [1.5, 0.9, 0., -0.2];

    #[test]
    fn endpoints_exact_for_every_kind() {
        for kind in [Kind::Jump, Kind::Climb, Kind::Step] {
            let (a, b) = match kind {
                Kind::Jump => (SEAT, SWIM),
                Kind::Climb => (SWIM, SEAT),
                Kind::Step => (SEAT, DOCK),
            };
            assert_eq!(sample(kind, a, b, 0.), a);
            assert_eq!(sample(kind, a, b, 1.), b);
            assert_eq!(sample(kind, a, b, -1.), a);
            assert_eq!(sample(kind, a, b, 2.), b);
        }
    }

    #[test]
    fn jump_rises_then_clears_hull_then_submerges() {
        let early = sample(Kind::Jump, SEAT, SWIM, 0.12);
        assert!(early[0] < 0.1);
        assert!(early[1] > SEAT[1]);

        let mid = sample(Kind::Jump, SEAT, SWIM, 0.5);
        let clear = clearance_y(SEAT, SWIM);
        assert!(mid[1] < clear && mid[1] > early[1]);
        assert!(mid[1] > SEAT[1].max(SWIM[1]));
        assert!(mid[0] > SEAT[0] && mid[0] < SWIM[0]);

        let late = sample(Kind::Jump, SEAT, SWIM, 0.9);
        assert!((late[0] - SWIM[0]).abs() < 1e-4 && (late[2] - SWIM[2]).abs() < 1e-4);
        assert!(late[1] < SEAT[1] && late[1] > SWIM[1]);
    }

    #[test]
    fn climb_pulls_before_crossing_and_turns_after_release() {
        let early = sample(Kind::Climb, SWIM, SEAT, 0.20);
        assert!(early[0] < SWIM[0] && early[1] < SWIM[1] + 0.15);
        let lift = sample(Kind::Climb, SWIM, SEAT, 0.6);
        assert_eq!(lift[3], SWIM[3]);
        assert!(lift[0] > 1. && lift[1] > SEAT[1] - 0.1);
        let crest = sample(Kind::Climb, SWIM, SEAT, 0.72);
        assert!(crest[1] > SEAT[1] && crest[1] <= SEAT[1] + 0.16);
    }

    #[test]
    fn step_uses_heights_both_ways() {
        let up = sample(Kind::Step, DOCK, SEAT, 0.2);
        let horiz = (up[0] - DOCK[0]).hypot(up[2] - DOCK[2]);
        let full = (SEAT[0] - DOCK[0]).hypot(SEAT[2] - DOCK[2]);
        assert!(up[1] > DOCK[1]);
        assert!(horiz < full * 0.15);

        let down = sample(Kind::Step, SEAT, DOCK, 0.35);
        let dropped = SEAT[1] - down[1];
        let traveled = (down[0] - SEAT[0]).hypot(down[2] - SEAT[2]);
        assert!(traveled > full * 0.3);
        assert!(dropped < (SEAT[1] - DOCK[1]) * 0.15);
    }

    #[test]
    fn yaw_takes_shortest_arc() {
        let from = [0., 0., 0., 3.0];
        let to = [1., 0., 0., -3.0];
        let mid = sample(Kind::Step, from, to, 0.5);
        assert!(difference(mid[3], from[3]).abs() < 1.);
        assert!((mid[3] - (from[3] + difference(to[3], from[3]) * smooth(0.5))).abs() < 1e-5);
    }
}
