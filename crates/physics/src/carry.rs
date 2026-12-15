//! Held-body follow and throw. Array math only; uses crate `DT`.

use crate::DT;

/// Spring stiffness (N/m). Critical damping uses ω = √(k / mass).
const STIFFNESS: f32 = 144.;
/// Follow speed cap (m/s).
const MAX_SPEED: f32 = 20.;
/// Throw launch speed (m/s), capped at 16 N s for heavy bodies.
const THROW_SPEED: f32 = 8.;

fn finite3(v: [f32; 3]) -> bool {
    v.iter().all(|x| x.is_finite())
}

fn len(v: [f32; 3]) -> f32 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn scale(v: [f32; 3], s: f32) -> [f32; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}

fn normalize(v: [f32; 3]) -> Option<[f32; 3]> {
    let n = len(v);
    (n.is_finite() && n > 1e-8).then(|| scale(v, 1. / n))
}

/// Critically damped velocity step toward `target`. Speed bounded in m/s.
pub fn follow(
    position: [f32; 3],
    velocity: [f32; 3],
    target: [f32; 3],
    mass: f32,
) -> Option<[f32; 3]> {
    if !finite3(position)
        || !finite3(velocity)
        || !finite3(target)
        || !mass.is_finite()
        || mass <= 0.
    {
        return None;
    }
    let omega = (STIFFNESS / mass).sqrt();
    if !omega.is_finite() {
        return None;
    }
    let mut next = [0.; 3];
    for i in 0..3 {
        let accel = omega * omega * (target[i] - position[i]) - 2. * omega * velocity[i];
        next[i] = velocity[i] + accel * DT;
    }
    if !finite3(next) {
        return None;
    }
    let speed = len(next);
    if speed > MAX_SPEED {
        next = scale(next, MAX_SPEED / speed);
    }
    finite3(next).then_some(next)
}

/// Bounded grip drive for a controller with frequent changes of direction.
/// The body remains dynamic so the collision solver can stop it at walls.
pub fn grip_velocity(
    position: [f32; 3],
    velocity: [f32; 3],
    target: [f32; 3],
    mass: f32,
) -> Option<[f32; 3]> {
    if !finite3(position)
        || !finite3(velocity)
        || !finite3(target)
        || !mass.is_finite()
        || mass <= 0.
    {
        return None;
    }
    // Implicit Euler keeps the critically damped drive stable at large stiffness.
    let omega = 55. / mass.sqrt().clamp(1., 1.7);
    let denominator = (1. + omega * DT).powi(2);
    let mut v = std::array::from_fn(|i| {
        let x = position[i] - target[i];
        (velocity[i] - omega * omega * x * DT) / denominator
    });
    let speed = len(v);
    if !speed.is_finite() {
        return None;
    }
    if speed > MAX_SPEED {
        v = scale(v, MAX_SPEED / speed)
    }
    Some(v)
}

#[test]
fn grip_settles_after_reversal_without_overshoot() {
    for m in [0.35, 4.] {
        let mut x = [0., 0., 0.];
        let mut v = x;
        for g in [0.5, -0.5] {
            for _ in 0..18 {
                v = grip_velocity(x, v, [g, 0., 0.], m).unwrap();
                x[0] += v[0] * DT;
                assert!(x[0].abs() <= 0.501);
            }
            assert!((g - x[0]).abs() < 0.01);
        }
    }
}

/// Maximum speed (m/s), impulse (N s) and elevation (radians).
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ThrowLimits {
    pub speed: f32,
    pub impulse: f32,
    pub pitch: f32,
}

impl ThrowLimits {
    pub fn speed_for(self, mass: f32) -> Option<f32> {
        if ![mass, self.speed, self.impulse]
            .into_iter()
            .all(|v| v.is_finite() && v > 0.)
            || !(-0.35..=1.2).contains(&self.pitch)
        {
            return None;
        }
        Some(self.speed.min(self.impulse / mass))
    }
    pub fn launch(self, mass: f32, yaw: f32, pitch: f32, power: f32) -> Option<[f32; 3]> {
        let speed = self.speed_for(mass)?;
        if !yaw.is_finite()
            || !(-0.35..=self.pitch).contains(&pitch)
            || !(0.1..=1.).contains(&power)
        {
            return None;
        }
        let (s, c) = pitch.sin_cos();
        let result = scale([yaw.sin() * c, s, yaw.cos() * c], mass * speed * power);
        finite3(result).then_some(result)
    }
}

/// Full power along a normalized direction for a standard throw.
pub fn throw_impulse(direction: [f32; 3], mass: f32) -> Option<[f32; 3]> {
    let speed = ThrowLimits {
        speed: THROW_SPEED,
        impulse: 16.,
        pitch: 1.2,
    }
    .speed_for(mass)?;
    let impulse = scale(normalize(direction)?, mass * speed);
    finite3(impulse).then_some(impulse)
}

#[test]
fn limits_cap_effort_and_elevation() {
    let profile = ThrowLimits {
        speed: 3.6,
        impulse: 9.,
        pitch: -0.08,
    };
    assert_eq!(profile.speed_for(2.), Some(3.6));
    assert_eq!(profile.speed_for(4.), Some(2.25));
    assert!(profile.launch(2., 0., 0., 1.).is_none());
    assert!(profile.launch(2., 0., -0.08, 1.1).is_none());
    let v = profile.launch(4., 0., -0.08, 0.5).unwrap();
    assert!(v[1] < 0. && (len(v) - 4.5).abs() < 1e-5);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follow_moves_toward_target_and_rejects_bad_input() {
        let v = follow([0., 0., 0.], [0., 0., 0.], [1., 0., 0.], 1.).unwrap();
        assert!(v[0] > 0. && v[1].abs() < 1e-6 && v[2].abs() < 1e-6);
        assert!(follow([0., 0., 0.], [0., 0., 0.], [1., 0., 0.], 0.).is_none());
        assert!(follow([f32::NAN, 0., 0.], [0., 0., 0.], [1., 0., 0.], 1.).is_none());
    }

    #[test]
    fn follow_caps_speed() {
        let v = follow([0., 0., 0.], [0., 0., 0.], [1e3, 0., 0.], 0.05).unwrap();
        assert!((len(v) - MAX_SPEED).abs() < 1e-3);
    }

    #[test]
    fn throw_normalizes_and_scales_with_mass() {
        let a = throw_impulse([2., 0., 0.], 1.).unwrap();
        let b = throw_impulse([4., 0., 0.], 2.).unwrap();
        assert!((a[0] - THROW_SPEED).abs() < 1e-5);
        assert!((b[0] - 2. * THROW_SPEED).abs() < 1e-5);
        assert_eq!(throw_impulse([1., 0., 0.], 8.).unwrap()[0], 16.);
        assert!(throw_impulse([0., 0., 0.], 1.).is_none());
        assert!(throw_impulse([1., 0., 0.], f32::INFINITY).is_none());
    }
}
