use std::env;
use std::fs;
use std::path::PathBuf;

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let map_path = manifest.join("../breakwater/islands.tilemap.json");
    println!("cargo:rerun-if-changed={}", map_path.display());

    let text = fs::read_to_string(&map_path).expect("read islands.tilemap.json");
    let value: serde_json::Value = serde_json::from_str(&text).expect("parse tilemap json");

    let width = value["width"].as_u64().expect("width");
    let height = value["height"].as_u64().expect("height");
    assert!(
        width == 8 && height == 8,
        "tilemap must be 8x8, got {width}x{height}"
    );

    let layers = value["layers"].as_array().expect("layers array");
    let mut seas = layers.iter().filter(|layer| layer["name"] == "sea");
    let sea = seas.next().expect("sea layer");
    assert!(seas.next().is_none(), "sea layer must be unique");

    let data = sea["data"].as_array().expect("sea.data array");
    assert_eq!(data.len(), 64, "sea layer must have exactly 64 cells");

    let mut reefs = Vec::new();
    for (i, cell) in data.iter().enumerate() {
        let v = cell.as_u64().expect("sea cell must be an integer");
        assert!(v == 0 || v == 1, "sea cell {i} must be 0 or 1, got {v}");
        if v == 1 {
            reefs.push(i as u8);
        }
    }

    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("reefs.rs");
    let n = reefs.len();
    let body = format!("pub const REEFS: [u8; {n}] = {reefs:?};\n");
    fs::write(out, body).expect("write reefs.rs");
}
