//! Rigid oar continuous swept contacts. Hosts supply material probes; this
//! module only places conservative overlapping spheres along shaft then blade.
use super::{Pose, difference};

/// Oar dimensions in hull metres. `pin` is the lock for the positive side;
/// the negative side mirrors `pin.x`.
#[derive(Clone, Copy, Debug)]
pub struct Rig {
    pub pin: [f32; 3],
    pub length: f32,
    pub blade_start: f32,
    pub shaft_radius: f32,
    pub blade_radius: f32,
}

/// Hull pose plus oar azimuth/tilt. `trim` is vertical offset, then pitch, roll.
#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub pose: Pose,
    pub trim: [f32; 3],
    pub az: f32,
    pub tilt: f32,
}

const MAX_TEMPORAL: usize = 512;
const MAX_SPATIAL: usize = 256;

impl Rig {
    /// World-space point on the oar centreline at distance `along` from the pin.
    pub fn point(&self, frame: Frame, side: f32, along: f32) -> [f32; 3] {
        let pin = [side * self.pin[0], self.pin[1], self.pin[2]];
        let (sa, ca) = frame.az.sin_cos();
        let (st, ct) = frame.tilt.sin_cos();
        let axis = [side * ca * ct, -st, sa * ct];
        let local = [
            pin[0] + axis[0] * along,
            pin[1] + axis[1] * along,
            pin[2] + axis[2] * along,
        ];
        let (sr, cr) = frame.trim[2].sin_cos();
        let (sp, cp) = frame.trim[1].sin_cos();
        let (sy, cy) = frame.pose.yaw.sin_cos();
        // roll (Z), then pitch (X), then yaw (Y); translate by (x, trim0, z).
        let r = [
            cr * local[0] - sr * local[1],
            sr * local[0] + cr * local[1],
            local[2],
        ];
        let p = [r[0], cp * r[1] - sp * r[2], sp * r[1] + cp * r[2]];
        [
            cy * p[0] + sy * p[2] + frame.pose.x,
            p[1] + frame.trim[0],
            -sy * p[0] + cy * p[2] + frame.pose.z,
        ]
    }

    /// Sweep the oar from `from` to `to`. Returns `0` if clear, else the first
    /// nonzero material from `probe(center, radius)`.
    pub fn sweep(
        &self,
        from: Frame,
        to: Frame,
        side: f32,
        mut probe: impl FnMut([f32; 3], f32) -> u8,
    ) -> u8 {
        if !self.usable(side) {
            return 0;
        }
        let res = self.shaft_radius.min(self.blade_radius);
        if !(res > 0. && res.is_finite()) {
            return 0;
        }
        let travel = self.travel_bound(from, to, side);
        if !travel.is_finite() {
            return 0;
        }
        if travel == 0. {
            return self.probe_pose(to, side, &mut probe);
        }
        let count = (travel / res).ceil().max(1.).min(MAX_TEMPORAL as f32) as usize;
        for i in 0..=count {
            let k = i as f32 / count as f32;
            let frame = mix(from, to, k);
            let hit = self.probe_pose(frame, side, &mut probe);
            if hit != 0 {
                return hit;
            }
        }
        0
    }

    fn usable(&self, side: f32) -> bool {
        side.is_finite()
            && side != 0.
            && self.length.is_finite()
            && self.blade_start.is_finite()
            && self.shaft_radius.is_finite()
            && self.blade_radius.is_finite()
            && self.pin.iter().all(|v| v.is_finite())
            && self.length >= 0.
            && self.blade_start >= 0.
            && self.shaft_radius >= 0.
            && self.blade_radius >= 0.
    }

    fn travel_bound(&self, from: Frame, to: Frame, side: f32) -> f32 {
        let translation =
            from.pose.distance([to.pose.x, to.pose.z]) + (to.trim[0] - from.trim[0]).abs();
        let hull = difference(to.pose.yaw, from.pose.yaw).abs()
            + (to.trim[1] - from.trim[1]).abs()
            + (to.trim[2] - from.trim[2]).abs();
        let blade = difference(to.az, from.az).abs() + (to.tilt - from.tilt).abs();
        translation
            + hull
                * (self.length
                    + self.pin[0].abs() * side.abs()
                    + self.pin[1].abs()
                    + self.pin[2].abs())
            + self.length * blade
    }

    fn probe_pose(
        &self,
        frame: Frame,
        side: f32,
        probe: &mut impl FnMut([f32; 3], f32) -> u8,
    ) -> u8 {
        let blade = self.blade_start.min(self.length);
        let pin = self.point(frame, side, 0.);
        let unit = self.point(frame, side, 1.);
        let at = |d: f32| std::array::from_fn(|i| pin[i] + (unit[i] - pin[i]) * d);
        let hit = self.probe_segment(at, 0., blade, self.shaft_radius, probe);
        if hit != 0 {
            return hit;
        }
        if self.length > blade {
            self.probe_segment(at, blade, self.length, self.blade_radius, probe)
        } else {
            0
        }
    }

    fn probe_segment(
        &self,
        at: impl Fn(f32) -> [f32; 3],
        a0: f32,
        a1: f32,
        radius: f32,
        probe: &mut impl FnMut([f32; 3], f32) -> u8,
    ) -> u8 {
        if !(radius > 0. && radius.is_finite()) {
            return 0;
        }
        let span = a1 - a0;
        if !(span.is_finite() && span >= 0.) {
            return 0;
        }
        let steps = if span == 0. {
            1
        } else {
            (span / radius).ceil().max(1.).min(MAX_SPATIAL as f32) as usize
        };
        for i in 0..=steps {
            let along = a0 + span * (i as f32 / steps as f32);
            let hit = probe(at(along), radius);
            if hit != 0 {
                return hit;
            }
        }
        0
    }
}

fn mix(a: Frame, b: Frame, k: f32) -> Frame {
    Frame {
        pose: a.pose.mix(b.pose, k),
        trim: [
            a.trim[0] + (b.trim[0] - a.trim[0]) * k,
            a.trim[1] + (b.trim[1] - a.trim[1]) * k,
            a.trim[2] + (b.trim[2] - a.trim[2]) * k,
        ],
        az: a.az + difference(b.az, a.az) * k,
        tilt: a.tilt + (b.tilt - a.tilt) * k,
    }
}

#[cfg(test)]
fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    (a[0] - b[0]).hypot(a[1] - b[1]).hypot(a[2] - b[2])
}

#[cfg(test)]
mod tests {
    use super::*;

    const RIG: Rig = Rig {
        pin: [0.5, 0.3, 0.],
        length: 2.,
        blade_start: 1.2,
        shaft_radius: 0.02,
        blade_radius: 0.08,
    };

    fn frame(x: f32, z: f32, yaw: f32, trim: [f32; 3], az: f32, tilt: f32) -> Frame {
        Frame {
            pose: Pose { x, z, yaw },
            trim,
            az,
            tilt,
        }
    }

    #[test]
    fn rotation_and_translation() {
        let zero = frame(0., 0., 0., [0.; 3], 0., 0.);
        // axis = [1,0,0]; along 1 → pin + axis = [1.5, 0.3, 0.]
        let p = RIG.point(zero, 1., 1.);
        assert!((p[0] - 1.5).abs() < 1e-5 && (p[1] - 0.3).abs() < 1e-5 && p[2].abs() < 1e-5);

        let moved = frame(10., 4., 0., [2., 0., 0.], 0., 0.);
        let q = RIG.point(moved, 1., 1.);
        assert!(
            (q[0] - 11.5).abs() < 1e-5 && (q[1] - 2.3).abs() < 1e-5 && (q[2] - 4.).abs() < 1e-5
        );

        // +90° yaw: (x,y,z) → (z,y,-x)
        let yawed = frame(0., 0., std::f32::consts::FRAC_PI_2, [0.; 3], 0., 0.);
        let r = RIG.point(yawed, 1., 1.);
        assert!(r[0].abs() < 1e-5 && (r[1] - 0.3).abs() < 1e-5 && (r[2] + 1.5).abs() < 1e-5);

        // Negative side mirrors pin.x; axis.x flips with side.
        let n = RIG.point(zero, -1., 1.);
        assert!((n[0] + 1.5).abs() < 1e-5 && (n[1] - 0.3).abs() < 1e-5 && n[2].abs() < 1e-5);

        // Tilt pitches the blade down in local Y.
        let tilted = frame(0., 0., 0., [0.; 3], 0., std::f32::consts::FRAC_PI_2);
        let t = RIG.point(tilted, 1., 1.);
        assert!((t[0] - 0.5).abs() < 1e-5 && (t[1] + 0.7).abs() < 1e-5 && t[2].abs() < 1e-5);
    }

    #[test]
    fn intermediate_collision() {
        let from = frame(0., 0., 0., [0.; 3], -0.6, 0.);
        let to = frame(0., 0., 0., [0.; 3], 0.6, 0.);
        // Obstacle only near az=0 at the tip; endpoints stay clear.
        let hit = RIG.sweep(from, to, 1., |p, r| {
            if (p[2]).abs() < 0.15 + r && p[0] > 1.8 {
                9
            } else {
                0
            }
        });
        assert_eq!(hit, 9);
        assert_eq!(RIG.sweep(from, from, 1., |_, _| 4), 4);
        let clear = RIG.sweep(from, to, 1., |p, _| if p[0] > 10. { 1 } else { 0 });
        assert_eq!(clear, 0);
    }

    #[test]
    fn narrow_shaft() {
        let thin = Rig {
            pin: [0., 0., 0.],
            length: 2.,
            blade_start: 1.,
            shaft_radius: 0.02,
            blade_radius: 0.12,
            ..RIG
        };
        let f = frame(0., 0., 0., [0.; 3], 0., 0.);
        // Point beside the shaft: outside shaft radius, inside blade radius.
        let beside = [0.5, 0.05, 0.];
        let clear = thin.sweep(f, f, 1., |c, r| if dist(c, beside) <= r { 3 } else { 0 });
        assert_eq!(clear, 0);
        // Closer point must register on the shaft.
        let near = [0.5, 0.01, 0.];
        let hit = thin.sweep(f, f, 1., |c, r| if dist(c, near) <= r { 3 } else { 0 });
        assert_eq!(hit, 3);
        // Blade section still uses the wider radius.
        let outboard = [1.5, 0.1, 0.];
        let blade = thin.sweep(f, f, 1., |c, r| if dist(c, outboard) <= r { 5 } else { 0 });
        assert_eq!(blade, 5);
    }
}
