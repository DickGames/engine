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

/// True for touching or overlapping world shapes. Invalid shapes fail closed.
pub fn parts_touch(a: &ColliderPart, b: &ColliderPart) -> bool {
    if !a.is_valid() || !b.is_valid() {
        return true;
    }
    let (pa, sa) = local_shape(a);
    let (pb, sb) = local_shape(b);
    rapier3d::parry::query::intersection_test(&pa, sa.as_ref(), &pb, sb.as_ref()).unwrap_or(true)
}

fn bounds_radius(part: &ColliderPart) -> f32 {
    match part.geometry {
        crate::ColliderGeometry::Box { size } => glam::Vec3::from(size).length() * 0.5,
        crate::ColliderGeometry::Sphere { radius } => radius,
        crate::ColliderGeometry::Capsule { height, .. } => height * 0.5,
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
    let (a, sa) = local_shape(part);
    let (b, sb) = local_shape(obstacle);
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
