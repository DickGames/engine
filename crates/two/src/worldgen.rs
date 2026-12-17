//! Deterministic 2D height chunks: seeded multiscale value noise, slope costs,
//! and sparse tile overrides. Matches `web/2d/worldgen.mjs` defaults (size 16).

use std::collections::BTreeMap;

const SIZE: i32 = 16;
const CELLS: usize = 256;
const OCTAVES: i32 = 4;
const FREQUENCY: f64 = 0.05;
const LACUNARITY: f64 = 2.0;
const PERSISTENCE: f64 = 0.5;
const MAX_SLOPE: f64 = 0.35;

/// Row-major chunk: `heights`/`costs`/`tiles` length `16 * 16`.
pub struct Chunk {
    pub heights: Vec<f32>,
    pub costs: Vec<u8>,
    pub tiles: Vec<i32>,
}

/// Fixed-size world generator (chunk size 16, default noise and slope settings).
pub struct Worldgen {
    seed: i32,
    overrides: BTreeMap<(i32, i32), i32>,
}

impl Worldgen {
    pub fn new(seed: i32) -> Self {
        Self {
            seed,
            overrides: BTreeMap::new(),
        }
    }

    /// Sparse override; `None` clears the cell.
    pub fn set_tile(&mut self, x: i32, y: i32, value: Option<i32>) {
        match value {
            None => {
                self.overrides.remove(&(x, y));
            }
            Some(tile) => {
                self.overrides.insert((x, y), tile);
            }
        }
    }

    /// Sorted sparse edits `(wx, wy, tile)`.
    pub fn edits(&self) -> Vec<(i32, i32, i32)> {
        self.overrides
            .iter()
            .map(|(&(x, y), &tile)| (x, y, tile))
            .collect()
    }

    /// Chunk at integer `(cx, cy)`; world cell `(cx * 16 + lx, cy * 16 + ly)`.
    pub fn chunk(&self, cx: i32, cy: i32) -> Result<Chunk, String> {
        let ox = cx
            .checked_mul(SIZE)
            .ok_or_else(|| "chunk cx overflow".to_string())?;
        let oy = cy
            .checked_mul(SIZE)
            .ok_or_else(|| "chunk cy overflow".to_string())?;
        // Computing slope samples one adjacent cell outside the chunk.
        for origin in [ox, oy] {
            if origin == i32::MIN || origin.checked_add(SIZE).is_none() {
                return Err("slope samples outside i32 range".into());
            }
        }
        let mut heights = Vec::with_capacity(CELLS);
        let mut costs = Vec::with_capacity(CELLS);
        let mut tiles = Vec::with_capacity(CELLS);
        for ly in 0..SIZE {
            for lx in 0..SIZE {
                let wx = ox.wrapping_add(lx);
                let wy = oy.wrapping_add(ly);
                let h = sample(wx, wy, self.seed);
                heights.push(h as f32);
                costs.push(cost_from_slope(slope_of(wx, wy, self.seed), MAX_SLOPE));
                tiles.push(self.resolve_tile(wx, wy, h));
            }
        }
        Ok(Chunk {
            heights,
            costs,
            tiles,
        })
    }

    fn resolve_tile(&self, wx: i32, wy: i32, height: f64) -> i32 {
        if let Some(&tile) = self.overrides.get(&(wx, wy)) {
            return tile;
        }
        default_tile(height)
    }
}

fn imul(a: i32, b: i32) -> i32 {
    a.wrapping_mul(b)
}

/// Lattice hash → `[0, 1)`; negative lattice coords match JS `hash2`.
fn hash2(ix: i32, iy: i32, seed: i32) -> f64 {
    let mut n = imul(ix, 374_761_393).wrapping_add(imul(iy, 668_265_263));
    n = n.wrapping_add(imul(seed, 1_442_695_041));
    let u = (n as u32) ^ ((n as u32) >> 13);
    n = imul(u as i32, 1_274_126_177);
    let out = ((n as u32) ^ ((n as u32) >> 16)) as u32;
    f64::from(out) / 4_294_967_296.0
}

fn fade(t: f64) -> f64 {
    t * t * t * (t * (t * 6.0 - 15.0) + 10.0)
}

fn value_noise(x: f64, y: f64, seed: i32) -> f64 {
    let x0 = x.floor() as i32;
    let y0 = y.floor() as i32;
    let fx = fade(x - f64::from(x0));
    let fy = fade(y - f64::from(y0));
    let v00 = hash2(x0, y0, seed);
    let v10 = hash2(x0.wrapping_add(1), y0, seed);
    let v01 = hash2(x0, y0.wrapping_add(1), seed);
    let v11 = hash2(x0.wrapping_add(1), y0.wrapping_add(1), seed);
    let a = v00 + (v10 - v00) * fx;
    let b = v01 + (v11 - v01) * fx;
    a + (b - a) * fy
}

fn fbm(wx: i32, wy: i32, seed: i32) -> f64 {
    let wx = f64::from(wx);
    let wy = f64::from(wy);
    let mut amp = 1.0;
    let mut freq = FREQUENCY;
    let mut sum = 0.0;
    let mut norm = 0.0;
    for o in 0..OCTAVES {
        let octave_seed = seed.wrapping_add(o * 1013);
        sum += value_noise(wx * freq, wy * freq, octave_seed) * amp;
        norm += amp;
        amp *= PERSISTENCE;
        freq *= LACUNARITY;
    }
    sum / norm
}

fn sample(wx: i32, wy: i32, seed: i32) -> f64 {
    fbm(wx, wy, seed)
}

fn slope_of(wx: i32, wy: i32, seed: i32) -> f64 {
    let dx =
        (sample(wx.wrapping_add(1), wy, seed) - sample(wx.wrapping_sub(1), wy, seed)).abs() * 0.5;
    let dy =
        (sample(wx, wy.wrapping_add(1), seed) - sample(wx, wy.wrapping_sub(1), seed)).abs() * 0.5;
    (dx * dx + dy * dy).sqrt()
}

fn cost_from_slope(slope: f64, max_slope: f64) -> u8 {
    if !(max_slope > 0.0) {
        return 1;
    }
    if slope >= max_slope {
        return 0;
    }
    let t = slope / max_slope;
    let extra = (t * 254.0 + 0.5).trunc() as i32;
    1u8.saturating_add(extra.min(254) as u8)
}

fn default_tile(height: f64) -> i32 {
    if height < 0.28 {
        0
    } else if height < 0.45 {
        1
    } else if height < 0.7 {
        2
    } else {
        3
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn rejects_out_of_range_halo() {
        let world = Worldgen::new(0);
        assert!(world.chunk(i32::MIN / SIZE, 0).is_err());
        assert!(world.chunk(0, i32::MAX / SIZE).is_err());
    }

    use super::*;

    #[test]
    fn deterministic_chunk_from_seed() {
        let a = Worldgen::new(42);
        let b = Worldgen::new(42);
        let c = Worldgen::new(7);
        let ca = a.chunk(0, 0).unwrap();
        let cb = b.chunk(0, 0).unwrap();
        assert_eq!(ca.heights, cb.heights);
        assert_eq!(ca.costs, cb.costs);
        assert_eq!(ca.tiles, cb.tiles);
        assert_ne!(ca.heights, c.chunk(0, 0).unwrap().heights);
    }

    #[test]
    fn chunk_has_fixed_size_and_height_range() {
        let g = Worldgen::new(1);
        let ch = g.chunk(0, 0).unwrap();
        assert_eq!(ch.heights.len(), CELLS);
        assert_eq!(ch.costs.len(), CELLS);
        assert_eq!(ch.tiles.len(), CELLS);
        for &h in &ch.heights {
            assert!(h.is_finite());
            assert!((0.0..=1.0).contains(&h));
        }
        // First row from the JS reference implementation at seed 1.
        assert_eq!(&ch.costs[..8], &[5, 4, 14, 18, 12, 13, 20, 9]);
    }

    #[test]
    fn chunk_seams_at_negative_borders() {
        let seed = 99;
        let g = Worldgen::new(seed);
        let west = g.chunk(-1, 0).unwrap();
        let east = g.chunk(0, 0).unwrap();
        for ly in 0..SIZE {
            let w = west.heights[(ly * SIZE + (SIZE - 1)) as usize];
            let e = east.heights[(ly * SIZE) as usize];
            assert_eq!(w, sample(-1, ly, seed) as f32);
            assert_eq!(e, sample(0, ly, seed) as f32);
            assert_eq!(
                west.costs[(ly * SIZE + (SIZE - 1)) as usize],
                cost_from_slope(slope_of(-1, ly, seed), MAX_SLOPE)
            );
            assert_eq!(
                east.costs[(ly * SIZE) as usize],
                cost_from_slope(slope_of(0, ly, seed), MAX_SLOPE)
            );
        }
        let south = g.chunk(0, -1).unwrap();
        let north = g.chunk(0, 0).unwrap();
        for lx in 0..SIZE {
            assert_eq!(
                south.heights[(15 * SIZE + lx) as usize],
                sample(lx, -1, seed) as f32
            );
            assert_eq!(north.heights[lx as usize], sample(lx, 0, seed) as f32);
        }
        let nw = g.chunk(-1, -1).unwrap();
        assert_eq!(
            nw.heights[(15 * SIZE + 15) as usize],
            sample(-1, -1, seed) as f32
        );
        assert_eq!(east.heights[0], sample(0, 0, seed) as f32);
    }

    #[test]
    fn sparse_edits_sorted_and_clear() {
        let mut g = Worldgen::new(5);
        let before = g.chunk(0, 0).unwrap().tiles;
        g.set_tile(1, 2, Some(99));
        g.set_tile(-3, -1, Some(77));
        g.set_tile(1, 2, Some(88));
        assert_eq!(g.edits(), vec![(-3, -1, 77), (1, 2, 88)]);
        let mid = g.chunk(0, 0).unwrap();
        assert_eq!(mid.tiles[2 * SIZE as usize + 1], 88);
        g.set_tile(1, 2, None);
        assert_eq!(g.chunk(0, 0).unwrap().tiles, before);
    }

    #[test]
    fn chunk_origin_overflow_errors() {
        let g = Worldgen::new(0);
        assert!(g.chunk(i32::MAX, 0).is_err());
        assert!(g.chunk(0, i32::MAX).is_err());
    }

    #[test]
    fn costs_follow_slope_grid() {
        let g = Worldgen::new(3);
        let ch = g.chunk(1, -1).unwrap();
        let mut saw_open = false;
        for (i, &cost) in ch.costs.iter().enumerate() {
            if cost > 0 {
                saw_open = true;
            }
            let lx = (i % SIZE as usize) as i32;
            let ly = (i / SIZE as usize) as i32;
            let wx = 1 * SIZE + lx;
            let wy = -1 * SIZE + ly;
            let h = sample(wx, wy, 3);
            let expected = cost_from_slope(slope_of(wx, wy, 3), MAX_SLOPE);
            assert_eq!(cost, expected);
            assert!(h.is_finite());
        }
        assert!(saw_open);
    }
}
