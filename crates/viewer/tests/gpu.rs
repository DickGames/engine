//! Opt-in hardware tests. Run cargo test -p engine-viewer --test gpu -- --ignored.
#![cfg(not(target_arch = "wasm32"))]
use game_viewer::native::capture;
use serde_json::json;
use std::path::PathBuf;

fn image(frame: serde_json::Value, tag: &str, t: f32) -> image::RgbImage {
    let base = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let out = std::env::temp_dir().join(format!("sdk-render-{}-{tag}.png", std::process::id()));
    capture(&frame.to_string(), &base, &out, 192, 128, t).unwrap();
    let bitmap = image::open(&out).unwrap().to_rgb8();
    std::fs::remove_file(out).unwrap();
    bitmap
}
#[test]
#[ignore = "requires hardware graphics adapter"]
fn textured_animation_is_visible_in_pixels() {
    let frame = json!({"camera":{"eye":[0,0,3],"target":[0,0,0],"ortho_height":2.0},"entities":[{"asset":"animated-texture.glb","animation":"Slide"}]});
    let start = image(frame.clone(), "pose-a", 0.);
    let moved = image(frame, "pose-b", 0.75);
    let centroid = |bitmap: &image::RgbImage| {
        let mut red = 0;
        let mut green = 0;
        let mut total_x = 0;
        for (x, _, p) in bitmap.enumerate_pixels() {
            if p.0[0] > 180 && p.0[1] < 100 {
                red += 1;
                total_x += x;
            }
            if p.0[1] > 180 && p.0[0] < 100 {
                green += 1;
                total_x += x;
            }
        }
        assert!(
            red > 100 && green > 100,
            "texture must contain both material colours"
        );
        total_x / (red + green)
    };
    assert!(
        centroid(&moved) > centroid(&start) + 40,
        "parent animation must move the textured child"
    );
}
#[test]
#[ignore = "requires hardware graphics adapter"]
fn lights_and_directional_shadows_contribute_to_frame() {
    let mut frame = json!({"camera":{"eye":[4,4,5],"target":[0,0,0]},"entities":[{"scale":[5,0.1,5]},{"position":[0,0.6,0],"scale":[1,1.2,1]}],"lighting":{"direction":[0.6,0.8,0.1],"shadows":false}});
    let base = image(frame.clone(), "lit", 0.);
    frame["lighting"]["shadows"] = true.into();
    let shadow = image(frame.clone(), "shadow", 0.);
    let darker = shadow
        .pixels()
        .zip(base.pixels())
        .filter(|(s, b)| s.0[0] as u16 + 10 < (b.0[0] as u16))
        .count();
    assert!(
        darker > 10,
        "expected a distinct projected shadow; changed pixels {darker}"
    );
    frame["lighting"]["points"] =
        json!([{"position":[1,1,1],"color":[0,1,0],"intensity":3,"range":4}]);
    let local = image(frame, "point", 0.);
    assert!(
        local
            .pixels()
            .zip(shadow.pixels())
            .filter(|(a, b)| a.0[1] as u16 > b.0[1] as u16 + 5)
            .count()
            > 100,
        "point light must change scene illumination"
    );
}

#[test]
#[ignore = "requires hardware graphics adapter"]
fn mip_sampler_filters_distant_checkerboard() {
    let mut results = Vec::new();
    for name in ["no-mip", "mip"] {
        let frame = json!({"camera":{"eye":[0,0,3],"target":[0,0,0],"ortho_height":2.0},"entities":[{"asset":format!("checker-{name}.glb")}]});
        let bitmap = image(frame, &format!("checker-{name}"), 0.);
        let pixels: Vec<f64> = (48..80)
            .flat_map(|y| (80..112).map(move |x| (x, y)))
            .map(|(x, y)| bitmap.get_pixel(x, y).0[0] as f64)
            .collect();
        let mean = pixels.iter().sum::<f64>() / pixels.len() as f64;
        let deviation =
            (pixels.iter().map(|p| (p - mean).powi(2)).sum::<f64>() / pixels.len() as f64).sqrt();
        results.push((mean, deviation));
    }
    assert!(
        results[0].1 > 80.,
        "nearest minification should alias: {results:?}"
    );
    assert!(
        results[1].1 < 3. && (182. ..=193.).contains(&results[1].0),
        "expected linear-light average: {results:?}"
    );
}

#[test]
#[ignore = "requires hardware graphics adapter"]
fn physics_debug_draws_geometry_contacts_and_sweeps() {
    use engine_core::PhysicsDebugSnapshot;
    use game_viewer::native::capture_with_debug;
    let frame = json!({
        "camera":{"eye":[0,0,5], "target":[0,0,0], "ortho_height":4},
        "entities":[{"position":[0,0,1],"scale":[5,4,0.1]}]
    });
    let collider = |entity, x, sensor, geometry: serde_json::Value| {
        let mut data = json!({"entity":entity,"part":0,"body":"fixed","sensor":sensor,
            "position":[x,0,0],"rotation":[0,0,0,1],"collision_layers":1,"collision_mask":1});
        data.as_object_mut()
            .unwrap()
            .extend(geometry.as_object().unwrap().clone());
        data
    };
    let snapshot: PhysicsDebugSnapshot = serde_json::from_value(json!({
        "colliders":[
            collider("box",-1.4,false,json!({"shape":"box","size":[0.7,0.7,0.7]})),
            collider("sphere",0.,true,json!({"shape":"sphere","radius":0.4})),
            collider("capsule",1.4,true,json!({"shape":"capsule","radius":0.3,"height":1.2}))
        ],
        "contacts":[
            {"a":"other","b":"capsule","sensor":true,"points":[]},
            {"a":"other","b":"box","sensor":false,"points":[{"position":[-1.4,0.7,0],"normal":[0,1,0]}]}
        ],
        "sweeps":[{"a":"character","b":"box","point":[1,-1,0],"normal":[1,0,0]}]
    })).unwrap();
    let dir = std::env::temp_dir();
    let path = dir.join(format!("sdk-debug-{}.png", std::process::id()));
    capture_with_debug(
        &frame.to_string(),
        &dir,
        &path,
        256,
        192,
        0.,
        Some(&snapshot),
    )
    .unwrap();
    let pixels = image::open(&path).unwrap().to_rgb8();
    std::fs::remove_file(path).unwrap();
    for color in [
        [0, 255, 0],
        [0, 255, 255],
        [0, 0, 255],
        [255, 0, 0],
        [255, 255, 0],
        [255, 0, 255],
    ] {
        // A one-pixel line can cover only part of every pixel under MSAA.
        // Demand strong channel separation over the neutral background.
        let multisampled = std::env::var("ENGINE_MSAA").as_deref() == Ok("4");
        let visible = pixels.pixels().filter(|p| {
            if !multisampled { return p.0 == color; }
            let low = (0..3).filter(|&i| color[i] == 0).map(|i| p[i]).max().unwrap();
            let high = (0..3).filter(|&i| color[i] == 255).map(|i| p[i]).min().unwrap();
            high >= 220 && high.saturating_sub(low) >= 70
        }).count();
        assert!(
            visible >= 4,
            "expected visible physics diagnostics with color {color:?}"
        );
    }
}
