use super::*;
use std::{collections::HashMap, ops::Deref};

type Cell = (i32, i32);
fn cell([x, z]: [f32; 2]) -> Cell {
    ((x / 8.).floor() as i32, (z / 8.).floor() as i32)
}

/// Immutable, serialized exactly as the original ramp array. Cell lists preserve
/// author order so equidistant floors resolve identically on clients and hosts.
#[derive(Clone, Debug, Serialize)]
#[serde(transparent)]
pub struct IndexedRamps {
    ramps: Vec<Ramp>,
    #[serde(skip)]
    cells: Option<HashMap<Cell, Vec<usize>>>,
}

impl<'de> Deserialize<'de> for IndexedRamps {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Vec::<Ramp>::deserialize(d).map(Self::from)
    }
}

impl From<Vec<Ramp>> for IndexedRamps {
    fn from(ramps: Vec<Ramp>) -> Self {
        let cells = build(&ramps);
        Self { ramps, cells }
    }
}
impl Deref for IndexedRamps {
    type Target = [Ramp];
    fn deref(&self) -> &[Ramp] {
        &self.ramps
    }
}

fn build(ramps: &[Ramp]) -> Option<HashMap<Cell, Vec<usize>>> {
    // Bound amplification for huge footprints. A linear scan remains exact.
    let mut remaining = ramps.len().saturating_mul(32).max(1024) as u64;
    let mut cells = HashMap::new();
    for (i, r) in ramps.iter().enumerate() {
        let [x, z, u, v] = r.bounds;
        let (a, b) = cell([x, z]);
        let (c, d) = cell([u, v]);
        if a > c || b > d {
            continue;
        }
        let count = (u64::from(c.abs_diff(a)) + 1).checked_mul(u64::from(d.abs_diff(b)) + 1)?;
        remaining = remaining.checked_sub(count)?;
        for x in a..=c {
            for z in b..=d {
                cells.entry((x, z)).or_insert_with(Vec::new).push(i)
            }
        }
    }
    Some(cells)
}

pub struct IndexedWalkSurface<'a> {
    pub bounds: [f32; 4],
    pub base_y: f32,
    pub ramps: &'a IndexedRamps,
    pub obstacles: &'a [[f32; 4]],
}

impl IndexedRamps {
    fn candidates(&self, p: [f32; 2]) -> impl Iterator<Item = &Ramp> {
        let all = self
            .cells
            .is_none()
            .then_some(self.ramps.as_slice())
            .unwrap_or_default();
        let local = self.cells.as_ref().and_then(|m| m.get(&cell(p)));
        all.iter()
            .chain(local.into_iter().flatten().map(|&i| &self.ramps[i]))
    }
}
impl Surface for IndexedWalkSurface<'_> {
    fn permits(&self, p: [f32; 2]) -> bool {
        IndexedWalkSurface::permits(self, p)
    }
    fn support(&self, p: [f32; 2], previous_y: f32) -> (f32, Option<&Ramp>) {
        support(self.ramps.candidates(p), p, previous_y, self.base_y)
    }
}
impl IndexedWalkSurface<'_> {
    pub fn permits(&self, p: [f32; 2]) -> bool {
        contains(self.bounds, p)
            && !self.obstacles.iter().any(|&b| contains(b, p))
            && (self.ramps.is_empty() || self.ramps.candidates(p).any(|r| contains(r.bounds, p)))
    }
    pub fn elevation_near(&self, p: [f32; 2], previous_y: f32) -> f32 {
        Surface::support(self, p, previous_y).0
    }

    pub fn permits_step_from(&self, from: [f32; 2], to: [f32; 2], previous_y: f32) -> Option<f32> {
        self.character_step(from, to, previous_y, 0., 0., 0.)
    }

    /// Grounded character movement on an authored walk surface, in metres.
    pub fn character_step(
        &self,
        from: [f32; 2],
        to: [f32; 2],
        previous_y: f32,
        step_height: f32,
        step_width: f32,
        snap_distance: f32,
    ) -> Option<f32> {
        step(
            self,
            from,
            to,
            previous_y,
            step_height,
            step_width,
            snap_distance,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn floor(x: f32, u: f32, y: f32) -> Ramp {
        Ramp {
            bounds: [x, -9., u, 9.],
            start: [x, 0., y],
            end: [u, 0., y],
            treads: 0,
        }
    }
    #[test]
    fn matches_linear_across_seams_floors_stairs_gaps_and_obstacles() {
        let mut stairs = floor(-1., 1., 0.);
        stairs.end[2] = 1.;
        stairs.treads = 5;
        let ramps = IndexedRamps::from(vec![
            floor(-12., -1., 0.),
            floor(-12., -1., 4.),
            stairs,
            floor(1., 8., 1.),
            floor(8.2, 12., 1.),
        ]);
        let bounds = [-15., -10., 15., 10.];
        let obstacles = &[[2., -1., 2.1, 1.]];
        let a = WalkSurface {
            bounds,
            base_y: -3.,
            ramps: &ramps,
            obstacles,
        };
        let b = IndexedWalkSurface {
            bounds,
            base_y: -3.,
            ramps: &ramps,
            obstacles,
        };
        assert_eq!(b.elevation_near([-8., 0.], 2.), 0.);
        assert_eq!(ramps.candidates([10., 0.]).count(), 2);
        for i in -130..131 {
            for z in [-8., 0., 8., 10.] {
                let p = [i as f32 / 10., z];
                assert_eq!(a.permits(p), b.permits(p));
                for y in [0., 1., 2., 4.] {
                    assert_eq!(a.elevation_near(p, y), b.elevation_near(p, y));
                    let q = [p[0] + 0.4, z];
                    assert_eq!(
                        a.character_step(p, q, y, 0.22, 0.09, 0.24),
                        b.character_step(p, q, y, 0.22, 0.09, 0.24)
                    );
                }
            }
        }
    }
    #[test]
    fn empty_uses_base_and_huge_footprint_falls_back_without_expansion() {
        let empty = IndexedRamps::from(vec![]);
        let mut s = IndexedWalkSurface {
            bounds: [-1., -1., 1., 1.],
            base_y: 7.,
            ramps: &empty,
            obstacles: &[],
        };
        assert!(s.permits([0., 0.]));
        assert_eq!(s.elevation_near([0., 0.], 0.), 7.);
        let huge = IndexedRamps::from(vec![floor(-1e10, 1e10, 3.)]);
        assert!(huge.cells.is_none());
        s.ramps = &huge;
        assert_eq!(s.elevation_near([0., 0.], 0.), 3.);
    }
}
