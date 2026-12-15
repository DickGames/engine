//! Fixed-step displacement craft. Local +Z bow, +X port, +Y up.
//! The host supplies water heights, load and steering. One stroke clock drives
//! both animation and impulses, independent of rendering and network cadence.
use super::Motor;

#[derive(Clone, Copy)]
pub struct Hull {
    pub mass_kg: f32,
    pub waterplane_m2: f32,
    /// Half separation of probes along X and Z, in metres.
    pub probes: [f32; 2],
    pub peak_newtons: f32,
    pub drag: f32,
    pub max_speed: [f32; 2],
}
#[derive(Default, Clone, Copy)]
pub struct Load {
    pub kg: f32,
    pub moment: [f32; 2],
}
impl Load {
    pub fn add(&mut self, kg: f32, seat: [f32; 2]) {
        if kg > 0. && kg.is_finite() && seat.iter().all(|v| v.is_finite()) {
            self.kg += kg;
            for (m, d) in self.moment.iter_mut().zip(seat) {
                *m += kg * d;
            }
        }
    }
}
#[derive(Default)]
pub struct Rowing {
    /// Waterline offset, rotation around X and rotation around Z.
    pub trim: [f32; 3],
    rate: [f32; 3],
    phase: f32,
    gradient: f32,
    effort: [f32; 2],
    /// Extension, then sweep and immersion for +X and -X blades.
    pub stroke: [f32; 5],
}
impl Rowing {
    /// Sample port, starboard, bow and stern. Linearised hydrostatic
    /// restoring forces and damped pitch/roll around the centre of flotation.
    pub fn float(&mut self, h: Hull, load: Load, dt: f32, water: [f32; 4]) {
        let [x, z] = h.probes;
        let [port, starboard, bow, stern] = water;
        self.gradient = (stern - bow) / (2. * z);
        let displaced = 1000. * h.waterplane_m2;
        let goal = [
            (port + starboard + bow + stern) * 0.25 - load.kg / displaced,
            ((stern - bow) * 0.5 + load.moment[1] / (displaced * z)) / z,
            ((port - starboard) * 0.5 - load.moment[0] / (displaced * x)) / x,
        ];
        let freq = (9.81 * displaced / (h.mass_kg + load.kg)).sqrt().min(13.);
        for (i, target) in goal.into_iter().enumerate() {
            let w = freq * [1., 0.72, 0.84][i];
            self.rate[i] += dt * (w * w * (target - self.trim[i]) - 1.55 * w * self.rate[i]);
            self.trim[i] += dt * self.rate[i];
        }
    }
    /// Stop driving immediately (e.g. anchor or brake).
    pub fn brake(&mut self) {
        self.effort = [0.; 2];
        self.phase = 0.;
    }
    /// Sample a shorter pull followed by a longer feathered recovery.
    /// Return normalised longitudinal force and turning couple.
    pub fn pull(&mut self, dt: f32, thrust: f32, steer: f32) -> [f32; 2] {
        let active = thrust.abs().max(steer.abs()).min(1.);
        // Complete a short catch even on a tap. A neutral command during
        // recovery lets the blades return without another power stroke.
        let finish = active <= 0.01
            && self.stroke[0] > 0.
            && self.phase < 0.28
            && (self.stroke[0] >= 0.98 || self.phase == 0.)
            && self.effort.iter().any(|e| e.abs() > 0.001);
        let extension = if finish || active > 0.01 { 1. } else { 0. };
        self.stroke[0] += (extension - self.stroke[0]).clamp(-dt * 2.4, dt * 4.);
        if self.stroke[0] <= 0. {
            self.phase = 0.;
            self.effort = [0.; 2];
            self.stroke = [0.; 5];
            return [0.; 2];
        }
        if self.stroke[0] >= 0.98 && extension > 0. {
            self.phase = (self.phase + dt * (0.65 + 0.26 * active)).fract();
        }
        let (sweep, dip) = if self.phase < 0.44 {
            let a = std::f32::consts::PI * self.phase / 0.44;
            (a.cos(), a.sin())
        } else {
            let a = std::f32::consts::PI * (self.phase - 0.44) / 0.56;
            (-a.cos(), -a.sin())
        };
        let mut force = [0.; 2];
        for (i, side) in [1., -1.].into_iter().enumerate() {
            let requested = if finish {
                self.effort[i]
            } else {
                (thrust - side * steer).clamp(-1., 1.)
            };
            self.effort[i] += (requested - self.effort[i]).clamp(-8. * dt, 8. * dt);
            let e = self.effort[i];
            self.stroke[1 + 2 * i] = sweep * e;
            self.stroke[2 + 2 * i] = dip * e.abs();
            // Only the immersed, moving blade produces useful thrust.
            force[i] = e * dip.max(0.).powi(2) * self.stroke[0].powi(2);
        }
        [0.5 * (force[0] + force[1]), 0.5 * (force[1] - force[0])]
    }
    /// Integrate surge and yaw before Motor::advance performs collision sweeps.
    pub fn propel(&self, m: &mut Motor, h: Hull, load: Load, dt: f32, force: [f32; 2]) {
        let mass = h.mass_kg + load.kg;
        let drag = h.drag * (1. + load.kg / (1000. * h.waterplane_m2) * 3.);
        let thrust = force[0] * h.peak_newtons;
        let incline = if m.speed.abs() > 0.1 {
            self.gradient * 9.81
        } else {
            0.
        };
        let resistance = drag * m.speed * (1. + 0.45 * m.speed.abs());
        m.speed += dt * ((thrust - resistance) / mass + incline);
        m.speed = m.speed.clamp(-h.max_speed[1], h.max_speed[0]);
        let torque = h.peak_newtons * force[1] * h.probes[0];
        let inertia = mass * h.probes[1].powi(2) * 0.38;
        m.angular = (m.angular + dt * (torque / inertia - 3.4 * m.angular)).clamp(-1.5, 1.5);
        if self.stroke[0] == 0. {
            m.speed -= m.speed.clamp(-dt * 0.65, dt * 0.65);
            m.angular -= m.angular.clamp(-dt, dt);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vehicle::Pose;
    const DT: f32 = 1. / 60.;
    const H: Hull = Hull {
        mass_kg: 100.,
        waterplane_m2: 2.,
        probes: [0.5, 1.2],
        peak_newtons: 2100.,
        drag: 80.,
        max_speed: [3.5, 1.5],
    };
    fn motor() -> Motor {
        Motor::stopped(Pose {
            x: 0.,
            z: 0.,
            yaw: 0.,
        })
    }
    #[test]
    fn loaded_trim_wave_and_inertia() {
        let mut load = Load::default();
        load.add(80., [0., -0.6]);
        let mut r = Rowing::default();
        for _ in 0..180 {
            r.float(H, load, DT, [0.; 4])
        }
        assert!((r.trim[0] + 0.04).abs() < 1e-4 && r.trim[1] < 0.);
        load.add(80., [0., 0.6]);
        for _ in 0..180 {
            r.float(H, load, DT, [0.04, -0.04, 0., 0.])
        }
        assert!((r.trim[0] + 0.08).abs() < 1e-4 && r.trim[1].abs() < 0.001 && r.trim[2] > 0.);
        let (mut light, mut heavy) = (motor(), motor());
        for _ in 0..20 {
            r.propel(&mut light, H, Load::default(), DT, [0.35, 0.2]);
            r.propel(&mut heavy, H, load, DT, [0.35, 0.2]);
        }
        assert!(light.speed > heavy.speed && light.angular > heavy.angular);
    }
    #[test]
    fn power_only_on_drive_and_opposed_blades_turn() {
        let mut r = Rowing::default();
        let mut peak = 0_f32;
        for _ in 0..150 {
            let f = r.pull(DT, 1., 0.);
            assert_eq!(f[1], 0.);
            if r.stroke[2] <= 0. {
                assert_eq!(f[0], 0.)
            }
            peak = peak.max(f[0]);
        }
        assert!(peak > 0.96);
        for _ in 0..90 {
            r.pull(DT, 0., 0.);
        }
        assert_eq!(r.stroke, [0.; 5]);
        assert!((0..70).any(|_| {
            let f = r.pull(DT, 0., 1.);
            f[0] == 0. && f[1] > 0.8
        }));
        r.brake();
        assert_eq!(r.pull(DT, 0., 0.), [0.; 2]);
    }
}
