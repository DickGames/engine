use super::*;

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct BoneMask {
    #[serde(default)]
    pub default_weight: f32,
    #[serde(default)]
    pub weights: Vec<(usize, f32)>,
}

impl BoneMask {
    pub fn full() -> Self {
        Self {
            default_weight: 1.0,
            weights: Vec::new(),
        }
    }

    pub fn empty() -> Self {
        Self {
            default_weight: 0.0,
            weights: Vec::new(),
        }
    }

    pub fn from_bones(bones: impl IntoIterator<Item = usize>) -> Self {
        Self {
            default_weight: 0.0,
            weights: bones.into_iter().map(|bone| (bone, 1.0)).collect(),
        }
    }

    pub fn from_subtree(sk: &Skeleton, root: usize) -> Result<Self, String> {
        validate_skeleton_hierarchy(sk)?;
        if root >= sk.nodes.len() {
            return Err(format!("Bone mask root {root} out of range"));
        }
        let mut weights = Vec::new();
        for i in 0..sk.nodes.len() {
            let mut cur = Some(i);
            while let Some(node) = cur {
                if node == root {
                    weights.push((i, 1.0));
                    break;
                }
                cur = sk.nodes[node].parent;
            }
        }
        Ok(Self {
            default_weight: 0.0,
            weights,
        })
    }

    pub fn with_weight(mut self, bone: usize, weight: f32) -> Self {
        if let Some(entry) = self.weights.iter_mut().find(|(b, _)| *b == bone) {
            entry.1 = weight;
        } else {
            self.weights.push((bone, weight));
        }
        self
    }

    fn resolve(&self, node_count: usize) -> Result<Vec<f32>, String> {
        validate_unit_weight(self.default_weight, "bone mask default")?;
        let mut out = vec![self.default_weight; node_count];
        for &(bone, weight) in &self.weights {
            if bone >= node_count {
                return Err(format!("Bone mask index {bone} out of range"));
            }
            validate_unit_weight(weight, "bone mask")?;
            out[bone] = weight;
        }
        Ok(out)
    }
}

/// Sparse physical bone entry: local translation (xyz) and rotation quaternion (xyzw).
/// Evaluation keeps the skeleton bind scale for that bone.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct PhysicalBoneLocal {
    pub bone: usize,
    pub local: [f32; 7],
}

impl PhysicalBoneLocal {
    pub fn new(bone: usize, local: [f32; 7]) -> Self {
        Self { bone, local }
    }
}

/// Bone-local translation and rotation (packed xyz + xyzw) relative to `parent_world`.
pub fn bone_local_tr_from_world(
    parent_world: Mat4,
    child_world: Mat4,
) -> Result<[f32; 7], String> {
    if !parent_world.is_finite() || !child_world.is_finite() {
        return Err("Non-finite world pose matrix".into());
    }
    let parent_inv = parent_world.inverse();
    if !parent_inv.is_finite() {
        return Err("Non-invertible parent world pose".into());
    }
    let local = parent_inv * child_world;
    let (_, r, t) = local.to_scale_rotation_translation();
    if !t.is_finite() || !r.is_finite() || r.length_squared() <= 0.0 {
        return Err("Non-finite bone-local transform".into());
    }
    let r = r.normalize();
    Ok([t.x, t.y, t.z, r.x, r.y, r.z, r.w])
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum PoseNode {
    Clip {
        clip: String,
        time: f32,
        #[serde(default = "crate::yes")]
        looping: bool,
    },
    Blend {
        from: usize,
        to: usize,
        weight: f32,
        #[serde(default)]
        mask: Option<BoneMask>,
    },
    Additive {
        base: usize,
        layer: usize,
        #[serde(default)]
        reference: Option<usize>,
        weight: f32,
        #[serde(default)]
        mask: Option<BoneMask>,
    },
    Physical {
        #[serde(default)]
        bones: Vec<PhysicalBoneLocal>,
    },
}

#[derive(Debug, Clone, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct PoseGraph {
    pub nodes: Vec<PoseNode>,
    pub output: usize,
}

impl PoseGraph {
    pub fn new(nodes: Vec<PoseNode>, output: usize) -> Self {
        Self { nodes, output }
    }

    pub fn push(&mut self, node: PoseNode) -> usize {
        let id = self.nodes.len();
        self.nodes.push(node);
        self.output = id;
        id
    }

    pub fn validate(&self, sk: &Skeleton) -> Result<(), String> {
        validate_skeleton(sk)?;
        self.validate_nodes(sk)?;
        check_cycles(&self.nodes)
    }

    pub fn evaluate(&self, sk: &Skeleton) -> Result<Vec<Mat4>, String> {
        let mut scratch = PoseScratch::default();
        self.evaluate_into(&mut scratch, sk)?;
        Ok(scratch.matrices)
    }

    pub(crate) fn evaluate_into<'a>(
        &self,
        scratch: &'a mut PoseScratch,
        sk: &Skeleton,
    ) -> Result<&'a [Mat4], String> {
        self.validate(sk)?;
        let order = reachable_order(&self.nodes, self.output);
        let node_count = sk.nodes.len();
        let mut poses: Vec<Option<(Vec<Trs>, Vec<bool>)>> = vec![None; self.nodes.len()];

        for idx in order {
            match &self.nodes[idx] {
                PoseNode::Clip {
                    clip,
                    time,
                    looping,
                } => {
                    let found = find_clip(sk, clip)?;
                    scratch.reset(sk);
                    found.sample(*time, *looping, &mut scratch.local, &mut scratch.touched);
                    validate_trs_slice(&scratch.local)?;
                    poses[idx] = Some((scratch.local.clone(), scratch.touched.clone()));
                }
                PoseNode::Blend {
                    from,
                    to,
                    weight,
                    mask,
                } => {
                    let mask_weights = mask
                        .as_ref()
                        .map(|m| m.resolve(node_count))
                        .transpose()?;
                    let (from_local, from_touched) = poses[*from]
                        .as_ref()
                        .ok_or("Missing evaluated blend source pose")?;
                    let (to_local, to_touched) = poses[*to]
                        .as_ref()
                        .ok_or("Missing evaluated blend target pose")?;
                    let mut local = Vec::with_capacity(node_count);
                    let mut touched = Vec::with_capacity(node_count);
                    for i in 0..node_count {
                        let w = *weight * mask_weights.as_ref().map_or(1.0, |m| m[i]);
                        if w == 0.0 {
                            local.push(from_local[i]);
                            touched.push(from_touched[i]);
                        } else if w == 1.0 {
                            local.push(to_local[i]);
                            touched.push(to_touched[i]);
                        } else {
                            let t = from_touched[i] || to_touched[i];
                            touched.push(t);
                            local.push(if t {
                                mix_trs(from_local[i], to_local[i], w)
                            } else {
                                from_local[i]
                            });
                        }
                    }
                    validate_trs_slice(&local)?;
                    poses[idx] = Some((local, touched));
                }
                PoseNode::Additive {
                    base,
                    layer,
                    reference,
                    weight,
                    mask,
                } => {
                    let mask_weights = mask
                        .as_ref()
                        .map(|m| m.resolve(node_count))
                        .transpose()?;
                    let (base_local, base_touched) = poses[*base]
                        .as_ref()
                        .ok_or("Missing evaluated additive base pose")?;
                    let (layer_local, layer_touched) = poses[*layer]
                        .as_ref()
                        .ok_or("Missing evaluated additive layer pose")?;
                    let ref_pose = match reference {
                        Some(r) => Some(
                            poses[*r]
                                .as_ref()
                                .ok_or("Missing evaluated additive reference pose")?,
                        ),
                        None => None,
                    };
                    let mut local = Vec::with_capacity(node_count);
                    let mut touched = Vec::with_capacity(node_count);
                    for i in 0..node_count {
                        let w = *weight * mask_weights.as_ref().map_or(1.0, |m| m[i]);
                        if w == 0.0 {
                            local.push(base_local[i]);
                            touched.push(base_touched[i]);
                        } else {
                            let (ref_trs, ref_touched) = match ref_pose {
                                Some((rl, rt)) => (rl[i], rt[i]),
                                None => (sk.nodes[i].trs, false),
                            };
                            let t = base_touched[i] || layer_touched[i] || ref_touched;
                            touched.push(t);
                            local.push(if t {
                                additive_trs(base_local[i], layer_local[i], ref_trs, w)
                            } else {
                                base_local[i]
                            });
                        }
                    }
                    validate_trs_slice(&local)?;
                    poses[idx] = Some((local, touched));
                }
                PoseNode::Physical { bones } => {
                    scratch.reset(sk);
                    apply_physical_bones(sk, bones, &mut scratch.local, &mut scratch.touched)?;
                    validate_trs_slice(&scratch.local)?;
                    poses[idx] = Some((scratch.local.clone(), scratch.touched.clone()));
                }
            }
        }

        let (final_local, final_touched) = poses[self.output]
            .take()
            .ok_or("Missing evaluated output pose")?;
        scratch.local = final_local;
        scratch.touched = final_touched;
        scratch.finish(sk);
        if !scratch.matrices.iter().all(|m| m.is_finite()) {
            return Err("Non-finite output pose matrix".into());
        }
        Ok(&scratch.matrices)
    }

    fn validate_nodes(&self, sk: &Skeleton) -> Result<(), String> {
        let count = self.nodes.len();
        if count == 0 || self.output >= count {
            return Err("Pose graph output node index out of range".into());
        }
        let node_count = sk.nodes.len();
        for (i, node) in self.nodes.iter().enumerate() {
            match node {
                PoseNode::Clip { clip, time, .. } => {
                    if !time.is_finite() {
                        return Err(format!("Pose node {i} has non-finite clip time"));
                    }
                    let found = find_clip(sk, clip)?;
                    validate_clip(found, node_count)?;
                }
                PoseNode::Blend {
                    from,
                    to,
                    weight,
                    mask,
                } => {
                    if *from >= count || *to >= count {
                        return Err(format!("Pose node {i} blend input index out of range"));
                    }
                    validate_unit_weight(*weight, "blend")?;
                    if let Some(mask) = mask {
                        mask.resolve(node_count)?;
                    }
                }
                PoseNode::Additive {
                    base,
                    layer,
                    reference,
                    weight,
                    mask,
                } => {
                    if *base >= count || *layer >= count {
                        return Err(format!("Pose node {i} additive input index out of range"));
                    }
                    if let Some(r) = reference {
                        if *r >= count {
                            return Err(format!(
                                "Pose node {i} additive reference index out of range"
                            ));
                        }
                    }
                    validate_unit_weight(*weight, "additive")?;
                    if let Some(mask) = mask {
                        mask.resolve(node_count)?;
                    }
                }
                PoseNode::Physical { bones } => {
                    validate_physical_bones(bones, node_count)?;
                }
            }
        }
        Ok(())
    }
}

fn validate_physical_local(local: &[f32; 7]) -> Result<(), String> {
    if !local.iter().all(|v| v.is_finite()) {
        return Err("Non-finite physical bone transform".into());
    }
    let q = Quat::from_xyzw(local[3], local[4], local[5], local[6]);
    let len_sq = q.length_squared();
    if len_sq <= 0.0 || (len_sq - 1.0).abs() > 0.002 {
        return Err("Physical bone rotation must be a unit quaternion".into());
    }
    Ok(())
}

fn validate_physical_bones(bones: &[PhysicalBoneLocal], node_count: usize) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    for entry in bones {
        if entry.bone >= node_count {
            return Err(format!("Physical bone index {} out of range", entry.bone));
        }
        if !seen.insert(entry.bone) {
            return Err(format!("Duplicate physical bone index {}", entry.bone));
        }
        validate_physical_local(&entry.local)?;
    }
    Ok(())
}

fn apply_physical_bones(
    sk: &Skeleton,
    bones: &[PhysicalBoneLocal],
    local: &mut [Trs],
    touched: &mut [bool],
) -> Result<(), String> {
    validate_physical_bones(bones, sk.nodes.len())?;
    for entry in bones {
        let t = Vec3::new(entry.local[0], entry.local[1], entry.local[2]);
        let r = Quat::from_xyzw(entry.local[3], entry.local[4], entry.local[5], entry.local[6])
            .normalize();
        let s = sk.nodes[entry.bone].trs.2;
        local[entry.bone] = (t, r, s);
        touched[entry.bone] = true;
    }
    Ok(())
}

fn validate_unit_weight(weight: f32, kind: &str) -> Result<(), String> {
    if !weight.is_finite() || !(0.0..=1.0).contains(&weight) {
        return Err(format!("Invalid {kind} weight {weight}"));
    }
    Ok(())
}

fn is_finite_trs((t, r, s): Trs) -> bool {
    t.is_finite() && r.is_finite() && s.is_finite() && r.length_squared() > 0.0
}

fn validate_trs_slice(local: &[Trs]) -> Result<(), String> {
    if !local.iter().all(|&trs| is_finite_trs(trs)) {
        return Err("Non-finite local pose transform".into());
    }
    Ok(())
}

fn validate_skeleton_hierarchy(sk: &Skeleton) -> Result<(), String> {
    let count = sk.nodes.len();
    for (i, node) in sk.nodes.iter().enumerate() {
        if let Some(parent) = node.parent {
            if parent >= count {
                return Err(format!("Skeleton node {i} parent {parent} out of range"));
            }
        }
    }
    for &i in &sk.order {
        if i >= count {
            return Err(format!("Skeleton order index {i} out of range"));
        }
    }
    let mut state = vec![0u8; count];
    for start in 0..count {
        let mut cur = Some(start);
        while let Some(i) = cur {
            if state[i] == 2 {
                break;
            }
            if state[i] == 1 {
                return Err("Skeleton hierarchy contains a cycle".into());
            }
            state[i] = 1;
            cur = sk.nodes[i].parent;
        }
        let mut cur = Some(start);
        while let Some(i) = cur {
            if state[i] == 2 {
                break;
            }
            state[i] = 2;
            cur = sk.nodes[i].parent;
        }
    }
    Ok(())
}

fn validate_skeleton(sk: &Skeleton) -> Result<(), String> {
    validate_skeleton_hierarchy(sk)?;
    for (i, node) in sk.nodes.iter().enumerate() {
        if !node.transform.is_finite() || !is_finite_trs(node.trs) {
            return Err(format!("Skeleton node {i} has non-finite transform"));
        }
    }
    Ok(())
}

fn find_clip<'a>(sk: &'a Skeleton, name: &str) -> Result<&'a Clip, String> {
    let mut matches = sk.clips.iter().filter(|clip| clip.name == name);
    let clip = matches
        .next()
        .ok_or_else(|| format!("Missing animation clip {name}"))?;
    if matches.next().is_some() {
        return Err(format!("Ambiguous animation clip {name}"));
    }
    Ok(clip)
}

fn validate_clip(clip: &Clip, node_count: usize) -> Result<(), String> {
    if !clip.duration.is_finite() || clip.duration < 0.0 {
        return Err(format!("Invalid duration in clip {}", clip.name));
    }
    for c in &clip.channels {
        if c.node >= node_count {
            return Err(format!(
                "Clip {} targets out-of-range node {}",
                clip.name, c.node
            ));
        }
        let stride = if c.interpolation == Interpolation::CubicSpline {
            3
        } else {
            1
        };
        if c.times.is_empty() || c.values.len() < c.times.len() * stride {
            return Err(format!("Invalid channel samples in clip {}", clip.name));
        }
    }
    Ok(())
}

fn children_of(node: &PoseNode) -> [Option<usize>; 3] {
    match *node {
        PoseNode::Clip { .. } | PoseNode::Physical { .. } => [None, None, None],
        PoseNode::Blend { from, to, .. } => [Some(from), Some(to), None],
        PoseNode::Additive {
            base,
            layer,
            reference,
            ..
        } => [Some(base), Some(layer), reference],
    }
}

fn check_cycles(nodes: &[PoseNode]) -> Result<(), String> {
    let mut state = vec![0u8; nodes.len()];
    let mut stack = Vec::new();
    for start in 0..nodes.len() {
        if state[start] != 0 {
            continue;
        }
        stack.push((start, false));
        while let Some((idx, expanded)) = stack.pop() {
            if expanded {
                state[idx] = 2;
                continue;
            }
            if state[idx] == 2 {
                continue;
            }
            if state[idx] == 1 {
                return Err("Pose graph contains a cycle".into());
            }
            state[idx] = 1;
            stack.push((idx, true));
            for child in children_of(&nodes[idx]).into_iter().flatten() {
                if state[child] == 1 {
                    return Err("Pose graph contains a cycle".into());
                }
                if state[child] == 0 {
                    stack.push((child, false));
                }
            }
        }
    }
    Ok(())
}

fn reachable_order(nodes: &[PoseNode], output: usize) -> Vec<usize> {
    let mut visited = vec![false; nodes.len()];
    let mut order = Vec::new();
    let mut stack = vec![(output, false)];
    while let Some((idx, expanded)) = stack.pop() {
        if expanded {
            order.push(idx);
            continue;
        }
        if visited[idx] {
            continue;
        }
        visited[idx] = true;
        stack.push((idx, true));
        for child in children_of(&nodes[idx]).into_iter().flatten() {
            if !visited[child] {
                stack.push((child, false));
            }
        }
    }
    order
}

fn mix_trs(a: Trs, b: Trs, weight: f32) -> Trs {
    (
        a.0.lerp(b.0, weight),
        a.1.normalize().slerp(b.1.normalize(), weight).normalize(),
        a.2.lerp(b.2, weight),
    )
}

fn additive_trs(base: Trs, layer: Trs, reference: Trs, weight: f32) -> Trs {
    let delta_t = layer.0 - reference.0;
    let delta_r = (reference.1.normalize().conjugate() * layer.1.normalize()).normalize();
    let delta_s = layer.2 - reference.2;
    (
        base.0 + delta_t * weight,
        (base.1.normalize() * Quat::IDENTITY.slerp(delta_r, weight)).normalize(),
        base.2 + delta_s * weight,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::{FRAC_PI_2, FRAC_PI_4};

    fn bone(parent: Option<usize>, translation: Vec3) -> Node {
        Node {
            transform: Mat4::from_translation(translation),
            trs: (translation, Quat::IDENTITY, Vec3::ONE),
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

    /// 0: pelvis, 1: left_leg, 2: right_leg, 3: spine, 4: right_arm, 5: right_hand
    fn walker_with_cup_skeleton() -> Skeleton {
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

    #[test]
    fn upper_body_cup_overlay_on_walking_clip() {
        let sk = walker_with_cup_skeleton();
        let upper_body = BoneMask::from_subtree(&sk, 3).unwrap();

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
            mask: Some(upper_body.clone()),
        });

        let overlay = graph.evaluate(&sk).unwrap();
        let walk_only = sk.pose(Some("walk"), 0.5);
        let cup_only = sk.pose(Some("hold_cup"), 0.0);

        // Lower body (pelvis + both legs) stays on the walking clip.
        for i in 0..=2 {
            assert!(close(overlay[i], walk_only[i]), "lower body bone {i}");
        }

        // Upper body uses the cup-holding local poses composed under the walking pelvis.
        let pelvis_delta = walk_only[0] * cup_only[0].inverse();
        for i in 3..=5 {
            assert!(
                close(overlay[i], pelvis_delta * cup_only[i]),
                "upper body bone {i}"
            );
            assert!(!close(overlay[i], walk_only[i]));
        }

        // Half-weight overlay blends upper body while keeping lower body identical to walk.
        graph.nodes[2] = PoseNode::Blend {
            from: walk,
            to: cup,
            weight: 0.5,
            mask: Some(upper_body),
        };
        let half = graph.evaluate(&sk).unwrap();
        for i in 0..=2 {
            assert!(close(half[i], walk_only[i]));
        }
        assert!(!close(half[4], walk_only[4]));
        assert!(!close(half[4], overlay[4]));
    }

    #[test]
    fn additive_layer_applies_delta_with_reference_and_mask() {
        let sk = walker_with_cup_skeleton();
        let mut graph = PoseGraph::default();
        let base = graph.push(PoseNode::Clip {
            clip: "walk".into(),
            time: 0.5,
            looping: true,
        });
        let layer = graph.push(PoseNode::Clip {
            clip: "hold_cup".into(),
            time: 0.0,
            looping: false,
        });
        let arm_mask = BoneMask::from_subtree(&sk, 4).unwrap();
        let add = graph.push(PoseNode::Additive {
            base,
            layer,
            reference: None,
            weight: 1.0,
            mask: Some(arm_mask),
        });

        let added = graph.evaluate(&sk).unwrap();
        let walk_only = sk.pose(Some("walk"), 0.5);

        // Pelvis, legs, and spine are masked out of the additive arm layer.
        for i in 0..=3 {
            assert!(close(added[i], walk_only[i]));
        }

        // Right arm combines walk (-0.5 rad X) + hold_cup (+PI/2 rad X) locally.
        let expected_arm = walk_only[3]
            * Mat4::from_scale_rotation_translation(
                Vec3::ONE,
                Quat::from_rotation_x(-0.5 + FRAC_PI_2),
                sk.nodes[4].trs.0,
            );
        assert!(close(added[4], expected_arm));

        // Explicit reference equal to base reproduces layer at weight 1.0.
        graph.nodes[add] = PoseNode::Additive {
            base,
            layer,
            reference: Some(base),
            weight: 1.0,
            mask: None,
        };
        let full = graph.evaluate(&sk).unwrap();
        let cup_only = sk.pose(Some("hold_cup"), 0.0);
        for i in 0..sk.nodes.len() {
            assert!(close(full[i], cup_only[i]));
        }

        // Zero weight reproduces base unchanged.
        graph.nodes[add] = PoseNode::Additive {
            base,
            layer,
            reference: None,
            weight: 0.0,
            mask: None,
        };
        let zero = graph.evaluate(&sk).unwrap();
        for i in 0..sk.nodes.len() {
            assert!(close(zero[i], walk_only[i]));
        }
    }

    #[test]
    fn evaluates_diamond_dag_regardless_of_node_order() {
        let sk = walker_with_cup_skeleton();
        // Consumer at index 0 references nodes 1 and 2; node 1 also references node 2.
        let graph = PoseGraph::new(
            vec![
                PoseNode::Blend {
                    from: 1,
                    to: 2,
                    weight: 0.5,
                    mask: None,
                },
                PoseNode::Additive {
                    base: 2,
                    layer: 2,
                    reference: Some(2),
                    weight: 1.0,
                    mask: None,
                },
                PoseNode::Clip {
                    clip: "walk".into(),
                    time: 0.25,
                    looping: true,
                },
            ],
            0,
        );
        let result = graph.evaluate(&sk).unwrap();
        let expected = sk.pose(Some("walk"), 0.25);
        for i in 0..sk.nodes.len() {
            assert!(close(result[i], expected[i]));
        }
    }

    #[test]
    fn rejects_invalid_indices_weights_masks_cycles_and_non_finite_transforms() {
        let sk = walker_with_cup_skeleton();

        // Empty graph / out-of-range output.
        assert!(PoseGraph::default().evaluate(&sk).is_err());
        assert!(PoseGraph::new(
            vec![PoseNode::Clip {
                clip: "walk".into(),
                time: 0.0,
                looping: true,
            }],
            2,
        )
        .evaluate(&sk)
        .is_err());

        // Out-of-range child index.
        assert!(PoseGraph::new(
            vec![PoseNode::Blend {
                from: 0,
                to: 5,
                weight: 0.5,
                mask: None,
            }],
            0,
        )
        .evaluate(&sk)
        .is_err());

        // Self-cycle and mutual cycle.
        assert!(PoseGraph::new(
            vec![PoseNode::Blend {
                from: 0,
                to: 0,
                weight: 0.5,
                mask: None,
            }],
            0,
        )
        .evaluate(&sk)
        .is_err());
        assert!(PoseGraph::new(
            vec![
                PoseNode::Blend {
                    from: 1,
                    to: 1,
                    weight: 0.5,
                    mask: None,
                },
                PoseNode::Additive {
                    base: 0,
                    layer: 0,
                    reference: None,
                    weight: 0.5,
                    mask: None,
                },
            ],
            0,
        )
        .evaluate(&sk)
        .is_err());

        // Unreachable cycle is still rejected.
        assert!(PoseGraph::new(
            vec![
                PoseNode::Clip {
                    clip: "walk".into(),
                    time: 0.0,
                    looping: true,
                },
                PoseNode::Blend {
                    from: 2,
                    to: 2,
                    weight: 0.5,
                    mask: None,
                },
                PoseNode::Blend {
                    from: 1,
                    to: 1,
                    weight: 0.5,
                    mask: None,
                },
            ],
            0,
        )
        .evaluate(&sk)
        .is_err());

        // Invalid weights, time, missing clip, and invalid mask.
        assert!(PoseGraph::new(
            vec![PoseNode::Clip {
                clip: "missing".into(),
                time: 0.0,
                looping: true,
            }],
            0,
        )
        .evaluate(&sk)
        .is_err());
        assert!(PoseGraph::new(
            vec![PoseNode::Clip {
                clip: "walk".into(),
                time: f32::NAN,
                looping: true,
            }],
            0,
        )
        .evaluate(&sk)
        .is_err());
        assert!(PoseGraph::new(
            vec![
                PoseNode::Clip {
                    clip: "walk".into(),
                    time: 0.0,
                    looping: true,
                },
                PoseNode::Blend {
                    from: 0,
                    to: 0,
                    weight: 1.5,
                    mask: None,
                },
            ],
            1,
        )
        .evaluate(&sk)
        .is_err());
        assert!(PoseGraph::new(
            vec![
                PoseNode::Clip {
                    clip: "walk".into(),
                    time: 0.0,
                    looping: true,
                },
                PoseNode::Blend {
                    from: 0,
                    to: 0,
                    weight: 0.5,
                    mask: Some(BoneMask::empty().with_weight(99, 1.0)),
                },
            ],
            1,
        )
        .evaluate(&sk)
        .is_err());
        assert!(BoneMask::from_subtree(&sk, 99).is_err());

        // Non-finite clip sample (NaN translation) is rejected.
        let mut bad_clip_sk = walker_with_cup_skeleton();
        bad_clip_sk.clips.push(Clip {
            name: "nan".into(),
            duration: 1.0,
            channels: vec![step_channel(
                0,
                Property::Translation,
                Vec4::new(f32::NAN, 0.0, 0.0, 0.0),
            )],
        });
        assert!(PoseGraph::new(
            vec![PoseNode::Clip {
                clip: "nan".into(),
                time: 0.0,
                looping: false,
            }],
            0,
        )
        .evaluate(&bad_clip_sk)
        .is_err());

        // Non-finite skeleton node transform is rejected.
        let mut bad_sk = walker_with_cup_skeleton();
        bad_sk.nodes[0].trs.0 = Vec3::new(f32::INFINITY, 0.0, 0.0);
        assert!(PoseGraph::new(
            vec![PoseNode::Clip {
                clip: "walk".into(),
                time: 0.0,
                looping: true,
            }],
            0,
        )
        .evaluate(&bad_sk)
        .is_err());

        // Cyclic skeleton parent links are rejected.
        let mut cyclic_sk = walker_with_cup_skeleton();
        cyclic_sk.nodes[0].parent = Some(1);
        assert!(PoseGraph::new(
            vec![PoseNode::Clip {
                clip: "walk".into(),
                time: 0.0,
                looping: true,
            }],
            0,
        )
        .evaluate(&cyclic_sk)
        .is_err());
    }
}
