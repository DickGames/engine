//! Object actions shared by local games and authoritative hosts. Resolve actor
//! identity outside this module. Keep one ActionState per running world.
use crate::{EntityKey, World, V3};
use glam::{Mat4, Quat, Vec3};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ObjectAction {
    /// Local approach point, transformed through the full prefab hierarchy.
    #[serde(default)]
    pub approach: V3,
    pub reach: f32,
    pub effect: Effect,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Effect {
    /// Exclusive presentation pose. Simulation remains at the approach point.
    Hold {
        slot: String,
        anchor: V3,
        pose: String,
        #[serde(default)]
        yaw: f32,
    },
    /// Authored destination for a root object, in world coordinates.
    Move {
        destination: V3,
    },
    /// Move the physical leaf and update the corresponding navigation obstacle.
    Door {
        destination: V3,
        open: bool,
        #[serde(default)]
        obstacle: Option<String>,
    },
    Signal {
        name: String,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Occupation {
    pub generation: u64,
    pub actor: String,
    pub object: String,
    pub slot: String,
    pub pose: String,
    pub position: V3,
    pub yaw: f32,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub enum ActionEvent {
    Started(Occupation),
    Ended(Occupation),
    Applied {
        actor: String,
        object: String,
        action: String,
        effect: String,
        position: V3,
    },
}

struct Active {
    actor: EntityKey,
    object: EntityKey,
    value: Occupation,
}
#[derive(Default)]
pub struct ActionState {
    next: u64,
    active: BTreeMap<String, Active>,
}
fn point(v: V3) -> Result<Vec3, String> {
    if !v.iter().all(|x| x.is_finite()) {
        return Err("Invalid action coordinates".into());
    }
    Ok(v.into())
}
fn transform(world: &World, id: &str) -> Result<Mat4, String> {
    let mut result = Mat4::IDENTITY;
    let mut current = world.get(id).ok_or("Missing action entity")?;
    loop {
        result = Mat4::from_scale_rotation_translation(
            current.scale.into(),
            Quat::from_array(current.rotation).normalize(),
            current.position.into(),
        ) * result;
        match current.parent.as_deref() {
            Some(parent) => current = world.get(parent).ok_or("Missing action parent")?,
            None => return Ok(result),
        }
    }
}

pub fn catalog(world: &World, object: &str) -> Result<BTreeMap<String, ObjectAction>, String> {
    let entity = world.get(object).ok_or("Missing object")?;
    let Some(value) = entity.components.get("actions") else {
        return Ok(BTreeMap::new());
    };
    serde_json::from_value(value.clone()).map_err(|e| format!("{object}.actions: {e}"))
}

impl ActionState {
    pub fn snapshot(&self) -> impl Iterator<Item = &Occupation> {
        self.active.values().map(|a| &a.value)
    }
    pub fn cancel(
        &mut self,
        world: &mut World,
        actor: &str,
        generation: u64,
    ) -> Option<ActionEvent> {
        if self.active.get(actor)?.value.generation != generation {
            return None;
        }
        let event = ActionEvent::Ended(self.active.remove(actor)?.value);
        world.emit_signal(event.clone());
        Some(event)
    }
    /// Call after despawns, and before broadcasting a snapshot. A new entity
    /// with the same public ID cannot inherit the previous entity's hold.
    pub fn reconcile(&mut self, world: &mut World) -> Vec<ActionEvent> {
        let stale: Vec<_> = self
            .active
            .iter()
            .filter(|(_, a)| world.entity(a.actor).is_none() || world.entity(a.object).is_none())
            .map(|(id, a)| (id.clone(), a.value.generation))
            .collect();
        stale
            .into_iter()
            .filter_map(|(id, g)| self.cancel(world, &id, g))
            .collect()
    }
    pub fn approach(world: &World, object: &str, action: &ObjectAction) -> Result<V3, String> {
        Ok(point(
            transform(world, object)?
                .transform_point3(point(action.approach)?)
                .to_array(),
        )?
        .to_array())
    }
    /// The host checks rights, line of sight and destination clearance against
    /// authoritative data inside the same world update. Never trust client poses.
    pub fn perform(
        &mut self,
        world: &mut World,
        actor: &str,
        object: &str,
        name: &str,
        allow: impl FnOnce(&World, &ObjectAction) -> bool,
    ) -> Result<ActionEvent, String> {
        self.reconcile(world);
        let action = catalog(world, object)?
            .remove(name)
            .ok_or("Unknown action")?;
        if actor == object || !allow(world, &action) {
            return Err("Action denied".into());
        }
        let origin = point(
            transform(world, actor)?
                .transform_point3(Vec3::ZERO)
                .to_array(),
        )?;
        let approach = point(Self::approach(world, object, &action)?)?;
        if !action.reach.is_finite()
            || action.reach <= 0.
            || origin.distance(approach) > action.reach
        {
            return Err("Outside interaction range".into());
        }
        if self.active.contains_key(actor) {
            return Err("Release current action first".into());
        }
        let applied = |effect: String, position| ActionEvent::Applied {
            actor: actor.into(),
            object: object.into(),
            action: name.into(),
            effect,
            position,
        };
        let event = match &action.effect {
            Effect::Hold {
                slot,
                anchor,
                pose,
                yaw,
            } => {
                if slot.is_empty() || pose.is_empty() || !yaw.is_finite() {
                    return Err("Invalid hold".into());
                }
                if self
                    .snapshot()
                    .any(|v| v.object == object && v.slot == *slot)
                {
                    return Err("Slot occupied".into());
                }
                let matrix = transform(world, object)?;
                let position =
                    point(matrix.transform_point3(point(*anchor)?).to_array())?.to_array();
                let facing = matrix.transform_vector3(Vec3::new(yaw.sin(), 0., yaw.cos()));
                if facing.x.hypot(facing.z) < 1e-6 {
                    return Err("Invalid hold orientation".into());
                }
                self.next = self
                    .next
                    .checked_add(1)
                    .ok_or("Action generation exhausted")?;
                let value = Occupation {
                    generation: self.next,
                    actor: actor.into(),
                    object: object.into(),
                    slot: slot.clone(),
                    pose: pose.clone(),
                    position,
                    yaw: facing.x.atan2(facing.z),
                };
                self.active.insert(
                    actor.into(),
                    Active {
                        actor: world.key(actor).unwrap(),
                        object: world.key(object).unwrap(),
                        value: value.clone(),
                    },
                );
                ActionEvent::Started(value)
            }
            Effect::Move { destination } | Effect::Door { destination, .. } => {
                point(*destination)?;
                if world.get(object).unwrap().parent.is_some() {
                    return Err("Move requires a root entity".into());
                }
                if self.snapshot().any(|v| v.object == object) {
                    return Err("Object occupied".into());
                }
                let effect = if let Effect::Door { open, obstacle, .. } = &action.effect {
                    if let Some(id) = obstacle {
                        if !world
                            .navigation_mut()
                            .is_some_and(|n| n.set_obstacle_enabled(id, !*open))
                        {
                            return Err("Unknown navigation obstacle".into());
                        }
                    }
                    if *open {
                        "open"
                    } else {
                        "close"
                    }
                } else {
                    "move"
                };
                world.set_position(object, *destination);
                applied(effect.into(), *destination)
            }
            Effect::Signal { name } => {
                if name.is_empty() {
                    return Err("Empty signal".into());
                }
                applied(name.clone(), approach.to_array())
            }
        };
        world.emit_signal(event.clone());
        Ok(event)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> World {
        let scene=crate::Scene::parse(r#"{"version":1,"entities":[
          {"id":"a"},{"id":"b"},{"id":"far","position":[10,0,0]},
          {"id":"chair","components":{"actions":{"sit":{"reach":2,"effect":{"kind":"hold","slot":"seat","anchor":[0,0.5,0],"pose":"sit"}}}}},
          {"id":"door","components":{"actions":{
            "open":{"reach":2,"effect":{"kind":"door","open":true,"destination":[1,0,0]}},
            "bad":{"reach":2,"effect":{"kind":"door","open":false,"destination":[0,0,0],"obstacle":"missing"}}
          }}}
        ]}"#).unwrap();
        World::from_scene(&scene).unwrap()
    }
    #[test]
    fn exclusive_hold_rejects_stale_release_and_reused_ids() {
        let mut w = setup();
        let mut actions = ActionState::default();
        assert!(actions
            .perform(&mut w, "far", "chair", "sit", |_, _| true)
            .is_err());
        assert!(actions
            .perform(&mut w, "a", "chair", "sit", |_, _| false)
            .is_err());
        let first = actions
            .perform(&mut w, "a", "chair", "sit", |_, _| true)
            .unwrap();
        let ActionEvent::Started(first) = first else {
            panic!()
        };
        assert_eq!(first.position, [0., 0.5, 0.]);
        assert!(actions
            .perform(&mut w, "b", "chair", "sit", |_, _| true)
            .is_err());
        actions.cancel(&mut w, "a", first.generation).unwrap();
        actions
            .perform(&mut w, "a", "chair", "sit", |_, _| true)
            .unwrap();
        assert!(actions.cancel(&mut w, "a", first.generation).is_none());
        w.remove("chair");
        w.spawn(crate::Entity::new("chair")).unwrap();
        assert_eq!(actions.reconcile(&mut w).len(), 1);
        assert_eq!(actions.snapshot().count(), 0);
    }
    #[test]
    fn missing_navigation_obstacle_leaves_door_in_place() {
        let mut w = setup();
        let mut actions = ActionState::default();
        actions
            .perform(&mut w, "a", "door", "open", |_, _| true)
            .unwrap();
        assert!(actions
            .perform(&mut w, "a", "door", "bad", |_, _| true)
            .is_err());
        assert_eq!(w.position("door"), Some([1., 0., 0.]));
    }
}
