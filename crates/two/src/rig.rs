//! Portable 2D skeleton matching `web/2d/rig.mjs`. No dependencies beyond `std`.
//! Bones: local origins `(x,y)`, angle radians, length along local +X.

use std::collections::{HashMap, VecDeque};

/// Validation / lookup errors for [`Rig`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RigError {
    Empty,
    DuplicateId,
    MissingParent,
    Cyclic,
    UnknownBone,
    NonFinite,
    NegativeLength,
    BadIkChild,
    EmptyInfluences,
}

/// Authoring bone: local pose relative to parent (or world if root).
#[derive(Debug, Clone)]
pub struct Bone {
    pub id: String,
    pub parent: Option<String>,
    pub x: f32,
    pub y: f32,
    pub angle: f32,
    pub length: f32,
}

/// Optional local fields for [`Rig::set`].
#[derive(Debug, Clone, Copy, Default)]
pub struct BonePatch {
    pub x: Option<f32>,
    pub y: Option<f32>,
    pub angle: Option<f32>,
    pub length: Option<f32>,
}

/// World joint pose (origin + tip along bone length).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Joint {
    pub x: f32,
    pub y: f32,
    pub angle: f32,
    pub end_x: f32,
    pub end_y: f32,
}

/// Bind-local skin influence on one bone.
#[derive(Debug, Clone)]
pub struct Influence {
    pub bone: String,
    pub x: f32,
    pub y: f32,
    pub weight: f32,
}

#[derive(Clone)]
struct Local {
    parent: Option<usize>,
    x: f32,
    y: f32,
    angle: f32,
    length: f32,
}

#[derive(Clone, Copy)]
struct World {
    x: f32,
    y: f32,
    angle: f32,
    end_x: f32,
    end_y: f32,
}

const ROOT_W: World = World {
    x: 0.,
    y: 0.,
    angle: 0.,
    end_x: 0.,
    end_y: 0.,
};

/// Validated skeleton with parent-first FK cache.
pub struct Rig {
    locals: Vec<Local>,
    world: Vec<World>,
    /// Topological order (parents before children).
    order: Vec<usize>,
    by_id: HashMap<String, usize>,
}

impl Rig {
    /// Build from bones. Accepts any input order; rejects empty, duplicates,
    /// missing parents, cycles, non-finite values, and negative lengths.
    pub fn new(bones: &[Bone]) -> Result<Self, RigError> {
        if bones.is_empty() {
            return Err(RigError::Empty);
        }
        let mut by_id = HashMap::with_capacity(bones.len());
        let mut locals = Vec::with_capacity(bones.len());
        for b in bones {
            if b.id.is_empty() {
                return Err(RigError::NonFinite);
            }
            if by_id.contains_key(&b.id) {
                return Err(RigError::DuplicateId);
            }
            for v in [b.x, b.y, b.angle, b.length] {
                if !v.is_finite() {
                    return Err(RigError::NonFinite);
                }
            }
            if b.length < 0. {
                return Err(RigError::NegativeLength);
            }
            let idx = locals.len();
            by_id.insert(b.id.clone(), idx);
            locals.push(Local {
                parent: None,
                x: b.x,
                y: b.y,
                angle: b.angle,
                length: b.length,
            });
        }
        for (i, b) in bones.iter().enumerate() {
            if let Some(ref p) = b.parent {
                let pi = *by_id.get(p).ok_or(RigError::MissingParent)?;
                locals[i].parent = Some(pi);
            }
        }
        let order = topo_order(&locals)?;
        let mut rig = Self {
            world: vec![ROOT_W; locals.len()],
            locals,
            order,
            by_id,
        };
        rig.recompute();
        Ok(rig)
    }

    fn require(&self, id: &str) -> Result<usize, RigError> {
        self.by_id.get(id).copied().ok_or(RigError::UnknownBone)
    }

    fn recompute(&mut self) {
        for &i in &self.order {
            let b = &self.locals[i];
            let pw = b.parent.map(|p| self.world[p]).unwrap_or(ROOT_W);
            self.world[i] = world_of(b, pw);
        }
    }

    /// Patch local fields of a bone and recompute FK.
    pub fn set(&mut self, id: &str, patch: BonePatch) -> Result<(), RigError> {
        let i = self.require(id)?;
        for v in [patch.x, patch.y, patch.angle, patch.length]
            .into_iter()
            .flatten()
        {
            if !v.is_finite() {
                return Err(RigError::NonFinite);
            }
        }
        if let Some(len) = patch.length {
            if len < 0. {
                return Err(RigError::NegativeLength);
            }
        }
        if let Some(v) = patch.x {
            self.locals[i].x = v;
        }
        if let Some(v) = patch.y {
            self.locals[i].y = v;
        }
        if let Some(v) = patch.angle {
            self.locals[i].angle = v;
        }
        if let Some(v) = patch.length {
            self.locals[i].length = v;
        }
        self.recompute();
        Ok(())
    }

    /// World joint for `id`.
    pub fn joint(&self, id: &str) -> Result<Joint, RigError> {
        let i = self.require(id)?;
        let w = self.world[i];
        Ok(Joint {
            x: w.x,
            y: w.y,
            angle: w.angle,
            end_x: w.end_x,
            end_y: w.end_y,
        })
    }

    /// Map a bone-local point to world.
    pub fn attach(&self, id: &str, x: f32, y: f32) -> Result<(f32, f32), RigError> {
        let i = self.require(id)?;
        if !x.is_finite() || !y.is_finite() {
            return Err(RigError::NonFinite);
        }
        Ok(attach_point(self.world[i], x, y))
    }

    /// Two-link IK: `root` → `child` tip toward `(x,y)`. `bend` sign picks elbow side.
    pub fn solve(
        &mut self,
        root_id: &str,
        child_id: &str,
        x: f32,
        y: f32,
        bend: f32,
    ) -> Result<(), RigError> {
        let ri = self.require(root_id)?;
        let ci = self.require(child_id)?;
        if self.locals[ci].parent != Some(ri) {
            return Err(RigError::BadIkChild);
        }
        if !x.is_finite() || !y.is_finite() {
            return Err(RigError::NonFinite);
        }
        let sign = if bend < 0. { -1f32 } else { 1. };
        let a = self.world[ri];
        let l1 = self.locals[ri].length;
        let l2 = self.locals[ci].length;
        let mut dx = x - a.x;
        let mut dy = y - a.y;
        let mut d = (dx * dx + dy * dy).sqrt();
        let min_d = (l1 - l2).abs();
        let max_d = l1 + l2;
        if d < 1e-12 {
            dx = 1.;
            dy = 0.;
            d = 0.;
        }
        let cd = d.clamp(min_d, max_d);
        if d > 1e-12 && (cd - d).abs() > 0. {
            dx = (dx / d) * cd;
            dy = (dy / d) * cd;
            d = cd;
        } else {
            d = cd;
        }
        let dir = dy.atan2(dx);
        let mut cos_a = 1.;
        if l1 > 1e-12 && d > 1e-12 {
            cos_a = (l1 * l1 + d * d - l2 * l2) / (2. * l1 * d);
        }
        cos_a = cos_a.clamp(-1., 1.);
        let ang = cos_a.acos();
        let root_world = dir - sign * ang;
        let bx = a.x + root_world.cos() * l1;
        let by = a.y + root_world.sin() * l1;
        let child_world = (a.y + dy - by).atan2(a.x + dx - bx);
        let parent_angle = self.locals[ri]
            .parent
            .map(|p| self.world[p].angle)
            .unwrap_or(0.);
        self.locals[ri].angle = root_world - parent_angle;
        self.locals[ci].x = l1;
        self.locals[ci].y = 0.;
        self.locals[ci].angle = child_world - root_world;
        self.recompute();
        Ok(())
    }

    /// Skin bind-local influences; weights are normalized per vertex.
    pub fn skin(&self, vertices: &[Vec<Influence>]) -> Result<Vec<(f32, f32)>, RigError> {
        let mut out = Vec::with_capacity(vertices.len());
        for infl in vertices {
            if infl.is_empty() {
                return Err(RigError::EmptyInfluences);
            }
            let mut wsum = 0f32;
            for inf in infl {
                self.require(&inf.bone)?;
                for v in [inf.x, inf.y, inf.weight] {
                    if !v.is_finite() {
                        return Err(RigError::NonFinite);
                    }
                }
                wsum += inf.weight;
            }
            let inv = if wsum > 0. { 1. / wsum } else { 0. };
            let mut sx = 0f32;
            let mut sy = 0f32;
            for inf in infl {
                let (px, py) = self.attach(&inf.bone, inf.x, inf.y)?;
                let w = inf.weight * inv;
                sx += px * w;
                sy += py * w;
            }
            out.push((sx, sy));
        }
        Ok(out)
    }
}

fn world_of(bone: &Local, parent: World) -> World {
    let c = parent.angle.cos();
    let s = parent.angle.sin();
    let x = parent.x + c * bone.x - s * bone.y;
    let y = parent.y + s * bone.x + c * bone.y;
    let angle = parent.angle + bone.angle;
    World {
        x,
        y,
        angle,
        end_x: x + angle.cos() * bone.length,
        end_y: y + angle.sin() * bone.length,
    }
}

fn attach_point(w: World, x: f32, y: f32) -> (f32, f32) {
    let c = w.angle.cos();
    let s = w.angle.sin();
    (w.x + c * x - s * y, w.y + s * x + c * y)
}

fn topo_order(locals: &[Local]) -> Result<Vec<usize>, RigError> {
    let n = locals.len();
    let mut indeg = vec![0usize; n];
    let mut kids = vec![Vec::new(); n];
    for (i, b) in locals.iter().enumerate() {
        if let Some(p) = b.parent {
            indeg[i] += 1;
            kids[p].push(i);
        }
    }
    let mut queue: VecDeque<usize> = indeg
        .iter()
        .enumerate()
        .filter_map(|(i, &d)| if d == 0 { Some(i) } else { None })
        .collect();
    let mut order = Vec::with_capacity(n);
    while let Some(i) = queue.pop_front() {
        order.push(i);
        for &c in &kids[i] {
            indeg[c] -= 1;
            if indeg[c] == 0 {
                queue.push_back(c);
            }
        }
    }
    if order.len() != n {
        return Err(RigError::Cyclic);
    }
    Ok(order)
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f32 = 1e-5;

    fn near(a: f32, b: f32, eps: f32) {
        assert!((a - b).abs() <= eps, "{a} !≈ {b}");
    }

    fn bone(id: &str, parent: Option<&str>, x: f32, y: f32, angle: f32, length: f32) -> Bone {
        Bone {
            id: id.into(),
            parent: parent.map(str::to_owned),
            x,
            y,
            angle,
            length,
        }
    }

    #[test]
    fn rejects_bad_bones_missing_parent_duplicates_cycles() {
        assert!(matches!(Rig::new(&[]), Err(RigError::Empty)));
        assert!(matches!(
            Rig::new(&[bone("a", None, 0., 0., 0., -1.)]),
            Err(RigError::NegativeLength)
        ));
        assert!(matches!(
            Rig::new(&[
                bone("a", None, 0., 0., 0., 1.),
                bone("a", None, 1., 0., 0., 1.),
            ]),
            Err(RigError::DuplicateId)
        ));
        assert!(matches!(
            Rig::new(&[bone("a", Some("missing"), 0., 0., 0., 1.)]),
            Err(RigError::MissingParent)
        ));
        assert!(matches!(
            Rig::new(&[
                bone("a", Some("b"), 0., 0., 0., 1.),
                bone("b", Some("a"), 0., 0., 0., 1.),
            ]),
            Err(RigError::Cyclic)
        ));
    }

    #[test]
    fn joint_fk_local_origins_compose_set_patches() {
        let mut rig = Rig::new(&[
            bone("root", None, 10., 20., 0., 40.),
            bone(
                "arm",
                Some("root"),
                40.,
                0.,
                std::f32::consts::FRAC_PI_2,
                30.,
            ),
        ])
        .unwrap();
        let root = rig.joint("root").unwrap();
        near(root.x, 10., EPS);
        near(root.y, 20., EPS);
        near(root.end_x, 50., EPS);
        near(root.end_y, 20., EPS);
        let arm = rig.joint("arm").unwrap();
        near(arm.x, 50., EPS);
        near(arm.y, 20., EPS);
        near(arm.angle, std::f32::consts::FRAC_PI_2, EPS);
        near(arm.end_x, 50., EPS);
        near(arm.end_y, 50., EPS);

        rig.set(
            "root",
            BonePatch {
                angle: Some(std::f32::consts::FRAC_PI_2),
                ..Default::default()
            },
        )
        .unwrap();
        let a2 = rig.joint("arm").unwrap();
        near(a2.x, 10., EPS);
        near(a2.y, 60., EPS);
        near(a2.end_x, -20., EPS);
        near(a2.end_y, 60., EPS);
    }

    #[test]
    fn attach_maps_bone_local_point_to_world() {
        let rig = Rig::new(&[bone("b", None, 0., 0., std::f32::consts::FRAC_PI_2, 10.)]).unwrap();
        let (x, y) = rig.attach("b", 2., 1.).unwrap();
        near(x, -1., EPS);
        near(y, 2., EPS);
    }

    #[test]
    fn solve_two_link_ik_reachable_bend_sides_unreachable_clamp() {
        let bones = || {
            [
                bone("u", None, 0., 0., 0., 50.),
                bone("l", Some("u"), 50., 0., 0., 50.),
            ]
        };
        let mut rig = Rig::new(&bones()).unwrap();
        rig.solve("u", "l", 50., 50., 1.).unwrap();
        let tip = rig.joint("l").unwrap();
        near(tip.end_x, 50., 1e-4);
        near(tip.end_y, 50., 1e-4);
        let mid_pos = tip;

        let mut rig_neg = Rig::new(&bones()).unwrap();
        rig_neg.solve("u", "l", 50., 50., -1.).unwrap();
        let mid_neg = rig_neg.joint("l").unwrap();
        near(mid_neg.end_x, 50., 1e-4);
        near(mid_neg.end_y, 50., 1e-4);
        assert!((mid_pos.x - mid_neg.x).hypot(mid_pos.y - mid_neg.y) > 1.);
        near(mid_pos.x + mid_neg.x, 50., 1e-4);
        near(mid_pos.y + mid_neg.y, 50., 1e-4);

        let mut far = Rig::new(&bones()).unwrap();
        far.solve("u", "l", 1000., 0., 1.).unwrap();
        let f = far.joint("l").unwrap();
        near(f.end_x, 100., 1e-4);
        near(f.end_y, 0., 1e-4);

        let mut near_t = Rig::new(&bones()).unwrap();
        near_t.solve("u", "l", 0., 0., 1.).unwrap();
        let n = near_t.joint("l").unwrap();
        near(n.end_x.hypot(n.end_y), 0., 1e-4);

        assert_eq!(rig.solve("l", "u", 1., 1., 1.), Err(RigError::BadIkChild));
    }

    #[test]
    fn skin_bind_local_influences_weight_normalize_rigid() {
        let mut rig = Rig::new(&[
            bone("a", None, 0., 0., 0., 10.),
            bone("b", Some("a"), 10., 0., 0., 10.),
        ])
        .unwrap();
        let rigid = rig
            .skin(&[vec![Influence {
                bone: "a".into(),
                x: 5.,
                y: 2.,
                weight: 1.,
            }]])
            .unwrap();
        near(rigid[0].0, 5., EPS);
        near(rigid[0].1, 2., EPS);

        let blend = rig
            .skin(&[vec![
                Influence {
                    bone: "a".into(),
                    x: 0.,
                    y: 0.,
                    weight: 1.,
                },
                Influence {
                    bone: "b".into(),
                    x: 0.,
                    y: 0.,
                    weight: 1.,
                },
            ]])
            .unwrap();
        near(blend[0].0, 5., EPS);
        near(blend[0].1, 0., EPS);

        rig.set(
            "a",
            BonePatch {
                angle: Some(std::f32::consts::FRAC_PI_2),
                ..Default::default()
            },
        )
        .unwrap();
        let spun = rig
            .skin(&[vec![Influence {
                bone: "a".into(),
                x: 4.,
                y: 0.,
                weight: 2.,
            }]])
            .unwrap();
        near(spun[0].0, 0., EPS);
        near(spun[0].1, 4., EPS);
    }
}
