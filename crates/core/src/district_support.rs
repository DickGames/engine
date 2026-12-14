use crate::World;

impl World {
    /// Flatten authored parent transforms once without constructing a second physics world.
    pub fn static_draws(source: &str) -> Result<String, String> {
        let mut scene = crate::Scene::parse(source)?;
        for e in &mut scene.entities {
            if e.body
                .as_ref()
                .is_some_and(|b| b.kind != crate::BodyKind::Fixed)
                || e.animator.is_some()
                || e.animation.is_some()
            {
                return Err(format!("{} belongs in the live simulation", e.id));
            }
            e.body = None;
        }
        let world = Self::from_scene(&scene)?;
        serde_json::to_string(&crate::Draws(&world, 1.)).map_err(|e| e.to_string())
    }

    /// Attach the fixed, solid geometry of an exported scene in world coordinates.
    /// Pages are transient. Install again after replacing or restoring a world.
    pub fn install_support(&mut self, key: &str, source: &str) -> Result<usize, String> {
        #[cfg(not(feature = "physics"))]
        {
            let _ = (key, source);
            Err("support pages require physics".into())
        }
        #[cfg(feature = "physics")]
        {
            if key.is_empty() || key.contains('/') {
                return Err("invalid support key".into());
            }
            if self.support_pages.contains_key(key) {
                return Err(format!("support already installed: {key}"));
            }
            let mut solids = Vec::new();
            for mut entity in crate::Scene::parse(source)?.entities {
                if !entity
                    .body
                    .as_ref()
                    .is_some_and(|b| b.kind == crate::BodyKind::Fixed && !b.sensor)
                {
                    continue;
                }
                entity.id = format!("@support/{key}/{}", entity.id);
                if self.names.contains_key(&entity.id) {
                    return Err(format!("occupied support id {}", entity.id));
                }
                solids.push(entity);
            }
            if solids.is_empty() {
                return Err(format!("no fixed solid bodies in {key}"));
            }
            // Roll back partial installation if backend validation rejects a body.
            let physics = self
                .physics
                .get_or_insert_with(|| crate::physics::Physics::new(self.gravity));
            let count = solids.len();
            let mut ids: Vec<String> = Vec::with_capacity(count);
            for entity in solids {
                if let Err(error) = physics.add(entity.body_input()) {
                    for id in ids {
                        physics.remove(&id)
                    }
                    physics.prune_removed_colliders();
                    return Err(error);
                }
                ids.push(entity.id);
            }
            self.support_pages.insert(key.to_owned(), ids);
            Ok(count)
        }
    }

    /// Release one page after the host has transferred support to another page.
    pub fn remove_support(&mut self, key: &str) -> bool {
        #[cfg(not(feature = "physics"))]
        {
            let _ = key;
            false
        }
        #[cfg(feature = "physics")]
        {
            let Some(physics) = &mut self.physics else {
                return false;
            };
            let Some(ids) = self.support_pages.remove(key) else {
                return false;
            };
            if let Some(hits) = &mut self.debug_sweeps {
                let removed: std::collections::HashSet<_> = ids.iter().collect();
                hits.retain(|hit| !removed.contains(&hit.a) && !removed.contains(&hit.b));
            }
            for id in ids {
                physics.remove(&id);
            }
            physics.prune_removed_colliders();
            if physics.counts().0 == 0 {
                self.physics = None;
            }
            true
        }
    }
}
