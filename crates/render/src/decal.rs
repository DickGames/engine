//! Optional CPU mesh decal projection and clipping on [`crate::asset::Primitive`].
//!
//! An oriented projector maps the canonical box `[-0.5, 0.5]^3` into world space.
//! Receiver triangles are rejected by normal angle, clipped to the box, then
//! triangulated with UVs from box XY. Projection runs along local `-Z`. Opt-in
//! only; no GPU pipeline.
use crate::asset::{Primitive, Vertex};
use glam::{Mat4, Vec3};
use std::fmt;

const HALF: f32 = 0.5;
const DET_EPS: f32 = 1e-20;

/// Failures while validating inputs or building a decal mesh.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    NonFiniteTransform,
    NonInvertibleTransform,
    NonFiniteParams,
    InvalidAngle,
    NonFiniteGeometry,
    InvalidIndices,
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::NonFiniteTransform => "decal projector transform must be finite",
            Self::NonInvertibleTransform => "decal projector transform must be invertible",
            Self::NonFiniteParams => "decal angle and depth bias must be finite",
            Self::InvalidAngle => "decal max_angle must be in 0..=π",
            Self::NonFiniteGeometry => "receiver mesh has non-finite positions or normals",
            Self::InvalidIndices => "triangle indices out of range or not a multiple of three",
        })
    }
}

impl std::error::Error for Error {}

/// Oriented box projector in world space.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Projector {
    /// Maps the canonical box `[-0.5, 0.5]^3` into world space.
    pub world_from_box: Mat4,
    /// Reject faces whose normal is more than this many radians from local `+Z`
    /// (opposite the projection axis).
    pub max_angle: f32,
    /// World-space offset along local `-Z` applied to clipped vertices.
    pub depth_bias: f32,
}

/// Project `receiver` triangles into the oriented box and build a decal mesh.
///
/// Positions on `receiver` are treated as world space. Returns `Ok(None)` when
/// the intersection is empty or every triangle is rejected.
pub fn project(
    receiver: &Primitive,
    projector: Projector,
    material: usize,
) -> Result<Option<Primitive>, Error> {
    let (box_from_world, proj_axis) = validate_projector(&projector)?;
    validate_receiver(receiver)?;

    if receiver.indices.is_empty() {
        return Ok(None);
    }

    let min_cos = projector.max_angle.cos();
    let mut vertices = Vec::new();
    let mut indices = Vec::new();

    for tri in receiver.indices.chunks_exact(3) {
        let i0 = tri[0] as usize;
        let i1 = tri[1] as usize;
        let i2 = tri[2] as usize;
        let v0 = &receiver.vertices[i0];
        let v1 = &receiver.vertices[i1];
        let v2 = &receiver.vertices[i2];

        let p0 = Vec3::from_array(v0.position);
        let p1 = Vec3::from_array(v1.position);
        let p2 = Vec3::from_array(v2.position);
        let n0 = Vec3::from_array(v0.normal);
        let n1 = Vec3::from_array(v1.normal);
        let n2 = Vec3::from_array(v2.normal);

        let face_n = (p1 - p0).cross(p2 - p0);
        let face_len = face_n.length();
        if face_len <= DET_EPS {
            continue;
        }
        let face_n = face_n / face_len;
        // Projection along local -Z; surfaces facing the projector (local +Z) pass.
        if face_n.dot(-proj_axis) < min_cos {
            continue;
        }

        let mut poly = vec![
            ClipVert {
                box_pos: box_from_world.transform_point3(p0),
                normal: n0,
            },
            ClipVert {
                box_pos: box_from_world.transform_point3(p1),
                normal: n1,
            },
            ClipVert {
                box_pos: box_from_world.transform_point3(p2),
                normal: n2,
            },
        ];
        if poly
            .iter()
            .any(|v| !v.box_pos.is_finite() || !v.normal.is_finite())
        {
            return Err(Error::NonFiniteGeometry);
        }

        poly = clip_to_box(poly);
        if poly.len() < 3 {
            continue;
        }

        append_fan(
            &mut vertices,
            &mut indices,
            &poly,
            projector.world_from_box,
            proj_axis,
            projector.depth_bias,
        )?;
    }

    if indices.is_empty() {
        return Ok(None);
    }

    let out = Primitive {
        vertices,
        indices,
        material,
    };
    validate_output(&out)?;
    Ok(Some(out))
}

fn validate_projector(projector: &Projector) -> Result<(Mat4, Vec3), Error> {
    if !projector.world_from_box.is_finite() {
        return Err(Error::NonFiniteTransform);
    }
    if !projector.max_angle.is_finite() || !projector.depth_bias.is_finite() {
        return Err(Error::NonFiniteParams);
    }
    if projector.max_angle < 0. || projector.max_angle > std::f32::consts::PI {
        return Err(Error::InvalidAngle);
    }
    let det = projector.world_from_box.determinant();
    if !det.is_finite() || det.abs() <= DET_EPS {
        return Err(Error::NonInvertibleTransform);
    }
    let box_from_world = projector.world_from_box.inverse();
    if !box_from_world.is_finite() {
        return Err(Error::NonInvertibleTransform);
    }
    let axis = projector
        .world_from_box
        .transform_vector3(-Vec3::Z)
        .normalize_or_zero();
    if !axis.is_finite() || axis.length_squared() <= DET_EPS {
        return Err(Error::NonInvertibleTransform);
    }
    Ok((box_from_world, axis))
}

fn validate_receiver(receiver: &Primitive) -> Result<(), Error> {
    if receiver.indices.len() % 3 != 0 {
        return Err(Error::InvalidIndices);
    }
    let n = receiver.vertices.len();
    for &i in &receiver.indices {
        if i as usize >= n {
            return Err(Error::InvalidIndices);
        }
    }
    for v in &receiver.vertices {
        let pos = Vec3::from_array(v.position);
        let normal = Vec3::from_array(v.normal);
        if !pos.is_finite() || !normal.is_finite() {
            return Err(Error::NonFiniteGeometry);
        }
    }
    Ok(())
}

fn validate_output(p: &Primitive) -> Result<(), Error> {
    if p.vertices.is_empty() || p.indices.is_empty() || p.indices.len() % 3 != 0 {
        return Err(Error::InvalidIndices);
    }
    let n = p.vertices.len();
    for &i in &p.indices {
        if i as usize >= n {
            return Err(Error::InvalidIndices);
        }
    }
    for v in &p.vertices {
        let pos = Vec3::from_array(v.position);
        let normal = Vec3::from_array(v.normal);
        if !pos.is_finite()
            || !normal.is_finite()
            || !v.uv[0].is_finite()
            || !v.uv[1].is_finite()
            || !v.color.iter().all(|c| c.is_finite())
        {
            return Err(Error::NonFiniteGeometry);
        }
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct ClipVert {
    box_pos: Vec3,
    normal: Vec3,
}

fn clip_to_box(mut poly: Vec<ClipVert>) -> Vec<ClipVert> {
    // Canonical AABB [-0.5, 0.5] on each axis.
    poly = clip_plane(poly, 0, HALF, true);
    poly = clip_plane(poly, 0, -HALF, false);
    poly = clip_plane(poly, 1, HALF, true);
    poly = clip_plane(poly, 1, -HALF, false);
    poly = clip_plane(poly, 2, HALF, true);
    clip_plane(poly, 2, -HALF, false)
}

/// Sutherland–Hodgman against one axis-aligned plane.
/// `keep_le`: keep `coord <= limit`; otherwise keep `coord >= limit`.
fn clip_plane(poly: Vec<ClipVert>, axis: usize, limit: f32, keep_le: bool) -> Vec<ClipVert> {
    if poly.is_empty() {
        return poly;
    }
    let mut out = Vec::with_capacity(poly.len() + 1);
    let inside = |v: &ClipVert| {
        let c = v.box_pos[axis];
        if keep_le {
            c <= limit
        } else {
            c >= limit
        }
    };
    for i in 0..poly.len() {
        let cur = poly[i];
        let prev = poly[(i + poly.len() - 1) % poly.len()];
        let cur_in = inside(&cur);
        let prev_in = inside(&prev);
        if cur_in {
            if !prev_in {
                if let Some(x) = intersect(prev, cur, axis, limit) {
                    out.push(x);
                }
            }
            out.push(cur);
        } else if prev_in {
            if let Some(x) = intersect(prev, cur, axis, limit) {
                out.push(x);
            }
        }
    }
    out
}

fn intersect(a: ClipVert, b: ClipVert, axis: usize, limit: f32) -> Option<ClipVert> {
    let ca = a.box_pos[axis];
    let cb = b.box_pos[axis];
    let denom = cb - ca;
    if denom.abs() <= DET_EPS {
        return None;
    }
    let t = (limit - ca) / denom;
    if !t.is_finite() {
        return None;
    }
    let t = t.clamp(0., 1.);
    Some(ClipVert {
        box_pos: a.box_pos.lerp(b.box_pos, t),
        normal: a.normal.lerp(b.normal, t),
    })
}

fn append_fan(
    vertices: &mut Vec<Vertex>,
    indices: &mut Vec<u32>,
    poly: &[ClipVert],
    world_from_box: Mat4,
    proj_axis: Vec3,
    depth_bias: f32,
) -> Result<(), Error> {
    let base = vertices.len();
    if base > u32::MAX as usize - poly.len() {
        return Err(Error::InvalidIndices);
    }
    for v in poly {
        let world = world_from_box.transform_point3(v.box_pos) + proj_axis * depth_bias;
        let normal = v.normal.normalize_or_zero();
        // UVs from box XY: [-0.5, 0.5] → [0, 1].
        let uv = [v.box_pos.x + HALF, v.box_pos.y + HALF];
        if !world.is_finite() || !normal.is_finite() || !uv[0].is_finite() || !uv[1].is_finite() {
            return Err(Error::NonFiniteGeometry);
        }
        vertices.push(vertex(world, normal, uv));
    }
    let a = base as u32;
    for i in 1..poly.len() - 1 {
        indices.extend([a, a + i as u32, a + i as u32 + 1]);
    }
    Ok(())
}

fn vertex(p: Vec3, n: Vec3, uv: [f32; 2]) -> Vertex {
    Vertex {
        position: p.to_array(),
        normal: n.to_array(),
        uv,
        atlas_uv: [-1.; 2],
        color: [1.; 4],
        weights: [0.; 4],
        joints: [0; 4],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn floor_quad() -> Primitive {
        // Unit square on z = 0, facing +Z (toward projector along -Z).
        let verts = [
            ([-1., -1., 0.], [0., 0., 1.]),
            ([1., -1., 0.], [0., 0., 1.]),
            ([1., 1., 0.], [0., 0., 1.]),
            ([-1., 1., 0.], [0., 0., 1.]),
        ];
        let mut vertices = Vec::new();
        for (p, n) in verts {
            vertices.push(vertex(Vec3::from_array(p), Vec3::from_array(n), [0., 0.]));
        }
        Primitive {
            vertices,
            indices: vec![0, 1, 2, 0, 2, 3],
            material: 0,
        }
    }

    fn identity_projector(max_angle: f32, depth_bias: f32) -> Projector {
        Projector {
            world_from_box: Mat4::IDENTITY,
            max_angle,
            depth_bias,
        }
    }

    #[test]
    fn projects_and_clips_floor_to_unit_box() {
        let out = project(
            &floor_quad(),
            identity_projector(std::f32::consts::FRAC_PI_2, 0.),
            3,
        )
        .unwrap()
        .expect("intersection");
        assert_eq!(out.material, 3);
        assert!(!out.indices.is_empty());
        assert_eq!(out.indices.len() % 3, 0);
        for v in &out.vertices {
            let p = Vec3::from_array(v.position);
            assert!(p.x.abs() <= HALF + 1e-5);
            assert!(p.y.abs() <= HALF + 1e-5);
            assert!(p.z.abs() <= 1e-5);
            assert!((v.uv[0] - (p.x + HALF)).abs() < 1e-5);
            assert!((v.uv[1] - (p.y + HALF)).abs() < 1e-5);
            assert_eq!(v.atlas_uv, [-1., -1.]);
            assert_eq!(v.color, [1., 1., 1., 1.]);
            assert_eq!(v.joints, [0; 4]);
            assert_eq!(v.weights, [0.; 4]);
        }
    }

    #[test]
    fn empty_intersection_and_empty_mesh_return_none() {
        let far = Projector {
            world_from_box: Mat4::from_translation(Vec3::new(10., 0., 0.)),
            max_angle: std::f32::consts::FRAC_PI_2,
            depth_bias: 0.,
        };
        assert_eq!(project(&floor_quad(), far, 0).unwrap(), None);

        let empty = Primitive {
            vertices: vec![],
            indices: vec![],
            material: 0,
        };
        assert_eq!(
            project(&empty, identity_projector(std::f32::consts::PI, 0.), 0).unwrap(),
            None
        );
    }

    #[test]
    fn rejects_backfacing_by_angle() {
        let mut back = floor_quad();
        for v in &mut back.vertices {
            v.normal = [0., 0., -1.];
            v.position[2] = 0.;
        }
        // Flip winding so geometric normal faces -Z.
        back.indices = vec![0, 2, 1, 0, 3, 2];
        let out = project(
            &back,
            identity_projector(std::f32::consts::FRAC_PI_2, 0.),
            0,
        )
        .unwrap();
        assert_eq!(out, None);
    }

    #[test]
    fn depth_bias_moves_along_local_neg_z() {
        let out = project(
            &floor_quad(),
            identity_projector(std::f32::consts::FRAC_PI_2, 0.05),
            0,
        )
        .unwrap()
        .unwrap();
        for v in &out.vertices {
            assert!((v.position[2] + 0.05).abs() < 1e-5);
        }
    }

    #[test]
    fn rejects_noninvertible_and_nonfinite_transforms() {
        let zero_scale = Projector {
            world_from_box: Mat4::from_scale(Vec3::ZERO),
            max_angle: 1.,
            depth_bias: 0.,
        };
        assert_eq!(
            project(&floor_quad(), zero_scale, 0),
            Err(Error::NonInvertibleTransform)
        );

        let mut nan = Mat4::IDENTITY;
        nan.x_axis.x = f32::NAN;
        assert_eq!(
            project(
                &floor_quad(),
                Projector {
                    world_from_box: nan,
                    max_angle: 1.,
                    depth_bias: 0.,
                },
                0
            ),
            Err(Error::NonFiniteTransform)
        );
    }

    #[test]
    fn rejects_bad_indices_and_params() {
        let mut bad = floor_quad();
        bad.indices = vec![0, 1];
        assert_eq!(
            project(&bad, identity_projector(1., 0.), 0),
            Err(Error::InvalidIndices)
        );

        bad.indices = vec![0, 1, 99];
        assert_eq!(
            project(&bad, identity_projector(1., 0.), 0),
            Err(Error::InvalidIndices)
        );

        assert_eq!(
            project(&floor_quad(), identity_projector(f32::NAN, 0.), 0),
            Err(Error::NonFiniteParams)
        );
        assert_eq!(
            project(&floor_quad(), identity_projector(1., f32::INFINITY), 0),
            Err(Error::NonFiniteParams)
        );
        assert_eq!(
            project(&floor_quad(), identity_projector(-0.1, 0.), 0),
            Err(Error::InvalidAngle)
        );
        assert_eq!(
            project(
                &floor_quad(),
                identity_projector(std::f32::consts::PI + 0.01, 0.),
                0
            ),
            Err(Error::InvalidAngle)
        );
    }

    #[test]
    fn rejects_nonfinite_receiver_geometry() {
        let mut bad = floor_quad();
        bad.vertices[0].position[0] = f32::NAN;
        assert_eq!(
            project(&bad, identity_projector(1., 0.), 0),
            Err(Error::NonFiniteGeometry)
        );
        bad = floor_quad();
        bad.vertices[1].normal[1] = f32::INFINITY;
        assert_eq!(
            project(&bad, identity_projector(1., 0.), 0),
            Err(Error::NonFiniteGeometry)
        );
    }
}
