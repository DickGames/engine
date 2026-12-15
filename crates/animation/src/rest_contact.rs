//! Rigid biped contact in metres. Reduce the clothed bind mesh once on load.
//! No GPU readback, per-frame vertex queries or network bone transforms.
use super::{rest_leg_targets, Grasp, HandReach, Rig, Transform};
use glam::{Mat4, Quat, Vec3};

#[derive(Default)]
pub(super) struct Shape {
    thigh: f32,
    calf: f32,
    heel: f32,
    sole: f32,
    pub(super) boots: [Option<(Vec3, Vec3)>; 2],
    palm: [f32; 2],
}

/// One solution shared by the leg and torso palettes of a modular outfit.
#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct RestFit {
    /// Pelvis above the rigid seat plane (includes material deflection).
    pub lift: f32,
    /// Correction towards the lip for a short thigh or bulky boot.
    pub forward: f32,
    /// Palm contact Y in bind space, in negative / positive X order.
    palms: [f32; 2],
    floor: Option<f32>,
    inset: f32,
    pub previous: u8,
    pub mix: f32,
}
impl<const N: usize> Rig<N> {
    pub(super) fn measure(
        &mut self,
        node: gltf::Node,
        blob: &[u8],
        parent: Mat4,
        joint: Option<usize>,
    ) {
        let model = parent * Mat4::from_cols_array_2d(&node.transform().matrix());
        let joint = self.nodes.get(&node.index()).copied().or(joint);
        if let (Some(i), Some(mesh)) = (joint.filter(|&i| i < self.joints.len()), node.mesh()) {
            let j = &self.joints[i];
            let leg = self
                .legs
                .iter()
                .find_map(|chain| chain.iter().position(|&k| k == i).map(|k| (chain, k)));
            let wrist = j.parent.and_then(|k| {
                if self.joints[k].elbow {
                    Some((i, false))
                } else {
                    self.joints[k]
                        .parent
                        .filter(|&a| self.joints[a].elbow)
                        .map(|_| (k, true))
                }
            });
            if leg.is_some() || wrist.is_some() {
                for prim in mesh.primitives() {
                    let Some(verts) = prim
                        .reader(|b| (b.index() == 0).then_some(blob))
                        .read_positions()
                    else {
                        continue;
                    };
                    for pos in verts {
                        let p = model.transform_point3(Vec3::from(pos));
                        if !p.is_finite() {
                            continue;
                        }
                        if let Some((chain, k)) = leg {
                            let d = p - j.origin;
                            if k == 2 {
                                let side = usize::from(self.joints[chain[0]].origin.x > 0.);
                                let (lo, hi) = self.shape.boots[side].get_or_insert((d, d));
                                *lo = lo.min(d);
                                *hi = hi.max(d);
                                self.shape.sole = self.shape.sole.max(-d.y);
                                self.shape.heel = self.shape.heel.max(-d.z);
                            } else {
                                let v = self.joints[chain[k + 1]].origin - j.origin;
                                let axis = if k == 0 { Vec3::Z } else { Vec3::NEG_Y };
                                let local = Quat::from_rotation_arc(v.normalize_or(axis), axis) * d;
                                if k == 0 {
                                    self.shape.thigh = self.shape.thigh.max(-local.y)
                                } else {
                                    self.shape.calf = self.shape.calf.max(-local.z)
                                }
                            }
                        }
                        if let Some((w, digit)) = wrist {
                            let a = &self.joints[w];
                            let local = if digit {
                                a.bind.inverse() * (j.origin - a.origin)
                                    + j.bind.inverse() * (p - j.origin)
                            } else {
                                a.bind.inverse() * (p - a.origin)
                            };
                            let pad = &mut self.shape.palm[usize::from(a.origin.x > 0.)];
                            *pad = pad.max(local.z);
                        }
                    }
                }
            }
        }
        for child in node.children() {
            self.measure(child, blob, model, joint)
        }
    }
    /// Heights are relative to the seat top. Supply the actual lower floor, or
    /// None for a drop / water. A missing mesh uses bone-scaled clearances.
    pub fn rest_fit(
        &self,
        style: u8,
        hips: f32,
        palms: [f32; 2],
        floor: Option<f32>,
    ) -> Option<RestFit> {
        let hip = self.hip_height()?;
        let ground = matches!(style, 2..=5);
        let thigh = self.shape.thigh.max(hip * 0.115);
        let inset = match style {
            1 => 0.22,
            6 => 0.20,
            _ => 0.,
        };
        let mut forward = 0.0_f32;
        let mut lift = thigh + hips + 0.003;
        for &[a, b, c] in &self.legs {
            let [a, b, c] = [a, b, c].map(|i| self.joints[i].origin);
            if ground {
                // Leave enough space to lift a folded shin clear of the ground.
                lift = lift.max(self.shape.sole + hips + 0.005);
            } else {
                let rear = self.shape.calf.max(self.shape.heel + 0.012);
                forward = forward.max(inset + rear + 0.012 - a.z - a.distance(b));
                if let Some(h) = floor {
                    // A low seat needs a bent knee. Only move the pelvis for
                    // the part of the reach not recoverable with a comfortable bend.
                    lift = lift.max(h + self.shape.sole + b.distance(c) - a.distance(b) * 0.48);
                }
            }
        }
        Some(RestFit {
            lift,
            forward: forward.min(inset * 0.48),
            palms: palms.map(|h| hip - lift + h),
            floor: floor.map(|h| h - lift),
            inset: inset - forward.min(inset * 0.48),
            mix: 1.,
            previous: style,
        })
    }
    pub(super) fn seat_legs(
        &self,
        style: u8,
        phase: f32,
        a: Vec3,
        b: Vec3,
        c: Vec3,
        fit: Option<RestFit>,
    ) -> (Vec3, Vec3, Quat) {
        let (mut upper, mut lower, mut foot) = rest_leg_targets(style, phase, a);
        let Some(f) = fit else {
            return (upper, lower, foot);
        };
        let (u, l) = (a.distance(b), b.distance(c));
        if f.mix < 1. && matches!(f.previous, 2..=5) {
            let (p, q, r) = rest_leg_targets(f.previous, phase, a);
            upper = p.lerp(upper, f.mix).normalize_or(upper);
            lower = q.lerp(lower, f.mix).normalize_or(lower);
            foot = r.slerp(foot, f.mix);
        }
        if let Some(h) = f.floor {
            let min = h + self.shape.sole + 0.004;
            let missing = min - (u * upper.y + l * lower.y);
            if missing > 0. {
                let y = (upper.y + missing / u).min(0.96);
                upper = Vec3::Y * y
                    + Vec3::new(upper.x, 0., upper.z).normalize_or(Vec3::Z) * (1. - y * y).sqrt();
                if u * y + l * lower.y < min {
                    let sy = ((min - u * y) / l).clamp(-1., 1.);
                    lower = Vec3::Y * sy + Vec3::Z * (1. - sy * sy).sqrt();
                }
            }
        }
        if matches!(style, 1 | 6) {
            let knee = a.z + upper.z * u;
            let limit = (f.inset + self.shape.heel + 0.018 - knee) / l;
            if lower.z < limit {
                let z = limit.min(0.95);
                lower = Vec3::Z * z - Vec3::Y * (1. - z * z).sqrt();
                foot = Quat::IDENTITY;
            }
        }
        (upper, lower, foot)
    }
    pub(super) fn plant_hands(
        &self,
        fit: RestFit,
        style: u8,
        bend: f32,
        palette: &mut [Transform; N],
        end: usize,
        occupied: impl Fn(bool) -> bool,
    ) {
        let z = if matches!(style, 2..=5) { -0.15 } else { 0. };
        for (i, side) in [-1., 1.].into_iter().enumerate() {
            if occupied(i == 1) {
                continue;
            }
            let Some((elbow, e)) = self
                .joints
                .iter()
                .enumerate()
                .find(|(_, j)| j.elbow && j.origin.x * side > 0.)
            else {
                continue;
            };
            let Some(s) = e.parent else { continue };
            let width = (self.joints[s].origin.x.abs() + 0.05).clamp(0.18, 0.32);
            let y = fit.palms[i] + self.shape.palm[i].max(0.023) + 0.003;
            // A small clavicle depression closes the reach deficit without
            // stretching the forearm or moving the torso through the support.
            if let Some(w) = self.joints.iter().find(|j| j.parent == Some(elbow)) {
                let shoulder = self.joints[s].origin;
                let a = Quat::from_array(palette[s].rotation) * shoulder
                    + Vec3::from_slice(&palette[s].shift);
                let reach = shoulder.distance(e.origin) + e.origin.distance(w.origin);
                let delta = Vec3::new(width * side, y, z) - a;
                let shift = delta.normalize_or_zero()
                    * (delta.length() - reach + 0.002).clamp(0., reach * 0.125)
                    * bend;
                for j in s..end.min(self.joints.len()) {
                    let mut root = j;
                    while root != s {
                        let Some(parent) = self.joints[root].parent else {
                            break;
                        };
                        root = parent;
                    }
                    if root == s {
                        let t = &mut palette[j].shift;
                        *t = (Vec3::from_slice(t) + shift).extend(t[3]).to_array();
                    }
                }
            }
            // Orient the flat palm separately from the two-bone reach.
            self.reach(
                HandReach {
                    target: Vec3::new(width * side, y, z),
                    positive: i == 1,
                    weight: bend,
                    grasp: Grasp::facing(Vec3::NEG_Y, Vec3::new(side * 0.35, 0., 1.), 0., 0., 0.),
                },
                palette,
                end,
            );
        }
    }
}

#[test]
fn short_thigh_and_boot_clear_the_drop_during_swing() {
    use super::{Joint, Track};
    let joints = [0.67, 0.39, 0.09]
        .into_iter()
        .enumerate()
        .map(|(i, y)| Joint {
            origin: Vec3::new(0.1, y, 0.),
            parent: i.checked_sub(1),
            part: 2,
            bind: Quat::IDENTITY,
            local: Quat::IDENTITY,
            knee: i == 1,
            elbow: false,
            overlay: None,
            track: Track {
                times: vec![],
                rotations: vec![],
            },
        })
        .collect();
    let rig = Rig::<3> {
        shape: Shape {
            thigh: 0.113,
            heel: 0.083,
            calf: 0.08,
            sole: 0.094,
            ..Default::default()
        },
        actions: vec![],
        overlay_seconds: 1.,
        fade_seconds: 0.1,
        nodes: Default::default(),
        joints,
        duration: 1.,
        legs: vec![[0, 1, 2]],
        head: None,
        head_parent: None,
    };
    let hard = rig.rest_fit(1, 0., [0.; 2], None).unwrap();
    let soft = rig.rest_fit(1, -0.025, [-0.025; 2], None).unwrap();
    assert!((hard.lift - soft.lift - 0.025).abs() < 1e-5);
    assert!(hard.forward > 0. && hard.forward < 0.1);
    let [a, b, c] = [0, 1, 2].map(|i| rig.joints[i].origin);
    for i in 0..32 {
        let (t, s, _) = rig.seat_legs(1, i as f32 * 0.2, a, b, c, Some(hard));
        let ankle = a + t * a.distance(b) + s * b.distance(c);
        assert!(ankle.z + hard.forward - 0.083 >= 0.22);
        let low = rig.rest_fit(6, 0., [0.; 2], Some(-0.28)).unwrap();
        let (t, s, _) = rig.seat_legs(6, 0., a, b, c, Some(low));
        assert!(low.lift + t.y * a.distance(b) + s.y * b.distance(c) - 0.094 >= -0.28);
    }
}
