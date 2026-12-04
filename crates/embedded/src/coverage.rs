//! Conservative receiver occlusion by a static opaque horizontal slab.
//! A nonzero input cell certifies that its entire footprint is solid at
//! every height in the supplied interval. Holes and uncertain cells stay zero.
use glam::{Vec2, Vec3};

pub struct Coverage {
    origin: Vec2,
    scale: f32,
    heights: [f32; 2],
    stride: usize,
    rows: usize,
    // Integral image of uncovered cells. Rectangle queries take four reads.
    gaps: Vec<u32>,
}

impl Coverage {
    pub fn new(origin: Vec2, cell: f32, heights: [f32; 2], width: usize, mask: &[u8]) -> Self {
        assert!(cell.is_finite() && cell > 0. && origin.is_finite());
        assert!(heights[0] <= heights[1] && heights.iter().all(|h| h.is_finite()));
        assert!(
            width > 0
                && !mask.is_empty()
                && mask.len().is_multiple_of(width)
                && mask.len() < u32::MAX as usize
        );
        let rows = mask.len() / width;
        let stride = width + 1;
        let mut gaps = vec![0; stride * (rows + 1)];
        for (z, row) in mask.chunks_exact(width).enumerate() {
            let mut missing = 0;
            for (x, &value) in row.iter().enumerate() {
                missing += u32::from(value == 0);
                let i = z * stride + x + 1;
                gaps[i + stride] = gaps[i] + missing;
            }
        }
        Self {
            origin,
            scale: cell.recip(),
            heights,
            stride,
            rows,
            gaps,
        }
    }

    fn covers(&self, lo: Vec2, hi: Vec2) -> bool {
        let a = ((lo - self.origin) * self.scale - Vec2::splat(0.001)).floor();
        let b = ((hi - self.origin) * self.scale + Vec2::splat(0.001)).ceil();
        if !a.cmpge(Vec2::ZERO).all()
            || !b
                .cmple(Vec2::new((self.stride - 1) as f32, self.rows as f32))
                .all()
        {
            return false;
        }
        let at = |x: f32, z: f32| self.gaps[z as usize * self.stride + x as usize];
        at(b.x, b.y) - at(a.x, b.y) == at(b.x, a.y) - at(a.x, a.y)
    }

    /// Every ray to this horizontal patch must intersect a fully covered
    /// rectangle at the same height. Reject ambiguous or grazing cases.
    pub fn hides(&self, eye: Vec3, lo: Vec3, hi: Vec3) -> bool {
        let [bottom, top] = self.heights;
        if eye.y <= top + 0.1 || lo.y != hi.y || lo.y >= bottom || !lo.cmple(hi).all() {
            return false;
        }
        let xz = |p: Vec3| Vec2::new(p.x, p.z);
        [top, (top + bottom) * 0.5, bottom].into_iter().any(|y| {
            let t = (eye.y - y) / (eye.y - lo.y);
            self.covers(xz(eye).lerp(xz(lo), t), xz(eye).lerp(xz(hi), t))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn holes_edges_and_low_views_remain_visible() {
        let mut mask = [1; 100];
        mask[55] = 0;
        let c = Coverage::new(Vec2::splat(-5.), 1., [0.2, 1.6], 10, &mask);
        let eye = Vec3::new(0., 3., 0.);
        assert!(c.hides(eye, Vec3::new(-4., 0., -4.), Vec3::new(-2., 0., -2.)));
        assert!(!c.hides(eye, Vec3::new(-2., 0., -2.), Vec3::new(2., 0., 2.)));
        assert!(!c.hides(eye, Vec3::ZERO, Vec3::new(40., 0., 40.)));
        assert!(!c.hides(Vec3::Y, Vec3::new(-4., 0., -4.), Vec3::new(-2., 0., -2.)));
        assert!(!c.hides(eye, Vec3::Y, Vec3::Y));
    }
}
