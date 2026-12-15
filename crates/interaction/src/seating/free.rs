//! Generic ledge sit probe. Std only; host supplies height samples and clearance.

/// Max horizontal search from feet to the free lip.
const REACH: f32 = 0.60;
/// Sit point inset from the lip toward the platform.
const HIP_INSET: f32 = 0.22;
/// Required solid pad on the upper surface (lateral × inward).
const SUPPORT_WIDTH: f32 = 0.50;
const SUPPORT_DEPTH: f32 = 0.40;
/// Minimum abrupt drop past the lip.
const MIN_DROP: f32 = 0.40;
/// Walkable height match tolerance.
const Y_TOL: f32 = 0.05;

const STAND_R: f32 = 0.20;
const STAND_H: f32 = 1.60;
const LEG_R: f32 = 0.12;
const LEG_H: f32 = 0.50;
const HEAD_R: f32 = 0.18;
const HEAD_H: f32 = 1.00;

/// Probe a sit pose on a free ledge from a safe upper platform.
///
/// `feet` lie on walkable top; `yaw` is `atan2(dx, dz)` facing preference.
/// `sample` returns actual walkable Y (`None` = blocked/unknown — never an open drop).
/// `clear(base, radius, height)` tests standing and leg volumes.
///
/// Searches edge orientations within [`REACH`], preferring `yaw`, then diagonals.
/// On success: `center` on seat top, `yaw` outward over the drop, `approach` = `feet`.
pub fn ledge(
    feet: [f32; 3],
    yaw: f32,
    mut sample: impl FnMut([f32; 2]) -> Option<f32>,
    mut clear: impl FnMut([f32; 3], f32, f32) -> bool,
) -> Option<super::EdgeSeat> {
    if !finite3(feet) || !yaw.is_finite() {
        return None;
    }
    let top = sample([feet[0], feet[2]])?;
    if !top.is_finite() || (top - feet[1]).abs() > Y_TOL {
        return None;
    }

    // Coarse headings first (yaw, ±45…), then half-steps for diagonals/corners.
    const COARSE: &[f32] = &[
        0.,
        std::f32::consts::FRAC_PI_4,
        -std::f32::consts::FRAC_PI_4,
        std::f32::consts::FRAC_PI_2,
        -std::f32::consts::FRAC_PI_2,
        3. * std::f32::consts::FRAC_PI_4,
        -3. * std::f32::consts::FRAC_PI_4,
        std::f32::consts::PI,
    ];
    const FINE: &[f32] = &[
        std::f32::consts::FRAC_PI_8,
        -std::f32::consts::FRAC_PI_8,
        3. * std::f32::consts::FRAC_PI_8,
        -3. * std::f32::consts::FRAC_PI_8,
        5. * std::f32::consts::FRAC_PI_8,
        -5. * std::f32::consts::FRAC_PI_8,
        7. * std::f32::consts::FRAC_PI_8,
        -7. * std::f32::consts::FRAC_PI_8,
    ];

    for offsets in [COARSE, FINE] {
        for &off in offsets {
            let out_yaw = yaw + off;
            let (s, c) = out_yaw.sin_cos();
            let outward = [s, c];
            let right = [c, -s];
            let Some(lip_d) = find_lip(feet, top, outward, &mut sample) else {
                continue;
            };
            let lip = [feet[0] + outward[0] * lip_d, feet[2] + outward[1] * lip_d];
            // Two lateral probes recover the surface normal independently of
            // view angle. A coarse heading alone fails on oblique cliffs.
            let mut crossing = |w: f32| {
                let p = [lip[0] + w * right[0], top, lip[1] + w * right[1]];
                let h = sample([p[0] - 0.14 * s, p[2] - 0.14 * c])?;
                let low = sample([p[0] + 0.14 * s, p[2] + 0.14 * c])?;
                if (h - top).abs() > Y_TOL || top - low < MIN_DROP {
                    return None;
                }
                refine_lip(p, top, outward, -0.14, 0.14, &mut sample)
            };
            let (Some(l), Some(r)) = (crossing(-0.19), crossing(0.19)) else {
                continue;
            };
            let out_yaw = out_yaw - (r - l).atan2(0.38);
            let (sn, cs) = out_yaw.sin_cos();
            let outward = [sn, cs];
            let right = [cs, -sn];
            if !support_ok(lip, top, outward, right, &mut sample) {
                continue;
            }
            let center = [
                lip[0] - outward[0] * HIP_INSET,
                top,
                lip[1] - outward[1] * HIP_INSET,
            ];
            if !finite3(center) {
                continue;
            }
            if !volumes_clear(feet, center, lip, top, outward, right, &mut clear) {
                continue;
            }
            return Some(super::EdgeSeat {
                center,
                yaw: out_yaw,
                approach: feet,
            });
        }
    }
    None
}

/// Walk outward in coarse steps; refine the last solid → drop transition.
/// Intermediate heights (ramps/stairs) and `None` past the lip reject the ray.
fn find_lip(
    feet: [f32; 3],
    top: f32,
    outward: [f32; 2],
    sample: &mut impl FnMut([f32; 2]) -> Option<f32>,
) -> Option<f32> {
    const STEP: f32 = 0.10;
    let mut last_solid = 0.;
    let mut d = STEP;
    while d <= REACH + 1e-4 {
        let p = [feet[0] + outward[0] * d, feet[2] + outward[1] * d];
        match sample(p) {
            None => return None,
            Some(y) if !y.is_finite() => return None,
            Some(y) if (y - top).abs() <= Y_TOL => last_solid = d,
            Some(y) if top - y >= MIN_DROP => {
                return refine_lip(feet, top, outward, last_solid, d, sample);
            }
            Some(_) => return None, // ramp / stair / partial step
        }
        d += STEP;
    }
    None
}

fn refine_lip(
    feet: [f32; 3],
    top: f32,
    outward: [f32; 2],
    mut lo: f32,
    mut hi: f32,
    sample: &mut impl FnMut([f32; 2]) -> Option<f32>,
) -> Option<f32> {
    for _ in 0..8 {
        let mid = (lo + hi) * 0.5;
        let p = [feet[0] + outward[0] * mid, feet[2] + outward[1] * mid];
        match sample(p) {
            Some(y) if (y - top).abs() <= Y_TOL => lo = mid,
            Some(y) if top - y >= MIN_DROP => hi = mid,
            _ => return None,
        }
    }
    (lo <= REACH + 1e-4).then_some(lo)
}

fn support_ok(
    lip: [f32; 2],
    top: f32,
    outward: [f32; 2],
    right: [f32; 2],
    sample: &mut impl FnMut([f32; 2]) -> Option<f32>,
) -> bool {
    const ND: i32 = 4;
    const NW: i32 = 4;
    for di in 0..=ND {
        let depth = (SUPPORT_DEPTH * di as f32 / ND as f32).max(0.02);
        for wi in 0..=NW {
            let lat = SUPPORT_WIDTH * (wi as f32 / NW as f32 - 0.5);
            let p = [
                lip[0] - outward[0] * depth + right[0] * lat,
                lip[1] - outward[1] * depth + right[1] * lat,
            ];
            match sample(p) {
                Some(y) if (y - top).abs() <= Y_TOL => {}
                _ => return false,
            }
        }
    }
    // Open drop just past the lip — `None` must not count.
    let past = [lip[0] + outward[0] * 0.08, lip[1] + outward[1] * 0.08];
    match sample(past) {
        Some(y) if top - y >= MIN_DROP => true,
        _ => false,
    }
}

fn volumes_clear(
    feet: [f32; 3],
    center: [f32; 3],
    lip: [f32; 2],
    top: f32,
    outward: [f32; 2],
    right: [f32; 2],
    clear: &mut impl FnMut([f32; 3], f32, f32) -> bool,
) -> bool {
    if !clear(feet, STAND_R, STAND_H) {
        return false;
    }
    let span = SUPPORT_WIDTH * 0.35;
    for side in [-1.0_f32, 1.0] {
        let base = [
            lip[0] + outward[0] * 0.155 + right[0] * side * span,
            top - 0.39,
            lip[1] + outward[1] * 0.155 + right[1] * side * span,
        ];
        if !clear(base, LEG_R, LEG_H) {
            return false;
        }
    }
    clear([center[0], center[1], center[2]], HEAD_R, HEAD_H)
}

fn finite3(p: [f32; 3]) -> bool {
    p.iter().all(|v| v.is_finite())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Axis-aligned upper deck: solid for |x|<=hx and z in [z0, z1] at `top`, else `low`.
    fn deck(hx: f32, z0: f32, z1: f32, top: f32, low: f32) -> impl FnMut([f32; 2]) -> Option<f32> {
        move |[x, z]| {
            if x.abs() <= hx && z >= z0 && z <= z1 {
                Some(top)
            } else {
                Some(low)
            }
        }
    }

    fn open_clear() -> impl FnMut([f32; 3], f32, f32) -> bool {
        |_, _, _| true
    }

    #[test]
    fn sits_on_forward_ledge_preferring_yaw() {
        let feet = [0., 2., 0.];
        let yaw = 0.; // +Z
        let seat = ledge(feet, yaw, deck(2., -2., 0.45, 2., 0.5), open_clear()).unwrap();
        assert!((seat.approach[0] - feet[0]).abs() < 1e-5);
        assert!((seat.approach[2] - feet[2]).abs() < 1e-5);
        assert!((seat.center[1] - 2.).abs() < Y_TOL);
        assert!(seat.center[2] > feet[2]);
        assert!(seat.yaw.sin().abs() < 0.35); // near +Z
        assert!(seat.yaw.cos() > 0.8);
    }

    #[test]
    fn finds_side_edge_when_yaw_blocked() {
        // Deck ends at +X; facing +Z has no drop nearby.
        let feet = [0., 1., 0.];
        let seat = ledge(feet, 0., deck(0.35, -2., 2., 1., 0.), open_clear()).unwrap();
        assert!(seat.yaw.sin().abs() > 0.7); // ±X
        assert!((seat.center[1] - 1.).abs() < Y_TOL);
    }

    #[test]
    fn diagonal_edge() {
        // Half-plane x+z <= 0.5 — free lip faces +X/+Z.
        let feet = [0., 1.5, 0.];
        let mut sample = |[x, z]: [f32; 2]| {
            if x + z <= 0.5 {
                Some(1.5)
            } else {
                Some(0.2)
            }
        };
        let seat = ledge(feet, std::f32::consts::FRAC_PI_4, &mut sample, open_clear()).unwrap();
        assert!(seat.yaw.sin() > 0.2 && seat.yaw.cos() > 0.2);
        assert!((seat.center[1] - 1.5).abs() < Y_TOL);
    }

    #[test]
    fn rejects_none_as_open_drop() {
        let feet = [0., 1., 0.];
        let mut sample = |[x, z]: [f32; 2]| {
            if z <= 0.3 && x.abs() <= 2. {
                Some(1.)
            } else {
                None
            }
        };
        assert!(ledge(feet, 0., &mut sample, open_clear()).is_none());
    }

    #[test]
    fn rejects_shallow_drop_ramp_and_stairs() {
        let feet = [0., 1., 0.];
        // Shallow drop < 0.4
        assert!(ledge(feet, 0., deck(2., -2., 0.4, 1., 0.75), open_clear()).is_none());
        // Continuous ramp
        let mut ramp = |[x, z]: [f32; 2]| {
            let _ = x;
            Some(1. - z.max(0.) * 0.5)
        };
        assert!(ledge(feet, 0., &mut ramp, open_clear()).is_none());
        // Stair steps with intermediate landings
        let mut stairs = |[x, z]: [f32; 2]| {
            let _ = x;
            Some(if z < 0.2 {
                1.
            } else if z < 0.35 {
                0.85
            } else if z < 0.5 {
                0.7
            } else {
                0.2
            })
        };
        assert!(ledge(feet, 0., &mut stairs, open_clear()).is_none());
    }

    #[test]
    fn rejects_narrow_corner_without_support_width() {
        // Thin strip — cannot fit 0.5m seat width.
        let feet = [0., 1., 0.];
        let mut sample = |[x, z]: [f32; 2]| {
            if x.abs() <= 0.12 && z <= 0.45 && z >= -1. {
                Some(1.)
            } else {
                Some(0.)
            }
        };
        assert!(ledge(feet, 0., &mut sample, open_clear()).is_none());
    }

    #[test]
    fn rejects_blocked_standing_or_legs() {
        let feet = [0., 2., 0.];
        let sample = deck(2., -2., 0.45, 2., 0.5);
        let mut block_stand = |p: [f32; 3], _, _| (p[0] - feet[0]).hypot(p[2] - feet[2]) > 0.05;
        assert!(ledge(feet, 0., sample, &mut block_stand).is_none());

        let sample = deck(2., -2., 0.45, 2., 0.5);
        // Standing/head use tall volumes; reject short leg capsules.
        let mut block_legs = |_: [f32; 3], _, h: f32| h > 0.8;
        assert!(ledge(feet, 0., sample, &mut block_legs).is_none());
    }

    #[test]
    fn rejects_non_finite_and_mismatched_feet() {
        assert!(ledge(
            [f32::NAN, 1., 0.],
            0.,
            deck(1., -1., 1., 1., 0.),
            open_clear()
        )
        .is_none());
        assert!(ledge(
            [0., 1., 0.],
            f32::INFINITY,
            deck(1., -1., 1., 1., 0.),
            open_clear()
        )
        .is_none());
        // Sampled top disagrees with feet.y
        let mut bad = |[x, z]: [f32; 2]| {
            let _ = (x, z);
            Some(3.)
        };
        assert!(ledge([0., 1., 0.], 0., &mut bad, open_clear()).is_none());
    }

    #[test]
    fn approach_is_original_feet_and_center_inset() {
        let feet = [0.1, 2., -0.05];
        let seat = ledge(feet, 0., deck(2., -2., 0.5, 2., 0.4), open_clear()).unwrap();
        assert_eq!(seat.approach, feet);
        // Center lies between feet and lip along +Z, inset from lip.
        assert!(seat.center[2] > feet[2]);
        assert!((seat.center[1] - 2.).abs() < 1e-4);
    }
}
