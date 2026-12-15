//! Bounded queries for solid tops missing from a flat navigation mask.
use super::{Face, Supports, Vec2};

/// Distinguish the body's clearance around an obstacle from its bearing surface.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Footing {
    pub height: f32,
    /// Horizontal distance from the centre to real geometry, zero over the top.
    pub gap: f32,
}

impl Face {
    fn bearing_gap(&self, p: Vec2, half: f32) -> Option<f32> {
        if !self.usable || self.grade != Vec2::ZERO || (self.hi - self.lo).min_element() < half * 2.
        {
            return None;
        }
        let fits = |c: Vec2| {
            self.contains(c)
                && (0..8).all(|i| {
                    let d = Vec2::from_angle(std::f32::consts::FRAC_PI_4 * i as f32);
                    self.contains(c + d * half)
                })
        };
        if fits(p) {
            return Some(0.);
        }
        // A boot at the boundary needs an unbroken patch just inside it.
        let mut distance = f32::INFINITY;
        let mut nearest = Vec2::ZERO;
        let mut normal = Vec2::ZERO;
        for ring in &self.rings {
            for edge in ring.windows(2) {
                let v = edge[1] - edge[0];
                if v.length_squared() < 1e-10 {
                    continue;
                }
                let q = edge[0] + v * ((p - edge[0]).dot(v) / v.length_squared()).clamp(0., 1.);
                let d = q.distance_squared(p);
                if d < distance {
                    distance = d;
                    nearest = q;
                    normal = v.normalize().perp();
                }
            }
        }
        let r = half + 0.002;
        if !fits(nearest + normal * r)
            && !fits(nearest - normal * r)
            && !fits(nearest + ((self.lo + self.hi) * 0.5 - nearest).normalize_or_zero() * r * 1.5)
        {
            return None;
        }
        Some(if self.contains(p) {
            0.
        } else {
            distance.sqrt()
        })
    }
}

impl Supports {
    /// Query a spatial index of solid platforms. Only consider tops already
    /// cleared by the feet or reachable by a grounded step. The host still
    /// checks the headroom and dynamic blockers against the complete scene.
    pub fn footing(
        &self,
        at: [f32; 2],
        low: f32,
        high: f32,
        reach: f32,
        width: f32,
    ) -> Option<Footing> {
        if ![low, high, reach, width, at[0], at[1]]
            .into_iter()
            .all(f32::is_finite)
            || low > high
            || reach < 0.
            || width <= 0.
        {
            return None;
        }
        let [x, z] = at;
        let mut best: Option<Footing> = None;
        self.visit_faces(
            [x - reach, low - 0.001, z - reach],
            [x + reach, high + 0.001, z + reach],
            |f| {
                if f.top < low || f.top > high {
                    return;
                }
                let Some(gap) = f.bearing_gap(at.into(), width * 0.5) else {
                    return;
                };
                if gap <= reach
                    && best.is_none_or(|b| gap < b.gap || (gap == b.gap && f.top > b.height))
                {
                    best = Some(Footing { height: f.top, gap });
                }
            },
        );
        best
    }
}
#[test]
fn support_requires_width_height_and_real_geometry() {
    use super::{Block, Material};
    let mut s = Supports::default();
    for (z, width, solid) in [(0., 0.72, true), (2., 0.12, true), (4., 0.7, false)] {
        s.insert_block(
            Block {
                center: [0., 0.25, z],
                size: [1.8, 0.5, width],
                yaw: 0.52,
            },
            Material::Rigid,
            solid,
            true,
        );
    }
    let at = |p, h| s.footing(p, 0., h, 0.28, 0.32);
    assert_eq!(
        at([0., 0.], 0.5),
        Some(Footing {
            height: 0.5,
            gap: 0.
        })
    );
    assert!(at([0., 0.], 0.49).is_none());
    assert!(at([0., 2.], 1.).is_none());
    assert!(at([0., 4.], 1.).is_none());
    assert!(at([0., 1.], 1.).is_none());
    assert!(at([0., 0.56], 1.).unwrap().gap > 0.1);
}
