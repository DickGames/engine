use super::*;
impl Physics {
    /// Apply rolling resistance once after a fixed step, on a stationary floor
    /// with Y up. Deceleration is in m/s². Preserve bounce and do not wake sleepers.
    pub fn resist_rolling(&mut self, id: &str, deceleration: f32) -> bool {
        if !deceleration.is_finite() || deceleration <= 0. {
            return false;
        }
        let Ok(h) = self.dynamic_body_handle(id) else {
            return false;
        };
        let b = &self.bodies[h];
        if b.is_sleeping() || b.linvel().y.abs() > 0.08 {
            return false;
        }
        let Some(&c) = b.colliders().first() else {
            return false;
        };
        let Some(ball) = self.colliders[c].shape().as_ball() else {
            return false;
        };
        let supported = self.narrow.contact_pairs_with(c).any(|p| {
            let (other, sign) = if p.collider1 == c {
                (p.collider2, -1.)
            } else {
                (p.collider1, 1.)
            };
            self.colliders[other]
                .parent()
                .is_some_and(|k| self.bodies[k].is_fixed())
                && p.manifolds.iter().any(|m| {
                    m.data.normal.y * sign > 0.98 && m.points.iter().any(|q| q.data.impulse > 0.)
                })
        });
        if !supported {
            return false;
        }
        let b = &mut self.bodies[h];
        let mut v = *b.linvel();
        let w = *b.angvel();
        let speed = v.x.hypot(v.z).max(w.norm() * ball.radius);
        let k = if speed > 0. {
            (1. - deceleration * crate::DT / speed).max(0.)
        } else {
            0.
        };
        v.x *= k;
        v.z *= k;
        b.set_linvel(v, false);
        b.set_angvel(w * k, false);
        true
    }
}

#[test]
fn rolling_stops_on_floor_but_not_in_air() {
    let mut scene = Physics::new([0., -9.81, 0.]);
    for (id, sphere, position, scale) in [
        ("ground", false, [0., -0.5, 0.], [40., 1., 40.]),
        ("orb", true, [0., 1., 0.], [0.4; 3]),
    ] {
        let body = crate::Body {
            kind: if sphere {
                BodyKind::Dynamic
            } else {
                BodyKind::Fixed
            },
            character: None,
            collision_layers: u32::MAX,
            collision_mask: u32::MAX,
            colliders: None,
            sensor: false,
            restitution: 0.,
            friction: 0.6,
            velocity: [0.; 3],
            lock_rotation: false,
            ccd: true,
        };
        scene
            .add(BodyInput {
                id,
                body: &body,
                position,
                rotation: [0., 0., 0., 1.],
                scale,
                sphere,
            })
            .unwrap();
    }
    scene.set_velocity("orb", [3., 0., 0.]);
    assert!(!scene.resist_rolling("orb", 1.));
    let mut contacts = vec![];
    let mut supported = false;
    for _ in 0..300 {
        scene.step(&mut contacts);
        supported |= scene.resist_rolling("orb", 1.);
    }
    let state = scene.dynamic_body_state("orb").unwrap();
    assert!(supported && state.position[0] > 1. && state.position[0] < 7.);
    assert!(glam::Vec3::from(state.linear_velocity).length() < 0.01);
    assert!(glam::Vec3::from(state.angular_velocity).length() < 0.01);
}
