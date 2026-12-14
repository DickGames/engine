//! Optional hand articulation using a wrist and one child knuckle joint.
//! Bind-local fingers extend along -Y with the palm facing +Z.
use super::{Rig, Transform};
use glam::{Mat3, Quat, Vec3};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Grasp {
    /// Absolute hand orientation in rig space.
    pub orientation: Quat,
    /// Signed angles in radians. Positive closes fingers toward the palm.
    pub knuckle: f32,
    pub fingertip: f32,
    pub thumb: f32,
}
impl Grasp {
    pub fn facing(
        palm: Vec3,
        fingers: Vec3,
        knuckle: f32,
        fingertip: f32,
        thumb: f32,
    ) -> Option<Self> {
        let z = palm.try_normalize()?;
        let x = z.cross(fingers).try_normalize()?;
        if ![knuckle, fingertip, thumb].iter().all(|a| a.is_finite()) {
            return None;
        }
        Some(Self {
            orientation: Quat::from_mat3(&Mat3::from_cols(x, z.cross(x), z)),
            knuckle,
            fingertip,
            thumb,
        })
    }
}
impl<const N: usize> Rig<N> {
    pub(super) fn grasp(
        &self,
        elbow: usize,
        grip: Grasp,
        weight: f32,
        palette: &mut [Transform; N],
        end: usize,
    ) {
        let Some((wrist, w)) = self
            .joints
            .iter()
            .take(end)
            .enumerate()
            .find(|(_, j)| j.parent == Some(elbow))
        else {
            return;
        };
        let Some((digit, d)) = self
            .joints
            .iter()
            .take(end)
            .enumerate()
            .find(|(_, j)| j.parent == Some(wrist))
        else {
            return;
        };
        let old = Quat::from_array(palette[wrist].rotation);
        let pivot = old * w.origin + Vec3::from_slice(&palette[wrist].shift);
        let q = old.slerp(grip.orientation * w.bind.inverse(), weight);
        let knuckle = pivot + q * (d.origin - w.origin);
        let relative =
            (old * w.bind).inverse() * (Quat::from_array(palette[digit].rotation) * d.bind);
        let bend = relative.slerp(Quat::from_rotation_x(-grip.knuckle), weight);
        let finger = q * w.bind * bend * d.bind.inverse();
        palette[wrist] = Transform {
            rotation: q.to_array(),
            shift: (pivot - q * w.origin)
                .extend(grip.thumb * weight)
                .to_array(),
        };
        palette[digit] = Transform {
            rotation: finger.to_array(),
            shift: (knuckle - finger * d.origin)
                .extend(grip.fingertip * weight)
                .to_array(),
        };
    }
}

/// Encode a secondary hinge in three vertex attributes without growing the
/// uniform palette. Axis length is the blend weight. Distances are in metres.
pub fn digit_hinge(axis: Vec3, offset: Vec3) -> [f32; 3] {
    let a = (axis.clamp(Vec3::NEG_ONE, Vec3::ONE) * 2047.).round() + Vec3::splat(2048.);
    let b =
        (offset.clamp(Vec3::splat(-0.1), Vec3::splat(0.1)) * 20470.).round() + Vec3::splat(2048.);
    (a * (-4096.) - b).to_array()
}
/// CPU equivalent of the vertex bend, before applying the joint transform.
pub fn bend_digit(p: Vec3, data: [f32; 3], angle: f32) -> Vec3 {
    if data[0] >= 0. || angle == 0. {
        return p;
    }
    let value = -Vec3::from(data);
    let a = (value / 4096.).floor();
    let r = (value - a * 4096. - Vec3::splat(2048.)) / 20470.;
    let axis = (a - Vec3::splat(2048.)) / 2047.;
    p - r + Quat::from_scaled_axis(axis * angle) * r
}
pub const DIGIT_WGSL: &str = r#"
fn bend_digit(p:vec3<f32>,n:vec3<f32>,data:vec3<f32>,angle:f32)->mat2x3<f32>{
    let a=floor(-data/4096.);
    let r=(-data-a*4096.-vec3<f32>(2048.))/20470.;
    let axis=(a-vec3<f32>(2048.))/2047.;
    let len=length(axis);
    let theta=angle*len;
    let k=axis/max(len,0.000001);
    let s=sin(theta);
    let c=1.-cos(theta);
    return mat2x3<f32>(p+s*cross(k,r)+c*cross(k,cross(k,r)),
                       n+s*cross(k,n)+c*cross(k,cross(k,n)));
}
"#;

#[test]
fn hinge_preserves_radius_and_blends() {
    let p = Vec3::NEG_Y * 0.04;
    let data = digit_hinge(Vec3::NEG_X * 0.5, p);
    assert_eq!(bend_digit(p, data, 0.), p);
    assert!(bend_digit(p, data, std::f32::consts::PI).distance(Vec3::Z * 0.04) < 0.0001);
    assert!(Grasp::facing(Vec3::Y, Vec3::Y, 0., 0., 0.).is_none());
    let grip = Grasp::facing(Vec3::X, Vec3::Z, 0., 0., 0.).unwrap();
    assert!((grip.orientation * Vec3::NEG_Y).distance(Vec3::Z) < 0.0001);
}
