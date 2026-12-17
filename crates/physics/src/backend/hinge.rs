use super::*;

/// Local-space revolute door hinge with angle limits and a position motor.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hinge {
    pub parent_anchor: V3,
    pub child_anchor: V3,
    /// Shared local hinge axis on both bodies. Must be finite and non-zero.
    pub axis: V3,
    /// Inclusive `[min, max]` rotation limits in radians along `axis`.
    pub limits: [f32; 2],
    /// Motor angle target in radians.
    pub motor_target: f32,
    /// Maximum motor torque.
    pub motor_max_force: f32,
}

const MOTOR_STIFFNESS: f32 = 50.;
const MOTOR_DAMPING: f32 = 10.;

impl Hinge {
    fn axis_unit(self) -> Result<UnitVector<Real>, String> {
        if !self
            .parent_anchor
            .iter()
            .chain(&self.child_anchor)
            .chain(&self.axis)
            .chain(&self.limits)
            .chain(&[self.motor_target, self.motor_max_force])
            .all(|v| v.is_finite())
            || self.limits[0] > self.limits[1]
            || self.motor_max_force <= 0.
        {
            return Err("invalid hinge".into());
        }
        UnitVector::try_new(self.axis.into(), 1e-5).ok_or_else(|| "invalid hinge".into())
    }
}

impl Physics {
    /// Motorized revolute joint. Child must be dynamic. Contacts between the pair are off.
    pub fn hinge(
        &mut self,
        parent: &str,
        child: &str,
        config: Hinge,
    ) -> Result<Constraint, String> {
        let axis = config.axis_unit()?;
        let a = *self.by_name.get(parent).ok_or("missing parent")?;
        let b = self.dynamic_body_handle(child)?;
        if a == b {
            return Err("self constraint".into());
        }
        let joint = RevoluteJointBuilder::new(axis)
            .local_anchor1(config.parent_anchor.into())
            .local_anchor2(config.child_anchor.into())
            .limits(config.limits)
            .motor_position(config.motor_target, MOTOR_STIFFNESS, MOTOR_DAMPING)
            .motor_max_force(config.motor_max_force)
            .contacts_enabled(false);
        Ok(Constraint(self.impulse.insert(a, b, joint, true)))
    }

    /// Retarget an existing hinge motor. Rejects missing, stale, or non-hinge constraints.
    pub fn set_hinge_target(&mut self, c: Constraint, target: f32) -> Result<(), String> {
        if !target.is_finite() {
            return Err("invalid hinge target".into());
        }
        let (b1, b2) = {
            let joint = self.impulse.get_mut(c.0).ok_or("missing constraint")?;
            let Some(revolute) = joint.data.as_revolute_mut() else {
                return Err("expected hinge constraint".into());
            };
            let max_force = revolute
                .motor()
                .map(|m| m.max_force)
                .unwrap_or(Real::MAX);
            revolute.set_motor_position(target, MOTOR_STIFFNESS, MOTOR_DAMPING);
            revolute.set_motor_max_force(max_force);
            (joint.body1, joint.body2)
        };
        for h in [b1, b2] {
            if let Some(body) = self.bodies.get_mut(h) {
                body.wake_up(true);
            }
        }
        Ok(())
    }
}
