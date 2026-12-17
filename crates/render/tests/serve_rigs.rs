//! Public pose_graph + retarget coverage through Asset::load of generated skinned GLBs.
use engine_render::asset::pose_graph::{BoneMask, PoseGraph, PoseNode};
use engine_render::asset::retarget::{bind_globals, retarget_pose, root_motion_between, BoneMap};
use engine_render::asset::{Asset, PoseScratch, Skeleton};
use glam::{Mat4, Quat, Vec3};
use serde_json::{json, Value};
use std::f32::consts::{FRAC_PI_2, FRAC_PI_4};

const JOINTS: usize = 6;
const MESH: usize = 6;

fn pad4(n: usize) -> usize {
    (n + 3) & !3
}

fn close(a: Mat4, b: Mat4) -> bool {
    a.abs_diff_eq(b, 1e-4)
}

fn quat_xyzw(q: Quat) -> [f32; 4] {
    q.to_array()
}

fn append_f32(bin: &mut Vec<u8>, values: &[f32]) -> (usize, usize) {
    while bin.len() % 4 != 0 {
        bin.push(0);
    }
    let offset = bin.len();
    for v in values {
        bin.extend_from_slice(&v.to_le_bytes());
    }
    (offset, bin.len() - offset)
}

fn append_u16(bin: &mut Vec<u8>, values: &[u16]) -> (usize, usize) {
    while bin.len() % 2 != 0 {
        bin.push(0);
    }
    let offset = bin.len();
    for v in values {
        bin.extend_from_slice(&v.to_le_bytes());
    }
    (offset, bin.len() - offset)
}

fn pack_glb(doc: &Value, bin: &[u8]) -> Vec<u8> {
    let json_bytes = serde_json::to_vec(doc).expect("gltf json");
    let json_len = pad4(json_bytes.len());
    let bin_len = pad4(bin.len());
    let total = 12 + 8 + json_len + 8 + bin_len;
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(json_len as u32).to_le_bytes());
    out.extend_from_slice(&0x4e4f534au32.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    while out.len() < 20 + json_len {
        out.push(b' ');
    }
    out.extend_from_slice(&(bin_len as u32).to_le_bytes());
    out.extend_from_slice(&0x004e4942u32.to_le_bytes());
    out.extend_from_slice(bin);
    while out.len() < total {
        out.push(0);
    }
    out
}

fn push_view(views: &mut Vec<Value>, offset: usize, length: usize, target: Option<u32>) -> usize {
    let mut v = json!({
        "buffer": 0,
        "byteOffset": offset,
        "byteLength": length,
    });
    if let Some(t) = target {
        v["target"] = json!(t);
    }
    views.push(v);
    views.len() - 1
}

fn push_f32_accessor(
    accessors: &mut Vec<Value>,
    views: &mut Vec<Value>,
    bin: &mut Vec<u8>,
    values: &[f32],
    type_name: &str,
    comps: usize,
    target: Option<u32>,
) -> usize {
    let (offset, length) = append_f32(bin, values);
    let view = push_view(views, offset, length, target);
    let count = values.len() / comps;
    let mut min = vec![f32::INFINITY; comps];
    let mut max = vec![f32::NEG_INFINITY; comps];
    for chunk in values.chunks_exact(comps) {
        for c in 0..comps {
            min[c] = min[c].min(chunk[c]);
            max[c] = max[c].max(chunk[c]);
        }
    }
    accessors.push(json!({
        "bufferView": view,
        "componentType": 5126,
        "count": count,
        "type": type_name,
        "min": min,
        "max": max,
    }));
    accessors.len() - 1
}

fn push_u16_accessor(
    accessors: &mut Vec<Value>,
    views: &mut Vec<Value>,
    bin: &mut Vec<u8>,
    values: &[u16],
    type_name: &str,
    comps: usize,
    target: Option<u32>,
) -> usize {
    let (offset, length) = append_u16(bin, values);
    let view = push_view(views, offset, length, target);
    accessors.push(json!({
        "bufferView": view,
        "componentType": 5123,
        "count": values.len() / comps,
        "type": type_name,
    }));
    accessors.len() - 1
}

fn local_binds(scale: f32) -> [[f32; 3]; JOINTS] {
    [
        [0.0, 1.0 * scale, 0.0],
        [-0.2 * scale, -0.5 * scale, 0.0],
        [0.2 * scale, -0.5 * scale, 0.0],
        [0.0, 0.4 * scale, 0.0],
        [0.3 * scale, 0.3 * scale, 0.0],
        [0.0, -0.4 * scale, 0.0],
    ]
}

fn world_binds(scale: f32) -> [Vec3; JOINTS] {
    let l = local_binds(scale);
    let p0 = Vec3::from_array(l[0]);
    let p1 = p0 + Vec3::from_array(l[1]);
    let p2 = p0 + Vec3::from_array(l[2]);
    let p3 = p0 + Vec3::from_array(l[3]);
    let p4 = p3 + Vec3::from_array(l[4]);
    let p5 = p4 + Vec3::from_array(l[5]);
    [p0, p1, p2, p3, p4, p5]
}

/// Self-contained glTF 2.0 GLB: visible skinned triangle, six joints, walk + hold_cup.
fn skinned_walker_glb(scale: f32, tint: [f32; 4]) -> Vec<u8> {
    let binds = local_binds(scale);
    let worlds = world_binds(scale);
    let mut bin = Vec::new();
    let mut views = Vec::new();
    let mut accessors = Vec::new();

    let positions = [
        -0.15 * scale,
        0.0,
        0.0,
        0.15 * scale,
        0.0,
        0.0,
        0.0,
        0.25 * scale,
        0.05 * scale,
    ];
    let normals = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];
    let joints = [0u16, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    let weights = [
        1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
    ];
    let indices = [0u16, 1, 2];

    let pos_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &positions,
        "VEC3",
        3,
        Some(34962),
    );
    let nrm_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &normals,
        "VEC3",
        3,
        Some(34962),
    );
    let joints_acc = push_u16_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &joints,
        "VEC4",
        4,
        Some(34962),
    );
    let weights_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &weights,
        "VEC4",
        4,
        Some(34962),
    );
    let idx_acc = push_u16_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &indices,
        "SCALAR",
        1,
        Some(34963),
    );

    let mut ibm = Vec::with_capacity(JOINTS * 16);
    for p in &worlds {
        let m = Mat4::from_translation(*p).inverse();
        ibm.extend_from_slice(&m.to_cols_array());
    }
    let ibm_acc = push_f32_accessor(&mut accessors, &mut views, &mut bin, &ibm, "MAT4", 16, None);

    let walk_root_t = [
        binds[0][0],
        binds[0][1],
        binds[0][2],
        binds[0][0],
        binds[0][1] + 0.2 * scale,
        binds[0][2],
    ];
    let walk_times = [0.0f32, 1.0];
    let walk_times_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &walk_times,
        "SCALAR",
        1,
        None,
    );
    let walk_root_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &walk_root_t,
        "VEC3",
        3,
        None,
    );

    let leg_l = quat_xyzw(Quat::from_rotation_x(0.6));
    let leg_r = quat_xyzw(Quat::from_rotation_x(-0.6));
    let chest_walk = quat_xyzw(Quat::from_rotation_y(0.2));
    let arm_walk = quat_xyzw(Quat::from_rotation_x(-0.5));
    let step_t = [0.0f32];
    let step_times_acc =
        push_f32_accessor(&mut accessors, &mut views, &mut bin, &step_t, "SCALAR", 1, None);
    let leg_l_acc =
        push_f32_accessor(&mut accessors, &mut views, &mut bin, &leg_l, "VEC4", 4, None);
    let leg_r_acc =
        push_f32_accessor(&mut accessors, &mut views, &mut bin, &leg_r, "VEC4", 4, None);
    let chest_walk_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &chest_walk,
        "VEC4",
        4,
        None,
    );
    let arm_walk_acc =
        push_f32_accessor(&mut accessors, &mut views, &mut bin, &arm_walk, "VEC4", 4, None);

    let cup_chest = quat_xyzw(Quat::from_rotation_y(-0.1));
    let cup_arm = quat_xyzw(Quat::from_rotation_x(FRAC_PI_2));
    let cup_hand = quat_xyzw(Quat::from_rotation_z(FRAC_PI_4));
    let cup_chest_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &cup_chest,
        "VEC4",
        4,
        None,
    );
    let cup_arm_acc =
        push_f32_accessor(&mut accessors, &mut views, &mut bin, &cup_arm, "VEC4", 4, None);
    let cup_hand_acc =
        push_f32_accessor(&mut accessors, &mut views, &mut bin, &cup_hand, "VEC4", 4, None);

    let padded = pad4(bin.len());
    if bin.len() < padded {
        bin.resize(padded, 0);
    }

    let doc = json!({
        "asset": { "version": "2.0", "generator": "serve_rigs" },
        "scene": 0,
        "scenes": [{ "nodes": [0, MESH] }],
        "nodes": [
            {
                "name": "pelvis",
                "translation": binds[0],
                "children": [1, 2, 3]
            },
            { "name": "leg_l", "translation": binds[1] },
            { "name": "leg_r", "translation": binds[2] },
            {
                "name": "chest",
                "translation": binds[3],
                "children": [4]
            },
            {
                "name": "arm",
                "translation": binds[4],
                "children": [5]
            },
            { "name": "hand", "translation": binds[5] },
            {
                "name": "skin_mesh",
                "mesh": 0,
                "skin": 0
            }
        ],
        "meshes": [{
            "primitives": [{
                "attributes": {
                    "POSITION": pos_acc,
                    "NORMAL": nrm_acc,
                    "JOINTS_0": joints_acc,
                    "WEIGHTS_0": weights_acc
                },
                "indices": idx_acc,
                "material": 0
            }]
        }],
        "materials": [{
            "name": "tint",
            "pbrMetallicRoughness": {
                "baseColorFactor": tint,
                "metallicFactor": 0.0,
                "roughnessFactor": 1.0
            }
        }],
        "skins": [{
            "name": "walker",
            "joints": [0, 1, 2, 3, 4, 5],
            "inverseBindMatrices": ibm_acc
        }],
        "animations": [
            {
                "name": "walk",
                "samplers": [
                    { "input": walk_times_acc, "interpolation": "LINEAR", "output": walk_root_acc },
                    { "input": step_times_acc, "interpolation": "STEP", "output": leg_l_acc },
                    { "input": step_times_acc, "interpolation": "STEP", "output": leg_r_acc },
                    { "input": step_times_acc, "interpolation": "STEP", "output": chest_walk_acc },
                    { "input": step_times_acc, "interpolation": "STEP", "output": arm_walk_acc }
                ],
                "channels": [
                    { "sampler": 0, "target": { "node": 0, "path": "translation" } },
                    { "sampler": 1, "target": { "node": 1, "path": "rotation" } },
                    { "sampler": 2, "target": { "node": 2, "path": "rotation" } },
                    { "sampler": 3, "target": { "node": 3, "path": "rotation" } },
                    { "sampler": 4, "target": { "node": 4, "path": "rotation" } }
                ]
            },
            {
                "name": "hold_cup",
                "samplers": [
                    { "input": step_times_acc, "interpolation": "STEP", "output": cup_chest_acc },
                    { "input": step_times_acc, "interpolation": "STEP", "output": cup_arm_acc },
                    { "input": step_times_acc, "interpolation": "STEP", "output": cup_hand_acc }
                ],
                "channels": [
                    { "sampler": 0, "target": { "node": 3, "path": "rotation" } },
                    { "sampler": 1, "target": { "node": 4, "path": "rotation" } },
                    { "sampler": 2, "target": { "node": 5, "path": "rotation" } }
                ]
            }
        ],
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{ "byteLength": padded }]
    });

    pack_glb(&doc, &bin)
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
        mask: Some(BoneMask::from_subtree(sk, 3).expect("chest subtree")),
    });
    graph
}

fn load_walker(scale: f32, tint: [f32; 4]) -> Asset {
    let bytes = skinned_walker_glb(scale, tint);
    let asset = Asset::load(&bytes).expect("Asset::load skinned walker");
    assert!(
        !asset.primitives.is_empty(),
        "fixture must embed a visible mesh"
    );
    assert_eq!(asset.skeleton.skins.len(), 1);
    assert_eq!(asset.skeleton.skins[0].joints.len(), JOINTS);
    assert!(asset.skeleton.clips.iter().any(|c| c.name == "walk"));
    assert!(asset.skeleton.clips.iter().any(|c| c.name == "hold_cup"));
    assert!(asset.skeleton.nodes.len() > JOINTS);
    asset
}

#[test]
fn glb_cup_overlay_retargets_across_proportions() {
    let source = load_walker(1.0, [0.9, 0.2, 0.1, 1.0]);
    let target = load_walker(1.5, [0.1, 0.4, 0.9, 1.0]);
    assert!(
        source.skeleton.nodes[0].trs.0.y < target.skeleton.nodes[0].trs.0.y,
        "fixtures must use different proportions"
    );

    let src = &source.skeleton;
    let tgt = &target.skeleton;
    let graph = cup_overlay_graph(src);
    let overlay = graph.evaluate(src).expect("pose graph evaluate");
    let map = BoneMap::identity(JOINTS);
    let mut scratch = PoseScratch::default();

    let round_trip = retarget_pose(src, &overlay, src, &map, &mut scratch)
        .expect("identity retarget")
        .to_vec();
    for i in 0..JOINTS {
        assert!(
            close(round_trip[i], overlay[i]),
            "identity retarget bone {i}"
        );
    }

    let retargeted = retarget_pose(src, &overlay, tgt, &map, &mut scratch)
        .expect("cross-proportion retarget")
        .to_vec();
    let walk_globals = src.pose(Some("walk"), 0.5);
    let walk_target = retarget_pose(src, &walk_globals, tgt, &map, &mut scratch)
        .expect("walk retarget")
        .to_vec();

    for i in 0..=2 {
        assert!(
            close(retargeted[i], walk_target[i]),
            "masked cup keeps leg gait on bone {i}"
        );
    }
    let hand = 5usize;
    assert!(
        !close(retargeted[hand], walk_target[hand]),
        "cup raise must displace the hand vs walk-only retarget"
    );
    assert!(
        !close(retargeted[hand], walk_globals[hand]),
        "retargeted hand must not stay on source walk globals"
    );

    let hand_delta = retargeted[hand].transform_point3(Vec3::ZERO)
        - walk_target[hand].transform_point3(Vec3::ZERO);
    assert!(
        hand_delta.length() > 1e-3,
        "hand world displacement after cup overlay"
    );
}

#[test]
fn glb_root_motion_loop_and_mapping_errors() {
    let source = load_walker(1.0, [0.8, 0.8, 0.2, 1.0]);
    let target = load_walker(1.25, [0.2, 0.8, 0.5, 1.0]);
    let src = &source.skeleton;
    let tgt = &target.skeleton;

    let single = root_motion_between(src, "walk", 0, 0.75, 0.85, true).expect("short root motion");
    let wrapped =
        root_motion_between(src, "walk", 0, 0.75, 1.85, true).expect("looped root motion");
    assert!(single.translation.y.abs() > 1e-4);
    assert!(wrapped.translation.y.abs() > single.translation.y.abs());
    assert!(wrapped.yaw.is_finite());

    assert!(BoneMap::new(vec![(0, 0), (1, 0)])
        .validate(src, tgt)
        .is_err());
    assert!(BoneMap::new(vec![(99, 0)]).validate(src, tgt).is_err());
    assert!(BoneMap::new(vec![(0, 99)]).validate(src, tgt).is_err());

    let overlay = cup_overlay_graph(src).evaluate(src).expect("overlay");
    let mut scratch = PoseScratch::default();
    assert!(retarget_pose(
        src,
        &overlay,
        tgt,
        &BoneMap::new(vec![(99, 0)]),
        &mut scratch
    )
    .is_err());

    let upper_only = BoneMap::new(vec![(3, 3), (4, 4), (5, 5)]);
    let partial = retarget_pose(src, &overlay, tgt, &upper_only, &mut scratch)
        .expect("partial map")
        .to_vec();
    let bind_tgt = bind_globals(tgt).expect("target bind");
    for i in 0..=2 {
        assert!(
            close(partial[i], bind_tgt[i]),
            "unmapped leg bone {i} keeps target bind"
        );
    }
    assert!(!close(partial[5], bind_tgt[5]));
}
