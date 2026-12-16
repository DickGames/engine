//! Sparse tiled ground clearance (CLR1). Hosts query metres; values stored in cm.

const MAGIC: &[u8; 4] = b"CLR1";
const HEADER: usize = 24;
const TILE: u32 = 32;
const TILE_BYTES: usize = 1024;
const CONSTANT: u32 = 1 << 31;

pub struct Clearance<'a> {
    origin_x: f32,
    origin_z: f32,
    cell: f32,
    width: u32,
    height: u32,
    tiles_x: u32,
    table: &'a [u8],
    dense: &'a [u8],
}

impl<'a> Clearance<'a> {
    pub fn parse(bytes: &'a [u8]) -> Option<Self> {
        if bytes.len() < HEADER || &bytes[..4] != MAGIC {
            return None;
        }
        let origin_x = f32::from_le_bytes(bytes[4..8].try_into().ok()?);
        let origin_z = f32::from_le_bytes(bytes[8..12].try_into().ok()?);
        let cell = f32::from_le_bytes(bytes[12..16].try_into().ok()?);
        let width = u32::from_le_bytes(bytes[16..20].try_into().ok()?);
        let height = u32::from_le_bytes(bytes[20..24].try_into().ok()?);
        if !(origin_x.is_finite()
            && origin_z.is_finite()
            && cell.is_finite()
            && cell > 0.
            && width > 0
            && height > 0
            && width % TILE == 0
            && height % TILE == 0)
        {
            return None;
        }
        let tiles_x = width / TILE;
        let tiles_y = height / TILE;
        let table_len = (tiles_x as usize)
            .checked_mul(tiles_y as usize)?
            .checked_mul(4)?;
        let table_end = HEADER.checked_add(table_len)?;
        if bytes.len() < table_end {
            return None;
        }
        let table = &bytes[HEADER..table_end];
        let dense = &bytes[table_end..];
        if dense.len() % TILE_BYTES != 0 {
            return None;
        }
        let n_dense = dense.len() / TILE_BYTES;
        for chunk in table.chunks_exact(4) {
            let entry = u32::from_le_bytes(chunk.try_into().ok()?);
            if entry & CONSTANT == 0 && (entry as usize) >= n_dense {
                return None;
            }
        }
        Some(Self {
            origin_x,
            origin_z,
            cell,
            width,
            height,
            tiles_x,
            table,
            dense,
        })
    }

    fn sample_cm(&self, ix: u32, iz: u32) -> Option<u8> {
        if ix >= self.width || iz >= self.height {
            return None;
        }
        let tx = ix / TILE;
        let tz = iz / TILE;
        let lx = ix % TILE;
        let lz = iz % TILE;
        let ti = (tz * self.tiles_x + tx) as usize;
        let entry = u32::from_le_bytes(self.table.get(ti * 4..ti * 4 + 4)?.try_into().ok()?);
        if entry & CONSTANT != 0 {
            return Some((entry & 0xff) as u8);
        }
        let base = (entry as usize).checked_mul(TILE_BYTES)?;
        let o = base + (lz as usize) * TILE as usize + lx as usize;
        self.dense.get(o).copied()
    }

    /// Bilinear sample in metres. Grid points sit at `origin + cell * index`.
    pub fn metres(&self, p: [f32; 2]) -> f32 {
        if !p[0].is_finite() || !p[1].is_finite() {
            return 0.;
        }
        let fx = (p[0] - self.origin_x) / self.cell;
        let fz = (p[1] - self.origin_z) / self.cell;
        let max_x = (self.width - 1) as f32;
        let max_z = (self.height - 1) as f32;
        if !(fx >= 0. && fz >= 0. && fx <= max_x && fz <= max_z) {
            return 0.;
        }
        let i0 = fx.floor() as u32;
        let j0 = fz.floor() as u32;
        let i1 = (i0 + 1).min(self.width - 1);
        let j1 = (j0 + 1).min(self.height - 1);
        let tx = fx - i0 as f32;
        let tz = fz - j0 as f32;
        let (Some(v00), Some(v10), Some(v01), Some(v11)) = (
            self.sample_cm(i0, j0),
            self.sample_cm(i1, j0),
            self.sample_cm(i0, j1),
            self.sample_cm(i1, j1),
        ) else {
            return 0.;
        };
        let a = v00 as f32 + (v10 as f32 - v00 as f32) * tx;
        let b = v01 as f32 + (v11 as f32 - v01 as f32) * tx;
        (a + (b - a) * tz) * 0.01
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn le_u32(v: u32) -> [u8; 4] {
        v.to_le_bytes()
    }
    fn le_f32(v: f32) -> [u8; 4] {
        v.to_le_bytes()
    }

    /// 32×32 map: dense tile with distinct corners/edges, origin (1,2), cell 0.5.
    fn sample_map() -> Vec<u8> {
        let mut tile = [0u8; TILE_BYTES];
        tile[0] = 100; // (0,0)
        tile[31] = 50; // (31,0)
        tile[31 * 32] = 25; // (0,31)
        tile[31 * 32 + 31] = 75; // (31,31)
        tile[15] = 40; // (15,0) edge
        tile[15 * 32] = 60; // (0,15) edge
        let mut out = Vec::new();
        out.extend_from_slice(MAGIC);
        out.extend_from_slice(&le_f32(1.));
        out.extend_from_slice(&le_f32(2.));
        out.extend_from_slice(&le_f32(0.5));
        out.extend_from_slice(&le_u32(32));
        out.extend_from_slice(&le_u32(32));
        out.extend_from_slice(&le_u32(0)); // dense tile index 0
        out.extend_from_slice(&tile);
        out
    }

    #[test]
    fn roundtrip_corners_and_edges() {
        let bytes = sample_map();
        let map = Clearance::parse(&bytes).expect("parse");
        let o = [1., 2.];
        let c = 0.5;
        assert!((map.metres([o[0], o[1]]) - 1.0).abs() < 1e-5);
        assert!((map.metres([o[0] + 31. * c, o[1]]) - 0.5).abs() < 1e-5);
        assert!((map.metres([o[0], o[1] + 31. * c]) - 0.25).abs() < 1e-5);
        assert!((map.metres([o[0] + 31. * c, o[1] + 31. * c]) - 0.75).abs() < 1e-5);
        assert!((map.metres([o[0] + 15. * c, o[1]]) - 0.4).abs() < 1e-5);
        assert!((map.metres([o[0], o[1] + 15. * c]) - 0.6).abs() < 1e-5);
        // Midpoint between (0,0)=100 and (1,0)=0 → 0.5 m
        assert!((map.metres([o[0] + 0.5 * c, o[1]]) - 0.5).abs() < 1e-5);
    }

    #[test]
    fn outside_and_constant_tile() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(MAGIC);
        bytes.extend_from_slice(&le_f32(0.));
        bytes.extend_from_slice(&le_f32(0.));
        bytes.extend_from_slice(&le_f32(1.));
        bytes.extend_from_slice(&le_u32(32));
        bytes.extend_from_slice(&le_u32(32));
        bytes.extend_from_slice(&le_u32(CONSTANT | 42));
        let map = Clearance::parse(&bytes).expect("const");
        assert!((map.metres([0., 0.]) - 0.42).abs() < 1e-5);
        assert!((map.metres([31., 31.]) - 0.42).abs() < 1e-5);
        assert_eq!(map.metres([-0.01, 0.]), 0.);
        assert_eq!(map.metres([0., 31.01]), 0.);
        assert_eq!(map.metres([f32::NAN, 0.]), 0.);
    }

    #[test]
    fn rejects_invalid() {
        assert!(Clearance::parse(b"").is_none());
        assert!(Clearance::parse(b"CLR0").is_none());
        let mut bad = sample_map();
        bad[16..20].copy_from_slice(&le_u32(31)); // width not multiple of 32
        assert!(Clearance::parse(&bad).is_none());
        let mut short = sample_map();
        short.truncate(HEADER + 4); // table ok, dense missing for index 0
        assert!(Clearance::parse(&short).is_none());
        let mut oob = sample_map();
        oob[HEADER..HEADER + 4].copy_from_slice(&le_u32(1)); // dense index 1, only one tile
        assert!(Clearance::parse(&oob).is_none());
        let mut cell = sample_map();
        cell[12..16].copy_from_slice(&le_f32(0.));
        assert!(Clearance::parse(&cell).is_none());
    }
}
