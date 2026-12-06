// Local transforms only. Interpolating accumulated skin matrices can shear
// rotating limbs. Each new sample starts from the currently displayed pose.
use super::{PoseScratch, Skeleton, Trs};
use engine_embedded::pose_quality::Detail;
use glam::Mat4;

#[derive(Default)]
pub(crate) struct Tween {
    from: Vec<Trs>,
    to: Vec<Trs>,
    touched: Vec<bool>,
    start: f32,
    last: f32,
    detail: Option<Detail>,
}
fn mix(a: Trs, b: Trs, t: f32) -> Trs {
    (
        a.0.lerp(b.0, t),
        a.1.slerp(b.1, t).normalize(),
        a.2.lerp(b.2, t),
    )
}
impl Tween {
    pub fn bytes(&self) -> usize {
        (self.from.capacity() + self.to.capacity()) * std::mem::size_of::<Trs>()
            + self.touched.capacity() * std::mem::size_of::<bool>()
    }
    pub fn reset(&mut self) {
        self.detail = None;
    }
    pub fn draw(
        &mut self,
        scratch: &mut PoseScratch,
        sk: &Skeleton,
        time: f32,
        hz: f32,
        detail: Detail,
        sampled: bool,
        approach: f32,
        out: &mut Vec<Mat4>,
    ) {
        let mut t = ((time - self.start) * hz).clamp(0., 1.);
        if sampled {
            if self.detail != Some(detail)
                || time < self.last
                || (time - self.last) * hz > 2.
                || self.to.len() != scratch.local.len()
            {
                self.from.clone_from(&scratch.local);
                self.touched.clone_from(&scratch.touched);
                t = 1.;
            } else {
                for (a, b) in self.from.iter_mut().zip(&self.to) {
                    *a = mix(*a, *b, t);
                }
                for (a, b) in self.touched.iter_mut().zip(&scratch.touched) {
                    *a |= *b;
                }
                t = 0.;
            }
            self.to.clone_from(&scratch.local);
            self.start = time;
            self.detail = Some(detail);
        }
        self.last = time;
        // Keep the sparse timeline intact. During approach scratch already
        // contains the exact local pose, so no third pose buffer is needed.
        if approach > 0. {
            for i in 0..self.from.len() {
                scratch.local[i] =
                    mix(mix(self.from[i], self.to[i], t), scratch.local[i], approach);
                scratch.touched[i] |= self.touched[i];
            }
        } else {
            scratch.local.clear();
            scratch
                .local
                .extend(self.from.iter().zip(&self.to).map(|(&a, &b)| mix(a, b, t)));
            scratch.touched.clone_from(&self.touched);
        }
        scratch.finish(sk);
        out.clone_from(&scratch.matrices);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::asset::Node;
    use glam::{Quat, Vec3};
    #[test]
    fn local_rotation_preserves_bone_length_and_discontinuities_snap() {
        let node = |parent, t| Node {
            parent,
            transform: Mat4::from_translation(t),
            trs: (t, Quat::IDENTITY, Vec3::ONE),
            mesh: None,
            skin: None,
        };
        let sk = Skeleton {
            nodes: vec![node(None, Vec3::ZERO), node(Some(0), Vec3::X)],
            order: vec![0, 1],
            skins: vec![],
            roots_meshes: vec![],
            clips: vec![],
        };
        let mut s = PoseScratch::default();
        let mut tween = Tween::default();
        let mut out = vec![];
        let mut step = |time, rotation: Option<f32>, reset| {
            if reset {
                tween.reset()
            }
            if let Some(angle) = rotation {
                s.reset(&sk);
                s.local[0].1 = Quat::from_rotation_z(angle);
                s.touched[0] = true;
            }
            tween.draw(
                &mut s,
                &sk,
                time,
                10.,
                Detail::Far,
                rotation.is_some(),
                0.,
                &mut out,
            );
            out[1].transform_point3(Vec3::ZERO)
        };
        let turn = std::f32::consts::FRAC_PI_2;
        assert_eq!(step(0., Some(0.), false), Vec3::X);
        assert_eq!(step(0.1, Some(turn), false), Vec3::X);
        assert!(step(0.15, None, false).abs_diff_eq((Vec3::X + Vec3::Y).normalize(), 1e-5));
        assert!(step(0.2, None, false).abs_diff_eq(Vec3::Y, 1e-5));
        assert_eq!(step(0.05, Some(0.), false), Vec3::X);
        assert!(step(1., Some(turn), false).abs_diff_eq(Vec3::Y, 1e-5));
        assert_eq!(step(1.01, Some(0.), true), Vec3::X);
    }
}
