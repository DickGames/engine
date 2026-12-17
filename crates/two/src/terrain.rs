//! Mutable terrain id grid matching `web/2d/terrain.mjs`.
//! Square or odd-r pointy hex neighbor masks, dirty chunks, change tracking.

use std::collections::BTreeSet;

fn sqrt3() -> f64 {
    3.0_f64.sqrt()
}

const SQUARE: [[i32; 2]; 4] = [[1, 0], [0, 1], [-1, 0], [0, -1]];
const HEX_EVEN: [[i32; 2]; 6] = [[1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1]];
const HEX_ODD: [[i32; 2]; 6] = [[1, 0], [1, 1], [0, 1], [-1, 0], [0, -1], [1, -1]];

/// Validation errors for [`Terrain`] and hex projection helpers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerrainError {
    BadSize,
    CellsLength,
    OutOfRange,
    NonFinite,
}

/// Odd-row pointy-top hex center in pixel space.
pub fn hex_center(col: f64, row: f64, size: f64) -> Result<(f64, f64), TerrainError> {
    require_finite(col)?;
    require_finite(row)?;
    require_finite(size)?;
    if !(size > 0.) {
        return Err(TerrainError::BadSize);
    }
    let c = col.trunc() as i32;
    let r = row.trunc() as i32;
    let x = size * sqrt3() * (f64::from(c) + 0.5 * f64::from(r & 1));
    let y = size * 1.5 * f64::from(r);
    Ok((x, y))
}

/// Pixel to odd-row pointy-top hex cell (handles negatives).
pub fn hex_cell(x: f64, y: f64, size: f64) -> Result<(i32, i32), TerrainError> {
    require_finite(x)?;
    require_finite(y)?;
    require_finite(size)?;
    if !(size > 0.) {
        return Err(TerrainError::BadSize);
    }
    let q = ((sqrt3() / 3.) * x - (1. / 3.) * y) / size;
    let r = ((2. / 3.) * y) / size;
    let (aq, ar) = axial_round(q, r);
    let col = aq + (ar - (ar & 1)) / 2;
    Ok((col, ar))
}

/// Mutable id grid with neighbor masks and dirty chunk tracking.
pub struct Terrain {
    width: usize,
    height: usize,
    hex: bool,
    chunk_size: usize,
    chunks_x: usize,
    chunks_y: usize,
    ids: Vec<u32>,
    original: Vec<u32>,
    masks: Vec<u8>,
    dirty: BTreeSet<usize>,
    revision: u64,
}

impl Terrain {
    /// Create from a row-major `cells` slice of length `width * height`.
    /// `chunk_size` must be ≥ 1 (JS default is 16).
    pub fn new(
        width: usize,
        height: usize,
        cells: &[u32],
        hex: bool,
        chunk_size: usize,
    ) -> Result<Self, TerrainError> {
        if width == 0 || height == 0 || chunk_size == 0 {
            return Err(TerrainError::BadSize);
        }
        let n = width.checked_mul(height).ok_or(TerrainError::BadSize)?;
        if cells.len() != n {
            return Err(TerrainError::CellsLength);
        }
        let chunks_x = (width + chunk_size - 1) / chunk_size;
        let chunks_y = (height + chunk_size - 1) / chunk_size;
        let ids = cells.to_vec();
        let original = cells.to_vec();
        let mut t = Self {
            width,
            height,
            hex,
            chunk_size,
            chunks_x,
            chunks_y,
            ids,
            original,
            masks: vec![0; n],
            dirty: BTreeSet::new(),
            revision: 0,
        };
        for y in 0..height {
            for x in 0..width {
                let i = y * width + x;
                t.masks[i] = t.compute_mask(x as i32, y as i32);
            }
        }
        Ok(t)
    }

    pub fn width(&self) -> usize {
        self.width
    }

    pub fn height(&self) -> usize {
        self.height
    }

    pub fn hex(&self) -> bool {
        self.hex
    }

    pub fn chunk_size(&self) -> usize {
        self.chunk_size
    }

    pub fn chunks_x(&self) -> usize {
        self.chunks_x
    }

    pub fn chunks_y(&self) -> usize {
        self.chunks_y
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn get(&self, x: i32, y: i32) -> Result<u32, TerrainError> {
        Ok(self.ids[self.require_xy(x, y)?])
    }

    pub fn mask(&self, x: i32, y: i32) -> Result<u8, TerrainError> {
        Ok(self.masks[self.require_xy(x, y)?])
    }

    /// Set cell id. Returns sorted affected linear indices; empty on no-op.
    pub fn set(&mut self, x: i32, y: i32, id: u32) -> Result<Vec<usize>, TerrainError> {
        let i = self.require_xy(x, y)?;
        let mut affected = BTreeSet::new();
        if !self.apply_at(i, id, &mut affected) {
            return Ok(Vec::new());
        }
        self.revision += 1;
        Ok(affected.into_iter().collect())
    }

    /// Sorted unique dirty chunk indexes; clears the dirty set.
    pub fn take_dirty(&mut self) -> Vec<usize> {
        let out: Vec<usize> = self.dirty.iter().copied().collect();
        self.dirty.clear();
        out
    }

    /// Minimal sorted `[index, id]` edits against the original cells.
    pub fn changes(&self) -> Vec<(usize, u32)> {
        let mut out = Vec::new();
        for i in 0..self.ids.len() {
            if self.ids[i] != self.original[i] {
                out.push((i, self.ids[i]));
            }
        }
        out
    }

    /// Atomically restore to `original` patched by `changes`. Returns affected indices.
    pub fn restore(&mut self, changes: &[(usize, u32)]) -> Result<Vec<usize>, TerrainError> {
        let n = self.ids.len();
        let mut target = self.original.clone();
        for &(index, id) in changes {
            if index >= n {
                return Err(TerrainError::OutOfRange);
            }
            target[index] = id;
        }
        let mut affected = BTreeSet::new();
        for i in 0..n {
            if self.ids[i] == target[i] {
                continue;
            }
            self.ids[i] = target[i];
            let x = (i % self.width) as i32;
            let y = (i / self.width) as i32;
            self.mark_chunk(x, y);
            affected.insert(i);
            for &[dx, dy] in self.dirs(y) {
                let nx = x + dx;
                let ny = y + dy;
                if self.in_bounds(nx, ny) {
                    affected.insert(ny as usize * self.width + nx as usize);
                }
            }
        }
        if affected.is_empty() {
            return Ok(Vec::new());
        }
        for &i in &affected {
            let x = (i % self.width) as i32;
            let y = (i / self.width) as i32;
            let next = self.compute_mask(x, y);
            if self.masks[i] != next {
                self.masks[i] = next;
                self.mark_chunk(x, y);
            }
        }
        self.revision += 1;
        Ok(affected.into_iter().collect())
    }

    fn require_xy(&self, x: i32, y: i32) -> Result<usize, TerrainError> {
        if !self.in_bounds(x, y) {
            return Err(TerrainError::OutOfRange);
        }
        Ok(y as usize * self.width + x as usize)
    }

    fn in_bounds(&self, x: i32, y: i32) -> bool {
        x >= 0 && y >= 0 && (x as usize) < self.width && (y as usize) < self.height
    }

    fn dirs(&self, y: i32) -> &'static [[i32; 2]] {
        if !self.hex {
            &SQUARE
        } else if y & 1 != 0 {
            &HEX_ODD
        } else {
            &HEX_EVEN
        }
    }

    fn compute_mask(&self, x: i32, y: i32) -> u8 {
        let id = self.ids[y as usize * self.width + x as usize];
        let mut m = 0u8;
        for (b, &[dx, dy]) in self.dirs(y).iter().enumerate() {
            let nx = x + dx;
            let ny = y + dy;
            if self.in_bounds(nx, ny) && self.ids[ny as usize * self.width + nx as usize] == id {
                m |= 1 << b;
            }
        }
        m
    }

    fn mark_chunk(&mut self, x: i32, y: i32) {
        let cs = self.chunk_size as i32;
        let cx = (y / cs) as usize * self.chunks_x + (x / cs) as usize;
        self.dirty.insert(cx);
    }

    fn refresh_mask(&mut self, x: i32, y: i32, out: &mut BTreeSet<usize>) {
        let i = y as usize * self.width + x as usize;
        let next = self.compute_mask(x, y);
        if self.masks[i] != next {
            self.masks[i] = next;
            self.mark_chunk(x, y);
        }
        out.insert(i);
    }

    fn apply_at(&mut self, i: usize, id: u32, affected: &mut BTreeSet<usize>) -> bool {
        if self.ids[i] == id {
            return false;
        }
        let x = (i % self.width) as i32;
        let y = (i / self.width) as i32;
        self.ids[i] = id;
        self.mark_chunk(x, y);
        self.refresh_mask(x, y, affected);
        for &[dx, dy] in self.dirs(y) {
            let nx = x + dx;
            let ny = y + dy;
            if self.in_bounds(nx, ny) {
                self.refresh_mask(nx, ny, affected);
            }
        }
        true
    }
}

fn require_finite(v: f64) -> Result<f64, TerrainError> {
    if !v.is_finite() {
        Err(TerrainError::NonFinite)
    } else {
        Ok(v)
    }
}

/// ES `Math.round`: half toward +∞.
fn js_round(x: f64) -> f64 {
    (x + 0.5).floor()
}

fn axial_round(q: f64, r: f64) -> (i32, i32) {
    let s = -q - r;
    let mut rq = js_round(q);
    let mut rr = js_round(r);
    let rs = js_round(s);
    let qd = (rq - q).abs();
    let rd = (rr - r).abs();
    let sd = (rs - s).abs();
    if qd > rd && qd > sd {
        rq = -rr - rs;
    } else if rd > sd {
        rr = -rq - rs;
    }
    (rq as i32, rr as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(w: usize, h: usize, fill: u32) -> Vec<u32> {
        vec![fill; w * h]
    }

    #[test]
    fn get_set_revision_masks_and_noop() {
        let mut cells = grid(3, 3, 1);
        cells[4] = 2;
        let mut t = Terrain::new(3, 3, &cells, false, 16).unwrap();
        assert_eq!(t.get(1, 1).unwrap(), 2);
        assert_eq!(t.revision(), 0);
        assert_eq!(t.mask(1, 1).unwrap(), 0);
        assert_eq!(t.mask(0, 0).unwrap(), 0b0011);
        assert_eq!(t.mask(2, 0).unwrap(), 0b0110);
        assert_eq!(t.set(1, 1, 2).unwrap(), Vec::<usize>::new());
        assert_eq!(t.revision(), 0);
        let hit = t.set(1, 1, 1).unwrap();
        assert_eq!(t.revision(), 1);
        assert_eq!(t.get(1, 1).unwrap(), 1);
        assert_eq!(hit, vec![1, 3, 4, 5, 7]);
        assert_eq!(t.mask(1, 1).unwrap(), 0b1111);
        assert_eq!(t.mask(0, 0).unwrap(), 0b0011);
    }

    #[test]
    fn take_dirty_sorted_unique_and_clears() {
        let mut t = Terrain::new(4, 4, &grid(4, 4, 0), false, 2).unwrap();
        assert_eq!(t.chunks_x(), 2);
        assert_eq!(t.chunks_y(), 2);
        assert!(t.take_dirty().is_empty());
        t.set(0, 0, 9).unwrap();
        t.set(3, 3, 9).unwrap();
        t.set(1, 0, 9).unwrap();
        assert_eq!(t.take_dirty(), vec![0, 1, 3]);
        assert!(t.take_dirty().is_empty());
    }

    #[test]
    fn changes_and_restore_minimal_sorted_atomic() {
        let mut t = Terrain::new(2, 2, &[0, 0, 0, 0], false, 16).unwrap();
        t.set(0, 0, 3).unwrap();
        t.set(1, 1, 4).unwrap();
        assert_eq!(t.changes(), vec![(0, 3), (3, 4)]);
        let snap = t.changes();
        t.set(1, 0, 5).unwrap();
        assert_eq!(t.changes(), vec![(0, 3), (1, 5), (3, 4)]);
        t.restore(&snap).unwrap();
        assert_eq!(t.get(0, 0).unwrap(), 3);
        assert_eq!(t.get(1, 0).unwrap(), 0);
        assert_eq!(t.get(1, 1).unwrap(), 4);
        assert_eq!(t.changes(), snap);
        t.restore(&[]).unwrap();
        assert!(t.changes().is_empty());
        assert_eq!(t.get(0, 0).unwrap(), 0);
        assert_eq!(t.restore(&[(99, 1)]), Err(TerrainError::OutOfRange));
        assert_eq!(t.get(0, 0).unwrap(), 0);
    }

    #[test]
    fn hex_odd_row_masks_clockwise_from_east() {
        let mut t = Terrain::new(3, 3, &grid(3, 3, 7), true, 16).unwrap();
        assert_eq!(t.mask(1, 1).unwrap(), 0b111111);
        t.set(2, 1, 0).unwrap();
        assert_eq!(t.mask(1, 1).unwrap() & 1, 0);
        assert_eq!(t.mask(1, 1).unwrap(), 0b111110);
        let mut u = Terrain::new(3, 3, &grid(3, 3, 1), true, 16).unwrap();
        u.set(1, 1, 9).unwrap();
        assert_eq!(u.mask(1, 0).unwrap() & (1 << 1), 0);
    }

    #[test]
    fn hex_center_cell_round_trip_including_negatives() {
        let size = 16.;
        for col in [-3, -1, 0, 1, 4] {
            for row in [-4, -1, 0, 1, 5] {
                let (x, y) = hex_center(col as f64, row as f64, size).unwrap();
                let (c, r) = hex_cell(x, y, size).unwrap();
                assert_eq!((c, r), (col, row));
            }
        }
        let (x, y) = hex_center(1., 1., 10.).unwrap();
        assert!((x - 10. * sqrt3() * 1.5).abs() < 1e-9);
        assert!((y - 10. * 1.5).abs() < 1e-9);
        assert_eq!(hex_center(0., 0., 0.), Err(TerrainError::BadSize));
        assert_eq!(hex_cell(0., 0., -1.), Err(TerrainError::BadSize));
    }

    #[test]
    fn rejects_bad_create_and_coordinates() {
        assert_eq!(
            Terrain::new(0, 2, &[], false, 16).err(),
            Some(TerrainError::BadSize)
        );
        assert_eq!(
            Terrain::new(2, 2, &[0, 0, 0], false, 16).err(),
            Some(TerrainError::CellsLength)
        );
        assert_eq!(
            Terrain::new(2, 2, &[0, 0, 0, 0], false, 0).err(),
            Some(TerrainError::BadSize)
        );
        let t = Terrain::new(2, 2, &[1, 2, 3, 4], false, 16).unwrap();
        assert_eq!(t.get(-1, 0), Err(TerrainError::OutOfRange));
        assert_eq!(t.mask(0, 2), Err(TerrainError::OutOfRange));
    }
}
