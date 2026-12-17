//! Integration: GLB morph import/evaluate on a minimal skinned primitive, then
//! public bone-pose evaluation.
//!
//! **API boundary:** `engine_render::morph` deforms CPU `Primitive` positions /
//! normals and preserves `joints` / `weights`. `Skeleton::pose` / `blend_pose`
//! yield global joint matrices. There is no public CPU vertex-skinning API that
//! multiplies morphed verts by inverse-bind palettes; skinning stays on the GPU
//! palette path inside `Renderer`. These tests stop at that boundary.
use engine_render::asset::{AnimationLayer, Asset};
use engine_render::morph::{self, Error};
use glam::{Mat4, Vec3};
use serde_json::{json, Value};

fn pad4(n: usize) -> usize {
    (n + 3) & !3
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

fn close3(a: [f32; 3], b: [f32; 3]) -> bool {
    (0..3).all(|i| (a[i] - b[i]).abs() < 1e-5)
}

/// Skinned triangle: root + tip joints, one morph target (+Z on tip vertex),
/// clip `lift` that raises the tip joint.
fn skinned_morph_glb() -> Vec<u8> {
    let mut bin = Vec::new();
    let mut views = Vec::new();
    let mut accessors = Vec::new();

    let positions = [0., 0., 0., 1., 0., 0., 0.5, 1., 0.];
    let normals = [0., 0., 1., 0., 0., 1., 0., 0., 1.];
    // Vertex 2 (tip of triangle) follows tip joint; base verts follow root.
    let joints = [0u16, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0];
    let weights = [
        1.0f32, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0,
    ];
    let indices = [0u16, 1, 2];
    // Morph: lift triangle tip along +Z and tilt normal toward +Y.
    let morph_pos = [0., 0., 0., 0., 0., 0., 0., 0., 1.];
    let morph_nrm = [0., 0., 0., 0., 0., 0., 0., 1., 0.];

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
    let morph_pos_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &morph_pos,
        "VEC3",
        3,
        Some(34962),
    );
    let morph_nrm_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &morph_nrm,
        "VEC3",
        3,
        Some(34962),
    );

    let root_t = Vec3::ZERO;
    let tip_t = Vec3::new(0., 1., 0.);
    let ibm: Vec<f32> = [
        Mat4::from_translation(root_t).inverse().to_cols_array(),
        Mat4::from_translation(root_t + tip_t)
            .inverse()
            .to_cols_array(),
    ]
    .into_iter()
    .flatten()
    .collect();
    let ibm_acc = push_f32_accessor(&mut accessors, &mut views, &mut bin, &ibm, "MAT4", 16, None);

    let lift_times = [0.0f32, 1.0];
    let lift_tip = [tip_t.x, tip_t.y, tip_t.z, tip_t.x, tip_t.y + 0.5, tip_t.z];
    let lift_times_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &lift_times,
        "SCALAR",
        1,
        None,
    );
    let lift_tip_acc = push_f32_accessor(
        &mut accessors,
        &mut views,
        &mut bin,
        &lift_tip,
        "VEC3",
        3,
        None,
    );

    let padded = pad4(bin.len());
    if bin.len() < padded {
        bin.resize(padded, 0);
    }

    let doc = json!({
        "asset": { "version": "2.0", "generator": "morph_pose" },
        "scene": 0,
        "scenes": [{ "nodes": [0, 2] }],
        "nodes": [
            {
                "name": "root",
                "translation": [0.0, 0.0, 0.0],
                "children": [1]
            },
            {
                "name": "tip",
                "translation": [0.0, 1.0, 0.0]
            },
            {
                "name": "skin_mesh",
                "mesh": 0,
                "skin": 0
            }
        ],
        "meshes": [{
            "weights": [0.0],
            "primitives": [{
                "attributes": {
                    "POSITION": pos_acc,
                    "NORMAL": nrm_acc,
                    "JOINTS_0": joints_acc,
                    "WEIGHTS_0": weights_acc
                },
                "indices": idx_acc,
                "targets": [
                    { "POSITION": morph_pos_acc, "NORMAL": morph_nrm_acc }
                ]
            }]
        }],
        "skins": [{
            "name": "limb",
            "joints": [0, 1],
            "inverseBindMatrices": ibm_acc
        }],
        "animations": [{
            "name": "lift",
            "samplers": [
                { "input": lift_times_acc, "interpolation": "LINEAR", "output": lift_tip_acc }
            ],
            "channels": [
                { "sampler": 0, "target": { "node": 1, "path": "translation" } }
            ]
        }],
        "accessors": accessors,
        "bufferViews": views,
        "buffers": [{ "byteLength": padded }]
    });

    pack_glb(&doc, &bin)
}

#[test]
fn morph_weights_change_visible_geometry_on_skinned_primitive() {
    let bytes = skinned_morph_glb();
    let morph = morph::read_morph_targets(&bytes, 0, 0).expect("import morph");
    assert_eq!(morph.targets().len(), 1);
    assert_eq!(morph.default_weights(), &[0.0]);

    let rest = morph.evaluate(&[0.0]).expect("rest weight");
    let full = morph.evaluate(&[1.0]).expect("unit weight");
    assert_eq!(rest.indices, full.indices);
    assert!(
        close3(rest.vertices[2].position, [0.5, 1.0, 0.0]),
        "rest tip {:?}",
        rest.vertices[2].position
    );
    assert!(
        close3(full.vertices[2].position, [0.5, 1.0, 1.0]),
        "morphed tip {:?}",
        full.vertices[2].position
    );
    let expected_n = Vec3::new(0., 1., 1.).normalize().to_array();
    assert!(close3(full.vertices[2].normal, expected_n));
    assert!(!close3(
        rest.vertices[2].position,
        full.vertices[2].position
    ));

    // Skinning attributes must survive morph so the GPU palette path can still bind.
    for (a, b) in rest.vertices.iter().zip(&full.vertices) {
        assert_eq!(a.joints, b.joints);
        assert_eq!(a.weights, b.weights);
    }
    assert_eq!(full.vertices[0].joints, [0, 0, 0, 0]);
    assert_eq!(full.vertices[2].joints, [1, 0, 0, 0]);
    assert_eq!(full.vertices[2].weights, [1.0, 0.0, 0.0, 0.0]);
}

#[test]
fn changed_bone_pose_via_public_skeleton_pose() {
    let bytes = skinned_morph_glb();
    let asset = Asset::load(&bytes).expect("Asset::load skinned morph");
    assert_eq!(asset.skeleton.skins.len(), 1);
    assert_eq!(asset.skeleton.skins[0].joints, vec![0, 1]);
    assert!(asset.skeleton.clips.iter().any(|c| c.name == "lift"));

    let bind = asset.skeleton.pose(None, 0.0);
    let mid = asset.skeleton.pose(Some("lift"), 0.5);
    // pose() loops, so an exact clip duration wraps to the first frame.
    let wrapped = asset.skeleton.pose(Some("lift"), 1.0);
    assert!(bind[1].abs_diff_eq(wrapped[1], 1e-4));
    let end = asset
        .skeleton
        .blend_pose(&[AnimationLayer {
            clip: "lift".into(),
            time: 1.,
            weight: 1.,
            looping: false,
        }])
        .unwrap();
    assert_eq!(bind.len(), asset.skeleton.nodes.len());
    assert!(!bind[1].abs_diff_eq(mid[1], 1e-4), "pose must move tip");
    assert!(!bind[1].abs_diff_eq(end[1], 1e-4));
    let bind_t = bind[1].to_scale_rotation_translation().2;
    let end_t = end[1].to_scale_rotation_translation().2;
    assert!(
        (end_t.y - bind_t.y - 0.5).abs() < 1e-4,
        "tip joint rises 0.5 along Y; bind={bind_t:?} end={end_t:?}"
    );

    // Morph evaluate still works on the same bytes after Asset::load path.
    let morph = morph::read_morph_targets(&bytes, 0, 0).expect("morph");
    let half = morph.evaluate(&[0.5]).expect("half morph");
    assert!(close3(half.vertices[2].position, [0.5, 1.0, 0.5]));
}

#[test]
fn rejects_invalid_morph_weights() {
    let morph = morph::read_morph_targets(&skinned_morph_glb(), 0, 0).expect("import");
    assert_eq!(
        morph.evaluate(&[]),
        Err(Error::WeightCount {
            expected: 1,
            got: 0
        })
    );
    assert_eq!(
        morph.evaluate(&[1.0, 0.0]),
        Err(Error::WeightCount {
            expected: 1,
            got: 2
        })
    );
    assert_eq!(morph.evaluate(&[f32::NAN]), Err(Error::NonFiniteWeight));
    assert_eq!(
        morph.evaluate(&[f32::INFINITY]),
        Err(Error::NonFiniteWeight)
    );
    assert_eq!(
        morph.evaluate(&[f32::NEG_INFINITY]),
        Err(Error::NonFiniteWeight)
    );
}
