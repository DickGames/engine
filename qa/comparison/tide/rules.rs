#![no_std]
mod layout;

use core::cell::UnsafeCell;

struct SyncCell<T>(UnsafeCell<T>);
// Only built for single-threaded wasm32, with synchronous non-reentrant exports.
unsafe impl<T> Sync for SyncCell<T> {}

impl<T> SyncCell<T> {
    const fn new(v: T) -> Self {
        Self(UnsafeCell::new(v))
    }
    fn get(&self) -> *mut T {
        self.0.get()
    }
}

struct State {
    terrain: [u8; 64],
    out: [u8; 129],
    parent: [u8; 64],
    settled: [u8; 64],
}

static STATE: SyncCell<State> = SyncCell::new(State {
    terrain: [0; 64],
    out: [0; 129],
    parent: [0; 64],
    settled: [0; 64],
});

#[panic_handler]
fn panic(_: &core::panic::PanicInfo<'_>) -> ! {
    core::arch::wasm32::unreachable()
}

#[no_mangle]
pub extern "C" fn terrain() -> *mut u8 {
    unsafe { (*STATE.get()).terrain.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn solve(start: u32, goal: u32) -> *const u8 {
    let s = unsafe { &mut *STATE.get() };
    let start = start as usize;
    let goal = goal as usize;
    let terrain = &s.terrain;
    let out = &mut s.out;
    let parent = &mut s.parent;
    let settled = &mut s.settled;

    out.fill(0);
    for d in &mut out[..64] {
        *d = 255;
    }
    settled.fill(0);

    if terrain[start] == 0 {
        return out.as_ptr();
    }

    out[start] = 0;
    parent[start] = start as u8;

    for _ in 0..64 {
        let mut best_i = 64usize;
        let mut best_d = 255u8;
        for i in 0..64 {
            if settled[i] != 0 {
                continue;
            }
            let d = out[i];
            if d < best_d {
                best_d = d;
                best_i = i;
            }
        }
        if best_d == 255 {
            break;
        }
        settled[best_i] = 1;

        let x = best_i % 8;
        let y = best_i / 8;
        let neighbors = [
            if y > 0 { best_i - 8 } else { 64 },
            if x < 7 { best_i + 1 } else { 64 },
            if y < 7 { best_i + 8 } else { 64 },
            if x > 0 { best_i - 1 } else { 64 },
        ];
        for &n in &neighbors {
            if n == 64 {
                continue;
            }
            let step = terrain[n];
            if step == 0 {
                continue;
            }
            let nd = best_d as u16 + step as u16;
            if nd >= 255 {
                continue;
            }
            let nd = nd as u8;
            if nd < out[n] {
                out[n] = nd;
                parent[n] = best_i as u8;
            }
        }
    }

    if out[goal] == 255 {
        return out.as_ptr();
    }

    let mut len = 0u8;
    let mut cur = goal;
    loop {
        len += 1;
        if cur == start {
            break;
        }
        cur = parent[cur] as usize;
    }
    out[64] = len;

    cur = goal;
    let mut i = len as usize;
    while i > 0 {
        i -= 1;
        out[65 + i] = cur as u8;
        if cur == start {
            break;
        }
        cur = parent[cur] as usize;
    }

    out.as_ptr()
}
