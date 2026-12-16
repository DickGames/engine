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

/// Rigid pose of a carried object. Keep hand contacts in object space, so the
/// same grasp works with a different carry height, handedness or orientation.
#[derive(Clone, Copy, Debug)]
pub struct CarryPose {
    pub center: Vec3,
    pub rotation: Quat,
}

impl CarryPose {
    /// Raise a side grip within elbow range as the item's footprint approaches a tread.
    pub fn over_support(mut self, top: f32, gap: f32, size: [f32; 3], reach: f32) -> Self {
        let radius = 0.5 * size[0].hypot(size[2]);
        let t = (1. - (gap - radius) / 0.20).clamp(0., 1.);
        self.center.y +=
            (top + size[1] * 0.5 - self.center.y).clamp(0., reach.max(0.)) * t * t * (3. - 2. * t);
        self
    }

    /// Local pitch followed by yaw, in radians, with Y up and +Z forward.
    pub fn new(center: [f32; 3], yaw: f32, pitch: f32) -> Self {
        Self {
            center: center.into(),
            rotation: Quat::from_rotation_y(yaw) * Quat::from_rotation_x(pitch),
        }
    }

    pub fn relative_to(self, parent: Self) -> Self {
        Self {
            center: parent.center + parent.rotation * self.center,
            rotation: parent.rotation * self.rotation,
        }
    }

    /// Convert an object-local wrist goal into the pose's coordinate space.
    pub fn hand(self, mut goal: super::HandReach) -> super::HandReach {
        goal.target = self.center + self.rotation * goal.target;
        if let Some(grip) = &mut goal.grasp {
            grip.orientation = self.rotation * grip.orientation;
        }
        goal
    }
}

#[test]
fn carry_rotates_contact_and_palm_together() {
    use std::f32::consts::FRAC_PI_2;
    let pose = CarryPose::new([0.3, 0.6, 0.], -FRAC_PI_2, FRAC_PI_2).relative_to(CarryPose::new(
        [0., 1., 0.],
        FRAC_PI_2,
        0.,
    ));
    let hand = pose.hand(super::HandReach {
        target: -Vec3::Z * 0.1,
        positive: true,
        weight: 1.,
        grasp: Grasp::facing(Vec3::Y, Vec3::Z, 0.2, 0.1, 0.),
    });
    assert!(hand.target.distance(Vec3::new(0., 1.7, -0.3)) < 1e-5);
    assert!((hand.grasp.unwrap().orientation * Vec3::Z).distance(Vec3::Z) < 1e-5);
}

#[test]
fn side_lift_is_bounded_and_blends_before_contact() {
    let p = CarryPose::new([0., 0.5, 0.], 0., 0.);
    let h = |gap| p.over_support(0.8, gap, [0.2; 3], 0.25).center.y;
    assert_eq!(h(0.), 0.75);
    assert!(h(0.) > h(0.22) && h(0.22) > h(0.4));
    assert_eq!(h(0.4), 0.5);
}
