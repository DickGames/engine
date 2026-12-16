//! Fixed-tick per-oar controller. Hosts supply the rig and a material query:
//! 0 = open, 1 = fixed support, 2 = other solid (never push off a vessel).
use super::{
    Motor, Pose,
    effort::constrained,
    oar::{Frame, Rig},
};

#[derive(Clone, Copy)]
struct Blade {
    az: f32,
    tilt: f32,
    hold: f32,
    contact: u8,
    cooldown: f32,
    press: f32,
}
const REST: f32 = std::f32::consts::FRAC_PI_2 + 0.035;
impl Default for Blade {
    fn default() -> Self {
        Self {
            az: REST,
            tilt: 0.038,
            hold: 0.,
            contact: 0,
            cooldown: 0.,
            press: 0.,
        }
    }
}
#[derive(Default, Clone, Copy)]
pub struct Sculls {
    blades: [Blade; 2],
}
impl Sculls {
    /// Request a short backstroke on the free side when steering away
    /// from a folded blade. Feed this into Rowing::pull so the hand and
    /// impulse reverse together even while forward input remains held.
    pub fn commands(&self, thrust: f32, steer: f32) -> [f32; 2] {
        let jammed = self.blades.map(|b| b.hold > 0. || b.contact != 0);
        if thrust > 0.
            && ((jammed == [true, false] && steer < -0.35)
                || (jammed == [false, true] && steer > 0.35))
        {
            return [0., steer * 0.72];
        }
        [thrust, steer]
    }
    /// Extension and cycle samples followed by solved azimuth/tilt per side
    /// and two contact codes (3 denotes an active planted push).
    pub fn sample(&self, cycle: [f32; 5]) -> [f32; 11] {
        let [a, b] = self.blades;
        [
            cycle[0],
            cycle[1],
            cycle[2],
            cycle[3],
            cycle[4],
            a.az,
            a.tilt,
            b.az,
            b.tilt,
            a.contact as f32,
            b.contact as f32,
        ]
    }

    /// Resolve a candidate stroke before propulsion. Motion of the hull itself
    /// must subsequently be checked with clear_to, including during a tow.
    pub fn stroke(
        &mut self,
        rig: Rig,
        motor: &Motor,
        trim: [f32; 3],
        cycle: [f32; 5],
        force: [f32; 2],
        input: [f32; 2],
        dt: f32,
        mut probe: impl FnMut([f32; 3], f32) -> u8,
    ) -> [f32; 2] {
        let p = motor.pose;
        let [thrust, steer] = input;
        let mut wet = [0.; 2];
        let mut pushes = [false; 2];
        for (i, b) in self.blades.iter_mut().enumerate() {
            let side = if i == 0 { 1. } else { -1. };
            let start = Frame {
                pose: p,
                trim,
                az: b.az,
                tilt: b.tilt,
            };
            let request = thrust - side * steer;
            let extension = cycle[0];
            let sweep = cycle[1 + i * 2];
            let dip = cycle[2 + i * 2];
            let mut az = REST + (sweep * 0.60 - REST) * extension;
            // A short stroke still plants the blade. Use cycle phase, not
            // horizontal effort, for depth so fine steering stays possible.
            let depth = if dip > 0. {
                dip / sweep.hypot(dip).max(0.01)
            } else {
                dip
            };
            let mut tilt = 0.038 + (0.30 + 0.127 * depth) * extension;
            b.hold = (b.hold - dt).max(0.);
            b.cooldown = (b.cooldown - dt).max(0.);
            b.press = (b.press - dt).max(0.);
            let slow = motor.speed.abs() < 0.42 && motor.angular.abs() < 0.55;
            let seek = slow && request.abs() > 0.1 && b.cooldown == 0.;
            // Look along the predicted arc of the outside blade, including
            // its widest position on the dry recovery. Fold before a post.
            let mut lift = false;
            if extension > 0. && !slow {
                for j in 0..=6 {
                    let t = j as f32 * 0.095;
                    let yaw = p.yaw + motor.angular * t;
                    let [x, z] = Pose {
                        yaw: (p.yaw + yaw) * 0.5,
                        ..p
                    }
                    .local(0., motor.speed * t);
                    let future = Frame {
                        pose: Pose { x, z, yaw },
                        az: 0.,
                        tilt: 0.21,
                        ..start
                    };
                    let hit = |angle: f32, probe: &mut dyn FnMut([f32; 3], f32) -> u8| {
                        let f = Frame {
                            tilt: angle,
                            ..future
                        };
                        [0.5, 0.78, 1.]
                            .into_iter()
                            .any(|k| probe(rig.point(f, side, rig.length * k), 0.29) != 0)
                    };
                    if hit(0.21, &mut probe) || hit(0.46, &mut probe) {
                        if hit(-0.11, &mut probe) {
                            b.hold = 0.28;
                            break;
                        }
                        lift = true
                    }
                }
            }
            if lift {
                tilt = tilt.min(-0.08);
            }
            if b.hold > 0. && !seek {
                az = REST;
                tilt = 0.038;
            }
            // Limit hand speed on both sides independently.
            let next = Frame {
                az: b.az + (az - b.az).clamp(-dt * 6.4, dt * 6.4),
                tilt: b.tilt + (tilt - b.tilt).clamp(-dt * 2.6, dt * 2.6),
                ..start
            };
            // Hold the planted blade during the short press. A near miss
            // should never count as the initial contact.
            let next = if b.press > 0. && request.abs() > 0.1 {
                start
            } else {
                next
            };
            let hit = rig.sweep(start, next, side, &mut probe);
            b.contact = 0;
            if hit == 0 {
                b.az = next.az;
                b.tilt = next.tilt;
            } else {
                // Stop at the first contact, including on the recovery.
                let mut safe = start;
                let mut bound = next;
                for _ in 0..5 {
                    let mid = Frame {
                        az: (safe.az + bound.az) * 0.5,
                        tilt: (safe.tilt + bound.tilt) * 0.5,
                        ..start
                    };
                    if rig.sweep(safe, mid, side, &mut probe) == 0 {
                        safe = mid
                    } else {
                        bound = mid
                    }
                }
                b.az = safe.az;
                b.tilt = safe.tilt;
                b.contact = hit;
                if hit == 1 && seek && extension > 0.3 {
                    b.hold = 0.54;
                    b.cooldown = 0.95;
                    b.press = 0.18;
                }
                if b.press == 0. {
                    b.hold = 0.35
                }
            }
            // Sustain a brief push only while actually braced; never generate
            // a kick from a predicted obstacle, the sea boundary or a dry miss.
            if b.press > 0. && request.abs() > 0.1 {
                let f = Frame {
                    az: b.az,
                    tilt: b.tilt,
                    ..start
                };
                if rig.sweep(f, f, side, |p, r| probe(p, r + 0.035)) == 1 {
                    b.contact = 3;
                    pushes[i] = true;
                } else {
                    b.press = 0.
                }
            }
            if b.contact == 0 && b.hold == 0. && dip > 0. && (b.az - az).abs() < 0.08 {
                let tip = rig.point(
                    Frame {
                        az: b.az,
                        tilt: b.tilt,
                        ..start
                    },
                    side,
                    rig.length,
                );
                wet[i] = (-tip[1] / 0.065).clamp(0., 1.);
            }
        }
        let effort = constrained(force, wet, pushes, thrust, steer);
        // Follow through on the free side after a planted push. Keep the
        // opposite side light when backing towards a support.
        for i in 0..2 {
            if self.blades[i].cooldown > 0.41 && wet[i] == 0. && wet[1 - i] > 0. && thrust > 0. {
                let sign = if i == 0 { 1. } else { -1. };
                let free = (force[0] + sign * force[1]).max(0.) * wet[1 - i];
                let drive = (free - (effort[0] + sign * effort[1])).clamp(0., free * 0.52) * 0.5;
                return [effort[0] + drive, effort[1] + sign * drive];
            }
        }
        effort
    }

    /// Move with the hull, yielding to the obstacle before compromising
    /// clearance. When wedged, the host may still turn or back out.
    pub fn clear_to(
        &mut self,
        rig: Rig,
        from: Pose,
        to: Pose,
        trim: [f32; 3],
        dt: f32,
        mut probe: impl FnMut([f32; 3], f32) -> u8,
    ) -> bool {
        let mut next = self.blades;
        for (i, b) in next.iter_mut().enumerate() {
            let side = if i == 0 { 1. } else { -1. };
            let a = Frame {
                pose: from,
                trim,
                az: b.az,
                tilt: b.tilt,
            };
            let hit = rig.sweep(a, Frame { pose: to, ..a }, side, &mut probe);
            if hit == 0 {
                continue;
            }
            b.hold = 0.35;
            b.contact = hit;
            let mut found = false;
            for (da, dh) in [(1., 0.), (0., -1.), (-1., 0.), (1., -1.), (-1., -1.)] {
                let f = Frame {
                    pose: to,
                    az: (a.az + da * dt * 7.).clamp(-1.55, REST),
                    tilt: (a.tilt + dh * dt * 3.).max(-0.22),
                    ..a
                };
                if rig.sweep(a, f, side, &mut probe) == 0 {
                    b.az = f.az;
                    b.tilt = f.tilt;
                    found = true;
                    break;
                }
            }
            if !found {
                self.blades[i].hold = 0.35;
                self.blades[i].contact = hit;
                return false;
            }
        }
        self.blades = next;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const RIG: Rig = Rig {
        pin: [0.5, 0.56, -0.8],
        length: 1.8,
        blade_start: 1.4,
        shaft_radius: 0.04,
        blade_radius: 0.09,
    };
    const DT: f32 = 1. / 60.;
    fn motor() -> Motor {
        Motor::stopped(Pose {
            x: 0.,
            z: 0.,
            yaw: 0.,
        })
    }
    #[test]
    fn brace_only_on_command_against_fixed_support() {
        for material in [1, 2] {
            for input in [-1., 0., 1.] {
                let mut s = Sculls::default();
                let mut presses = 0;
                for _ in 0..55 {
                    let effort = s.stroke(
                        RIG,
                        &motor(),
                        [0.; 3],
                        [1., 0., 1., 0., 1.],
                        [0.; 2],
                        [input, 0.],
                        DT,
                        |p, r| if p[0].abs() + r >= 1.9 { material } else { 0 },
                    );
                    if effort[0] != 0. {
                        assert_eq!(s.sample([0.; 5])[9], 3.);
                        assert!(effort[0] * input > 0.);
                        presses += 1;
                    }
                }
                assert_eq!(presses > 0, material == 1 && input != 0.);
                assert!(presses <= 12)
            }
        }
    }
    #[test]
    fn steer_away_requests_a_reverse_stroke_on_the_free_side() {
        let mut s = Sculls::default();
        assert_eq!(s.commands(1., -1.), [1., -1.]);
        s.blades[0].hold = 0.2;
        assert_eq!(s.commands(1., -1.), [0., -0.72]);
        assert_eq!(s.commands(1., 0.), [1., 0.]);
        s.blades.swap(0, 1);
        assert_eq!(s.commands(1., 1.), [0., 0.72]);
    }

    #[test]
    fn independently_fold_lift_and_recover() {
        let mut m = motor();
        m.speed = 2.;
        let mut s = Sculls::default();
        for frame in 0..90 {
            s.stroke(
                RIG,
                &m,
                [0.; 3],
                [1., 0., 1., 0., 1.],
                [1., 0.],
                [1., 0.],
                DT,
                |[x, y, _], r| {
                    if frame < 30 && (x + r > 1.95 || (x - r < -1.95 && y - r < 0.13)) {
                        1
                    } else {
                        0
                    }
                },
            );
            let pose = s.sample([0.; 5]);
            if frame == 29 {
                assert!(pose[5] > 1.5 && pose[7].abs() < 0.01 && pose[8] < 0.)
            }
            if frame == 89 {
                assert!(pose[5].abs() < 0.01 && pose[6] > 0.4 && pose[8] > 0.4)
            }
        }
    }
}
