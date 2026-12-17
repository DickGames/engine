//! Continuous motion of one member of a rigid group about a world pivot.
use crate::{backend::local_shape, ColliderPart, V3};
use rapier3d::{
    parry::query::{cast_shapes, cast_shapes_nonlinear, NonlinearRigidMotion, ShapeCastOptions},
    prelude::*,
};

#[derive(Debug, Copy, Clone)]
pub struct MotionHit {
    /// Fraction of the requested translation and rotation, in [0,1].
    pub fraction: f32,
    /// Outward world normal on the obstacle.
    pub normal: V3,
}

impl MotionHit {
    /// Horizontal XZ correction for a downward glance on a non-supporting edge.
    ///
    /// `normal` is outward on the obstacle. `fall` is positive downward travel for
    /// this tick. Inward horizontal intent is removed; tangential and outward
    /// intent are kept. Remaining post-TOI fall is slid along the face into a
    /// bounded outward ejection (plus `clearance`, capped at 0.04 m). The caller
    /// still sweeps the result. Returns `None` for non-finite inputs, non-positive
    /// fall, ceilings, vertical walls, or normals without a lateral component.
    pub fn deflect_down(&self, requested: [f32; 2], fall: f32, clearance: f32) -> Option<[f32; 2]> {
        use glam::{Vec2, Vec3};
        if !self.fraction.is_finite()
            || !self.normal.iter().copied().all(f32::is_finite)
            || !requested.iter().copied().all(f32::is_finite)
            || !fall.is_finite()
            || !clearance.is_finite()
            || fall <= 0.
        {
            return None;
        }
        let raw = Vec3::from(self.normal);
        let n_len = raw.length();
        if !n_len.is_finite() || n_len <= 1e-5 {
            return None;
        }
        let n = raw / n_len;
        // Ceilings and vertical walls are not downward edge glances.
        if n.y <= 1e-5 {
            return None;
        }
        let lateral = Vec2::new(n.x, n.z);
        let nh_len = lateral.length();
        // Flat / near-vertical normals with no usable lateral component.
        if nh_len <= 1e-5 {
            return None;
        }
        let outward = lateral / nh_len;
        let req = Vec2::from(requested);
        // Drop inward intent only; keep tangential and outward.
        let kept = req - outward * req.dot(outward).min(0.);
        let owed = fall * (1. - self.fraction).max(0.);
        // Slide remaining fall along the face → horizontal outward, plus skin.
        let eject = (owed * n.y * nh_len + clearance.max(0.)).clamp(0., 0.04);
        Some((kept + outward * eject).to_array())
    }
}

/// True for touching or overlapping world shapes. Invalid shapes fail closed.
pub fn parts_touch(a: &ColliderPart, b: &ColliderPart) -> bool {
    let (Some((pa, sa)), Some((pb, sb))) = (local_shape(a), local_shape(b)) else {
        return true;
    };
    rapier3d::parry::query::intersection_test(&pa, sa.as_ref(), &pb, sb.as_ref()).unwrap_or(true)
}

fn bounds_radius(part: &ColliderPart) -> f32 {
    match &part.geometry {
        crate::ColliderGeometry::Box { size } => glam::Vec3::from(*size).length() * 0.5,
        crate::ColliderGeometry::Sphere { radius } => *radius,
        crate::ColliderGeometry::Capsule { height, .. } => height * 0.5,
        crate::ColliderGeometry::ConvexHull { vertices }
        | crate::ColliderGeometry::TriangleMesh { vertices, .. } => vertices
            .iter()
            .map(|v| glam::Vec3::from(*v).length_squared())
            .fold(0.0_f32, f32::max)
            .sqrt(),
    }
}

/// Parts are expressed in world space at the start. The pivot travels by
/// delta while the part rotates by the signed axis-angle vector (radians).
/// Take the earliest hit over all members. Initial separation is allowed.
pub fn sweep_part(
    part: &ColliderPart,
    pivot: V3,
    delta: V3,
    angular: V3,
    obstacle: &ColliderPart,
) -> Option<MotionHit> {
    let stop = Some(MotionHit {
        fraction: 0.,
        normal: [0.; 3],
    });
    if !part.is_valid()
        || !obstacle.is_valid()
        || !pivot
            .into_iter()
            .chain(delta)
            .chain(angular)
            .all(f32::is_finite)
    {
        return stop;
    }
    // Reject distant pairs before allocating Parry shapes. Include the entire
    // offset orbit even if the endpoints happen to be close together.
    let center = glam::Vec3::from(part.position);
    let origin = if angular == [0.; 3] {
        center
    } else {
        pivot.into()
    };
    let reach = origin.distance(center)
        + bounds_radius(part)
        + bounds_radius(obstacle)
        + glam::Vec3::from(delta).length();
    if origin.distance_squared(obstacle.position.into()) > (reach + 0.0001).powi(2) {
        return None;
    }
    let (Some((a, sa)), Some((b, sb))) = (local_shape(part), local_shape(obstacle)) else {
        return stop;
    };
    let v = Vector::from(delta);
    let hit = if angular == [0.; 3] {
        cast_shapes(
            &a,
            &v,
            sa.as_ref(),
            &b,
            &Vector::zeros(),
            sb.as_ref(),
            ShapeCastOptions {
                max_time_of_impact: 1.,
                stop_at_penetration: false,
                ..Default::default()
            },
        )
    } else {
        let motion = NonlinearRigidMotion::new(
            a,
            a.inverse_transform_point(&Point::from(pivot)),
            v,
            angular.into(),
        );
        cast_shapes_nonlinear(
            &motion,
            sa.as_ref(),
            &NonlinearRigidMotion::constant_position(b),
            sb.as_ref(),
            0.,
            1.,
            false,
        )
    };
    match hit {
        Ok(None) => None,
        Ok(Some(h)) if h.time_of_impact.is_finite() => Some(MotionHit {
            fraction: h.time_of_impact.clamp(0., 1.),
            normal: (b.rotation * *h.normal2).into(),
        }),
        _ => stop,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ColliderGeometry;
    fn ball(position: V3) -> ColliderPart {
        ColliderPart {
            position,
            rotation: [0., 0., 0., 1.],
            geometry: ColliderGeometry::Sphere { radius: 0.1 },
        }
    }
    #[test]
    fn sweep_part_finds_arc_with_clear_endpoints() {
        let start = ball([0., 0., 1.]);
        let hit = sweep_part(
            &start,
            [0.; 3],
            [0.; 3],
            [0., std::f32::consts::PI, 0.],
            &ball([1., 0., 0.]),
        )
        .unwrap();
        assert!((0.4..0.5).contains(&hit.fraction));
    }
    #[test]
    fn sweep_part_allows_departure() {
        let a = ball([0.; 3]);
        assert!(parts_touch(&a, &ball([0.12, 0., 0.])));
        assert!(!parts_touch(&a, &ball([0.25, 0., 0.])));
        let b = ball([0.2, 0., 0.]);
        assert!(sweep_part(&a, [0.; 3], [-1., 0., 0.], [0.; 3], &b).is_none());
        let hit = sweep_part(&a, [0.; 3], [1., 0., 0.], [0.; 3], &ball([0.6, 0., 0.])).unwrap();
        assert!((hit.fraction - 0.4).abs() < 0.001 && hit.normal[0] < -0.99);
    }

    fn edge_hit(fraction: f32, normal: V3) -> MotionHit {
        MotionHit { fraction, normal }
    }

    #[test]
    fn deflect_down_rejects_invalid_and_unsuitable_normals() {
        let edge = edge_hit(0.5, [0.5, 0.5f32.sqrt(), 0.]);
        assert!(edge.deflect_down([0., 0.], f32::NAN, 0.01).is_none());
        assert!(edge.deflect_down([0., 0.], 0., 0.01).is_none());
        assert!(edge.deflect_down([f32::INFINITY, 0.], 0.2, 0.01).is_none());
        assert!(edge_hit(0.5, [0., -1., 0.])
            .deflect_down([0., 0.], 0.2, 0.01)
            .is_none());
        assert!(edge_hit(0.5, [1., 0., 0.])
            .deflect_down([0., 0.], 0.2, 0.01)
            .is_none());
        assert!(edge_hit(0.5, [0., 1., 0.])
            .deflect_down([0., 0.], 0.2, 0.01)
            .is_none());
    }

    #[test]
    fn deflect_down_keeps_tangent_adds_bounded_outward() {
        let s = 0.5f32.sqrt();
        let hit = edge_hit(0.5, [s, s, 0.]);
        // Inward X is removed; +Z tangential is kept; outward from remaining fall.
        let d = hit.deflect_down([-0.1, 0.2], 0.04, 0.005).unwrap();
        let eject = 0.04 * 0.5 * s * s + 0.005;
        assert!(eject < 0.04);
        assert!((d[0] - eject).abs() < 1e-5, "{d:?}");
        assert!((d[1] - 0.2).abs() < 1e-5, "{d:?}");
        // Cap outward correction at 0.04 m even with large remaining fall.
        let capped = hit.deflect_down([0., 0.], 2., 0.02).unwrap();
        assert!((capped[0] - 0.04).abs() < 1e-5 && capped[1].abs() < 1e-5);
        // Outward requested intent is preserved and stacked with ejection.
        let out = hit.deflect_down([0.05, 0.], 0.01, 0.).unwrap();
        let small = 0.01 * 0.5 * s * s;
        assert!((out[0] - (0.05 + small)).abs() < 1e-5, "{out:?}");
    }
}

/// Resolve horizontal displacement for a rigid set of world-space parts.
/// The filter can skip obstacles already handled by a terrain motor. Contacts
/// use indices into the two input slices and the incoming displacement.
pub fn slide_group(
    parts: &[ColliderPart],
    obstacles: &[ColliderPart],
    delta: [f32; 2],
    clearance: f32,
    mut include: impl FnMut(usize, usize) -> bool,
    mut contact: impl FnMut(usize, usize, V3, [f32; 2]),
) -> [f32; 2] {
    use glam::Vec2;
    let mut moved = Vec2::ZERO;
    let mut pending = Vec2::from(delta);
    for _ in 0..3 {
        let len = pending.length();
        if !len.is_finite() || len < 1e-6 {
            break;
        }
        let mut first = None;
        let mut fraction = 1.;
        for (i, part) in parts.iter().enumerate() {
            let mut p = part.clone();
            p.position[0] += moved.x;
            p.position[2] += moved.y;
            for (j, o) in obstacles.iter().enumerate() {
                if !include(i, j) {
                    continue;
                }
                let Some(hit) = sweep_part(&p, p.position, [pending.x, 0., pending.y], [0.; 3], o)
                else {
                    continue;
                };
                if hit.fraction <= fraction {
                    first = Some((i, j, hit.normal));
                    fraction = hit.fraction;
                }
            }
        }
        let Some((i, j, n)) = first else {
            moved += pending;
            break;
        };
        let normal = Vec2::new(n[0], n[2]).normalize_or_zero();
        let approach = -pending.dot(normal);
        contact(i, j, n, pending.to_array());
        if approach <= 1e-7 {
            break;
        }
        let t = (fraction - clearance.max(0.) / approach).max(0.);
        moved += pending * t;
        pending = (pending + normal * approach) * (1. - t);
    }
    moved.to_array()
}

#[test]
fn group_stops_at_load_and_slides() {
    use crate::ColliderGeometry;
    let part = |position, size| ColliderPart {
        position,
        rotation: [0., 0., 0., 1.],
        geometry: ColliderGeometry::Box { size },
    };
    let parts = [part([0.; 3], [0.4; 3]), part([0., 0., 0.5], [0.2; 3])];
    let wall = part([0., 0., 1.1], [5., 1., 0.2]);
    let d = slide_group(
        &parts,
        &[wall],
        [0.5, 1.],
        0.01,
        |_, _| true,
        |i, _, _, _| assert_eq!(i, 1),
    );
    assert!(
        (d[0] - 0.5).abs() < 0.001 && (d[1] - 0.39).abs() < 0.001,
        "{d:?}"
    );
}
