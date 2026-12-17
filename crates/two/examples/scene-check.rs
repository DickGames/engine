//! Emit `scene::Scene` world affines (+ sample point) for expanded JSON on stdin.
use mauri_2d::scene::{Node, Scene};
use std::collections::HashMap;
use std::io::{self, Read};

fn num(v: &serde_json::Value, key: &str, default: f32) -> f32 {
    v.get(key)
        .and_then(|x| x.as_f64())
        .map(|x| x as f32)
        .unwrap_or(default)
}

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let records: Vec<serde_json::Value> = serde_json::from_str(&input).unwrap();

    let mut by_path = HashMap::with_capacity(records.len());
    let mut nodes = Vec::with_capacity(records.len());
    for (i, rec) in records.iter().enumerate() {
        let path = rec["path"].as_str().expect("path").to_string();
        let parent = match rec.get("parent") {
            None | Some(serde_json::Value::Null) => None,
            Some(p) => Some(
                *by_path
                    .get(p.as_str().expect("parent path"))
                    .expect("parent"),
            ),
        };
        nodes.push(Node {
            path: path.clone(),
            parent,
            x: num(rec, "x", 0.),
            y: num(rec, "y", 0.),
            rotation: num(rec, "rotation", 0.),
            scale_x: num(rec, "scaleX", 1.),
            scale_y: num(rec, "scaleY", 1.),
            visible: rec.get("visible").and_then(|v| v.as_bool()).unwrap_or(true),
            opacity: num(rec, "opacity", 1.),
        });
        by_path.insert(path, i);
    }

    let scene = Scene::new(nodes).unwrap();
    let mut out = Vec::with_capacity(scene.len());
    for i in 0..scene.len() {
        let n = scene.get(i).unwrap();
        let w = scene.world(i).unwrap();
        let (px, py) = scene.point(i, 1., 2.).unwrap();
        out.push(serde_json::json!({
            "path": n.path,
            "a": w.a,
            "b": w.b,
            "c": w.c,
            "d": w.d,
            "tx": w.tx,
            "ty": w.ty,
            "visible": w.visible,
            "opacity": w.opacity,
            "px": px,
            "py": py,
        }));
    }
    serde_json::to_writer(io::stdout().lock(), &out).unwrap();
}
