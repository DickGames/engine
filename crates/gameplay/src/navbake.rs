//! Height field navigation for walkable surfaces. Y up. Each cell is split
//! along NW–SE. Edges are bidirectional and connect orthogonal neighbours.
use std::{cmp::Reverse, collections::BinaryHeap};
pub struct NavGrid {
    width: usize,
    heights: Vec<Option<f32>>,
    links: Vec<Vec<usize>>,
    step: f32,
    cell: f32,
    slope: f32,
}
impl NavGrid {
    /// Each entry holds NW, NE, SE and SW heights. None is a hole.
    pub fn bake(
        width: usize,
        cells: &[Option<[f32; 4]>],
        cell: f32,
        step: f32,
        slope: f32,
    ) -> Result<Self, &'static str> {
        if width == 0
            || cells.is_empty()
            || !cells.len().is_multiple_of(width)
            || !cell.is_finite()
            || cell <= 0.
            || !step.is_finite()
            || step < 0.
            || !slope.is_finite()
            || slope < 0.
        {
            return Err("invalid grid");
        }
        let mut grid = Self {
            width,
            heights: vec![None; cells.len()],
            links: vec![vec![]; cells.len()],
            step,
            cell,
            slope,
        };
        for (i, h) in cells.iter().enumerate() {
            grid.patch(i, *h)?;
        }
        Ok(grid)
    }
    fn neighbours(&self, i: usize) -> impl Iterator<Item = usize> {
        let w = self.width;
        [
            i.checked_sub(w),
            (!i.is_multiple_of(w)).then(|| i - 1),
            (!(i + 1).is_multiple_of(w) && i + 1 < self.links.len()).then_some(i + 1),
            (i + w < self.links.len()).then_some(i + w),
        ]
        .into_iter()
        .flatten()
    }
    /// Rebuild only the changed cell and incident links. Slope is rise/run.
    pub fn patch(&mut self, i: usize, h: Option<[f32; 4]>) -> Result<(), &'static str> {
        if i >= self.links.len() {
            return Err("outside grid");
        }
        let height = if let Some([a, b, c, d]) = h {
            if ![a, b, c, d].into_iter().all(f32::is_finite) {
                return Err("nonfinite vertex");
            }
            let rise = (b - a).hypot(c - b).max((d - a).hypot(c - d));
            (rise / self.cell <= self.slope).then_some(a * 0.5 + c * 0.5)
        } else {
            None
        };
        self.heights[i] = height;
        self.links[i].clear();
        for j in self.neighbours(i) {
            self.links[j].retain(|&n| n != i);
            if let (Some(a), Some(b)) = (height, self.heights[j]) {
                if (a - b).abs() <= self.step {
                    self.links[i].push(j);
                    self.links[j].push(i);
                    self.links[j].sort_unstable();
                }
            }
        }
        self.links[i].sort_unstable();
        Ok(())
    }
    pub fn path(&self, start: usize, goal: usize) -> Option<Vec<usize>> {
        self.heights.get(start)?.as_ref()?;
        self.heights.get(goal)?.as_ref()?;
        let w = self.width;
        let estimate = |i: usize| (i % w).abs_diff(goal % w) + (i / w).abs_diff(goal / w);
        let mut costs = vec![usize::MAX; self.links.len()];
        let mut prev = costs.clone();
        let mut q = BinaryHeap::from([Reverse((estimate(start), 0, start))]);
        costs[start] = 0;
        while let Some(Reverse((_, g, i))) = q.pop() {
            if costs[i] != g {
                continue;
            }
            if i == goal {
                let mut path = vec![i];
                let mut p = i;
                while p != start {
                    p = prev[p];
                    path.push(p)
                }
                path.reverse();
                return Some(path);
            }
            for &j in &self.links[i] {
                if g + 1 < costs[j] {
                    costs[j] = g + 1;
                    prev[j] = i;
                    q.push(Reverse((g + 1 + estimate(j), g + 1, j)))
                }
            }
        }
        None
    }
}
#[test]
fn local_repairs_and_slope() {
    let flat = Some([0.; 4]);
    let mut grid = NavGrid::bake(3, &[flat; 6], 1., 0.25, 0.5).unwrap();
    assert_eq!(grid.path(0, 2).unwrap(), [0, 1, 2]);
    grid.patch(1, Some([0., 1., 0., 0.])).unwrap();
    assert_eq!(grid.path(0, 2).unwrap(), [0, 3, 4, 5, 2]);
    grid.patch(4, Some([2.; 4])).unwrap();
    assert_eq!(grid.path(2, 0), None);
    grid.patch(1, Some([0.1; 4])).unwrap();
    assert_eq!(grid.path(2, 0).unwrap(), [2, 1, 0]);
    assert!(grid.patch(1, Some([f32::NAN; 4])).is_err());
    assert!(grid.path(0, 2).is_some());
    grid.patch(1, None).unwrap();
    assert_eq!(grid.path(1, 1), None);
}
