use super::*;

/// Explicit source bone index → target bone index pairs. Unlisted bones keep the target bind pose.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct BoneMap {
    pub pairs: Vec<(usize, usize)>,
}

impl BoneMap {
    pub fn new(pairs: Vec<(usize, usize)>) -> Self {
        Self { pairs }
    }

    pub fn identity(count: usize) -> Self {
        Self {
            pairs: (0..count).map(|i| (i, i)).collect(),
        }
    }

    pub fn validate(&self, source: &Skeleton, target: &Skeleton) -> Result<(), String> {
        let mut used_targets = vec![false; target.nodes.len()];
        for &(src, tgt) in &self.pairs {
            if src >= source.nodes.len() {
                return Err(format!("Source bone index {src} out of range"));
            }
            if tgt >= target.nodes.len() {
                return Err(format!("Target bone index {tgt} out of range"));
            }
            if used_targets[tgt] {
                return Err(format!("Duplicate target bone index {tgt}"));
            }
            used_targets[tgt] = true;
        }
        Ok(())
    }
}

/// Horizontal-plane root displacement and yaw change between two clip times.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RootMotion {
    pub translation: Vec3,
    pub yaw: f32,
}

impl Default for RootMotion {
    fn default() -> Self {
        Self {
            translation: Vec3::ZERO,
            yaw: 0.0,
        }
    }
}

impl RootMotion {
    pub fn add(self, other: Self) -> Self {
        Self {
            translation: self.translation + other.translation,
            yaw: self.yaw + other.yaw,
        }
    }
}

/// Global bind/rest matrices in skeleton traversal order.
pub fn bind_globals(sk: &Skeleton) -> Result<Vec<Mat4>, String> {
    let mut globals: Vec<Mat4> = sk
        .nodes
        .iter()
        .map(|n| {
            validate_invertible(n.transform, "bind transform")?;
            Ok(n.transform)
        })
        .collect::<Result<_, String>>()?;
    compose_globals(sk, &mut globals);
    Ok(globals)
}

/// Applies source evaluated globals onto `target` using bind-relative deltas and `BoneMap`.
pub fn retarget_pose<'a>(
    source: &Skeleton,
    source_globals: &[Mat4],
    target: &Skeleton,
    map: &BoneMap,
    scratch: &'a mut PoseScratch,
) -> Result<&'a [Mat4], String> {
    validate_globals(source, source_globals)?;
    map.validate(source, target)?;
    if source_globals.len() != source.nodes.len() {
        return Err("Source global pose length mismatch".into());
    }

    let bind_src = bind_globals(source)?;
    let bind_tgt = bind_globals(target)?;

    scratch.reset(target);
    for &(src, tgt) in &map.pairs {
        if src >= source.nodes.len() || src >= source_globals.len() {
            return Err(format!("Source bone index {src} out of range"));
        }
        if tgt >= target.nodes.len() {
            return Err(format!("Target bone index {tgt} out of range"));
        }
        let delta = bind_delta(
            source,
            &bind_src,
            source_globals,
            src,
            &bind_tgt,
            target,
            tgt,
        )?;
        // Target bind is stored as a local parent matrix; do not recover via global inverse.
        let bind_local_tgt = target.nodes[tgt].transform;
        validate_invertible(bind_local_tgt, "target bind local")?;
        let anim_local = bind_local_tgt * delta;
        validate_invertible(anim_local, "retargeted local transform")?;
        // glam: (scale, rotation, translation); PoseScratch / Trs: (translation, rotation, scale).
        let (s, r, t) = anim_local.to_scale_rotation_translation();
        if !t.is_finite() || !r.is_finite() || !s.is_finite() || r.length_squared() <= 0.0 {
            return Err("Non-finite retargeted local transform".into());
        }
        scratch.local[tgt] = (t, r.normalize(), s);
        scratch.touched[tgt] = true;
    }
    scratch.finish(target);
    if !scratch.matrices.iter().all(|m| m.is_finite()) {
        return Err("Non-finite retargeted global pose".into());
    }
    Ok(&scratch.matrices)
}

/// Root translation and yaw between `from_time` and `to_time`, following clip looping rules.
pub fn root_motion_between(
    sk: &Skeleton,
    clip: &str,
    root: usize,
    from_time: f32,
    to_time: f32,
    looping: bool,
) -> Result<RootMotion, String> {
    if root >= sk.nodes.len() {
        return Err(format!("Root bone index {root} out of range"));
    }
    if !from_time.is_finite() || !to_time.is_finite() {
        return Err("Non-finite root motion sample time".into());
    }
    let clip = find_named_clip(sk, clip)?;
    let duration = clip.duration;
    if !looping || duration <= 0.0 {
        return root_motion_segment(sk, clip, root, from_time, to_time, looping);
    }
    let mut end = to_time;
    while end < from_time {
        end += duration;
    }
    let mut motion = RootMotion::default();
    let mut cursor = from_time;
    while cursor + 1e-6 < end {
        let phase = cursor.rem_euclid(duration);
        let span = (end - cursor).min(duration - phase);
        let from_s = phase;
        let to_s = phase + span;
        motion =
            motion.add(root_motion_segment(sk, clip, root, from_s, to_s, false)?);
        cursor += span;
    }
    Ok(motion)
}

fn root_motion_segment(
    sk: &Skeleton,
    clip: &Clip,
    root: usize,
    from_time: f32,
    to_time: f32,
    looping: bool,
) -> Result<RootMotion, String> {
    let from = sample_root(sk, clip, root, from_time, looping)?;
    let to = sample_root(sk, clip, root, to_time, looping)?;
    let inv_from_rot = from.1.inverse();
    if !from.0.is_finite() || !to.0.is_finite() || from.1.length_squared() <= 0.0 {
        return Err("Non-finite root motion sample".into());
    }
    Ok(RootMotion {
        translation: inv_from_rot * (to.0 - from.0),
        yaw: yaw_delta(from.1, to.1),
    })
}

fn sample_root(
    sk: &Skeleton,
    clip: &Clip,
    root: usize,
    time: f32,
    looping: bool,
) -> Result<(Vec3, Quat), String> {
    let mut local: Vec<Trs> = sk.nodes.iter().map(|n| n.trs).collect();
    let mut touched = vec![false; sk.nodes.len()];
    clip.sample(time, looping, &mut local, &mut touched);
    let mut globals: Vec<Mat4> = local
        .iter()
        .enumerate()
        .map(|(i, &(t, r, s))| {
            if touched[i] {
                Mat4::from_scale_rotation_translation(s, r, t)
            } else {
                sk.nodes[i].transform
            }
        })
        .collect();
    compose_globals(sk, &mut globals);
    let m = globals[root];
    validate_invertible(m, "root global transform")?;
    let (_, r, t) = m.to_scale_rotation_translation();
    Ok((t, r))
}

fn find_named_clip<'a>(sk: &'a Skeleton, name: &str) -> Result<&'a Clip, String> {
    let mut matches = sk.clips.iter().filter(|c| c.name == name);
    let clip = matches
        .next()
        .ok_or_else(|| format!("Missing animation clip {name}"))?;
    if matches.next().is_some() {
        return Err(format!("Ambiguous animation clip {name}"));
    }
    Ok(clip)
}

fn validate_globals(sk: &Skeleton, globals: &[Mat4]) -> Result<(), String> {
    if globals.len() != sk.nodes.len() {
        return Err("Global pose length mismatch".into());
    }
    for (i, m) in globals.iter().enumerate() {
        validate_invertible(*m, &format!("global pose bone {i}"))?;
    }
    Ok(())
}

fn validate_invertible(m: Mat4, label: &str) -> Result<(), String> {
    if !m.is_finite() {
        return Err(format!("Non-finite {label}"));
    }
    if m.determinant().abs() < 1e-8 {
        return Err(format!("Singular {label}"));
    }
    Ok(())
}

fn compose_globals(sk: &Skeleton, globals: &mut [Mat4]) {
    for &i in &sk.order {
        if let Some(parent) = sk.nodes[i].parent {
            globals[i] = globals[parent] * globals[i];
        }
    }
}

fn global_to_local(sk: &Skeleton, globals: &[Mat4], bone: usize) -> Result<Mat4, String> {
    if bone >= sk.nodes.len() || bone >= globals.len() {
        return Err(format!("Bone index {bone} out of range"));
    }
    let local = match sk.nodes[bone].parent {
        Some(parent) => {
            if parent >= globals.len() {
                return Err(format!("Parent bone index {parent} out of range"));
            }
            validate_invertible(globals[parent], "parent global")?;
            validate_invertible(globals[bone], "child global")?;
            globals[parent].inverse() * globals[bone]
        }
        None => {
            validate_invertible(globals[bone], "root global")?;
            globals[bone]
        }
    };
    if !local.is_finite() {
        return Err("Non-finite local transform".into());
    }
    Ok(local)
}

fn bind_delta(
    src_sk: &Skeleton,
    bind_src: &[Mat4],
    anim_src: &[Mat4],
    src: usize,
    bind_tgt: &[Mat4],
    tgt_sk: &Skeleton,
    tgt: usize,
) -> Result<Mat4, String> {
    if src >= src_sk.nodes.len() || src >= bind_src.len() || src >= anim_src.len() {
        return Err(format!("Source bone index {src} out of range"));
    }
    if tgt >= tgt_sk.nodes.len() || tgt >= bind_tgt.len() {
        return Err(format!("Target bone index {tgt} out of range"));
    }
    // Bind locals are parent-relative matrices on the node; animated locals come from globals.
    let bind_local_src = src_sk.nodes[src].transform;
    let anim_local_src = global_to_local(src_sk, anim_src, src)?;
    validate_invertible(bind_local_src, "source bind local")?;
    validate_invertible(anim_local_src, "source animated local")?;
    let mut delta = bind_local_src.inverse() * anim_local_src;
    let src_len = bone_length(src_sk, bind_src, src)?;
    let tgt_len = bone_length(tgt_sk, bind_tgt, tgt)?;
    if src_len > 1e-8 && tgt_len.is_finite() {
        // The relative matrix can contain shear between rotated, nonuniform binds.
        // Scale only the offset and retain the full linear transform until composition.
        let offset = delta.w_axis.truncate() * (tgt_len / src_len);
        delta.w_axis = offset.extend(delta.w_axis.w);
    }
    Ok(delta)
}

fn bone_length(sk: &Skeleton, bind_globals: &[Mat4], bone: usize) -> Result<f32, String> {
    if bone >= sk.nodes.len() || bone >= bind_globals.len() {
        return Err(format!("Bone index {bone} out of range"));
    }
    let m = bind_globals[bone];
    if !m.is_finite() {
        return Err("Non-finite bind global".into());
    }
    let pos = m.transform_point3(Vec3::ZERO);
    let len = match sk.nodes[bone].parent {
        Some(parent) => {
            if parent >= bind_globals.len() {
                return Err(format!("Parent bone index {parent} out of range"));
            }
            let parent_m = bind_globals[parent];
            if !parent_m.is_finite() {
                return Err("Non-finite parent bind global".into());
            }
            pos.distance(parent_m.transform_point3(Vec3::ZERO))
        }
        None => pos.length(),
    };
    if !len.is_finite() {
        return Err("Non-finite bone length".into());
    }
    Ok(len)
}

fn yaw_delta(from: Quat, to: Quat) -> f32 {
    let a = from.normalize();
    let b = to.normalize();
    let delta = (b * a.inverse()).normalize();
    delta.to_euler(glam::EulerRot::YXZ).0
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::pose_graph::{BoneMask, PoseGraph, PoseNode};
    use gltf::animation::Interpolation;
    use std::f32::consts::{FRAC_PI_2, FRAC_PI_4};

    fn bone(parent: Option<usize>, translation: Vec3) -> Node {
        bone_trs(parent, translation, Quat::IDENTITY, Vec3::ONE)
    }

    fn bone_trs(parent: Option<usize>, translation: Vec3, rotation: Quat, scale: Vec3) -> Node {
        Node {
            transform: Mat4::from_scale_rotation_translation(scale, rotation, translation),
            trs: (translation, rotation, scale),
            parent,
            mesh: None,
            skin: None,
        }
    }

    fn step_channel(node: usize, property: Property, value: Vec4) -> Channel {
        Channel {
            node,
            property,
            times: vec![0.0],
            values: vec![value],
            interpolation: Interpolation::Step,
        }
    }

    fn linear_channel(
        node: usize,
        property: Property,
        times: Vec<f32>,
        values: Vec<Vec4>,
    ) -> Channel {
        Channel {
            node,
            property,
            times,
            values,
            interpolation: Interpolation::Linear,
        }
    }

    fn quat_vec4(q: Quat) -> Vec4 {
        Vec4::from_array(q.to_array())
    }

    fn close(a: Mat4, b: Mat4) -> bool {
        a.abs_diff_eq(b, 1e-5)
    }

    fn walker_source() -> Skeleton {
        let nodes = vec![
            bone(None, Vec3::new(0.0, 1.0, 0.0)),
            bone(Some(0), Vec3::new(-0.2, -0.5, 0.0)),
            bone(Some(0), Vec3::new(0.2, -0.5, 0.0)),
            bone(Some(0), Vec3::new(0.0, 0.4, 0.0)),
            bone(Some(3), Vec3::new(0.3, 0.3, 0.0)),
            bone(Some(4), Vec3::new(0.0, -0.4, 0.0)),
        ];
        let walk = Clip {
            name: "walk".into(),
            duration: 1.0,
            channels: vec![
                linear_channel(
                    0,
                    Property::Translation,
                    vec![0.0, 1.0],
                    vec![Vec4::new(0.0, 1.0, 0.0, 0.0), Vec4::new(0.0, 1.2, 0.0, 0.0)],
                ),
                step_channel(1, Property::Rotation, quat_vec4(Quat::from_rotation_x(0.6))),
                step_channel(
                    2,
                    Property::Rotation,
                    quat_vec4(Quat::from_rotation_x(-0.6)),
                ),
                step_channel(3, Property::Rotation, quat_vec4(Quat::from_rotation_y(0.2))),
                step_channel(
                    4,
                    Property::Rotation,
                    quat_vec4(Quat::from_rotation_x(-0.5)),
                ),
            ],
        };
        let hold_cup = Clip {
            name: "hold_cup".into(),
            duration: 1.0,
            channels: vec![
                step_channel(
                    3,
                    Property::Rotation,
                    quat_vec4(Quat::from_rotation_y(-0.1)),
                ),
                step_channel(
                    4,
                    Property::Rotation,
                    quat_vec4(Quat::from_rotation_x(FRAC_PI_2)),
                ),
                step_channel(
                    5,
                    Property::Rotation,
                    quat_vec4(Quat::from_rotation_z(FRAC_PI_4)),
                ),
            ],
        };
        Skeleton {
            nodes,
            order: vec![0, 1, 2, 3, 4, 5],
            roots_meshes: vec![],
            skins: vec![],
            clips: vec![walk, hold_cup],
        }
    }

    fn walker_tall_from(source: &Skeleton, scale: f32) -> Skeleton {
        let nodes = source
            .nodes
            .iter()
            .map(|n| {
                let t = n.trs.0 * scale;
                Node {
                    transform: Mat4::from_translation(t),
                    trs: (t, n.trs.1, n.trs.2),
                    parent: n.parent,
                    mesh: n.mesh,
                    skin: n.skin,
                }
            })
            .collect();
        Skeleton {
            nodes,
            order: source.order.clone(),
            roots_meshes: vec![],
            skins: vec![],
            clips: vec![],
        }
    }

    fn cup_overlay_graph(sk: &Skeleton) -> PoseGraph {
        let mut graph = PoseGraph::default();
        let walk = graph.push(PoseNode::Clip {
            clip: "walk".into(),
            time: 0.5,
            looping: true,
        });
        let cup = graph.push(PoseNode::Clip {
            clip: "hold_cup".into(),
            time: 0.0,
            looping: false,
        });
        graph.push(PoseNode::Blend {
            from: walk,
            to: cup,
            weight: 1.0,
            mask: Some(BoneMask::from_subtree(sk, 3).unwrap()),
        });
        graph
    }

    #[test]
    fn cup_overlay_transfers_between_skeletons_via_graph() {
        let source = walker_source();
        let graph = cup_overlay_graph(&source);
        let source_globals = graph.evaluate(&source).unwrap();
        let map = BoneMap::identity(source.nodes.len());
        let mut scratch = PoseScratch::default();
        let round_trip = retarget_pose(&source, &source_globals, &source, &map, &mut scratch).unwrap();
        for i in 0..source.nodes.len() {
            assert!(
                close(round_trip[i], source_globals[i]),
                "identity retarget on source bone {i}"
            );
        }

        let target = walker_tall_from(&source, 1.5);
        let retargeted =
            retarget_pose(&source, &source_globals, &target, &map, &mut scratch).unwrap().to_vec();
        let walk_globals = source.pose(Some("walk"), 0.5);
        let walk_target =
            retarget_pose(&source, &walk_globals, &target, &map, &mut scratch).unwrap();
        for i in 0..=2 {
            assert!(
                close(retargeted[i], walk_target[i]),
                "uniform bind scale keeps walk on leg {i}"
            );
        }
        let walk_on_source = source.pose(Some("walk"), 0.5);
        assert!(!close(retargeted[5], walk_target[5]));
        assert!(!close(retargeted[5], walk_on_source[5]));
    }

    #[test]
    fn identity_retarget_preserves_rotated_nonuniform_bind() {
        let nodes = vec![
            bone_trs(
                None,
                Vec3::new(0.0, 1.0, 0.0),
                Quat::from_rotation_y(0.35),
                Vec3::new(1.0, 1.25, 0.8),
            ),
            bone_trs(
                Some(0),
                Vec3::new(0.0, 0.5, 0.0),
                Quat::from_rotation_x(-0.4),
                Vec3::new(1.15, 0.9, 1.05),
            ),
            bone_trs(Some(1), Vec3::new(0.25, 0.0, 0.05), Quat::IDENTITY, Vec3::ONE),
        ];
        let spin = Clip {
            name: "spin".into(),
            duration: 1.0,
            channels: vec![
                step_channel(1, Property::Rotation, quat_vec4(Quat::from_rotation_z(0.7))),
                step_channel(
                    2,
                    Property::Translation,
                    Vec4::new(0.3, 0.1, -0.05, 0.0),
                ),
            ],
        };
        let sk = Skeleton {
            nodes,
            order: vec![0, 1, 2],
            roots_meshes: vec![],
            skins: vec![],
            clips: vec![spin],
        };
        let globals = sk.pose(Some("spin"), 0.0);
        let map = BoneMap::identity(sk.nodes.len());
        let mut scratch = PoseScratch::default();
        let round_trip = retarget_pose(&sk, &globals, &sk, &map, &mut scratch).unwrap();
        for i in 0..sk.nodes.len() {
            assert!(
                close(round_trip[i], globals[i]),
                "identity retarget with rotated/non-uniform bind on bone {i}"
            );
        }
    }

    #[test]
    fn omitted_bones_keep_target_bind_pose() {
        let source = walker_source();
        let target = walker_tall_from(&source, 1.25);
        let overlay = cup_overlay_graph(&source).evaluate(&source).unwrap();
        let upper_only = BoneMap::new(vec![(3, 3), (4, 4), (5, 5)]);
        let mut scratch = PoseScratch::default();
        let partial = retarget_pose(&source, &overlay, &target, &upper_only, &mut scratch).unwrap();
        let bind_tgt = bind_globals(&target).unwrap();
        for i in 0..=2 {
            assert!(close(partial[i], bind_tgt[i]), "unmapped leg bone {i}");
        }
        assert!(!close(partial[4], bind_tgt[4]));
    }

    #[test]
    fn root_motion_wraps_loop_boundaries() {
        let sk = walker_source();
        let single = root_motion_between(&sk, "walk", 0, 0.75, 0.85, true).unwrap();
        let wrapped = root_motion_between(&sk, "walk", 0, 0.75, 1.85, true).unwrap();
        assert!(single.translation.y.abs() > 1e-4);
        assert!(wrapped.translation.y.abs() > single.translation.y);
        assert!(wrapped.yaw.is_finite());
    }

    #[test]
    fn rejects_duplicate_targets_singular_bind_and_bad_indices() {
        let source = walker_source();
        let target = walker_tall_from(&source, 1.2);
        let globals = source.pose(Some("walk"), 0.25);
        let mut scratch = PoseScratch::default();
        assert!(BoneMap::new(vec![(0, 0), (1, 0)])
            .validate(&source, &target)
            .is_err());
        assert!(retarget_pose(
            &source,
            &globals,
            &target,
            &BoneMap::new(vec![(99, 0)]),
            &mut scratch
        )
        .is_err());

        let mut bad = walker_source();
        bad.nodes[1].transform = Mat4::ZERO;
        assert!(bind_globals(&bad).is_err());

        let mut flat_globals = globals.clone();
        flat_globals[2] = Mat4::ZERO;
        assert!(retarget_pose(
            &source,
            &flat_globals,
            &target,
            &BoneMap::identity(6),
            &mut scratch
        )
        .is_err());
    }
}
