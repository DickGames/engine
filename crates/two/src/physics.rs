//! Reusable 2D rigid-body physics wrapper over Rapier2D 0.22 (native + wasm32).

pub use rapier2d::prelude;

use rapier2d::prelude::*;

/// Self-contained 2D physics world with direct access to bodies, colliders, and joints.
pub struct Physics {
    pub bodies: RigidBodySet,
    pub colliders: ColliderSet,
    pub joints: ImpulseJointSet,
    gravity: Vector<Real>,
    params: IntegrationParameters,
    pipeline: PhysicsPipeline,
    islands: IslandManager,
    broad_phase: BroadPhaseMultiSap,
    narrow_phase: NarrowPhase,
    multibody_joints: MultibodyJointSet,
    ccd: CCDSolver,
    query: QueryPipeline,
}

impl Physics {
    /// Create a new 2D physics world with vertical gravity `gravity_y`.
    pub fn new(gravity_y: f32) -> Self {
        Self {
            bodies: RigidBodySet::new(),
            colliders: ColliderSet::new(),
            joints: ImpulseJointSet::new(),
            gravity: Vector::new(0.0, gravity_y),
            params: IntegrationParameters::default(),
            pipeline: PhysicsPipeline::new(),
            islands: IslandManager::new(),
            broad_phase: BroadPhaseMultiSap::new(),
            narrow_phase: NarrowPhase::new(),
            multibody_joints: MultibodyJointSet::new(),
            ccd: CCDSolver::new(),
            query: QueryPipeline::new(),
        }
    }

    /// Insert a rigid body with an attached collider and return its handle.
    pub fn add(&mut self, body: RigidBodyBuilder, shape: ColliderBuilder) -> RigidBodyHandle {
        let handle = self.bodies.insert(body.build());
        self.colliders
            .insert_with_parent(shape.build(), handle, &mut self.bodies);
        handle
    }

    /// Remove a rigid body along with its attached colliders and connected joints.
    pub fn remove(&mut self, handle: RigidBodyHandle) -> bool {
        self.bodies
            .remove(
                handle,
                &mut self.islands,
                &mut self.colliders,
                &mut self.joints,
                &mut self.multibody_joints,
                true,
            )
            .is_some()
    }

    /// Advance the simulation by one fixed step `dt` (in seconds) and refresh the query pipeline.
    pub fn step(&mut self, dt: f32) {
        if !dt.is_finite() || dt <= 0.0 {
            return;
        }
        self.params.dt = dt;
        self.pipeline.step(
            &self.gravity,
            &self.params,
            &mut self.islands,
            &mut self.broad_phase,
            &mut self.narrow_phase,
            &mut self.bodies,
            &mut self.colliders,
            &mut self.joints,
            &mut self.multibody_joints,
            &mut self.ccd,
            Some(&mut self.query),
            &(),
            &(),
        );
    }

    /// Active solid contact pairs as `(body1, body2)` handles from the latest step.
    pub fn contacts(&self) -> Vec<(RigidBodyHandle, RigidBodyHandle)> {
        self.narrow_phase
            .contact_pairs()
            .filter(|pair| pair.has_any_active_contact)
            .filter_map(|pair| self.body_pair(pair.collider1, pair.collider2))
            .collect()
    }

    /// Active sensor intersection pairs as `(body1, body2)` handles from the latest step.
    pub fn sensors(&self) -> Vec<(RigidBodyHandle, RigidBodyHandle)> {
        self.narrow_phase
            .intersection_pairs()
            .filter(|&(_, _, intersecting)| intersecting)
            .filter_map(|(c1, c2, _)| self.body_pair(c1, c2))
            .collect()
    }

    /// Connect two rigid bodies with a revolute (hinge) joint at their local anchors.
    pub fn revolute_joint(
        &mut self,
        body1: RigidBodyHandle,
        body2: RigidBodyHandle,
        anchor1: [f32; 2],
        anchor2: [f32; 2],
    ) -> ImpulseJointHandle {
        let joint = RevoluteJointBuilder::new()
            .local_anchor1(Point::new(anchor1[0], anchor1[1]))
            .local_anchor2(Point::new(anchor2[0], anchor2[1]))
            .build();
        self.joints.insert(body1, body2, joint, true)
    }

    /// Access the spatial query pipeline updated by [`Physics::step`].
    pub fn query(&self) -> &QueryPipeline {
        &self.query
    }

    /// Read a body's world-space translation `[x, y]`.
    pub fn position(&self, handle: RigidBodyHandle) -> Option<[f32; 2]> {
        self.bodies.get(handle).map(|b| {
            let t = b.translation();
            [t.x, t.y]
        })
    }

    /// Read a body's linear velocity `[vx, vy]`.
    pub fn velocity(&self, handle: RigidBodyHandle) -> Option<[f32; 2]> {
        self.bodies.get(handle).map(|b| {
            let v = b.linvel();
            [v.x, v.y]
        })
    }

    /// Apply a linear impulse `[ix, iy]` to a body, waking it up.
    pub fn apply_impulse(&mut self, handle: RigidBodyHandle, impulse: [f32; 2]) -> bool {
        if let Some(body) = self.bodies.get_mut(handle) {
            body.apply_impulse(Vector::new(impulse[0], impulse[1]), true);
            true
        } else {
            false
        }
    }

    fn body_pair(
        &self,
        c1: ColliderHandle,
        c2: ColliderHandle,
    ) -> Option<(RigidBodyHandle, RigidBodyHandle)> {
        let b1 = self.colliders.get(c1)?.parent()?;
        let b2 = self.colliders.get(c2)?.parent()?;
        Some((b1, b2))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DT;

    fn has_pair(
        pairs: &[(RigidBodyHandle, RigidBodyHandle)],
        a: RigidBodyHandle,
        b: RigidBodyHandle,
    ) -> bool {
        pairs
            .iter()
            .any(|&(x, y)| (x == a && y == b) || (x == b && y == a))
    }

    #[test]
    fn body_falls_and_rests_on_floor_with_contact_and_query() {
        let mut world = Physics::new(-9.81);
        let floor = world.add(
            RigidBodyBuilder::fixed().translation(vector![0.0, 0.0]),
            ColliderBuilder::cuboid(10.0, 0.5),
        );
        let ball = world.add(
            RigidBodyBuilder::dynamic().translation(vector![0.0, 5.0]),
            ColliderBuilder::ball(0.5),
        );

        for _ in 0..180 {
            world.step(DT);
        }

        let pos = world.position(ball).unwrap();
        let vel = world.velocity(ball).unwrap();
        assert!(
            (pos[1] - 1.0).abs() < 0.05,
            "expected rest near y=1, got {pos:?}"
        );
        assert!(
            vel[1].abs() < 0.05,
            "expected settled velocity, got {vel:?}"
        );
        assert!(has_pair(&world.contacts(), ball, floor));

        let ray = Ray::new(Point::new(0.0, 10.0), Vector::new(0.0, -1.0));
        let hit = world.query().cast_ray(
            &world.bodies,
            &world.colliders,
            &ray,
            20.0,
            true,
            QueryFilter::default(),
        );
        assert!(
            hit.is_some(),
            "query pipeline should reflect stepped colliders"
        );
    }

    #[test]
    fn impulse_accelerates_dynamic_body() {
        let mut world = Physics::new(0.0);
        let body = world.add(
            RigidBodyBuilder::dynamic().translation(vector![0.0, 0.0]),
            ColliderBuilder::ball(0.5),
        );

        assert!(world.apply_impulse(body, [5.0, 0.0]));
        for _ in 0..30 {
            world.step(DT);
        }

        let pos = world.position(body).unwrap();
        let vel = world.velocity(body).unwrap();
        assert!(pos[0] > 0.5, "expected positive x travel, got {pos:?}");
        assert!(vel[0] > 0.0, "expected positive x velocity, got {vel:?}");
        assert!(pos[1].abs() < 1e-4);
    }

    #[test]
    fn sensor_detects_overlap_without_blocking() {
        let mut world = Physics::new(0.0);
        let sensor = world.add(
            RigidBodyBuilder::fixed().translation(vector![2.0, 0.0]),
            ColliderBuilder::cuboid(0.5, 0.5).sensor(true),
        );
        let mover = world.add(
            RigidBodyBuilder::dynamic()
                .translation(vector![0.0, 0.0])
                .linvel(vector![6.0, 0.0]),
            ColliderBuilder::ball(0.25),
        );

        let mut saw_sensor = false;
        for _ in 0..60 {
            world.step(DT);
            assert!(world.contacts().is_empty());
            if has_pair(&world.sensors(), mover, sensor) {
                saw_sensor = true;
            }
        }

        assert!(saw_sensor, "expected sensor overlap while passing through");
        let pos = world.position(mover).unwrap();
        assert!(pos[0] > 4.0, "sensor must not block mover, got {pos:?}");
        assert!(
            world.sensors().is_empty(),
            "sensor overlap should clear after exit"
        );
    }

    #[test]
    fn revolute_joint_constrains_pendulum() {
        let mut world = Physics::new(-9.81);
        let pivot = world.add(
            RigidBodyBuilder::fixed().translation(vector![0.0, 5.0]),
            ColliderBuilder::ball(0.1).sensor(true),
        );
        let bob = world.add(
            RigidBodyBuilder::dynamic().translation(vector![2.0, 5.0]),
            ColliderBuilder::ball(0.25),
        );
        world.revolute_joint(pivot, bob, [0.0, 0.0], [-2.0, 0.0]);

        for _ in 0..60 {
            world.step(DT);
        }

        let pos = world.position(bob).unwrap();
        let dist = ((pos[0]).powi(2) + (pos[1] - 5.0).powi(2)).sqrt();
        assert!(
            pos[1] < 4.5,
            "pendulum bob should swing downward, got {pos:?}"
        );
        assert!(
            (dist - 2.0).abs() < 0.1,
            "revolute joint should hold radius ~2.0, got {dist}"
        );
    }

    #[test]
    fn ccd_prevents_high_speed_tunneling() {
        let mut world = Physics::new(0.0);
        let _wall = world.add(
            RigidBodyBuilder::fixed().translation(vector![2.0, 0.0]),
            ColliderBuilder::cuboid(0.05, 5.0),
        );
        let bullet = world.add(
            RigidBodyBuilder::dynamic()
                .translation(vector![0.0, 0.0])
                .linvel(vector![300.0, 0.0])
                .ccd_enabled(true),
            ColliderBuilder::ball(0.1),
        );

        for _ in 0..10 {
            world.step(DT);
        }

        let pos = world.position(bullet).unwrap();
        assert!(
            pos[0] < 2.0,
            "CCD bullet should not tunnel past wall, got {pos:?}"
        );
    }

    #[test]
    fn remove_deletes_body_colliders_and_joints() {
        let mut world = Physics::new(-9.81);
        let a = world.add(
            RigidBodyBuilder::fixed().translation(vector![0.0, 0.0]),
            ColliderBuilder::ball(0.5),
        );
        let b = world.add(
            RigidBodyBuilder::dynamic().translation(vector![0.0, -2.0]),
            ColliderBuilder::ball(0.5),
        );
        let joint = world.revolute_joint(a, b, [0.0, 0.0], [0.0, 2.0]);

        assert_eq!(world.bodies.len(), 2);
        assert_eq!(world.colliders.len(), 2);
        assert_eq!(world.joints.len(), 1);

        assert!(world.remove(b));
        assert!(!world.remove(b));
        assert_eq!(world.bodies.len(), 1);
        assert_eq!(world.colliders.len(), 1);
        assert_eq!(world.joints.len(), 0);
        assert!(world.joints.get(joint).is_none());
        assert!(world.position(b).is_none());

        world.step(DT);
    }
}
