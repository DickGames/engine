//! Find a sit pose on free surface patches. Std only; callers supply geometry.

/// Oriented free surface that can hold a sit pose.
#[derive(Clone, Copy, Debug)]
pub struct SurfacePatch {
    pub center: [f32; 3],
    /// Width (lateral) and depth (approach axis) in the tangent plane.
    pub size: [f32; 2],
    /// Unit upward normal of the sit surface.
    pub up: [f32; 3],
    /// Clear walk-up distance required along the approach axis, in front of the seat.
    pub approach_clearance: f32,
    /// Free lateral/hip span available on the patch.
    pub hip_room: f32,
    /// Free depth under/in front of the sit line for the feet.
    pub foot_room: f32,
    /// When set, the patch is unavailable.
    pub reserved: bool,
}

/// Character sit envelope and reach budget from the query origin.
#[derive(Clone, Copy, Debug)]
pub struct CharacterDims {
    pub hip_width: f32,
    pub seat_depth: f32,
    pub foot_span: f32,
    /// Max distance from `from` to the sit position.
    pub reach: f32,
}

/// Deterministic sit result: world position and unit facing in the tangent plane.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SeatPose {
    pub position: [f32; 3],
    pub facing: [f32; 3],
}

/// Nearest valid sit pose among `patches`, or `None` if none fit.
///
/// Validity: finite inputs; not reserved; patch size and rooms cover the character;
/// sit point within `reach` of `from`; approach clearance fits in front of the sit
/// line; `up` normalizes to a sit-able (upward) unit axis with a stable tangent frame.
/// Among ties, the lowest index wins.
pub fn find_seat(
    patches: &[SurfacePatch],
    character: &CharacterDims,
    from: [f32; 3],
) -> Option<SeatPose> {
    if !finite_dims(character) || !finite3(from) {
        return None;
    }
    let mut best: Option<(f32, usize, SeatPose)> = None;
    for (i, patch) in patches.iter().enumerate() {
        let Some(pose) = evaluate(patch, character, from) else {
            continue;
        };
        let d = dist2(pose.position, from);
        if !d.is_finite() {
            continue;
        }
        let replace = match best {
            None => true,
            Some((bd, bi, _)) => d < bd || (d == bd && i < bi),
        };
        if replace {
            best = Some((d, i, pose));
        }
    }
    best.map(|(_, _, p)| p)
}

fn evaluate(patch: &SurfacePatch, c: &CharacterDims, from: [f32; 3]) -> Option<SeatPose> {
    if patch.reserved || !finite_patch(patch) {
        return None;
    }
    if patch.size[0] + 1e-5 < c.hip_width || patch.size[1] + 1e-5 < c.seat_depth {
        return None;
    }
    if patch.hip_room + 1e-5 < c.hip_width || patch.foot_room + 1e-5 < c.foot_span {
        return None;
    }
    if patch.approach_clearance + 1e-5 < c.foot_span {
        return None;
    }
    // Reject non-finite / degenerate / non-upward normals (sit surface must face world +Y).
    let up = norm(patch.up)?;
    if up[1] <= 0. {
        return None;
    }
    let (_right, forward) = tangent_frame(up)?;
    // Sit inset from the front edge so seat depth stays on the patch.
    let half_d = patch.size[1] * 0.5;
    let inset = (c.seat_depth * 0.5).min(half_d);
    let position = add(patch.center, scale(forward, -(half_d - inset)));
    if !finite3(position) {
        return None;
    }
    let reach2 = dist2(position, from);
    if !reach2.is_finite() || reach2.sqrt() > c.reach + 1e-5 {
        return None;
    }
    // Facing is unit approach-axis direction in the tangent plane (toward clearance).
    Some(SeatPose {
        position,
        facing: forward,
    })
}

/// Orthonormal right/forward in the tangent plane. `forward` faces the approach side.
///
/// With world `up = +Y` and hint +X: right = −Z, forward = +X (pinned).
fn tangent_frame(up: [f32; 3]) -> Option<([f32; 3], [f32; 3])> {
    // Deterministic: prefer world +X as lateral hint, else +Z.
    let hint = if up[0].abs() < 0.9 {
        [1., 0., 0.]
    } else {
        [0., 0., 1.]
    };
    let right = norm(cross(up, hint))?;
    let forward = norm(cross(right, up))?;
    // Keep facing in the horizontal tangent: drop any numeric drift along `up`.
    let forward = norm(sub(forward, scale(up, dot(forward, up))))?;
    Some((right, forward))
}

fn finite3(p: [f32; 3]) -> bool {
    p.iter().all(|v| v.is_finite())
}

fn finite_patch(p: &SurfacePatch) -> bool {
    finite3(p.center)
        && finite3(p.up)
        && [
            p.size[0],
            p.size[1],
            p.approach_clearance,
            p.hip_room,
            p.foot_room,
        ]
        .iter()
        .all(|v| v.is_finite() && *v >= 0.)
}

fn finite_dims(c: &CharacterDims) -> bool {
    [c.hip_width, c.seat_depth, c.foot_span, c.reach]
        .iter()
        .all(|v| v.is_finite() && *v >= 0.)
}

fn add(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn scale(v: [f32; 3], s: f32) -> [f32; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}
fn dot(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn dist2(a: [f32; 3], b: [f32; 3]) -> f32 {
    let d = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    dot(d, d)
}
fn norm(v: [f32; 3]) -> Option<[f32; 3]> {
    if !finite3(v) {
        return None;
    }
    let len = dot(v, v).sqrt();
    (len.is_finite() && len > 1e-8).then(|| scale(v, 1. / len))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat(center: [f32; 3], size: [f32; 2]) -> SurfacePatch {
        SurfacePatch {
            center,
            size,
            up: [0., 1., 0.],
            approach_clearance: 0.4,
            hip_room: 0.5,
            foot_room: 0.35,
            reserved: false,
        }
    }

    fn body() -> CharacterDims {
        CharacterDims {
            hip_width: 0.4,
            seat_depth: 0.35,
            foot_span: 0.3,
            reach: 3.,
        }
    }

    #[test]
    fn picks_nearest_valid_and_skips_reserved() {
        let far = flat([4., 0.5, 0.], [0.6, 0.5]);
        let near = flat([1., 0.5, 0.], [0.6, 0.5]);
        let blocked = SurfacePatch {
            reserved: true,
            ..flat([0.5, 0.5, 0.], [0.6, 0.5])
        };
        let pose = find_seat(&[far, blocked, near], &body(), [0., 0., 0.]).unwrap();
        assert!((pose.position[0] - near.center[0]).abs() < 0.3);
        assert!(pose.facing[2].abs() > 0.9 || pose.facing[0].abs() > 0.9);
    }

    #[test]
    fn rejects_tight_rooms_and_out_of_reach() {
        let mut tight = flat([0., 0.5, 1.], [0.6, 0.5]);
        tight.hip_room = 0.1;
        assert!(find_seat(&[tight], &body(), [0., 0., 0.]).is_none());
        let mut far = flat([10., 0.5, 0.], [0.6, 0.5]);
        far.approach_clearance = 0.4;
        assert!(find_seat(&[far], &body(), [0., 0., 0.]).is_none());
    }

    #[test]
    fn tie_breaks_by_stable_index() {
        let a = flat([1., 0.5, 0.], [0.6, 0.5]);
        let b = flat([1., 0.5, 0.], [0.6, 0.5]);
        let pose = find_seat(&[a, b], &body(), [0., 0., 0.]).unwrap();
        let again = find_seat(&[a, b], &body(), [0., 0., 0.]).unwrap();
        assert_eq!(pose, again);
        // Same distance: first index wins — position matches evaluate of `a`.
        assert_eq!(pose, evaluate(&a, &body(), [0., 0., 0.]).unwrap());
    }

    #[test]
    fn rejects_non_finite_inputs_and_invalid_normals() {
        let mut nan_center = flat([0., 0.5, 1.], [0.6, 0.5]);
        nan_center.center[0] = f32::NAN;
        assert!(find_seat(&[nan_center], &body(), [0., 0., 0.]).is_none());

        assert!(find_seat(
            &[flat([1., 0.5, 0.], [0.6, 0.5])],
            &body(),
            [f32::INFINITY, 0., 0.]
        )
        .is_none());

        let mut bad_dims = body();
        bad_dims.reach = f32::NAN;
        assert!(find_seat(&[flat([1., 0.5, 0.], [0.6, 0.5])], &bad_dims, [0., 0., 0.]).is_none());

        let mut zero_up = flat([1., 0.5, 0.], [0.6, 0.5]);
        zero_up.up = [0., 0., 0.];
        assert!(find_seat(&[zero_up], &body(), [0., 0., 0.]).is_none());

        let mut nan_up = flat([1., 0.5, 0.], [0.6, 0.5]);
        nan_up.up = [f32::NAN, 1., 0.];
        assert!(find_seat(&[nan_up], &body(), [0., 0., 0.]).is_none());

        let mut down = flat([1., 0.5, 0.], [0.6, 0.5]);
        down.up = [0., -1., 0.];
        assert!(find_seat(&[down], &body(), [0., 0., 0.]).is_none());
    }

    #[test]
    fn facing_is_unit_tangent_and_pinned_for_flat_up() {
        // up=+Y, hint=+X → forward=+X (see tangent_frame pin).
        let pose = find_seat(&[flat([1., 0.5, 0.], [0.6, 0.5])], &body(), [0., 0., 0.]).unwrap();
        let fl = (pose.facing[0] * pose.facing[0]
            + pose.facing[1] * pose.facing[1]
            + pose.facing[2] * pose.facing[2])
            .sqrt();
        assert!((fl - 1.).abs() < 1e-5);
        assert!(pose.facing[1].abs() < 1e-5);
        assert!((pose.facing[0] - 1.).abs() < 1e-5);
        assert!(pose.facing[2].abs() < 1e-5);
    }
}

/// A stable seat on a horizontal support. The access point is on the ground
/// in front of the free edge, never inside the support or behind its back.
#[derive(Clone, Copy, Debug)]
pub struct EdgeSeat {
    pub center: [f32; 3],
    pub yaw: f32,
    pub approach: [f32; 3],
}

impl EdgeSeat {
    /// Check the actual motor position before reserving the seat. Vertical
    /// separation is tested independently to reject other floors and jumps.
    pub fn ready(&self, feet: [f32; 3], tolerance: f32) -> bool {
        let [x, y, z] = self.approach;
        let (s, c) = self.yaw.sin_cos();
        tolerance.is_finite()
            && tolerance > 0.
            && (feet[1] - y).abs() < 0.12
            && (feet[0] - x).hypot(feet[2] - z) <= tolerance
            && (feet[0] - self.center[0]) * s + (feet[2] - self.center[2]) * c > 0.
    }
}

/// Divide a free edge into deterministic, independently reservable places.
/// The host supplies the top rectangle, outward yaw and a collision query
/// for standing feet. Slide sideways within a place to clear nearby furniture.
pub fn edge_seats(
    top: [f32; 3],
    size: [f32; 2],
    yaw: f32,
    floor: f32,
    dims: CharacterDims,
    spacing: f32,
    mut clear: impl FnMut([f32; 3]) -> bool,
) -> Vec<EdgeSeat> {
    let [width, depth] = size;
    if !finite3(top)
        || !yaw.is_finite()
        || !floor.is_finite()
        || !width.is_finite()
        || !depth.is_finite()
        || !spacing.is_finite()
        || !finite_dims(&dims)
        || dims.hip_width <= 0.
        || dims.seat_depth <= 0.
        || dims.foot_span <= 0.
        || spacing < dims.hip_width
        || width < dims.hip_width
        || depth < dims.seat_depth
        || top[1] <= floor
        || top[1] - floor >= dims.reach
    {
        return vec![];
    }
    let count = (width / spacing).floor().clamp(1., 256.) as usize;
    let (s, c) = yaw.sin_cos();
    let point = |lateral: f32, forward: f32, y| {
        [
            top[0] + lateral * c + forward * s,
            y,
            top[2] - lateral * s + forward * c,
        ]
    };
    let mut out = vec![];
    for i in 0..count {
        let offset = width * ((i as f32 + 0.5) / count as f32 - 0.5);
        let center = point(offset, (depth - dims.seat_depth) * 0.5, top[1]);
        let free = (width / count as f32 - dims.hip_width) * 0.5;
        for fraction in [0., -0.5, 0.5, -1., 1.] {
            let a = offset + fraction * free;
            let approach = point(a, depth * 0.5 + dims.foot_span, floor);
            if dist2(center, approach) <= dims.reach * dims.reach && clear(approach) {
                out.push(EdgeSeat {
                    center,
                    yaw,
                    approach,
                });
                break;
            }
        }
    }
    out
}

#[test]
fn edge_rejects_rear_and_blocked_approaches() {
    let body = CharacterDims {
        hip_width: 0.5,
        seat_depth: 0.4,
        foot_span: 0.4,
        reach: 1.5,
    };
    let seats = edge_seats([0., 0.5, 0.], [2., 0.6], 0., 0., body, 1., |p| {
        p[0].abs() > 0.65
    });
    assert_eq!(seats.len(), 2);
    let a = seats[0];
    assert!(a.ready(a.approach, 0.2));
    assert!(!a.ready([-0.75, 0., -0.7], 2.));
    assert!(!a.ready([-0.75, 1., 0.7], 0.2));
    assert!(edge_seats([0., 0.5, 0.], [2., 0.6], 0., 0., body, 1., |_| false).is_empty());
    let side = edge_seats(
        [0., 0.5, 0.],
        [0.8, 0.6],
        std::f32::consts::FRAC_PI_2,
        0.,
        body,
        1.,
        |_| true,
    );
    assert!(side[0].approach[0] > 0.65);
}

pub mod free;
pub mod supports;
