use super::Physics;
use crate::{
    BodyKind, ColliderGeometry, DebugCollider, DebugContact, DebugContactPoint, DebugSweep,
    PhysicsDebugSnapshot,
};
use rapier3d::{parry::shape::TypedShape, prelude::*};

impl Physics {
    pub fn debug_snapshot(&self, sweeps: &[DebugSweep]) -> PhysicsDebugSnapshot {
        let mut snapshot = PhysicsDebugSnapshot {
            sweeps: sweeps.to_vec(),
            ..Default::default()
        };
        for (handle, collider) in self.colliders.iter() {
            let entity = &self.names[&handle];
            let body = &self.bodies[collider
                .parent()
                .expect("SDK colliders are attached to bodies")];
            let kind = if body.is_dynamic() {
                BodyKind::Dynamic
            } else if body.is_kinematic() {
                BodyKind::Kinematic
            } else {
                BodyKind::Fixed
            };
            // Body setters take effect before Rapier propagates them to its spatial index.
            let pose = body.position() * collider.position_wrt_parent().unwrap();
            let mut add_part =
                |part, pose: Isometry<Real>, shape: &dyn rapier3d::parry::shape::Shape| {
                    let geometry = match shape.as_typed_shape() {
                        TypedShape::Ball(ball) => ColliderGeometry::Sphere {
                            radius: ball.radius,
                        },
                        TypedShape::Cuboid(cuboid) => ColliderGeometry::Box {
                            size: (cuboid.half_extents * 2.).into(),
                        },
                        TypedShape::Capsule(capsule) => ColliderGeometry::Capsule {
                            radius: capsule.radius,
                            height: capsule.height() + 2. * capsule.radius,
                        },
                        TypedShape::ConvexPolyhedron(hull) => ColliderGeometry::ConvexHull {
                            vertices: hull.points().iter().map(|p| p.coords.into()).collect(),
                        },
                        TypedShape::TriMesh(mesh) => ColliderGeometry::TriangleMesh {
                            vertices: mesh.vertices().iter().map(|p| p.coords.into()).collect(),
                            triangles: mesh.indices().to_vec(),
                        },
                        _ => unreachable!("SDK collider geometry must be a supported shape"),
                    };
                    let q = pose.rotation.quaternion();
                    snapshot.colliders.push(DebugCollider {
                        entity: entity.clone(),
                        part,
                        body: kind,
                        collision_layers: collider.collision_groups().memberships.bits(),
                        collision_mask: collider.collision_groups().filter.bits(),
                        sensor: collider.is_sensor(),
                        position: pose.translation.vector.into(),
                        rotation: [q.i, q.j, q.k, q.w],
                        geometry,
                    });
                };
            match collider.shape().as_typed_shape() {
                TypedShape::Compound(compound) => {
                    for (part, (local, shape)) in compound.shapes().iter().enumerate() {
                        add_part(part, pose * local, shape.as_ref());
                    }
                }
                _ => add_part(0, pose, collider.shape()),
            }
        }
        snapshot
            .colliders
            .sort_by(|a, b| (&a.entity, a.part).cmp(&(&b.entity, b.part)));
        // Removed handles may still be present in the narrow phase until the next step.
        let endpoints = |h1: ColliderHandle, h2: ColliderHandle| {
            let a = self.names.get(&h1)?;
            let b = self.names.get(&h2)?;
            Some(if a <= b {
                (a.clone(), b.clone(), 1.)
            } else {
                (b.clone(), a.clone(), -1.)
            })
        };
        for pair in self
            .narrow
            .contact_pairs()
            .filter(|pair| pair.has_any_active_contact)
        {
            let Some((a, b, sign)) = endpoints(pair.collider1, pair.collider2) else {
                continue;
            };
            let points = pair
                .manifolds
                .iter()
                .flat_map(|manifold| {
                    let normal = (manifold.data.normal * sign).into();
                    manifold
                        .data
                        .solver_contacts
                        .iter()
                        .map(move |point| DebugContactPoint {
                            position: point.point.coords.into(),
                            normal,
                        })
                })
                .collect();
            snapshot.contacts.push(DebugContact {
                a,
                b,
                sensor: false,
                points,
            });
        }
        for (h1, h2, intersects) in self.narrow.intersection_pairs() {
            if intersects {
                if let Some((a, b, _)) = endpoints(h1, h2) {
                    snapshot.contacts.push(DebugContact {
                        a,
                        b,
                        sensor: true,
                        points: Vec::new(),
                    });
                }
            }
        }
        snapshot
            .contacts
            .sort_by(|a, b| (&a.a, &a.b).cmp(&(&b.a, &b.b)));
        snapshot
    }
}
