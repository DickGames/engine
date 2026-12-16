//! Ground-plane boarding probes against a capsule (stadium) hull.
use super::Pose;

/// Metres. Hull is a capsule: radius `half_width`, straight half-length `half_length`.
#[derive(Clone, Copy, Debug)]
pub struct Access {
    pub half_width: f32,
    pub half_length: f32,
    pub margin: f32,
    pub reach: f32,
}

impl Access {
    fn usable(self) -> bool {
        self.half_width.is_finite()
            && self.half_length.is_finite()
            && self.margin.is_finite()
            && self.reach.is_finite()
            && self.half_width > 0.
            && self.half_length >= 0.
            && self.margin >= 0.
            && self.reach >= self.margin
    }

    fn axes(pose: Pose) -> ([f32; 2], [f32; 2]) {
        let (s, c) = pose.yaw.sin_cos();
        ([c, -s], [s, c])
    }

    fn segment(self, pose: Pose) -> ([f32; 2], [f32; 2]) {
        (
            pose.local(0., -self.half_length),
            pose.local(0., self.half_length),
        )
    }

    fn closest_on_segment(a: [f32; 2], b: [f32; 2], p: [f32; 2]) -> [f32; 2] {
        let ab = [b[0] - a[0], b[1] - a[1]];
        let ap = [p[0] - a[0], p[1] - a[1]];
        let denom = ab[0] * ab[0] + ab[1] * ab[1];
        let t = if denom < 1e-20 {
            0.
        } else {
            ((ap[0] * ab[0] + ap[1] * ab[1]) / denom).clamp(0., 1.)
        };
        [a[0] + ab[0] * t, a[1] + ab[1] * t]
    }

    /// Signed distance to the capsule surface: positive outside, negative inside.
    pub fn gap(&self, pose: Pose, p: [f32; 2]) -> f32 {
        if !self.usable()
            || !pose.x.is_finite()
            || !pose.z.is_finite()
            || !pose.yaw.is_finite()
            || !p[0].is_finite()
            || !p[1].is_finite()
        {
            return 0.;
        }
        let (a, b) = self.segment(pose);
        let c = Self::closest_on_segment(a, b, p);
        (p[0] - c[0]).hypot(p[1] - c[1]) - self.half_width
    }

    /// Closest surface point for a query outside the hull.
    pub fn edge(&self, pose: Pose, p: [f32; 2]) -> [f32; 2] {
        if !self.usable()
            || !pose.x.is_finite()
            || !pose.z.is_finite()
            || !pose.yaw.is_finite()
            || !p[0].is_finite()
            || !p[1].is_finite()
        {
            return [0., 0.];
        }
        let (a, b) = self.segment(pose);
        let c = Self::closest_on_segment(a, b, p);
        let dx = p[0] - c[0];
        let dz = p[1] - c[1];
        let d = dx.hypot(dz);
        if d > 1e-8 {
            let s = self.half_width / d;
            [c[0] + dx * s, c[1] + dz * s]
        } else {
            let (side, _) = Self::axes(pose);
            [
                c[0] + side[0] * self.half_width,
                c[1] + side[1] * self.half_width,
            ]
        }
    }

    /// Sample flanks and ends; nearer rings first, then nearer `preferred_z`.
    /// `accept` receives boundary then candidate. At most ~80 probes, no heap.
    pub fn candidates(
        &self,
        pose: Pose,
        preferred_z: f32,
        mut accept: impl FnMut([f32; 2], [f32; 2]) -> bool,
    ) -> Option<[f32; 2]> {
        if !self.usable()
            || !pose.x.is_finite()
            || !pose.z.is_finite()
            || !pose.yaw.is_finite()
            || !preferred_z.is_finite()
        {
            return None;
        }
        const RINGS: usize = 4;
        const FLANK: usize = 5;
        const END: usize = 5;
        const MAX: usize = 2 * FLANK + 2 * END;
        let (side, forward) = Self::axes(pose);
        let mut samples = [[0_f32; 4]; MAX];
        let mut n = 0usize;
        let push = |samples: &mut [[f32; 4]; MAX], n: &mut usize, b: [f32; 2], nor: [f32; 2]| {
            if *n < MAX {
                samples[*n] = [b[0], b[1], nor[0], nor[1]];
                *n += 1;
            }
        };
        if self.half_length > 1e-8 {
            for i in 0..FLANK {
                let t = if FLANK == 1 {
                    0.
                } else {
                    -self.half_length + (2. * self.half_length) * i as f32 / (FLANK - 1) as f32
                };
                push(&mut samples, &mut n, pose.local(self.half_width, t), side);
                push(
                    &mut samples,
                    &mut n,
                    pose.local(-self.half_width, t),
                    [-side[0], -side[1]],
                );
            }
        }
        for end in [1_f32, -1.] {
            let centre = pose.local(0., end * self.half_length);
            for j in 0..END {
                let phi = if END == 1 {
                    0.
                } else {
                    -std::f32::consts::FRAC_PI_2
                        + std::f32::consts::PI * j as f32 / (END - 1) as f32
                };
                let (sp, cp) = phi.sin_cos();
                let nx = sp * side[0] + end * cp * forward[0];
                let nz = sp * side[1] + end * cp * forward[1];
                push(
                    &mut samples,
                    &mut n,
                    [
                        centre[0] + nx * self.half_width,
                        centre[1] + nz * self.half_width,
                    ],
                    [nx, nz],
                );
            }
        }
        let mut order = [0usize; MAX];
        for i in 0..n {
            order[i] = i;
        }
        let score = |i: usize| {
            let s = samples[i];
            ((s[0] - pose.x) * forward[0] + (s[1] - pose.z) * forward[1] - preferred_z).abs()
        };
        for i in 1..n {
            let mut j = i;
            let idx = order[i];
            let key = score(idx);
            while j > 0 {
                let prev = order[j - 1];
                if score(prev) <= key {
                    break;
                }
                order[j] = prev;
                j -= 1;
            }
            order[j] = idx;
        }
        let rings = if (self.reach - self.margin) < 1e-8 {
            1
        } else {
            RINGS
        };
        for ring in 0..rings {
            let d = if rings == 1 {
                self.margin
            } else {
                self.margin + (self.reach - self.margin) * ring as f32 / (rings - 1) as f32
            };
            for k in 0..n {
                let s = samples[order[k]];
                let boundary = [s[0], s[1]];
                let candidate = [s[0] + s[2] * d, s[1] + s[3] * d];
                if accept(boundary, candidate) {
                    return Some(candidate);
                }
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const POSE: Pose = Pose {
        x: 0.,
        z: 0.,
        yaw: 0.,
    };

    fn access() -> Access {
        Access {
            half_width: 0.5,
            half_length: 1.,
            margin: 0.42,
            reach: 1.12,
        }
    }

    #[test]
    fn gap_signed_on_axis_aligned_hull() {
        let a = access();
        assert!((a.gap(POSE, [0.5, 0.]) - 0.).abs() < 1e-5);
        assert!((a.gap(POSE, [1.5, 0.]) - 1.).abs() < 1e-5);
        assert!((a.gap(POSE, [0., 0.]) + 0.5).abs() < 1e-5);
        assert!((a.gap(POSE, [0., 1.5]) - 0.).abs() < 1e-5);
        assert!((a.gap(POSE, [0., -1.5]) - 0.).abs() < 1e-5);
    }

    #[test]
    fn gap_and_edge_support_rotation() {
        let a = access();
        let pose = Pose {
            x: 2.,
            z: -3.,
            yaw: std::f32::consts::FRAC_PI_2,
        };
        // Local +Z maps toward +X; right flank sits at local side +half_width.
        let preferred = a.candidates(pose, 0.5, |_, _| true).unwrap();
        assert!((preferred[0] - pose.x - 0.5).abs() < 0.001);
        let flank = pose.local(0.5, 0.);
        assert!(a.gap(pose, flank).abs() < 1e-4);
        let outside = pose.local(1.5, 0.);
        assert!((a.gap(pose, outside) - 1.).abs() < 1e-4);
        let e = a.edge(pose, outside);
        assert!((e[0] - flank[0]).abs() < 1e-4 && (e[1] - flank[1]).abs() < 1e-4);
    }

    #[test]
    fn edge_projects_outside_points_to_surface() {
        let a = access();
        let e = a.edge(POSE, [2., 0.]);
        assert!((e[0] - 0.5).abs() < 1e-5 && e[1].abs() < 1e-5);
        let bow = a.edge(POSE, [0., 3.]);
        assert!(bow[0].abs() < 1e-5 && (bow[1] - 1.5).abs() < 1e-5);
    }

    #[test]
    fn candidates_nearer_ring_first_and_inclusive_range() {
        let a = access();
        let mut prev = -1_f32;
        let mut saw_margin = false;
        let mut saw_reach = false;
        let mut count = 0usize;
        let hit = a.candidates(POSE, 0., |b, c| {
            let d = (c[0] - b[0]).hypot(c[1] - b[1]);
            assert!(d + 1e-5 >= prev);
            if (d - 0.42).abs() < 1e-4 {
                saw_margin = true;
            }
            if (d - 1.12).abs() < 1e-4 {
                saw_reach = true;
            }
            prev = d;
            count += 1;
            false
        });
        assert!(hit.is_none());
        assert!(saw_margin && saw_reach);
        assert!(count > 0 && count <= 80);
    }

    #[test]
    fn candidates_prefer_preferred_z_and_cover_flanks_and_ends() {
        let a = access();
        let mut first = None;
        a.candidates(POSE, 2., |b, c| {
            first = Some((b, c));
            true
        });
        let (_, c) = first.expect("probe");
        assert!(c[1] > 0.5, "bow-side preferred_z should win first probe");

        let mut flanks = false;
        let mut ends = false;
        a.candidates(POSE, 0., |b, _| {
            if b[0].abs() > 0.4 && b[1].abs() < 1.01 {
                flanks = true;
            }
            if b[1].abs() > 1.2 {
                ends = true;
            }
            false
        });
        assert!(flanks && ends);
    }

    #[test]
    fn candidates_accept_returns_point_and_malformed_fails_closed() {
        let a = access();
        let p = a.candidates(POSE, 0., |_, _| true).expect("accept first");
        assert!((a.gap(POSE, p) - 0.42).abs() < 1e-3);

        let bad = Access {
            half_width: 0.,
            ..a
        };
        assert!(bad.candidates(POSE, 0., |_, _| true).is_none());
        assert_eq!(bad.gap(POSE, [2., 0.]), 0.);
        assert_eq!(bad.edge(POSE, [2., 0.]), [0., 0.]);
        assert!(
            a.candidates(
                Pose {
                    x: f32::NAN,
                    z: 0.,
                    yaw: 0.,
                },
                0.,
                |_, _| true
            )
            .is_none()
        );
        let inverted = Access {
            margin: 2.,
            reach: 1.,
            ..a
        };
        assert!(inverted.candidates(POSE, 0., |_, _| true).is_none());
    }
}
