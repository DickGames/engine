use super::SyncCell;

struct Storage {
    commands: [i32; 6200 * 3],
    board: [u8; 64],
    path: [u8; 129],
}

static STORAGE: SyncCell<Storage> = SyncCell::new(Storage {
    commands: [0; 6200 * 3],
    board: [0; 64],
    path: [0; 129],
});

#[no_mangle]
pub extern "C" fn commands() -> *mut i32 {
    unsafe { (*STORAGE.get()).commands.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn board() -> *mut u8 {
    unsafe { (*STORAGE.get()).board.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn path() -> *mut u8 {
    unsafe { (*STORAGE.get()).path.as_mut_ptr() }
}

#[inline]
fn tri_bob(t: i32) -> i32 {
    let c = (t / 12) % 6;
    if c <= 3 {
        c
    } else {
        6 - c
    }
}

#[inline]
fn cam1d(t: i32, period: i32, amp: i32) -> i32 {
    let p2 = period * 2;
    let mut u = t % p2;
    if u < 0 {
        u += p2;
    }
    let v = if u <= period { u } else { p2 - u };
    let s = ((v * v) / period * (3 * period - 2 * v)) / period;
    (2 * amp * s) / period - amp
}

#[inline]
fn cell_center(i: usize) -> (i32, i32) {
    let col = (i % 8) as i32;
    let row = (i / 8) as i32;
    (480 + (col - row) * 54, 123 + (col + row) * 28)
}

#[inline]
fn push(out: &mut [i32], n: &mut i32, f: i32, x: i32, y: i32) {
    let o = (*n as usize) * 3;
    out[o] = f;
    out[o + 1] = x;
    out[o + 2] = y;
    *n += 1;
}

#[no_mangle]
pub extern "C" fn compose(t: i32, mode: i32, progress: i32) -> i32 {
    let s = unsafe { &mut *STORAGE.get() };
    let out = &mut s.commands;
    let board = &s.board;
    let path = &s.path;
    let mut n = 0i32;

    if mode == 3 {
        let period = 512;
        let cam_x = cam1d(t, period, 200);
        let cam_y = cam1d(t + 192, period, 120);
        for sum in 0i32..=126 {
            for col in 0i32..64 {
                let row = sum - col;
                if row < 0 || row > 63 {
                    continue;
                }
                let cx = 480 + (col - row) * 54 - cam_x;
                let cy = 320 + (col + row - 64) * 28 - cam_y;
                let x = cx - 56;
                let y = cy - 84;
                if x >= 960 || x + 112 <= 0 || y >= 640 || y + 128 <= 0 {
                    continue;
                }
                push(out, &mut n, (col ^ row) & 3, x, y);
            }
        }
        for sum in 0i32..=126 {
            for col in 0i32..64 {
                let row = sum - col;
                if row < 0 || row > 63 {
                    continue;
                }
                if (col * 17 + row * 29) % 7 != 0 {
                    continue;
                }
                let cx = 480 + (col - row) * 54 - cam_x;
                let cy = 320 + (col + row - 64) * 28 - cam_y;
                let x = cx - 56;
                let y = cy - 84;
                if x >= 960 || x + 112 <= 0 || y >= 640 || y + 128 <= 0 {
                    continue;
                }
                push(out, &mut n, 4 + ((col + row) & 3), x, y);
            }
        }
        return n;
    }

    for i in 0..64 {
        let (cx, cy) = cell_center(i);
        push(out, &mut n, (board[i] & 3) as i32, cx - 56, cy - 84);
    }

    let len = path[64] as i32;
    if len > 0 {
        for k in 0..len {
            let i = path[65 + k as usize] as usize;
            let (cx, cy) = cell_center(i);
            let frame = if k == len - 1 { 10 } else { 9 };
            push(out, &mut n, frame, cx - 56, cy - 84);
        }
    }

    for sum in 0i32..=14 {
        for col in 0i32..8 {
            let row = sum - col;
            if row < 0 || row > 7 {
                continue;
            }
            let i = (row * 8 + col) as usize;
            let obj = (board[i] >> 2) as i32;
            if obj == 0 {
                continue;
            }
            let (cx, cy) = cell_center(i);
            push(out, &mut n, obj, cx - 56, cy - 84);
        }
    }

    if len > 0 {
        let (cx, cy) = if len == 1 {
            cell_center(path[65] as usize)
        } else {
            let max_p = (len - 1) * 1000;
            let mut p = progress;
            if p < 0 {
                p = 0;
            }
            if p >= max_p {
                cell_center(path[65 + (len as usize) - 1] as usize)
            } else {
                let seg = p / 1000;
                let frac = p - seg * 1000;
                let (x0, y0) = cell_center(path[65 + seg as usize] as usize);
                let (x1, y1) = cell_center(path[65 + (seg as usize) + 1] as usize);
                (x0 + (x1 - x0) * frac / 1000, y0 + (y1 - y0) * frac / 1000)
            }
        };
        let bob = tri_bob(t);
        push(out, &mut n, 8, cx - 56, cy - 84 - bob);
    }

    if mode == 1 || mode == 2 {
        let count = if mode == 1 { 1000 } else { 5000 };
        for i in 0..count {
            let x = (i * 67 + t * 3) % 960;
            let y = (i * 41 + t * 2) % 640;
            push(out, &mut n, 16 + (i % 3), x, y);
        }
    }

    n
}
