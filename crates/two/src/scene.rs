//! Reusable 2D scene runner for already-expanded nodes from `web/2d/scene-doc.mjs`.
//! Parent-first index tree; affine world composition matches `web/2d/scene.mjs`.

use std::collections::HashMap;

/// Expanded scene node (local transform + visibility).
#[derive(Debug, Clone)]
pub struct Node {
    pub path: String,
    pub parent: Option<usize>,
    pub x: f32,
    pub y: f32,
    pub rotation: f32,
    pub scale_x: f32,
    pub scale_y: f32,
    pub visible: bool,
    pub opacity: f32,
}

/// Composed world pose: affine 2×3 `[a b; c d; tx ty]` plus visibility/opacity.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct World {
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub tx: f32,
    pub ty: f32,
    pub visible: bool,
    pub opacity: f32,
}

/// Validated parent-first scene graph.
#[derive(Debug, Clone)]
pub struct Scene {
    nodes: Vec<Node>,
    by_path: HashMap<String, usize>,
}

impl Scene {
    /// Build from expanded nodes. Parents must appear before children; paths unique; floats finite.
    pub fn new(nodes: Vec<Node>) -> Result<Self, String> {
        let mut by_path = HashMap::with_capacity(nodes.len());
        for (i, n) in nodes.iter().enumerate() {
            if n.path.is_empty() {
                return Err(format!("node {i}: path must be non-empty"));
            }
            if by_path.contains_key(&n.path) {
                return Err(format!("node {i}: duplicate path \"{}\"", n.path));
            }
            if let Some(p) = n.parent {
                if p >= i {
                    return Err(format!("node {i}: parent must appear before child"));
                }
            }
            for (name, v) in [
                ("x", n.x),
                ("y", n.y),
                ("rotation", n.rotation),
                ("scale_x", n.scale_x),
                ("scale_y", n.scale_y),
                ("opacity", n.opacity),
            ] {
                if !v.is_finite() {
                    return Err(format!("node {i}: {name} must be finite"));
                }
            }
            by_path.insert(n.path.clone(), i);
        }
        Ok(Self { nodes, by_path })
    }

    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    pub fn get(&self, index: usize) -> Option<&Node> {
        self.nodes.get(index)
    }

    /// Index of the node with this path, if any.
    pub fn find(&self, path: &str) -> Option<usize> {
        self.by_path.get(path).copied()
    }

    /// Set local translation. Rejects out-of-range index or non-finite values.
    pub fn set_position(&mut self, index: usize, x: f32, y: f32) -> Result<(), String> {
        let n = self
            .nodes
            .get_mut(index)
            .ok_or_else(|| format!("index {index} out of range"))?;
        if !x.is_finite() || !y.is_finite() {
            return Err("position must be finite".into());
        }
        n.x = x;
        n.y = y;
        Ok(())
    }

    /// Composed affine 2×3, visibility (AND), and opacity (product) from root to `index`.
    pub fn world(&self, index: usize) -> Option<World> {
        if index >= self.nodes.len() {
            return None;
        }
        let mut chain = Vec::new();
        let mut cur = Some(index);
        while let Some(i) = cur {
            chain.push(i);
            cur = self.nodes[i].parent;
        }
        chain.reverse();

        let mut a = 1.;
        let mut b = 0.;
        let mut c = 0.;
        let mut d = 1.;
        let mut tx = 0.;
        let mut ty = 0.;
        let mut visible = true;
        let mut opacity = 1.;

        for &i in &chain {
            let n = &self.nodes[i];
            visible &= n.visible;
            opacity *= n.opacity;
            let (cos, sin) = (n.rotation.cos(), n.rotation.sin());
            let na = cos * n.scale_x;
            let nb = sin * n.scale_x;
            let nc = -sin * n.scale_y;
            let nd = cos * n.scale_y;
            let next_a = a * na + c * nb;
            let next_b = b * na + d * nb;
            let next_c = a * nc + c * nd;
            let next_d = b * nc + d * nd;
            let next_tx = a * n.x + c * n.y + tx;
            let next_ty = b * n.x + d * n.y + ty;
            a = next_a;
            b = next_b;
            c = next_c;
            d = next_d;
            tx = next_tx;
            ty = next_ty;
        }

        Some(World {
            a,
            b,
            c,
            d,
            tx,
            ty,
            visible,
            opacity,
        })
    }

    /// Transform a local point through the composed world affine of `index`.
    pub fn point(&self, index: usize, x: f32, y: f32) -> Option<(f32, f32)> {
        let w = self.world(index)?;
        Some((w.a * x + w.c * y + w.tx, w.b * x + w.d * y + w.ty))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EPS: f32 = 1e-5;

    fn near(a: f32, b: f32) {
        assert!((a - b).abs() <= EPS, "{a} !≈ {b}");
    }

    fn node(
        path: &str,
        parent: Option<usize>,
        x: f32,
        y: f32,
        rotation: f32,
        scale_x: f32,
        scale_y: f32,
        visible: bool,
        opacity: f32,
    ) -> Node {
        Node {
            path: path.into(),
            parent,
            x,
            y,
            rotation,
            scale_x,
            scale_y,
            visible,
            opacity,
        }
    }

    #[test]
    fn new_rejects_duplicates_parent_order_and_non_finite() {
        assert!(Scene::new(vec![]).unwrap().is_empty());
        assert!(Scene::new(vec![node("", None, 0., 0., 0., 1., 1., true, 1.)]).is_err());
        assert!(Scene::new(vec![
            node("a", None, 0., 0., 0., 1., 1., true, 1.),
            node("a", None, 1., 0., 0., 1., 1., true, 1.),
        ])
        .is_err());
        assert!(Scene::new(vec![
            node("child", Some(1), 0., 0., 0., 1., 1., true, 1.),
            node("parent", None, 0., 0., 0., 1., 1., true, 1.),
        ])
        .is_err());
        assert!(Scene::new(vec![node("a", None, f32::NAN, 0., 0., 1., 1., true, 1.)]).is_err());
    }

    #[test]
    fn find_set_position_and_nested_world_match_js() {
        let mut scene = Scene::new(vec![
            node(
                "root",
                None,
                10.,
                20.,
                std::f32::consts::FRAC_PI_2,
                2.,
                2.,
                true,
                1.,
            ),
            node("root/child", Some(0), 5., 0., 0., 1., 1., true, 1.),
        ])
        .unwrap();
        assert_eq!(scene.find("root"), Some(0));
        assert_eq!(scene.find("root/child"), Some(1));
        assert_eq!(scene.find("missing"), None);

        let w = scene.world(1).unwrap();
        near(w.tx, 10.);
        near(w.ty, 30.);
        near(w.a, 0.);
        near(w.b, 2.);
        near(w.c, -2.);
        near(w.d, 0.);
        assert!(w.visible);
        near(w.opacity, 1.);

        let origin = scene.point(1, 0., 0.).unwrap();
        near(origin.0, 10.);
        near(origin.1, 30.);

        scene.set_position(0, 0., 0.).unwrap();
        let w2 = scene.world(1).unwrap();
        near(w2.tx, 0.);
        near(w2.ty, 10.);
        assert!(scene.set_position(9, 0., 0.).is_err());
        assert!(scene.set_position(0, f32::INFINITY, 0.).is_err());
        assert!(scene.world(9).is_none());
    }

    #[test]
    fn rotated_nonuniform_scale_visibility_and_opacity_compose() {
        let scene = Scene::new(vec![
            node("p", None, 10., 20., 0., 2., 0.5, true, 0.5),
            node(
                "p/c",
                Some(0),
                3.,
                4.,
                std::f32::consts::FRAC_PI_2,
                1.,
                3.,
                true,
                0.4,
            ),
            node("p/c/leaf", Some(1), 2., 5., 0., 1., 1., false, 1.),
        ])
        .unwrap();

        let leaf = scene.world(2).unwrap();
        near(leaf.tx, -14.);
        near(leaf.ty, 23.);
        assert!(!leaf.visible);
        near(leaf.opacity, 0.2);

        let (px, py) = scene.point(2, 1., 2.).unwrap();
        // Same affine as JS local inverse sample (-26, 23.5) ↔ (1, 2)
        near(px, -26.);
        near(py, 23.5);
    }
}
