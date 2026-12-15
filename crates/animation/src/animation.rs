//! Rigid glTF node animation. Vertices are in bind space. Each palette
//! entry includes all its animated ancestors. Biped parts are numbered
//! head (0), torso/arms (1) and legs (2). Games supply names and clip timing.
#[path="animation_transitions.rs"]
mod transitions;
pub use transitions::{Transition,SeatBlend,ChairSample,hinged};
#[path="rest_contact.rs"]
mod rest_contact;
pub use rest_contact::RestFit;
#[path="arm_reach.rs"]
mod arm_reach;
#[path="throw.rs"]
mod throw;
pub use throw::ThrowStyle;
pub use arm_reach::HandReach;
#[path="grasp.rs"]
mod grasp;
pub use grasp::{CarryPose, Grasp, digit_hinge, bend_digit, DIGIT_WGSL};
use glam::{Mat4, Quat, Vec2, Vec3};
use std::collections::HashMap;

#[derive(Clone, Copy, Default)]
pub enum Bone {
    #[default]
    Other,
    Head,
    Hip,
    Knee,
    Elbow,
}

#[derive(Clone, Copy)]
pub struct Clips<'a> {
    pub walk: &'a str,
    pub overlay: &'a str,
    pub overlay_seconds: f32,
    pub fade_seconds: f32,
}

#[derive(Clone, Copy, Default, PartialEq)]
pub struct Gait {
    pub phase: f32,
    pub stride_yaw: f32,
    pub weight: f32,
    pub run: f32,
    speed: f32,
}
impl Gait {
    pub fn stride(run: f32) -> f32 {
        1. + 0.90 * run
    }
    /// Match vertical body travel to the two support phases of each stride.
    pub fn running_sink(phase: f32, run: f32) -> f32 {
        Self::lowering(run) - run * 0.016 * (1. - (2. * (phase - 1.04)).cos())
    }
    pub fn lowering(run: f32) -> f32 {
        0.085 + 0.045 * run
    }

    pub fn is_warp(travel: Vec2) -> bool {
        travel.length_squared() > 1.
    }
    pub fn advance(&mut self, travel: Vec2, yaw: f32, dt: f32) -> f32 {
        let meters = travel.length();
        let (sin, cos) = yaw.sin_cos();
        let along = travel.dot(Vec2::new(sin, cos));
        let lateral = travel.dot(Vec2::new(cos, -sin));
        let sign = if along < -0.05 * meters { -1. } else { 1. };
        if Self::is_warp(travel) {
            *self = Self::default();
        } else if dt > 0. {
            let blend = 1. - (-10. * dt).exp();
            if meters > 0.00001 {
                let angle = (sign * lateral).atan2(sign * along);
                self.stride_yaw += (angle - self.stride_yaw) * blend;
            }
            self.speed += (meters / dt - self.speed) * blend;
            self.run = ((self.speed - 2.6) / 1.65).clamp(0., 1.);
            let weight = (meters / (dt * 1.6)).clamp(0., 1.);
            self.weight += (weight - self.weight) * (1. - (-16. * dt).exp());
            // End the easing tail so stationary instances can reuse their palettes.
            if weight == 0. && self.weight < 1e-5 {
                self.weight = 0.;
            }
            let stride = Self::stride(self.run) * self.weight.max(0.08);
            self.phase = (self.phase + sign * meters * std::f32::consts::TAU / stride)
                .rem_euclid(std::f32::consts::TAU);
        }
        self.phase.sin() * self.weight * (1. + 0.75 * self.run)
    }
}
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub struct Transform {
    pub rotation: [f32; 4],
    pub shift: [f32; 4],
}

struct Track {
    times: Vec<f32>,
    rotations: Vec<Quat>,
}

impl Track {
    fn sample(&self, time: f32) -> Quat {
        let right = self.times.partition_point(|&t| t <= time);
        if right == 0 {
            return self.rotations[0];
        }
        if right == self.times.len() {
            return self.rotations[right - 1];
        }
        let t = (time - self.times[right - 1]) / (self.times[right] - self.times[right - 1]);
        self.rotations[right - 1].slerp(self.rotations[right], t)
    }
}

/// A one-shot rotation clip. Slot indexes the names passed to Rig::load_actions.
/// The caller owns time so a remote actor can start partway through a clip.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Action {
    slot: usize,
    elapsed: f32,
    seconds: f32,
    held_weight: Option<f32>,
    strike: Option<(bool, f32)>,
}
impl Action {
    pub fn start(slot: usize, seconds: f32) -> Option<Self> {
        (seconds.is_finite() && seconds > 0.).then_some(Self {
            slot,
            elapsed: 0.,
            strike: None,
            held_weight: None,
            seconds,
        })
    }
    /// Swing the leg on the selected local X side. The normal two-link
    /// solver keeps both segments rigid and the supporting foot in its gait.
    pub fn kick(positive_x: bool, power: f32) -> Option<Self> {
        if !(0.0..=1.).contains(&power) { return None }
        let mut action = Self::start(usize::MAX, 0.35 + power * 0.14)?;
        action.strike = Some((positive_x, power));
        Some(action)
    }
    fn foot_offset(self, x: f32) -> Vec3 {
        let Some((positive, power)) = self.strike else { return Vec3::ZERO };
        if (x > 0.) != positive { return Vec3::ZERO }
        let t = self.elapsed / self.seconds;
        let back = Vec3::new(0., 0.06 + power * 0.07, -0.08 - power * 0.15);
        let follow = Vec3::new(0., 0.11 + power * 0.13, 0.37 + power * 0.17);
        let (a,b,u) = if t < 0.21 {
            (Vec3::ZERO, back, t/0.21)
        } else if t < 0.54 {
            (back, follow, (t-0.21)/0.33)
        } else {
            (follow, Vec3::ZERO, (t-0.54)/0.46)
        };
        a.lerp(b, u*u*(3.-2.*u))
    }
    /// Seek a finite action on an external timeline. The end is exclusive,
    /// just as in advance. A held pose has no finite playback clock.
    pub fn seek(mut self, phase: f32) -> Option<Self> {
        if self.held_weight.is_some() || !(0.0..1.0).contains(&phase) {
            return None;
        }
        self.elapsed = phase * self.seconds;
        Some(self)
    }
    /// Hold a normalized clip sample indefinitely. Unkeyed joints keep their
    /// locomotion. The caller controls the weight during approach and release.
    pub fn held(slot: usize, phase: f32, weight: f32) -> Option<Self> {
        (phase.is_finite() && weight.is_finite()).then_some(Self {
            slot,
            elapsed: phase.clamp(0., 1.),
            seconds: 1.,
            strike: None,
            held_weight: Some(weight.clamp(0., 1.)),
        })
    }
    pub fn advance(mut self, dt: f32) -> Option<Self> {
        if self.held_weight.is_some() {
            return (dt.is_finite() && dt >= 0.).then_some(self);
        }
        self.elapsed += dt;
        (dt >= 0. && self.elapsed < self.seconds).then_some(self)
    }
    fn blend(self, fade: f32) -> f32 {
        if let Some(w) = self.held_weight {
            return w;
        }
        let edge = self.elapsed.min(self.seconds - self.elapsed);
        let t = (edge / fade.min(self.seconds * 0.5)).clamp(0., 1.);
        t * t * (3. - 2. * t)
    }
}
struct ActionClip {
    duration: f32,
    tracks: Vec<Option<Track>>,
}

#[derive(Clone, Copy, PartialEq, Default)]
pub struct Pose {
    pub phase: f32,
    pub stride_yaw: f32,
    pub weight: f32,
    pub run: f32,
    pub overlay: Option<f32>,
    pub action: Option<Action>,
    pub head_yaw: f32,
    /// Bend the legs into a chair pose in the +Z facing convention.
    pub seated: bool,
    /// Continuous leg flexion from standing to seated. seated=true forces full flexion.
    pub seat_weight: f32,
    /// Resting leg layout while seated: 0 chair, 1 dangling swing, 2–5 ground variants.
    pub rest_style: u8,
    pub rest_fit: Option<RestFit>,
    pub reach: Option<HandReach>,
    /// Independent grip for the opposite arm.
    pub second_reach: Option<HandReach>,
    /// Normalized crouch for a low reach. Feet remain planted during the dip.
    pub crouch: f32,
    /// Torso rotation around the hips in radians (forward, lateral).
    /// Applied before hand IK. Does not move planted legs.
    pub torso: [f32;2],
}

/// Thigh/shin aim directions and ankle rotation for a seated rest layout.
fn rest_leg_targets(style: u8, phase: f32, hip: Vec3) -> (Vec3, Vec3, Quat) {
    let side = if hip.x >= 0. { 1. } else { -1. };
    let extended = (
        Vec3::new(side * 0.23, 0.03, 0.9).normalize_or(Vec3::Z),
        Vec3::new(side * 0.19, -0.015, 0.92).normalize_or(Vec3::Z),
        Quat::from_rotation_y(side * 0.18),
    );
    let knees_up = (
        Vec3::new(side * 0.18, 0.72, 0.7).normalize_or(Vec3::Z),
        Vec3::new(side * 0.08, -0.79, -0.49).normalize_or(Vec3::NEG_Y),
        Quat::IDENTITY,
    );
    match style {
        1 => {
            let swing = (phase + if side < 0. { std::f32::consts::PI } else { 0. }).sin() * 0.28;
            (
                Vec3::Z,
                Vec3::new(side * swing * 0.25, -1., swing * 0.55).normalize_or(Vec3::NEG_Y),
                Quat::from_rotation_x(swing * 0.45),
            )
        }
        2 => extended,
        3 => knees_up,
        4 => {
            if side > 0. {
                extended
            } else {
                knees_up
            }
        }
        5 => (
            Vec3::new(side * 0.69, 0.18, 0.53).normalize_or(Vec3::Z),
            Vec3::new(-side * 0.96, -0.12, 0.12).normalize_or(Vec3::Z),
            Quat::from_rotation_y(-side * 0.35),
        ),
        _ => (Vec3::Z, Vec3::NEG_Y, Quat::IDENTITY),
    }
}

pub struct Joint {
    pub parent: Option<usize>,
    pub origin: Vec3,
    bind: Quat,
    local: Quat,
    track: Track,
    pub part: usize,
    pub knee: bool,
    elbow: bool,
    overlay: Option<Track>,
}

pub struct Rig<const MAX_JOINTS: usize> {
    shape: rest_contact::Shape,
    actions: Vec<ActionClip>,
    overlay_seconds: f32,
    fade_seconds: f32,
    pub nodes: HashMap<usize, usize>,
    pub joints: Vec<Joint>,
    duration: f32,
    legs: Vec<[usize; 3]>,
    pub head: Option<Vec3>,
    head_parent: Option<usize>,
}

fn rotation_tracks(
    clip: gltf::Animation<'_>,
    blob: &[u8],
) -> Result<HashMap<usize, Track>, String> {
    let mut tracks = HashMap::new();
    for channel in clip.channels() {
        let reader = channel.reader(|_| Some(blob));
        let times: Vec<_> = reader.read_inputs().ok_or("Missing joint times")?.collect();
        let Some(gltf::animation::util::ReadOutputs::Rotations(values)) = reader.read_outputs()
        else {
            return Err("Clip needs rotation channels".into());
        };
        let rotations: Vec<_> = values
            .into_f32()
            .map(|q| Quat::from_array(q).normalize())
            .collect();
        if channel.sampler().interpolation() != gltf::animation::Interpolation::Linear
            || times.len() < 2
            || times.len() != rotations.len()
            || times.iter().any(|t| !t.is_finite() || *t < 0.)
            || rotations.iter().any(|q| !q.is_finite())
            || times.windows(2).any(|t| t[1] <= t[0])
        {
            return Err("Invalid rig keyframes".into());
        }
        tracks.insert(channel.target().node().index(), Track { times, rotations });
    }
    Ok(tracks)
}
impl<const MAX_JOINTS: usize> Rig<MAX_JOINTS> {
    pub fn load(
        bytes: &[u8],
        scale: f32,
        clips: Clips<'_>,
        classify: impl Fn(&str) -> Bone,
    ) -> Result<Self, String> {
        Self::load_actions(bytes, scale, clips, &[], classify)
    }
    /// Load selected GLB rotations once. Sparse clips affect only their keyed
    /// locomotion joints. Moving legs keep foot placement, and each actor
    /// can play the same clip independently at a different speed.
    pub fn load_actions(
        bytes: &[u8],
        scale: f32,
        clips: Clips<'_>,
        names: &[&str],
        classify: impl Fn(&str) -> Bone,
    ) -> Result<Self, String> {
        if !scale.is_finite()
            || scale <= 0.
            || !clips.fade_seconds.is_finite()
            || clips.fade_seconds <= 0.
            || !clips.overlay_seconds.is_finite()
            || clips.overlay_seconds <= 0.
        {
            return Err("Invalid rig scale or overlay timing".into());
        }
        let file = gltf::Gltf::from_slice(bytes).map_err(|e| e.to_string())?;
        let clip = file.animations().find(|a| a.name() == Some(clips.walk));
        let blob = file.blob.as_deref().ok_or("Missing figure buffer")?;
        let mut tracks = clip
            .map(|c| rotation_tracks(c, blob))
            .transpose()?
            .unwrap_or_default();
        let duration = tracks
            .values()
            .map(|t| *t.times.last().unwrap())
            .fold(0_f32, f32::max);
        let overlay = file.animations().find(|a| a.name() == Some(clips.overlay));
        let mut overlay_tracks = overlay
            .map(|clip| rotation_tracks(clip, blob))
            .transpose()?
            .unwrap_or_default();
        if tracks.len() >= MAX_JOINTS {
            return Err("Invalid rig joint count".into());
        }
        let mut rig = Rig {
            shape: Default::default(),
            actions: Vec::new(),
            overlay_seconds: clips.overlay_seconds,
            fade_seconds: clips.fade_seconds,
            nodes: HashMap::new(),
            joints: Vec::new(),
            legs: Vec::new(),
            duration,
            head_parent: None,
            head: None,
        };
        for node in file.default_scene().ok_or("Missing figure scene")?.nodes() {
            rig.collect(
                node,
                Mat4::from_scale(Vec3::splat(scale)),
                None,
                &mut tracks,
                &mut overlay_tracks,
                &classify,
            );
        }
        if !tracks.is_empty() || (rig.joints.is_empty() && rig.head.is_none()) {
            return Err("Animated joint outside the figure".into());
        }
        for (ankle, joint) in rig.joints.iter().enumerate() {
            if let Some(knee) = joint.parent.filter(|&i| rig.joints[i].knee) {
                if let Some(hip) = rig.joints[knee].parent {
                    rig.legs.push([hip, knee, ankle]);
                }
            }
        }
        for node in file.default_scene().ok_or("Missing figure scene")?.nodes() {
            rig.measure(node,blob,Mat4::from_scale(Vec3::splat(scale)),None);
        }
        for &name in names {
            let clip = file
                .animations()
                .find(|a| a.name() == Some(name))
                .ok_or_else(|| format!("Missing animation {name}"))?;
            let mut tracks: Vec<Option<Track>> = (0..rig.joints.len()).map(|_| None).collect();
            let mut duration = 0_f32;
            for (node, track) in rotation_tracks(clip, blob)? {
                let index = *rig
                    .nodes
                    .get(&node)
                    .ok_or("Action targets an unknown joint")?;
                duration = duration.max(*track.times.last().unwrap());
                *tracks
                    .get_mut(index)
                    .ok_or("Action targets a reserved joint")? = Some(track);
            }
            if duration <= 0. {
                return Err(format!("Empty animation {name}"));
            }
            rig.actions.push(ActionClip { duration, tracks });
        }
        Ok(rig)
    }

    fn collect(
        &mut self,
        node: gltf::Node,
        parent_bind: Mat4,
        parent: Option<usize>,
        tracks: &mut HashMap<usize, Track>,
        overlay_tracks: &mut HashMap<usize, Track>,
        classify: &impl Fn(&str) -> Bone,
    ) {
        let bind = parent_bind * Mat4::from_cols_array_2d(&node.transform().matrix());
        let mut nearest = parent;
        let role = classify(node.name().unwrap_or_default());
        if let Some(track) = tracks.remove(&node.index()) {
            let (_, rotation, origin) = bind.to_scale_rotation_translation();
            let (_, local, _) = node.transform().decomposed();
            nearest = Some(self.joints.len());
            self.nodes.insert(node.index(), self.joints.len());
            let part = parent.map(|i| self.joints[i].part).unwrap_or_else(|| {
                if matches!(role, Bone::Hip) {
                    2
                } else {
                    1
                }
            });
            self.joints.push(Joint {
                part,
                parent,
                origin,
                bind: rotation,
                local: Quat::from_array(local),
                track,
                knee: matches!(role, Bone::Knee),
                elbow: matches!(role, Bone::Elbow),
                overlay: overlay_tracks.remove(&node.index()),
            });
        }
        if matches!(role, Bone::Head) {
            self.head_parent = parent;
            self.head = Some(bind.transform_point3(Vec3::ZERO));
            self.nodes.insert(node.index(), MAX_JOINTS - 1);
        }
        for child in node.children() {
            self.collect(child, bind, nearest, tracks, overlay_tracks, classify);
        }
    }

    /// Two-link leg solve in figure space. During stance the sole moves
    /// opposite the actor at exactly its ground speed. Reversing phase
    /// traverses the same contact and recovery paths in reverse.
    fn place_feet(
        &self,
        phase: f32,
        angle: f32,
        weight: f32,
        run: f32,
        dip: Vec3,
        kick: Option<Action>,
        palette: &mut [Transform; MAX_JOINTS],
    ) {
        let stride = Gait::stride(run);
        let sink = Gait::running_sink(phase, run);
        let (sin, cos) = angle.sin_cos();
        let direction = Vec3::new(sin, 0., cos);
        for &[hip, knee, ankle] in &self.legs {
            let [a, b, c] = [hip, knee, ankle].map(|i| self.joints[i].origin);
            let cycle =
                (phase / std::f32::consts::TAU + if a.x < 0. { 0.5 } else { 0. }).rem_euclid(1.);
            let stance = 0.5 - 0.17 * run;
            let (offset, lift) = if cycle < stance {
                (stance * 0.5 - cycle, 0.)
            } else {
                let s = (cycle - stance) / (1. - stance);
                (
                    stance * (s * s * (3. - 2. * s) - 0.5),
                    (std::f32::consts::PI * s).sin().powi(2),
                )
            };
            let target = c + kick.map_or(Vec3::ZERO, |action| action.foot_offset(a.x)) + weight
                * (direction * (offset * stride) + Vec3::Y * (sink + lift * (0.075 + 0.16 * run)));
            let upper = b - a;
            let lower = c - b;
            if upper.length_squared() < 1e-12
                || lower.length_squared() < 1e-12
                || a.distance_squared(target) < 1e-12
            {
                continue;
            }
            let a = a + dip;
            let axis = (target - a).normalize();
            let d = a.distance(target).min(upper.length() + lower.length());
            let along = (upper.length_squared() + d * d - lower.length_squared()) / (2. * d);
            let height = (upper.length_squared() - along * along).max(0.).sqrt();
            // Knees bend toward the front even when walking sideways.
            let bend = (Vec3::Z - axis * axis.z).normalize_or_zero();
            let knee_point = a + axis * along + bend * height;
            let upper_rot =
                Quat::from_rotation_arc(upper.normalize(), (knee_point - a).normalize());
            let ankle_point = a + axis * d;
            let lower_rot =
                Quat::from_rotation_arc(lower.normalize(), (ankle_point - knee_point).normalize());
            // Roll the toe during recovery, returning flat before contact.
            let foot = Quat::from_axis_angle(Vec3::new(cos, 0., -sin),
                weight * lift * 0.4 * run);
            for (i, q, shift) in [
                (hip, upper_rot, a - upper_rot * (a - dip)),
                (knee, lower_rot, knee_point - lower_rot * b),
                (ankle, foot, ankle_point - foot * c),
            ] {
                palette[i] = Transform {
                    rotation: q.to_array(),
                    shift: shift.extend(0.).to_array(),
                };
            }
        }
    }

    /// Mean bind hip height for aligning a modular outfit to a seat anchor.
    pub fn hip_height(&self) -> Option<f32> {
        (!self.legs.is_empty()).then(|| self.legs.iter()
            .map(|leg| self.joints[leg[0]].origin.y).sum::<f32>() / self.legs.len() as f32)
    }

    pub fn sample_part(&self, part: usize, pose: Pose, palette: &mut [Transform; MAX_JOINTS]) {
        self.sample_until(part, pose, palette, self.joints.len());
    }

    fn sample_until(&self, part: usize, pose: Pose, palette: &mut [Transform; MAX_JOINTS], end: usize) {
        let Pose {
            phase,
            stride_yaw,
            weight,
            run,
            overlay,
            action,
            head_yaw, seated, seat_weight, rest_style, rest_fit, reach, second_reach, crouch, torso,
        } = pose;
        if part == 0 {
            let Some(pivot) = self.head else { return };
            let mut turn = Quat::from_rotation_y(head_yaw);
            let mut shift = pivot - turn * pivot;
            // Head-only draws and picking can precede the torso draw. Resolve
            // the ancestor chain without depending on another part's palette.
            if let Some(parent) = self.head_parent {
                let mut bones = *palette;
                self.sample_until(self.joints[parent].part, pose, &mut bones, parent + 1);
                let base = Quat::from_array(bones[parent].rotation);
                shift = base * shift + Vec3::from_slice(&bones[parent].shift);
                turn = base * turn;
            }
            palette[MAX_JOINTS - 1] = Transform {
                rotation: turn.to_array(),
                shift: shift.extend(0.).to_array(),
            };
            return;
        }
        let crouch = crouch.clamp(0., 1.);
        let dip = Vec3::new(0., -0.39, -0.095) * crouch;
        let bend=if seated {1.} else {seat_weight.clamp(0.,1.)};
        if part == 2 && bend>0. && !self.legs.is_empty() {
            for &[hip, knee, ankle] in &self.legs {
                let [a,b,c] = [hip,knee,ankle].map(|i|self.joints[i].origin);
                if a.distance_squared(b)<1e-12 || b.distance_squared(c)<1e-12 { continue; }
                let (thigh_dir, shin_dir, foot_rot) = self.seat_legs(rest_style,phase,a,b,c,rest_fit);
                let thigh = Quat::from_rotation_arc((b-a).normalize_or_zero(), thigh_dir);
                let shin = Quat::from_rotation_arc((c-b).normalize_or_zero(), shin_dir);
                let thigh = Quat::IDENTITY.slerp(thigh,bend);
                let shin = Quat::IDENTITY.slerp(shin,bend);
                let foot_q = Quat::IDENTITY.slerp(foot_rot, bend);
                let bent = a + thigh*(b-a);
                let foot = bent + shin*(c-b);
                for (i,q,t) in [(hip,thigh,a-thigh*a),(knee,shin,bent-shin*b),
                                (ankle,foot_q,foot-foot_q*c)] {
                    palette[i]=Transform{rotation:q.to_array(),shift:t.extend(0.).to_array()};
                }
            }
            return;
        }
        let kick = action.filter(|a| a.strike.is_some());
        if part == 2 && !self.legs.is_empty() && (weight > 0.0001 || crouch > 0. || kick.is_some()) {
            self.place_feet(phase, stride_yaw, weight, run, dip, kick, palette);
            return;
        }
        let active = action.and_then(|a| {
            self.actions.get(a.slot).map(|clip| {
                (
                    clip,
                    a.elapsed / a.seconds * clip.duration,
                    a.blend(self.fade_seconds),
                )
            })
        });
        let time = phase / std::f32::consts::TAU * self.duration;
        for (i, joint) in self.joints.iter().take(end).enumerate() {
            if joint.part != part {
                continue;
            }
            // Flex the knee during leg recovery, then extend before footfall.
            let sample_time = if joint.knee {
                (time + self.duration * 0.42) % self.duration
            } else {
                time
            };
            let amplitude = if joint.knee {
                1.12 + 0.78 * run
            } else {
                1.18 + 0.54 * run
            };
            let mut walk = joint
                .local
                .slerp(joint.track.sample(sample_time), weight * amplitude);
            if joint.part == 2 && joint.parent.is_none() {
                // Rotate the hip swing plane toward the local travel direction.
                let turn = Quat::from_rotation_y(stride_yaw);
                walk = joint.local * turn * (joint.local.inverse() * walk) * turn.inverse();
            }
            if joint.elbow {
                walk *= Quat::from_rotation_x(-weight * (0.10 + 0.72 * run));
            }
            let local = match (&joint.overlay, overlay) {
                (Some(track), Some(t)) => {
                    let blend = (t.min(self.overlay_seconds - t) / self.fade_seconds).clamp(0., 1.);
                    walk.slerp(track.sample(t), blend)
                }
                _ => walk,
            };
            let local = match active
                .and_then(|(clip, t, w)| clip.tracks[i].as_ref().map(|track| (track, t, w)))
            {
                Some((track, t, w)) => local.slerp(track.sample(t), w),
                None => local,
            };
            let mut rot = joint.bind * (joint.local.inverse() * local) * joint.bind.inverse();
            let mut shift = joint.origin - rot * joint.origin;
            if let Some(parent) = joint.parent {
                let parent = &palette[parent];
                let pr = Quat::from_array(parent.rotation);
                shift = pr * shift + Vec3::from_slice(&parent.shift);
                rot = pr * rot;
            } else if part == 1 && (crouch > 0. || torso != [0.;2]) {
                let pivot = Vec3::Y * self.hip_height().unwrap_or(0.8);
                // A deep squat brings the shoulders over the knees for floor pickups.
                let tilt = Quat::from_rotation_z(torso[1].clamp(-0.6,0.6))
                    * Quat::from_rotation_x((0.9 + 0.14 * crouch.powi(3)) * crouch + torso[0].clamp(-0.8,0.8));
                shift = pivot + dip + tilt * (shift - pivot);
                rot = tilt * rot;
            }
            palette[i] = Transform {
                rotation: rot.to_array(),
                shift: [shift.x, shift.y, shift.z, 0.],
            };
        }
        if part==1 {
            if let Some(fit)=rest_fit.filter(|_|bend>0.) {
                self.plant_hands(fit,rest_style,bend,palette,end,|side|
                    [reach,second_reach].into_iter().flatten().any(|r|r.positive==side));
            }
            if let Some(goal)=reach {self.reach(goal,palette,end);}
            else if rest_fit.is_none() && second_reach.is_none() && bend > 0. && matches!(rest_style, 1..=5) {
                let w = bend * 0.82;
                let y=self.hip_height().unwrap_or(0.76)-0.045;
                let z=if rest_style==1 {0.045} else {-0.14};
                self.reach(HandReach{target:Vec3::new(0.26,y,z),positive:true,weight:w,grasp:None},palette,end);
                self.reach(HandReach{target:Vec3::new(-0.26,y,z),positive:false,weight:w,grasp:None},palette,end);
            }
            if let Some(goal)=second_reach {
                if !reach.is_some_and(|r| r.positive==goal.positive){self.reach(goal,palette,end);}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn external_phase_matches_local_playback_and_expires() {
        let clip = Action::start(3, 6.).unwrap();
        assert!(clip.seek(0.75) == clip.advance(4.5));
        assert!(clip.seek(0.75).unwrap().seek(0.) == Some(clip));
        for end in [1., -1., f32::NAN, f32::INFINITY] {
            assert!(clip.seek(end).is_none());
        }
        assert!(Action::held(1, 0., 1.).unwrap().seek(0.2).is_none());
    }
    #[test]
    fn track_clamps_and_blends_shortest_arc() {
        let t = Track {
            times: vec![0., 2.],
            rotations: vec![Quat::IDENTITY, Quat::from_rotation_y(1.)],
        };
        for (time, angle) in [(-1., 0.), (1., 0.5), (3., 1.)] {
            assert!(t.sample(time).angle_between(Quat::from_rotation_y(angle)) < 0.001);
        }
    }
    #[test]
    fn reverse_and_warp() {
        let mut gait = Gait::default();
        gait.advance(-Vec2::Y * 0.01, 0., 0.016);
        assert!(gait.phase > std::f32::consts::PI);
        gait.advance(Vec2::Y * 2., 0., 0.016);
        assert!(gait == Gait::default());
    }
    #[test]
    fn torso_hinges_at_hip_and_carries_head() {
        let joint=Joint{parent:None,origin:Vec3::Y,bind:Quat::IDENTITY,local:Quat::IDENTITY,
            track:Track{times:vec![0.,1.],rotations:vec![Quat::IDENTITY;2]},
            part:1,knee:false,elbow:false,overlay:None};
        let rig=Rig::<2>{shape:Default::default(),actions:vec![],nodes:HashMap::new(),duration:1.,overlay_seconds:1.,
            fade_seconds:0.1,head_parent:Some(0),head:Some(Vec3::Y*1.6),legs:vec![],joints:vec![joint]};
        let mut bones=[<Transform as bytemuck::Zeroable>::zeroed();2];
        let pose=Pose{seated:true,torso:[0.25,0.],..Default::default()};
        for i in [1,0]{rig.sample_part(i,pose,&mut bones);}
        let point=|i:usize,y:f32|Quat::from_array(bones[i].rotation)*Vec3::Y*y+Vec3::from_slice(&bones[i].shift);
        assert!(point(0,0.8).distance(Vec3::Y*0.8)<1e-5);
        assert!(point(1,1.6).z>0.18);
    }
    #[test]
    fn seated_preserves_leg_lengths_and_flat_foot() {
        let joints = [1.,0.6,0.1].into_iter().enumerate().map(|(i,y)|Joint {
            parent:i.checked_sub(1), origin:Vec3::Y*y, bind:Quat::IDENTITY, local:Quat::IDENTITY,
            track:Track{times:vec![0.,1.],rotations:vec![Quat::IDENTITY;2]},
            part:2,knee:i==1,elbow:false,overlay:None
        }).collect();
        let rig=Rig::<3>{shape:Default::default(),actions:vec![],nodes:HashMap::new(),duration:1.,overlay_seconds:1.,
            fade_seconds:0.1,head_parent:None,head:None,legs:vec![[0,1,2]],joints};
        assert_eq!(rig.hip_height(),Some(1.));
        let mut bones=[<Transform as bytemuck::Zeroable>::zeroed();3];
        rig.sample_part(2,Pose{crouch:1.,..Default::default()},&mut bones);
        let hip=Quat::from_array(bones[0].rotation)*Vec3::Y+Vec3::from_slice(&bones[0].shift);
        assert!((hip.y-0.61).abs()<1e-5);
        assert!(Vec3::from_slice(&bones[2].shift).length()<1e-5);
        rig.sample_part(2,Pose{seat_weight:0.5,..Default::default()},&mut bones);
        let knee=Quat::from_array(bones[0].rotation)*Vec3::Y*0.6+Vec3::from_slice(&bones[0].shift);
        assert!(knee.z>0.2 && knee.z<0.35);
        assert!((knee.distance(Vec3::Y)-0.4).abs()<1e-5);
        assert!(knee.distance(Vec3::Y*0.6+Vec3::from_slice(&bones[1].shift))<1e-5);
        rig.sample_part(2,Pose{seated:true,..Default::default()},&mut bones);
        let point=|i:usize,p:Vec3|Quat::from_array(bones[i].rotation)*p+Vec3::from_slice(&bones[i].shift);
        for (i,target) in [(1,Vec3::new(0.,1.,0.4)),(2,Vec3::new(0.,0.5,0.4))] {
            for j in [i-1,i] {assert!(point(j,rig.joints[i].origin).distance(target)<1e-5);}
        }
        assert_eq!(bones[2].rotation,Quat::IDENTITY.to_array());
    }
    #[test]
    fn rest_styles_preserve_lengths_and_dangling_swings() {
        let chain = |x: f32, base: usize| {
            [1., 0.6, 0.1].into_iter().enumerate().map(move |(i, y)| Joint {
                parent: i.checked_sub(1).map(|p| base + p),
                origin: Vec3::new(x, y, 0.),
                bind: Quat::IDENTITY,
                local: Quat::IDENTITY,
                track: Track { times: vec![0., 1.], rotations: vec![Quat::IDENTITY; 2] },
                part: 2,
                knee: i == 1,
                elbow: false,
                overlay: None,
            })
        };
        let joints: Vec<_> = chain(0.12, 0).chain(chain(-0.12, 3)).collect();
        let rig = Rig::<6> {
            shape: Default::default(),
            actions: vec![],
            nodes: HashMap::new(),
            duration: 1.,
            overlay_seconds: 1.,
            fade_seconds: 0.1,
            head_parent: None,
            head: None,
            legs: vec![[0, 1, 2], [3, 4, 5]],
            joints,
        };
        let point = |bones: &[Transform; 6], i: usize, p: Vec3| {
            Quat::from_array(bones[i].rotation) * p + Vec3::from_slice(&bones[i].shift)
        };
        let mut bones = [<Transform as bytemuck::Zeroable>::zeroed(); 6];
        for style in 1..=5 {
            rig.sample_part(2, Pose { seated: true, rest_style: style, ..Default::default() }, &mut bones);
            for &[h, k, a] in &rig.legs {
                let (hip, knee, ankle) = (
                    point(&bones, h, rig.joints[h].origin),
                    point(&bones, k, rig.joints[k].origin),
                    point(&bones, a, rig.joints[a].origin),
                );
                assert!((hip.distance(knee) - 0.4).abs() < 1e-5);
                assert!((knee.distance(ankle) - 0.5).abs() < 1e-5);
                assert!(point(&bones, h, rig.joints[k].origin).distance(knee) < 1e-5);
                assert!(point(&bones, k, rig.joints[a].origin).distance(ankle) < 1e-5);
            }
        }
        let mut ankle_z = |phase: f32, leg: usize| {
            rig.sample_part(
                2,
                Pose { seated: true, rest_style: 1, phase, ..Default::default() },
                &mut bones,
            );
            point(&bones, rig.legs[leg][2], rig.joints[rig.legs[leg][2]].origin).z
        };
        let half = std::f32::consts::FRAC_PI_2;
        assert!((ankle_z(0., 0) - ankle_z(half, 0)).abs() > 0.04);
        assert!((ankle_z(half, 0) - ankle_z(half, 1)).abs() > 0.04);
        rig.sample_part(2, Pose { seated: true, rest_style: 2, ..Default::default() }, &mut bones);
        let right = point(&bones, 2, rig.joints[2].origin);
        let left = point(&bones, 5, rig.joints[5].origin);
        assert!(right.x > 0.15 && left.x < -0.15);
        rig.sample_part(2, Pose { seated: true, rest_style: 4, ..Default::default() }, &mut bones);
        assert!(point(&bones, 1, rig.joints[1].origin).y < point(&bones, 4, rig.joints[4].origin).y);
    }
    #[test]
    fn ground_rest_leans_on_support_arms() {
        let joint = |parent, origin, elbow| Joint {
            parent,
            origin,
            bind: Quat::IDENTITY,
            local: Quat::IDENTITY,
            track: Track { times: vec![0., 1.], rotations: vec![Quat::IDENTITY; 2] },
            part: 1,
            knee: false,
            elbow,
            overlay: None,
        };
        let rig = Rig::<6> {
            shape: Default::default(),
            actions: vec![],
            nodes: HashMap::new(),
            duration: 1.,
            overlay_seconds: 1.,
            fade_seconds: 0.1,
            head_parent: None,
            head: None,
            legs: vec![],
            joints: vec![
                joint(None, Vec3::new(0.2, 1.2, 0.), false),
                joint(Some(0), Vec3::new(0.2, 0.95, 0.), true),
                joint(Some(1), Vec3::new(0.2, 0.7, 0.), false),
                joint(None, Vec3::new(-0.2, 1.2, 0.), false),
                joint(Some(3), Vec3::new(-0.2, 0.95, 0.), true),
                joint(Some(4), Vec3::new(-0.2, 0.7, 0.), false),
            ],
        };
        let mut ground = [<Transform as bytemuck::Zeroable>::zeroed(); 6];
        let mut chair = ground;
        rig.sample_part(1, Pose { seated: true, rest_style: 2, ..Default::default() }, &mut ground);
        rig.sample_part(1, Pose { seated: true, ..Default::default() }, &mut chair);
        let tip = |bones: &[Transform; 6], i: usize| {
            Quat::from_array(bones[i].rotation) * rig.joints[i].origin + Vec3::from_slice(&bones[i].shift)
        };
        assert!(tip(&ground, 2).z < tip(&chair, 2).z - 0.04);
        assert!(tip(&ground, 5).z < tip(&chair, 5).z - 0.04);
        assert!((tip(&ground, 0).distance(tip(&ground, 1)) - 0.25).abs() < 1e-4);
    }
    #[test]
    fn stationary_palette_reuses_upload_until_a_mesh_is_replaced() {
        use crate::crowd::Crowd;
        let rig = Rig::<1> {
            shape: Default::default(),
            actions: Vec::new(),
            nodes: HashMap::new(),
            duration: 0.,
            overlay_seconds: 1.,
            fade_seconds: 0.1,
            head_parent: None,
            head: Some(Vec3::Y),
            legs: vec![],
            joints: vec![],
        };
        let mut crowd = Crowd::<1, 1>::default();
        let mut actors = [[0]];
        for (frame, expected) in [true, false, true].into_iter().enumerate() {
            crowd.begin();
            if frame == 2 {
                crowd.invalidate(0);
            }
            assert!(crowd.push(&[0], Pose::default(), 0, &mut actors, true));
            assert_eq!(
                crowd.upload(0, 0, &rig, |bytes| assert_eq!(bytes.len(), 32)),
                expected
            );
        }
    }
    #[test]
    fn overlay_fades_back_to_bind_space() {
        let track = |angle| Track {
            times: vec![0., 1.],
            rotations: vec![Quat::from_rotation_x(angle); 2],
        };
        let origin = Vec3::Y;
        let rig = Rig::<2> {
            shape: Default::default(),
            actions: vec![ActionClip {
                duration: 1.,
                tracks: vec![Some(Track {
                    times: vec![0., 1.],
                    rotations: vec![Quat::IDENTITY, Quat::from_rotation_x(1.)],
                })],
            }],
            nodes: HashMap::new(),
            duration: 1.,
            overlay_seconds: 1.,
            fade_seconds: 0.1,
            head_parent: None,
            head: None,
            legs: vec![],
            joints: vec![Joint {
                parent: None,
                origin,
                bind: Quat::IDENTITY,
                local: Quat::IDENTITY,
                track: track(0.),
                part: 1,
                knee: false,
                elbow: false,
                overlay: Some(track(1.)),
            }],
        };
        let mut rig = rig;
        rig.head = Some(Vec3::Y * 2.);
        rig.head_parent = Some(0);
        let mut bones = [<Transform as bytemuck::Zeroable>::zeroed(); 2];
        rig.sample_part(0, Pose { overlay: Some(0.5), head_yaw: 0.3, ..Default::default() }, &mut bones);
        let head = Quat::from_array(bones[1].rotation);
        let point = head * (Vec3::Y * 2.) + Vec3::from_slice(&bones[1].shift);
        assert!(point.distance(Vec3::Y + Quat::from_rotation_x(1.) * Vec3::Y) < 0.0001);
        assert!(head.angle_between(Quat::from_rotation_x(1.) * Quat::from_rotation_y(0.3)) < 0.001);
        // Reordering or changing one actor must update the matching palette row.
        let mut crowd=crate::crowd::Crowd::<1,2>::default();
        let mut rows=[[0;3]];
        for (step,middle) in [0.,0.4,0.4].into_iter().enumerate() {
            crowd.begin();
            for yaw in [0.,middle,0.] {
                assert!(crowd.push(&[0],Pose{head_yaw:yaw,..Default::default()},0,&mut rows,true));
            }
            let mut ranges=vec![];
            let bytes=crowd.upload_changed(0,0..2,&rig,|offset,data|ranges.push((offset,data.len())));
            let row=std::mem::size_of::<[Transform;2]>();
            assert_eq!(bytes,[3*row,row,0][step]);
            if middle==0. {
                assert_eq!(ranges,vec![(0,3*row)]);
            } else if bytes>0 {
                assert_eq!(ranges,vec![(row as u64,row)]);
            }
        }
        let held = Action::held(0, 0.75, 0.4).unwrap();
        assert_eq!(held.advance(60.), Some(held));
        assert_eq!(held.blend(0.1), 0.4);
        let start = Action::start(0, 2.).unwrap();
        assert!(start.advance(2.).is_none());
        assert!(start.advance(f32::NAN).is_none());
        assert!(Action::start(0, -1.).is_none());
        for (t, angle) in [
            (0., 0.),
            (0.05, 0.0125),
            (1., 0.5),
            (1.95, 0.4875),
            (2., 0.),
        ] {
            let mut palette = [<Transform as bytemuck::Zeroable>::zeroed(); 2];
            rig.sample_part(
                1,
                Pose {
                    action: start.advance(t),
                    ..Pose::default()
                },
                &mut palette,
            );
            assert!(
                Quat::from_array(palette[0].rotation).angle_between(Quat::from_rotation_x(angle))
                    < 0.001
            );
        }
        for (t, angle) in [(0., 0.), (0.05, 0.5), (0.5, 1.), (1., 0.)] {
            let mut palette = [<Transform as bytemuck::Zeroable>::zeroed(); 2];
            rig.sample_part(
                1,
                Pose {
                    overlay: Some(t),
                    ..Pose::default()
                },
                &mut palette,
            );
            let q = Quat::from_array(palette[0].rotation);
            assert!(q.angle_between(Quat::from_rotation_x(angle)) < 0.001);
            assert!((q * origin + Vec3::from_slice(&palette[0].shift)).distance(origin) < 1e-5);
        }
    }
}

/// Secondary rigid influence near a joint. The radius and maximum share are
/// authored per attachment. None leaves a single-bone vertex unchanged.
pub fn parent_influence(distance: f32, radius: f32, share: f32) -> f32 {
    if !distance.is_finite() || !radius.is_finite() || radius <= 0. || !share.is_finite() {
        return 0.;
    }
    let t = (1. - distance.abs() / radius).clamp(0., 1.);
    share.clamp(0., 1.) * t * t * (3. - 2. * t)
}

/// Blend two posed positions and normals in the same coordinate space.
pub const BLEND_POSE_WGSL: &str = r#"
fn blend_pose(a:mat2x3<f32>, b:mat2x3<f32>, weight:f32)->mat2x3<f32>{
    let n=mix(a[1],b[1],weight);
    return mat2x3<f32>(mix(a[0],b[0],weight),n*inverseSqrt(max(dot(n,n),1e-10)));
}
"#;

#[test]
fn secondary_weight_fades_at_attachment_boundary() {
    assert_eq!(parent_influence(0., 0.1, 0.4), 0.4);
    assert_eq!(parent_influence(-0.05, 0.1, 0.4), 0.2);
    assert_eq!(parent_influence(0.12, 0.1, 0.4), 0.);
    assert_eq!(parent_influence(0., 0., 1.), 0.);
}

#[test]
fn kick_moves_only_the_selected_foot_and_returns_to_rest() {
    let strong = Action::kick(false, 1.).unwrap();
    assert_eq!(strong.foot_offset(-1.), Vec3::ZERO);
    assert!(strong.seek(0.2).unwrap().foot_offset(-1.).z < 0.);
    let follow = strong.seek(0.54).unwrap();
    assert_eq!(follow.foot_offset(1.), Vec3::ZERO);
    assert!(follow.foot_offset(-1.).z > Action::kick(false,0.).unwrap().seek(0.54).unwrap().foot_offset(-1.).z);
    assert!(strong.seek(0.999).unwrap().foot_offset(-1.).length() < 0.001);
    assert!(strong.advance(0.5).is_none());
    assert!(Action::kick(true, f32::NAN).is_none());
}
