use crate::{Camera, SlotKey, World, V3};
use glam::Vec3;

pub(crate) struct FollowCamera {
    actor: SlotKey,
    eye_offset: Vec3,
    target_offset: Vec3,
    #[cfg(feature = "physics")]
    probe: Option<(f32, u32)>,
}

impl FollowCamera {
    fn apply(&self, world: &World, camera: &mut Camera, alpha: f32) {
        let Some(actor) = world.entities.get(self.actor) else {
            return;
        };
        let position = Vec3::from(world.draw_entity(actor, alpha).position);
        camera.eye = (position + self.eye_offset).into();
        camera.target = (position + self.target_offset).into();
        #[cfg(feature = "physics")]
        if let (Some((radius, layers)), Some(physics)) = (self.probe, &world.physics) {
            let arm = self.eye_offset - self.target_offset;
            let length = arm.length();
            let direction = arm / length;
            let pivot = Vec3::from(camera.target);
            let distance = physics.camera_clearance(
                world.previous.keys().map(|key|world.entities[*key].id.as_str()),
                |id| {
                    let key = *world.names.get(id)?;
                    let previous=world.previous.get(&key)?;
                    let current=crate::Pose::of(&world.entities[key]);
                    let pose=if alpha>=1. {current} else {previous.blend(current,alpha)};
                    Some((pose.position,pose.rotation))
                },
                alpha,
                &actor.id,
                pivot.into(),
                direction.into(),
                length,
                radius,
                layers,
            );
            camera.eye = (pivot + direction * distance).into();
            // If the pivot touches a wall, retain the view direction even at zero arm length.
            if distance < 0.001 {
                camera.target = (pivot - direction * (0.001 - distance)).into();
            }
        }
    }
}

impl World {
    /// Track the entity for this fixed update with world-space offsets.
    /// Presentation samples the same interpolated world transform as the mesh.
    pub fn follow_camera(&mut self, id: &str, eye_offset: V3, target_offset: V3) -> bool {
        let Some(follow) = self.camera_setup(id, eye_offset, target_offset) else {
            return false;
        };
        self.track(follow);
        true
    }

    fn camera_setup(&self, id: &str, eye_offset: V3, target_offset: V3) -> Option<FollowCamera> {
        let Some(&actor) = self.names.get(id) else {
            return None;
        };
        if !eye_offset
            .iter()
            .chain(&target_offset)
            .all(|v| v.is_finite())
        {
            return None;
        }
        Some(FollowCamera {
            actor,
            eye_offset: eye_offset.into(),
            target_offset: target_offset.into(),
            #[cfg(feature = "physics")]
            probe: None,
        })
    }

    fn track(&mut self, follow: FollowCamera) {
        self.follow_camera = Some(follow);
        self.camera = self.presentation_camera(1.);
    }

    /// Sweep a sphere from the focus to the desired eye against solid colliders on the
    /// specified layers. The tracked body is excluded. All poses use the frame's alpha.
    #[cfg(feature = "physics")]
    pub fn follow_camera_collision(
        &mut self,
        id: &str,
        eye_offset: V3,
        target_offset: V3,
        radius: f32,
        layers: u32,
    ) -> bool {
        let arm_length = Vec3::from(eye_offset).distance(Vec3::from(target_offset));
        if !radius.is_finite() || radius <= 0. || !arm_length.is_finite() || arm_length < 0.001 {
            return false;
        }
        let Some(mut follow) = self.camera_setup(id, eye_offset, target_offset) else {
            return false;
        };
        follow.probe = Some((radius, layers));
        self.track(follow);
        true
    }

    /// Sample the camera for a host renderer at the same interpolation fraction as its actors.
    pub fn presentation_camera(&self, alpha: f32) -> Camera {
        let mut camera = self.camera.clone();
        if let Some(follow) = &self.follow_camera {
            follow.apply(self, &mut camera, alpha);
        }
        camera
    }
}
