use crate::{Entity, EntityKey, World, V3};
use glam::{Quat, Vec3};
use serde_json::Value;
use std::collections::HashSet;

/// World-space placement for an authored runtime template. Uniform scaling
/// preserves rotated child transforms and the root-only physics contract.
#[derive(Clone, Copy, Debug)]
pub struct PrefabPose {
    pub position: V3,
    pub rotation: [f32; 4],
    pub scale: f32,
}
impl Default for PrefabPose {
    fn default() -> Self {
        Self {
            position: [0.; 3],
            rotation: [0., 0., 0., 1.],
            scale: 1.,
        }
    }
}

/// Owned entity handles stay generation-safe across removals and level changes.
#[derive(Debug)]
pub struct PrefabInstance {
    pub entities: Vec<EntityKey>,
}

pub(crate) fn validate_namespace(namespace: &str) -> Result<(), String> {
    if namespace.trim().is_empty() || namespace.contains('/') {
        Err("Prefab namespace must be one nonempty ID segment".into())
    } else {
        Ok(())
    }
}

pub(crate) fn validate_pose(pose: PrefabPose) -> Result<(Quat, f32), String> {
    let rotation = Quat::from_array(pose.rotation);
    if !rotation.is_finite()
        || (rotation.length_squared() - 1.).abs() > 0.002
        || !pose.scale.is_finite()
        || pose.scale <= 0.
        || !Vec3::from(pose.position).is_finite()
    {
        return Err("Invalid prefab placement".into());
    }
    Ok((rotation, pose.scale))
}

pub(crate) fn resolve_refs(
    value: &mut Value,
    namespace: &str,
    ids: &HashSet<&str>,
) -> Result<(), String> {
    match value {
        Value::Object(map) if map.contains_key("$entity") => {
            let target = map["$entity"]
                .as_str()
                .ok_or("Malformed prefab entity reference")?;
            if map.len() != 1 || !ids.contains(target) {
                return Err(format!("Invalid prefab entity reference {target}"));
            }
            *value = Value::String(format!("{namespace}/{target}"));
        }
        Value::Object(map) => {
            for child in map.values_mut() {
                resolve_refs(child, namespace, ids)?;
            }
        }
        Value::Array(array) => {
            for child in array {
                resolve_refs(child, namespace, ids)?;
            }
        }
        _ => (),
    }
    Ok(())
}

/// Scope authored entities to a namespace, apply root placement, and rewrite in-batch references.
pub(crate) fn prepare_entities_for_namespace(
    source: &[Entity],
    namespace: &str,
    pose: PrefabPose,
    occupied_id: impl Fn(&str) -> bool,
    external_parent: Option<&dyn Fn(&str) -> bool>,
) -> Result<Vec<Entity>, String> {
    validate_namespace(namespace)?;
    let (rotation, scale) = validate_pose(pose)?;
    let ids: HashSet<&str> = source.iter().map(|e| e.id.as_str()).collect();
    let mut prepared = Vec::with_capacity(source.len());
    for authored in source.iter() {
        let mut entity = authored.clone();
        entity.id = format!("{namespace}/{}", entity.id);
        if occupied_id(&entity.id) {
            return Err(format!("Duplicate entity {}", entity.id));
        }
        if let Some(parent) = entity.parent.as_mut() {
            if ids.contains(parent.as_str()) {
                *parent = format!("{namespace}/{parent}");
            } else if let Some(exists) = external_parent {
                if !exists(parent) {
                    return Err(format!("missing parent {parent}"));
                }
            } else {
                return Err(format!(
                    "{}: parent {parent} is outside the batch",
                    entity.id
                ));
            }
        } else {
            entity.position = (Vec3::from(pose.position)
                + rotation * (Vec3::from(entity.position) * scale))
                .into();
            entity.rotation = (rotation * Quat::from_array(entity.rotation))
                .normalize()
                .to_array();
            entity.scale = (Vec3::from(entity.scale) * scale).into();
            if let Some(body) = entity.body.as_mut() {
                if let Some(parts) = &mut body.colliders {
                    for part in parts {
                        part.scale_by(scale);
                    }
                }
                body.velocity = (rotation * Vec3::from(body.velocity)).into();
            }
        }
        for value in entity.components.values_mut() {
            resolve_refs(value, namespace, &ids)?;
        }
        #[cfg(not(feature = "physics"))]
        if entity.body.is_some() {
            return Err(format!("{}: prefab needs the physics feature", entity.id));
        }
        entity.validate()?;
        prepared.push(entity);
    }
    Ok(prepared)
}

impl World {
    /// Insert prepared entities or roll back every handle on failure.
    pub(crate) fn insert_prepared(
        &mut self,
        prepared: Vec<Entity>,
    ) -> Result<PrefabInstance, String> {
        let mut instance = PrefabInstance {
            entities: Vec::with_capacity(prepared.len()),
        };
        for entity in prepared {
            match self.insert(entity) {
                Ok(key) => instance.entities.push(key),
                Err(error) => {
                    self.remove_instance(instance);
                    return Err(error);
                }
            }
        }
        Ok(instance)
    }

    /// Instantiate every entity or leave the world unchanged. Local IDs become
    /// namespace/local-id, including references within custom component values.
    pub fn instantiate(
        &mut self,
        template: &str,
        namespace: &str,
        pose: PrefabPose,
    ) -> Result<PrefabInstance, String> {
        let source = self
            .prefab_library
            .get(template)
            .ok_or_else(|| format!("Unknown prefab {template}"))?;
        let prepared = prepare_entities_for_namespace(
            source,
            namespace,
            pose,
            |id| self.key(id).is_some(),
            None,
        )?;
        self.insert_prepared(prepared)
    }

    pub fn remove_instance(&mut self, instance: PrefabInstance) {
        for key in instance.entities {
            if let Some(id) = self.entity(key).map(|e| e.id.clone()) {
                self.remove(&id);
            }
        }
    }
}
