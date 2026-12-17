//! Physical pose graph source driven by a two-link `engine_physics::BoneChain`.
use engine_physics::{
    Body, BodyInput, BodyKind, BoneChain, BoneLink, DynamicBodyState, Hinge, Physics,
};
use engine_render::asset::pose_graph::{
    bone_local_tr_from_world, BoneMask, PhysicalBoneLocal, PoseGraph, PoseNode,
};
use engine_render::asset::{Node, Skeleton};
use glam::{Mat4, Quat, Vec3};

fn bone(parent: Option<usize>, translation: Vec3) -> Node {
    Node {
        transform: Mat4::from_translation(translation),
        trs: (translation, Quat::IDENTITY, Vec3::ONE),
        parent,
        mesh: None,
        skin: None,
    }
}

/// 0: base (fixed), 1: upper link, 2: lower tip — matches two-segment hinge layout on +X.
fn chain_skeleton() -> Skeleton {
    Skeleton {
        nodes: vec![
            bone(None, Vec3::ZERO),
            bone(Some(0), Vec3::new(0.5, 0.0, 0.0)),
            bone(Some(1), Vec3::new(0.5, 0.0, 0.0)),
        ],
        order: vec![0, 1, 2],
        roots_meshes: vec![],
        skins: vec![],
        clips: vec![],
    }
}

fn world_matrix(state: &DynamicBodyState) -> Mat4 {
    Mat4::from_rotation_translation(
        Quat::from_xyzw(
            state.rotation[0],
            state.rotation[1],
            state.rotation[2],
            state.rotation[3],
        ),
        Vec3::from_array(state.position),
    )
}

fn spawn(world: &mut Physics, id: &str, kind: BodyKind, position: [f32; 3], scale: [f32; 3]) {
    let def = Body {
        kind,
        collision_layers: u32::MAX,
        collision_mask: 0,
        character: None,
        colliders: None,
        sensor: false,
        restitution: 0.,
        friction: 0.5,
        velocity: [0.; 3],
        lock_rotation: false,
        ccd: true,
    };
    world
        .add(BodyInput {
            id,
            body: &def,
            position,
            rotation: [0., 0., 0., 1.],
            scale,
            sphere: false,
        })
        .unwrap();
}

fn segment_hinge(motor_target: f32, motor_max_force: f32) -> Hinge {
    Hinge {
        parent_anchor: [0., 0., 0.],
        child_anchor: [-0.5, 0., 0.],
        axis: [0., 0., 1.],
        limits: [-std::f32::consts::PI, std::f32::consts::PI],
        motor_target,
        motor_max_force,
    }
}

fn two_link_chain() -> [BoneLink; 2] {
    [
        BoneLink {
            name: "upper".into(),
            parent: "base".into(),
            child: "upper".into(),
            hinge: segment_hinge(0., 8.),
        },
        BoneLink {
            name: "lower".into(),
            parent: "upper".into(),
            child: "lower".into(),
            hinge: segment_hinge(0., 8.),
        },
    ]
}

fn sparse_from_chain(
    physics: &Physics,
    chain: &BoneChain,
) -> Result<Vec<PhysicalBoneLocal>, String> {
    let base = Mat4::IDENTITY;
    let upper = world_matrix(&chain.world_pose(physics, "upper")?);
    let lower = world_matrix(&chain.world_pose(physics, "lower")?);
    Ok(vec![
        PhysicalBoneLocal::new(1, bone_local_tr_from_world(base, upper)?),
        PhysicalBoneLocal::new(2, bone_local_tr_from_world(upper, lower)?),
    ])
}

fn tip_y(matrices: &[Mat4]) -> f32 {
    matrices[2].w_axis.y
}

#[test]
fn bone_chain_physics_blends_over_bind_base() {
    let sk = chain_skeleton();
    let mut world = Physics::new([0.; 3]);
    spawn(&mut world, "base", BodyKind::Fixed, [0., 0., 0.], [0.2; 3]);
    spawn(
        &mut world,
        "upper",
        BodyKind::Dynamic,
        [0.5, 0., 0.],
        [1., 0.2, 0.2],
    );
    spawn(
        &mut world,
        "lower",
        BodyKind::Dynamic,
        [1., 0., 0.],
        [1., 0.2, 0.2],
    );
    let chain = world.bone_chain(&two_link_chain()).unwrap();
    chain
        .set_motor_target(&mut world, "lower", std::f32::consts::FRAC_PI_2)
        .unwrap();
    let mut contacts = vec![];
    for _ in 0..240 {
        world.step(&mut contacts);
    }

    let sparse = sparse_from_chain(&world, &chain).unwrap();
    let bind_tip = {
        let g = PoseGraph::new(vec![PoseNode::Physical { bones: vec![] }], 0);
        tip_y(&g.evaluate(&sk).unwrap())
    };
    let physics_tip = {
        let g = PoseGraph::new(
            vec![PoseNode::Physical {
                bones: sparse.clone(),
            }],
            0,
        );
        tip_y(&g.evaluate(&sk).unwrap())
    };

    let mut graph = PoseGraph::default();
    let bind = graph.push(PoseNode::Physical { bones: vec![] });
    let driven = graph.push(PoseNode::Physical { bones: sparse });
    graph.push(PoseNode::Blend {
        from: bind,
        to: driven,
        weight: 1.0,
        mask: Some(BoneMask::from_bones([1, 2])),
    });
    let blended_tip = tip_y(&graph.evaluate(&sk).unwrap());

    assert!(
        (physics_tip - bind_tip).abs() > 0.15,
        "motor should move tip away from bind: bind={bind_tip} physics={physics_tip}"
    );
    assert!(
        (blended_tip - physics_tip).abs() < 1e-4,
        "masked full blend should match physics on chain bones"
    );
    assert!(
        blended_tip > bind_tip + 0.1,
        "blended pose should follow simulated motion, not remain at bind"
    );
}

#[test]
fn physical_entries_reject_duplicates_indices_and_bad_rotations() {
    let sk = chain_skeleton();
    let unit = [0., 0., 0., 0., 0., 0., 1.];

    assert!(PoseGraph::new(
        vec![PoseNode::Physical {
            bones: vec![
                PhysicalBoneLocal::new(1, unit),
                PhysicalBoneLocal::new(1, unit),
            ],
        }],
        0,
    )
    .validate(&sk)
    .is_err());

    assert!(PoseGraph::new(
        vec![PoseNode::Physical {
            bones: vec![PhysicalBoneLocal::new(9, unit)],
        }],
        0,
    )
    .validate(&sk)
    .is_err());

    assert!(PoseGraph::new(
        vec![PoseNode::Physical {
            bones: vec![PhysicalBoneLocal::new(1, [f32::NAN; 7])],
        }],
        0,
    )
    .validate(&sk)
    .is_err());

    assert!(PoseGraph::new(
        vec![PoseNode::Physical {
            bones: vec![PhysicalBoneLocal::new(1, [0.; 7])],
        }],
        0,
    )
    .validate(&sk)
    .is_err());

    let err =
        bone_local_tr_from_world(Mat4::IDENTITY, Mat4::from_translation(Vec3::NAN)).unwrap_err();
    assert!(err.contains("Non-finite"));
}
