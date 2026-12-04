//! A binary spatial hierarchy over a single indexed draw. Each cut emits either
//! a replacement or its descendants. Open edges are immutable at every level,
//! including edges between independently selected siblings and material seams.
use super::{Bounds, Geometry, Map, Vertex};
use glam::{Mat4, Vec3, Vec4};
use std::ops::Range;

const LEAF: usize = 64;
const LIMIT: usize = 128;

/// Main-view counts for clustered static meshes before GPU occlusion. The
/// triangle totals compare original visible-cell submissions with the selected
/// cut, including cluster frustum rejection. Unclustered draws are excluded.
#[derive(Clone, Copy, Default, Debug)]
pub struct ClusterStats {
    pub visited: u32,
    pub selected: u32,
    pub culled: u32,
    pub simplified: u32,
    pub full_triangles: u32,
    pub selected_triangles: u32,
    /// Reduction from accepted replacements alone, excluding frustum rejection.
    pub simplified_away: u32,
}
impl std::ops::AddAssign for ClusterStats {
    fn add_assign(&mut self, rhs: Self) {
        self.visited += rhs.visited;
        self.selected += rhs.selected;
        self.culled += rhs.culled;
        self.simplified += rhs.simplified;
        self.full_triangles += rhs.full_triangles;
        self.selected_triangles += rhs.selected_triangles;
        self.simplified_away += rhs.simplified_away;
    }
}

struct Node {
    bounds: Bounds,
    full: Range<usize>,
    children: Option<[usize; 2]>,
    replacement: Option<(Range<usize>, f32)>,
}
#[derive(Default)]
pub(super) struct Tree {
    indices: Vec<u32>,
    nodes: Vec<Node>,
}
impl Tree {
    pub(super) fn bytes(&self) -> u64 {
        (self.indices.capacity() * 4 + self.nodes.capacity() * std::mem::size_of::<Node>()) as u64
    }
    pub(super) fn build(v: &[Vertex], mut indices: Vec<u32>, base: u32, spatial: bool) -> Self {
        let mut tree = Self::default();
        if spatial && indices.len() >= 3 * 16 {
            let faces: &mut [[u32; 3]] = bytemuck::cast_slice_mut(&mut indices);
            let mut scratch = Scratch {
                heads: vec![usize::MAX; v.len()],
                ..Default::default()
            };
            tree.indices.resize(faces.len() * 3, 0);
            tree.build_node(v, faces, 0, &mut scratch, &mut Vec::new());
        } else {
            tree.indices = indices;
        }
        for i in &mut tree.indices {
            *i += base
        }
        tree.indices.shrink_to_fit();
        tree
    }

    fn build_node(
        &mut self,
        v: &[Vertex],
        faces: &mut [[u32; 3]],
        start: usize,
        scratch: &mut Scratch,
        source: &mut Vec<u32>,
    ) -> usize {
        let mut bounds = Bounds::default();
        for f in faces.iter() {
            for &i in f {
                bounds.include(v[i as usize].pos.into())
            }
        }
        let full = start..start + 3 * faces.len();
        source.clear();
        let mut inherited = 0f32;
        let children = if faces.len() > LEAF {
            let extent = bounds.hi - bounds.lo;
            let axis = if extent.x >= extent.y && extent.x >= extent.z {
                0
            } else if extent.y >= extent.z {
                1
            } else {
                2
            };
            let center = |f: &[u32; 3]| f.iter().map(|&i| v[i as usize].pos[axis]).sum::<f32>();
            let mid = faces.len() / 2;
            faces.select_nth_unstable_by(mid, |a, b| center(a).total_cmp(&center(b)));
            let (a, b) = faces.split_at_mut(mid);
            let pair = [
                self.build_node(v, a, start, scratch, source),
                self.build_node(v, b, start + 3 * mid, scratch, source),
            ];
            source.clear();
            let cuts = pair.map(|i| {
                let n = &self.nodes[i];
                n.replacement.clone().unwrap_or((n.full.clone(), 0.))
            });
            // Nodes with no small representation remain pure traversal nodes.
            if cuts.iter().map(|(r, _)| r.len()).sum::<usize>() <= 6 * LIMIT {
                for (r, e) in cuts {
                    inherited = inherited.max(e);
                    source.extend_from_slice(&self.indices[r]);
                }
            }
            Some(pair)
        } else {
            let data = bytemuck::cast_slice(faces);
            self.indices[full.clone()].copy_from_slice(data);
            source.extend_from_slice(data);
            None
        };
        let replacement = if !source.is_empty() {
            let old = source.len();
            let error = scratch.reduce(v, source);
            if source.len() < old && source.len() <= 3 * LIMIT {
                let first = self.indices.len();
                self.indices.extend_from_slice(source);
                Some((first..self.indices.len(), inherited + error))
            } else {
                None
            }
        } else {
            None
        };
        self.nodes.push(Node {
            bounds,
            full,
            children,
            replacement,
        });
        self.nodes.len() - 1
    }

    fn emit(&self, id: usize, view: &Cut, out: &mut Vec<u32>, stats: &mut ClusterStats) {
        let n = &self.nodes[id];
        stats.visited += 1;
        if !n.bounds.visible(&view.planes) {
            stats.culled += 1;
            return;
        }
        if let Some((range, error)) = &n.replacement {
            let mid = (n.bounds.lo + n.bounds.hi) * 0.5;
            let half = (n.bounds.hi - n.bounds.lo) * 0.5;
            let nearest = view.w.dot(mid.extend(1.)) - view.w.truncate().abs().dot(half);
            if nearest > 0. && error * view.scale <= nearest {
                out.extend_from_slice(&self.indices[range.clone()]);
                stats.selected += 1;
                stats.simplified += 1;
                stats.simplified_away += ((n.full.len() - range.len()) / 3) as u32;
                return;
            }
        }
        if let Some(pair) = n.children {
            for child in pair {
                self.emit(child, view, out, stats)
            }
        } else {
            out.extend_from_slice(&self.indices[n.full.clone()]);
            stats.selected += 1;
        }
    }
}

pub(super) struct Cut {
    pub(super) planes: [Vec4; 6],
    w: Vec4,
    scale: f32,
}
impl Cut {
    pub(super) fn new(view: Mat4, height: u32, quality: f32) -> Self {
        let [x, y, z, w] = [0, 1, 2, 3].map(|i| view.row(i));
        // Nearest homogeneous depth works for perspective, orthographic and
        // blended projections. Increasing render resolution or quality refines.
        Self {
            planes: [w + x, w - x, w + y, w - y, z, w - z],
            w,
            scale: y.truncate().length() * height.max(1) as f32 * 0.5 * quality.max(0.25),
        }
    }
}
impl Map {
    pub(super) fn append_indices(
        &self,
        geometry: &Geometry,
        out: &mut Vec<u32>,
        cut: Option<&Cut>,
    ) -> ClusterStats {
        let tree = &self.clusters[geometry.cluster_id.expect("local mesh")];
        let mut stats = ClusterStats::default();
        let Some(cut) = cut.filter(|_| !tree.nodes.is_empty()) else {
            out.extend_from_slice(&tree.indices[..geometry.count as usize]);
            return stats;
        };
        let start = out.len();
        stats.full_triangles = geometry.count / 3;
        tree.emit(tree.nodes.len() - 1, cut, out, &mut stats);
        stats.selected_triangles = ((out.len() - start) / 3) as u32;
        stats
    }
}

// Collapse only the centre of a complete, consistently wound triangle fan.
// No position welding: duplicated hard edges, UV/material seams and partition
// boundaries all produce open fans. Reject inversions and keep changes in a
// pass face-disjoint so the maximum local error bounds the whole pass.
#[derive(Default)]
struct Scratch {
    heads: Vec<usize>,
    next: Vec<usize>,
    touched: Vec<u32>,
    changed: Vec<bool>,
}
impl Scratch {
    fn reduce(&mut self, v: &[Vertex], idx: &mut Vec<u32>) -> f32 {
        self.touched.clear();
        self.changed.clear();
        self.changed.resize(idx.len() / 3, false);
        self.next.clear();
        for (j, &i) in idx.iter().enumerate() {
            let head = &mut self.heads[i as usize];
            if *head == usize::MAX {
                self.touched.push(i)
            }
            self.next.push(*head);
            *head = j;
        }
        let mut error = 0f32;
        for &i in &self.touched {
            let mut j = std::mem::replace(&mut self.heads[i as usize], usize::MAX);
            let mut fan = [(0usize, 0u32, 0u32); 16];
            let mut count = 0;
            while j != usize::MAX && count < fan.len() && !self.changed[j / 3] {
                let t = j / 3 * 3;
                fan[count] = (j, idx[t + (j + 1) % 3], idx[t + (j + 2) % 3]);
                count += 1;
                j = self.next[j];
            }
            if j != usize::MAX || count < 3 {
                continue;
            }
            let fan = &mut fan[..count];
            let Some((target, e)) = collapse(v, i, fan) else {
                continue;
            };
            error = error.max(e);
            for &(j, _, _) in fan.iter() {
                self.changed[j / 3] = true;
                idx[j] = target;
            }
        }
        let mut kept = 0;
        for (t, &changed) in self.changed.iter().enumerate() {
            let [a, b, c] = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
            if changed && (a == b || b == c || c == a) {
                continue;
            }
            idx.copy_within(t * 3..t * 3 + 3, kept);
            kept += 3;
        }
        idx.truncate(kept);
        error
    }
}

fn collapse(v: &[Vertex], i: u32, fan: &mut [(usize, u32, u32)]) -> Option<(u32, f32)> {
    for k in 0..fan.len() {
        let end = fan[k].2;
        if fan[..=k].iter().any(|&(_, a, _)| a == end) {
            if k + 1 != fan.len() || end != fan[0].1 {
                return None;
            }
        } else {
            let next = fan[k + 1..].iter().position(|&(_, a, _)| a == end)?;
            fan.swap(k + 1, k + 1 + next);
        }
    }
    let center = v[i as usize];
    let pos = |j: u32| Vec3::from(v[j as usize].pos) - Vec3::from(center.pos);
    let mut normal = Vec3::ZERO;
    for &(_, a, b) in fan.iter() {
        let p = v[a as usize];
        if p.surface != center.surface
            || p.finish != center.finish
            || Vec3::from(p.color).distance_squared(center.color.into()) > 0.04
            || Vec3::from(p.normal).dot(center.normal.into()) < 0.8
        {
            return None;
        }
        normal += pos(a).cross(pos(b));
    }
    let normal = normal.try_normalize()?;
    let mut low = 0f32;
    let mut high = 0f32;
    for &(_, a, b) in fan.iter() {
        if normal.dot(pos(a).cross(pos(b))) <= 1e-12 {
            return None;
        }
        let h = normal.dot(pos(a));
        low = low.min(h);
        high = high.max(h);
    }
    // Both triangulations cover the same projected polygon. Its thickness
    // bounds geometric deviation. Charge a small edge term even on flat
    // patches to delay changes to interpolated paint and normals close up.
    let mut best = None;
    for &(_, target, _) in fan.iter() {
        let p = pos(target);
        if fan.iter().any(|&(_, a, b)| {
            a != target && b != target && normal.dot((pos(a) - p).cross(pos(b) - p)) <= 1e-12
        }) {
            continue;
        }
        let e = high - low + 0.025 * p.length();
        if best.is_none_or(|(_, old)| e < old) {
            best = Some((target, e))
        }
    }
    best
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    fn grid(n: u32) -> (Vec<Vertex>, Vec<u32>) {
        let mut v = vec![];
        let mut idx = vec![];
        for y in 0..=n {
            for x in 0..=n {
                v.push(Vertex {
                    pos: [x as f32 / n as f32 - 0.5, y as f32 / n as f32 - 0.5, 0.5],
                    normal: [0., 0., 1.],
                    color: [1.; 3],
                    surface: 0.,
                    finish: [0.; 2],
                });
                if x < n && y < n {
                    let a = y * (n + 1) + x;
                    let b = a + n + 1;
                    idx.extend([a, a + 1, b, b, a + 1, b + 1]);
                }
            }
        }
        (v, idx)
    }
    fn boundary(indices: &[u32]) -> BTreeMap<(u32, u32), i32> {
        let mut edges = BTreeMap::new();
        for f in indices.chunks_exact(3) {
            for k in 0..3 {
                let (a, b) = (f[k], f[(k + 1) % 3]);
                assert_ne!(a, b);
                *edges.entry((a.min(b), a.max(b))).or_default() += if a < b { 1 } else { -1 };
            }
        }
        edges.retain(|_, n| *n != 0);
        edges
    }
    fn cut(tree: &Tree, view: Mat4, height: u32) -> (Vec<u32>, ClusterStats) {
        let mut out = vec![];
        let mut stats = ClusterStats::default();
        tree.emit(
            tree.nodes.len() - 1,
            &Cut::new(view, height, 1.),
            &mut out,
            &mut stats,
        );
        (out, stats)
    }

    #[test]
    fn cuts_cover_the_same_boundary_and_respect_resolution() {
        let (v, idx) = grid(24);
        let tree = Tree::build(&v, idx.clone(), 0, true);
        let (fine, stats) = cut(&tree, Mat4::IDENTITY, 8192);
        assert_eq!(fine.len(), idx.len());
        assert_eq!(stats.simplified, 0);
        let (coarse, stats) = cut(&tree, Mat4::IDENTITY, 128);
        assert!(stats.simplified > 0 && coarse.len() < fine.len());
        assert_eq!(
            stats.simplified_away as usize,
            (fine.len() - coarse.len()) / 3
        );
        assert_eq!(boundary(&coarse), boundary(&idx));
        for node in &tree.nodes {
            if node.children.is_none() {
                assert!(node.full.len() <= 3 * LEAF)
            }
            if let Some((range, _)) = &node.replacement {
                assert!(range.len() <= 3 * LIMIT);
                assert_eq!(
                    boundary(&tree.indices[range.clone()]),
                    boundary(&tree.indices[node.full.clone()])
                );
            }
        }
    }

    #[test]
    fn partial_and_total_frustum_rejection_and_map_rebasing() {
        let (v, idx) = grid(18);
        let tree = Tree::build(&v, idx, 100, true);
        let (partial, s) = cut(&tree, Mat4::from_translation(Vec3::X), 900);
        assert!(s.culled > 0 && s.selected > 0 && partial.iter().all(|&i| i >= 100));
        let (outside, s) = cut(&tree, Mat4::from_translation(Vec3::Y * 2.), 900);
        assert!(outside.is_empty());
        assert_eq!((s.visited, s.culled), (1, 1));
    }

    #[test]
    fn open_material_seams_and_dynamic_meshes_stay_exact() {
        let (mut v, idx) = grid(8);
        for (i, p) in v.iter_mut().enumerate() {
            p.surface = i as f32
        }
        let tree = Tree::build(&v, idx.clone(), 0, true);
        assert_eq!(cut(&tree, Mat4::IDENTITY, 1).0.len(), idx.len());
        let tree = Tree::build(&v, idx.clone(), 0, false);
        assert!(tree.nodes.is_empty());
        assert_eq!(tree.indices, idx);
    }

    #[test]
    fn perspective_depth_refines_without_changing_frustum_coverage() {
        let (v, idx) = grid(16);
        let tree = Tree::build(&v, idx, 0, true);
        let project = Mat4::perspective_rh(1., 1., 0.01, 100.);
        let near = cut(&tree, project * Mat4::from_translation(-Vec3::Z * 2.), 4096).0;
        let far = cut(
            &tree,
            project * Mat4::from_translation(-Vec3::Z * 50.),
            4096,
        )
        .0;
        assert!(near.len() > far.len());
        assert_eq!(boundary(&near), boundary(&far));
    }
}
