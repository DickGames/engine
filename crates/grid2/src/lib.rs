//! Deterministic orthogonal Dijkstra field matching `web/2d/path.mjs`.
//! Costs: `0` blocked, `1..=255` enter cost. Neighbors: up, left, right, down.

#![deny(unsafe_op_in_unsafe_fn)]

/// Unreachable distance sentinel (`0xffff_ffff`).
pub const UNREACHABLE: u32 = u32::MAX;

/// Packet magic `DRG2` as little-endian `u32`.
pub const MAGIC: u32 = 0x3247_5244;

/// Maximum grid cells accepted by `field` and the packet ABI.
pub const MAX_CELLS: usize = 65_536;

/// Header (4×u32) + costs + pad≤3 + distances (u32×cells).
#[cfg(any(feature = "packet", test))]
const MAX_PACKET: usize = 16 + MAX_CELLS + 3 + MAX_CELLS * 4;

/// Validation error for [`field`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    InvalidDimensions,
    TooManyCells,
    FromOutOfRange,
    CostsLength,
}

/// Exact packet byte length for `width×height`, or `None` if invalid.
pub fn packet_len(width: u32, height: u32) -> Option<u32> {
    let w = width as usize;
    let h = height as usize;
    if w == 0 || h == 0 {
        return None;
    }
    let cells = w.checked_mul(h)?;
    if cells > MAX_CELLS {
        return None;
    }
    let pad = (4 - (cells % 4)) % 4;
    let total = 16usize
        .checked_add(cells)?
        .checked_add(pad)?
        .checked_add(cells.checked_mul(4)?)?;
    u32::try_from(total).ok()
}

/// Dijkstra distances from `from`. `UNREACHABLE` where blocked or unreachable.
pub fn field(width: usize, height: usize, from: usize, costs: &[u8]) -> Result<Vec<u32>, Error> {
    let cells = validate(width, height, from, costs.len())?;
    let mut dist = vec![UNREACHABLE; cells];
    dijkstra(width, height, from, costs, &mut dist);
    Ok(dist)
}

fn validate(width: usize, height: usize, from: usize, costs_len: usize) -> Result<usize, Error> {
    if width == 0 || height == 0 {
        return Err(Error::InvalidDimensions);
    }
    let cells = width.checked_mul(height).ok_or(Error::TooManyCells)?;
    if cells > MAX_CELLS {
        return Err(Error::TooManyCells);
    }
    if from >= cells {
        return Err(Error::FromOutOfRange);
    }
    if costs_len != cells {
        return Err(Error::CostsLength);
    }
    Ok(cells)
}

fn dijkstra(width: usize, height: usize, from: usize, costs: &[u8], dist: &mut [u32]) {
    let cells = width * height;
    dist.fill(UNREACHABLE);
    if costs[from] == 0 {
        return;
    }
    dist[from] = 0;
    let mut settled = vec![0u8; cells];
    for _ in 0..cells {
        let mut best_i = usize::MAX;
        let mut best_d = UNREACHABLE;
        for i in 0..cells {
            if settled[i] != 0 {
                continue;
            }
            let d = dist[i];
            if d < best_d {
                best_d = d;
                best_i = i;
            }
        }
        if best_i == usize::MAX {
            break;
        }
        settled[best_i] = 1;
        let x = best_i % width;
        let y = best_i / width;
        if y > 0 {
            relax(best_i - width, best_d, costs, dist);
        }
        if x > 0 {
            relax(best_i - 1, best_d, costs, dist);
        }
        if x + 1 < width {
            relax(best_i + 1, best_d, costs, dist);
        }
        if y + 1 < height {
            relax(best_i + width, best_d, costs, dist);
        }
    }
}

#[inline]
fn relax(n: usize, best_d: u32, costs: &[u8], dist: &mut [u32]) {
    let enter = costs[n];
    if enter == 0 {
        return;
    }
    let nd = best_d.wrapping_add(u32::from(enter));
    if nd < best_d {
        return;
    }
    if nd < dist[n] {
        dist[n] = nd;
    }
}

#[cfg(any(feature = "packet", test))]
mod packet {
    use super::*;
    use std::cell::RefCell;
    // One allocation per thread. The host may use it only until the next reserve.
    thread_local! {
        static PACKET: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    }

    #[no_mangle]
    pub extern "C" fn reserve(len: u32) -> usize {
        let n = len as usize;
        if n == 0 || n > MAX_PACKET {
            return 0;
        }
        PACKET.with_borrow_mut(|buf| {
            if buf.len() < n {
                buf.resize(n, 0);
            }
            buf.as_mut_ptr() as usize
        })
    }

    #[no_mangle]
    pub extern "C" fn compute(len: u32) -> i32 {
        PACKET.with_borrow_mut(|buf| compute_packet(buf, len))
    }

    fn compute_packet(buf: &mut [u8], len: u32) -> i32 {
        let n = len as usize;
        if n == 0 || n > buf.len() {
            return 1;
        }
        if n < 16 {
            return 1;
        }
        let packet = &mut buf[..n];
        let magic = u32::from_le_bytes(packet[0..4].try_into().unwrap());
        if magic != MAGIC {
            return 2;
        }
        let width = u32::from_le_bytes(packet[4..8].try_into().unwrap());
        let height = u32::from_le_bytes(packet[8..12].try_into().unwrap());
        let from = u32::from_le_bytes(packet[12..16].try_into().unwrap());
        let Some(expect) = packet_len(width, height) else {
            return 3;
        };
        if expect != len {
            return 4;
        }
        let w = width as usize;
        let h = height as usize;
        let cells = w * h;
        let from_i = from as usize;
        if from_i >= cells {
            return 5;
        }
        let pad = (4 - (cells % 4)) % 4;
        let costs_end = 16 + cells;
        let out_off = costs_end + pad;
        let costs = &packet[16..costs_end];
        let mut dist = vec![UNREACHABLE; cells];
        dijkstra(w, h, from_i, costs, &mut dist);
        let out = &mut packet[out_off..out_off + cells * 4];
        for (i, d) in dist.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&d.to_le_bytes());
        }
        0
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        fn ones(n: usize) -> Vec<u8> {
            vec![1; n]
        }

        #[test]
        fn field_unit_costs_3x3() {
            let d = field(3, 3, 0, &ones(9)).unwrap();
            assert_eq!(d[0], 0);
            assert_eq!(d[1], 1);
            assert_eq!(d[3], 1);
            assert_eq!(d[4], 2);
            assert_eq!(d[8], 4);
        }

        #[test]
        fn field_blocked_origin_all_unreachable() {
            let mut map = ones(9);
            map[0] = 0;
            let d = field(3, 3, 0, &map).unwrap();
            assert!(d.iter().all(|&x| x == UNREACHABLE));
        }

        #[test]
        fn field_wall_marks_far_side_unreachable() {
            let mut wall = ones(64);
            for y in 0..8 {
                wall[3 + y * 8] = 0;
            }
            let d = field(8, 8, 0, &wall).unwrap();
            assert_eq!(d[2], 2);
            assert_eq!(d[7], UNREACHABLE);
            assert_eq!(d[4], UNREACHABLE);
        }

        #[test]
        fn field_rejects_wrong_costs_length() {
            assert_eq!(field(3, 2, 0, &ones(5)), Err(Error::CostsLength));
            assert_eq!(field(3, 2, 0, &ones(7)), Err(Error::CostsLength));
        }

        #[test]
        fn field_rejects_bad_dims_from_and_cap() {
            assert_eq!(field(0, 4, 0, &[]), Err(Error::InvalidDimensions));
            assert_eq!(field(4, 0, 0, &[]), Err(Error::InvalidDimensions));
            assert_eq!(field(2, 2, 4, &ones(4)), Err(Error::FromOutOfRange));
            let big = MAX_CELLS + 1;
            assert_eq!(field(big, 1, 0, &ones(big)), Err(Error::TooManyCells));
        }

        #[test]
        fn weighted_prefers_cheap_detour_distance() {
            let mut map = ones(15);
            map[1] = 5;
            map[6] = 1;
            let d = field(5, 3, 0, &map).unwrap();
            assert!(d[2] < 5 + 1);
            assert_eq!(d[2], 4); // 0→5→6→7→2
        }

        fn write_header(buf: &mut [u8], width: u32, height: u32, from: u32) {
            buf[0..4].copy_from_slice(&MAGIC.to_le_bytes());
            buf[4..8].copy_from_slice(&width.to_le_bytes());
            buf[8..12].copy_from_slice(&height.to_le_bytes());
            buf[12..16].copy_from_slice(&from.to_le_bytes());
        }

        #[test]
        fn compute_packet_roundtrip_and_wrong_length() {
            let width = 3u32;
            let height = 3u32;
            let len = packet_len(width, height).unwrap();
            assert_ne!(reserve(len), 0);
            assert_ne!(reserve(len / 2), 0); // upper-bound reuse
            PACKET.with_borrow_mut(|buf| {
                assert!(buf.len() >= len as usize);
                let packet = &mut buf[..len as usize];
                write_header(packet, width, height, 0);
                packet[16..25].fill(1);
                for b in &mut packet[25..16 + 9 + ((4 - (9 % 4)) % 4)] {
                    *b = 0;
                }
            });
            assert_eq!(compute(len), 0);
            PACKET.with_borrow_mut(|buf| {
                let cells = 9usize;
                let pad = (4 - (cells % 4)) % 4;
                let out_off = 16 + cells + pad;
                let out = &buf[out_off..out_off + cells * 4];
                let d0 = u32::from_le_bytes(out[0..4].try_into().unwrap());
                let d1 = u32::from_le_bytes(out[4..8].try_into().unwrap());
                let d4 = u32::from_le_bytes(out[16..20].try_into().unwrap());
                assert_eq!((d0, d1, d4), (0, 1, 2));
            });
            assert_ne!(compute(len - 1), 0);
            assert_ne!(compute(len + 1), 0);
            assert_eq!(reserve(0), 0);
            assert_eq!(reserve((MAX_PACKET as u32).saturating_add(1)), 0);
        }

        #[test]
        fn compute_rejects_bad_magic() {
            let len = packet_len(2, 2).unwrap();
            assert_ne!(reserve(len), 0);
            PACKET.with_borrow_mut(|buf| {
                let packet = &mut buf[..len as usize];
                write_header(packet, 2, 2, 0);
                packet[0..4].copy_from_slice(&0u32.to_le_bytes());
                packet[16..20].fill(1);
            });
            assert_eq!(compute(len), 2);
        }
    }
}
