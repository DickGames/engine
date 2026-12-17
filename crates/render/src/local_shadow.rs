//! Omnidirectional point-light shadow face planning (CPU).

use glam::{Mat4, Vec3};
use std::f32::consts::FRAC_PI_2;

/// Cube-map face look directions and camera up hints (+X,-X,+Y,-Y,+Z,-Z).
const FACE_FORWARD: [Vec3; 6] = [
    Vec3::X,
    Vec3::NEG_X,
    Vec3::Y,
    Vec3::NEG_Y,
    Vec3::Z,
    Vec3::NEG_Z,
];
const FACE_UP: [Vec3; 6] = [
    Vec3::Y,
    Vec3::Y,
    Vec3::NEG_Z,
    Vec3::Z,
    Vec3::Y,
    Vec3::Y,
];

/// World→clip matrices for six faces of one selected omnidirectional shadow lamp.
///
/// Returns `None` when selection is absent, out of the four-lamp budget, missing,
/// or the lamp has non-finite / degenerate position, color, intensity, or range.
pub(crate) fn plan(
    points: &[crate::PointLight],
    selected: Option<usize>,
) -> Option<[Mat4; 6]> {
    let index = selected?;
    if index >= 4 {
        return None;
    }
    let lamp = points.get(index)?;
    if !usable_lamp(lamp) {
        return None;
    }
    let eye = Vec3::from(lamp.position);
    let proj = Mat4::perspective_rh(FRAC_PI_2, 1., lamp.range * 0.01, lamp.range);
    let mut faces = [Mat4::IDENTITY; 6];
    for i in 0..6 {
        let forward = FACE_FORWARD[i];
        let up = FACE_UP[i];
        let view = Mat4::look_at_rh(eye, eye + forward, up);
        let clip = proj * view;
        if !clip.is_finite() {
            return None;
        }
        faces[i] = clip;
    }
    Some(faces)
}

fn usable_lamp(lamp: &crate::PointLight) -> bool {
    let position = Vec3::from(lamp.position);
    let color = Vec3::from(lamp.color);
    position.is_finite()
        && color.is_finite()
        && color.length_squared() > 0.
        && lamp.intensity.is_finite()
        && lamp.intensity > 0.
        && lamp.range.is_finite()
        && lamp.range > 0.
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PointLight;

    fn lamp(position: [f32; 3], color: [f32; 3], intensity: f32, range: f32) -> PointLight {
        PointLight {
            position,
            color,
            intensity,
            range,
        }
    }

    fn good() -> PointLight {
        lamp([1., 2., -3.], [1., 0.8, 0.6], 2.5, 8.)
    }

    #[test]
    fn rejects_absent_out_of_budget_and_missing() {
        let points = [good()];
        assert!(plan(&points, None).is_none());
        assert!(plan(&points, Some(4)).is_none());
        assert!(plan(&points, Some(5)).is_none());
        assert!(plan(&[], Some(0)).is_none());
        assert!(plan(&points, Some(1)).is_none());
    }

    #[test]
    fn rejects_non_finite_and_degenerate_lamp() {
        let base = good();
        let cases = [
            lamp([f32::NAN, 0., 0.], base.color, base.intensity, base.range),
            lamp(
                [f32::INFINITY, 0., 0.],
                base.color,
                base.intensity,
                base.range,
            ),
            lamp(base.position, [f32::NAN, 1., 1.], base.intensity, base.range),
            lamp(base.position, [0., 0., 0.], base.intensity, base.range),
            lamp(base.position, base.color, f32::NAN, base.range),
            lamp(base.position, base.color, 0., base.range),
            lamp(base.position, base.color, -1., base.range),
            lamp(base.position, base.color, base.intensity, f32::NAN),
            lamp(base.position, base.color, base.intensity, 0.),
            lamp(base.position, base.color, base.intensity, -2.),
        ];
        for bad in cases {
            assert!(
                plan(&[bad], Some(0)).is_none(),
                "expected None for invalid lamp"
            );
        }
    }

    #[test]
    fn accepts_indices_within_four_lamp_budget() {
        let points = [
            good(),
            lamp([0., 1., 0.], [1., 1., 1.], 1., 4.),
            lamp([-2., 0., 1.], [0.2, 0.3, 0.4], 3., 6.),
            lamp([4., 4., 4.], [1., 0., 0.], 1.5, 10.),
            // Fifth lamp exists but is outside the shadow budget.
            lamp([9., 9., 9.], [1., 1., 1.], 1., 5.),
        ];
        for i in 0..4 {
            assert!(plan(&points, Some(i)).is_some());
        }
        assert!(plan(&points, Some(4)).is_none());
    }

    #[test]
    fn six_faces_project_center_and_off_axis_ndc_signs() {
        let light = good();
        let faces = plan(&[light], Some(0)).expect("usable lamp");
        let eye = Vec3::from(light.position);
        let depth = light.range * 0.5;
        let offset = depth * 0.2;
        for i in 0..6 {
            let forward = FACE_FORWARD[i];
            let up = FACE_UP[i];
            let right = forward.cross(up);
            assert!(
                right.length_squared() > 0.5,
                "face {i} right axis degenerate"
            );
            let m = faces[i];
            assert!(m.is_finite());

            let center = eye + forward * depth;
            let c = m.project_point3(center);
            assert!(
                c.x.abs() < 1e-4 && c.y.abs() < 1e-4,
                "face {i} center ndc xy=({}, {})",
                c.x,
                c.y
            );
            assert!(
                (0. ..=1.).contains(&c.z),
                "face {i} center clip.z={}",
                c.z
            );

            let right_pt = center + right.normalize() * offset;
            let up_pt = center + up.normalize() * offset;
            let r = m.project_point3(right_pt);
            let u = m.project_point3(up_pt);
            assert!(
                r.x > 0.,
                "face {i} +right expected +ndc.x, got {}",
                r.x
            );
            assert!(
                u.y > 0.,
                "face {i} +up expected +ndc.y, got {}",
                u.y
            );
            assert!((0. ..=1.).contains(&r.z), "face {i} right z={}", r.z);
            assert!((0. ..=1.).contains(&u.z), "face {i} up z={}", u.z);
        }
    }
}
