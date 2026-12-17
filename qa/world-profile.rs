// Compiled twice by world-profile.mjs. Keep the probe independent of a game runtime.
#[allow(dead_code)]
#[path = "../crates/two/src/worldgen.rs"]
mod worldgen;
use worldgen::Worldgen;

fn bytes() -> Vec<u8> {
    let mut world = Worldgen::new(0x6c616e74);
    world.set_tile(15, 8, Some(1));
    world.set_tile(16, 8, Some(5));
    world.set_tile(-1, -1, Some(-10));
    let mut out = Vec::new();
    for &(x, y) in &[(-2, 3), (-1, -1), (0, 0), (1, 0), (2, 0), (15, 15)] {
        let chunk = world.chunk(x, y).unwrap();
        for h in chunk.heights {
            out.extend(h.to_le_bytes());
        }
        out.extend(chunk.costs);
        for id in chunk.tiles {
            out.extend(id.to_le_bytes());
        }
    }
    out
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn probe() -> *const u8 {
    // The test instantiates a single-use module, then releases the entire instance.
    Box::leak(bytes().into_boxed_slice()).as_ptr()
}

#[cfg(not(target_arch = "wasm32"))]
fn main() {
    use std::io::Write;
    std::io::stdout().write_all(&bytes()).unwrap();
}
