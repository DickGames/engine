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

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Checkpoint {
    version: u32,
    // Decimal text survives a round trip through browser JSON.
    generation: String,
    holds: Vec<SavedHold>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedHold {
    actor: String,
    object: String,
    action: String,
    slot: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Choice {
    pub object: String,
    pub action: String,
    pub approach: V3,
    pub distance: f32,
}

struct Active {
    action: String,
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
    /// Keep this watermark outside rewindable saves when replacing a live world.
    pub fn last_generation(&self) -> u64 {
        self.next
    }

    /// Seed a fresh host from its last issued generation, including released holds.
    pub fn after_generation(last: u64) -> Self {
        Self {
            next: last,
            ..Self::default()
        }
    }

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
    fn prepare_hold(
        &self,
        world: &World,
        actor: &str,
        object: &str,
        action: &ObjectAction,
    ) -> Result<Occupation, String> {
        let Effect::Hold {
            slot,
            anchor,
            pose,
            yaw,
        } = &action.effect
        else {
            return Err("Expected a hold".into());
        };
        if slot.is_empty() || pose.is_empty() || !yaw.is_finite() {
            return Err("Invalid hold".into());
        }
        let matrix = transform(world, object)?;
        let position = point(matrix.transform_point3(point(*anchor)?).to_array())?.to_array();
        let facing = matrix.transform_vector3(Vec3::new(yaw.sin(), 0., yaw.cos()));
        if !facing.is_finite() || facing.x.hypot(facing.z) < 1e-6 {
            return Err("Invalid hold orientation".into());
        }
        let generation = self
            .next
            .checked_add(1)
            .ok_or("Action generation exhausted")?;
        Ok(Occupation {
            generation,
            actor: actor.into(),
            object: object.into(),
            slot: slot.clone(),
            pose: pose.clone(),
            position,
            yaw: facing.x.atan2(facing.z),
        })
    }
    fn acquire(
        &mut self,
        world: &World,
        actor: &str,
        object: &str,
        name: &str,
        action: &ObjectAction,
    ) -> Result<Occupation, String> {
        let value = self.prepare_hold(world, actor, object, action)?;
        self.next = value.generation;
        self.active.insert(
            actor.into(),
            Active {
                action: name.into(),
                actor: world.key(actor).unwrap(),
                object: world.key(object).unwrap(),
                value: value.clone(),
            },
        );
        Ok(value)
    }

    fn available(
        &self,
        world: &World,
        actor: &str,
        object: &str,
        action: &ObjectAction,
    ) -> Result<(Vec3, f32), String> {
        if actor == object || self.active.contains_key(actor) {
            return Err("Actor unavailable".into());
        }
        let origin = point(
            transform(world, actor)?
                .transform_point3(Vec3::ZERO)
                .to_array(),
        )?;
        let approach = point(Self::approach(world, object, action)?)?;
        let distance = origin.distance(approach);
        if !action.reach.is_finite() || action.reach <= 0. || distance > action.reach {
            return Err("Outside interaction range".into());
        }
        match &action.effect {
            Effect::Hold { slot, .. }
                if self
                    .snapshot()
                    .any(|v| v.object == object && v.slot == *slot) =>
            {
                return Err("Slot occupied".into())
            }
            Effect::Move { destination } | Effect::Door { destination, .. } => {
                point(*destination)?;
                if world.get(object).unwrap().parent.is_some() {
                    return Err("Move requires a root entity".into());
                }
                if let Effect::Door {
                    obstacle: Some(id), ..
                } = &action.effect
                {
                    if !world.navigation().is_some_and(|n| n.has_obstacle(id)) {
                        return Err("Unknown navigation obstacle".into());
                    }
                }
                for held in self.snapshot() {
                    let mut node = world.get(&held.object);
                    while let Some(entity) = node {
                        if entity.id == object {
                            return Err("Object occupied".into());
                        }
                        node = entity.parent.as_deref().and_then(|id| world.get(id));
                    }
                }
            }
            Effect::Signal { name } if name.is_empty() => return Err("Empty signal".into()),
            _ => {}
        }
        Ok((approach, distance))
    }

    /// Presentation hints only. Recheck authorization when performing the command.
    pub fn choices(
        &self,
        world: &World,
        actor: &str,
        mut allow: impl FnMut(&str, &str, &ObjectAction) -> bool,
    ) -> Result<Vec<Choice>, String> {
        transform(world, actor)?;
        let mut choices = Vec::new();
        for e in world.iter() {
            for (name, action) in catalog(world, &e.id)? {
                if !allow(&e.id, &name, &action) {
                    continue;
                }
                if let Ok((at, distance)) = self.available(world, actor, &e.id, &action) {
                    if matches!(action.effect, Effect::Hold { .. })
                        && self.prepare_hold(world, actor, &e.id, &action).is_err()
                    {
                        continue;
                    }
                    choices.push(Choice {
                        object: e.id.clone(),
                        action: name,
                        approach: at.to_array(),
                        distance,
                    });
                }
            }
        }
        choices.sort_by(|a, b| {
            a.distance
                .total_cmp(&b.distance)
                .then(a.object.cmp(&b.object))
                .then(a.action.cmp(&b.action))
        });
        Ok(choices)
    }

    /// Save stable IDs and intent only. Reconcile despawns before taking this snapshot.
    pub fn checkpoint(&self) -> crate::SaveValue {
        serde_json::to_value(Checkpoint {
            version: 1,
            generation: self.next.to_string(),
            holds: self
                .active
                .values()
                .map(|a| SavedHold {
                    actor: a.value.actor.clone(),
                    object: a.value.object.clone(),
                    action: a.action.clone(),
                    slot: a.value.slot.clone(),
                })
                .collect(),
        })
        .expect("serializable action checkpoint")
    }

    /// Restore after actor origins and object transforms. Validate the entire set
    /// before publishing any event. The host still fences older session epochs.
    pub fn restore(
        &mut self,
        world: &mut World,
        data: crate::SaveValue,
        mut allow: impl FnMut(&World, &str, &str, &str, &ObjectAction) -> bool,
    ) -> Result<Vec<ActionEvent>, String> {
        let saved: Checkpoint = serde_json::from_value(data).map_err(|e| e.to_string())?;
        if saved.version != 1 {
            return Err("Unsupported action checkpoint".into());
        }
        let high = saved
            .generation
            .parse::<u64>()
            .map_err(|_| "Invalid action generation")?;
        let mut staged = Self {
            next: self.next.max(high),
            ..Self::default()
        };
        for h in saved.holds {
            let action = catalog(world, &h.object)?
                .remove(&h.action)
                .ok_or("Missing saved action")?;
            if !matches!(&action.effect, Effect::Hold { slot, .. } if slot == &h.slot)
                || !allow(world, &h.actor, &h.object, &h.action, &action)
            {
                return Err("Saved action unavailable".into());
            }
            staged.available(world, &h.actor, &h.object, &action)?;
            staged.acquire(world, &h.actor, &h.object, &h.action, &action)?;
        }
        let events: Vec<_> = self
            .snapshot()
            .cloned()
            .map(ActionEvent::Ended)
            .chain(staged.snapshot().cloned().map(ActionEvent::Started))
            .collect();
        *self = staged;
        for event in &events {
            world.emit_signal(event.clone())
        }
        Ok(events)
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
        let approach = self.available(world, actor, object, &action)?.0;
        let applied = |effect: String, position| ActionEvent::Applied {
            actor: actor.into(),
            object: object.into(),
            action: name.into(),
            effect,
            position,
        };
        let event = match &action.effect {
            Effect::Hold { .. } => {
                ActionEvent::Started(self.acquire(world, actor, object, name, &action)?)
            }
            Effect::Move { destination } | Effect::Door { destination, .. } => {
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
    #[test]
    fn restore_rechecks_policy_conflicts_and_current_transforms_atomically() {
        let mut w = setup();
        let mut a = ActionState::default();
        a.perform(&mut w, "a", "chair", "sit", |_, _| true).unwrap();
        let old = a.snapshot().next().unwrap().clone();
        let saved = a.checkpoint();
        let mut conflict = saved.clone();
        let mut other = conflict["holds"][0].clone();
        other["actor"] = "b".into();
        conflict["holds"].as_array_mut().unwrap().push(other);
        assert!(a.restore(&mut w, conflict, |_, _, _, _, _| true).is_err());
        assert!(a
            .restore(&mut w, saved.clone(), |_, _, _, _, _| false)
            .is_err());
        assert_eq!(a.checkpoint(), saved);
        w.set_position("chair", [9., 0., 0.]);
        assert!(a
            .restore(&mut w, saved.clone(), |_, _, _, _, _| true)
            .is_err());
        w.set_position("chair", [1., 0., 0.]);
        let events = a
            .restore(&mut w, saved.clone(), |_, _, _, _, _| true)
            .unwrap();
        assert!(matches!(
            events.as_slice(),
            [ActionEvent::Ended(_), ActionEvent::Started(_)]
        ));
        assert_eq!(a.snapshot().next().unwrap().position, [1., 0.5, 0.]);
        assert!(a.cancel(&mut w, "a", old.generation).is_none());
        let newer = a.snapshot().next().unwrap().generation;
        a.restore(&mut w, saved, |_, _, _, _, _| true).unwrap();
        assert!(a.cancel(&mut w, "a", newer).is_none());
    }

    #[test]
    fn choices_follow_slots_and_protect_occupied_prefab_ancestors() {
        let mut w = setup();
        let mut root = crate::Entity::new("bench");
        root.components.insert(
            "actions".into(),
            serde_json::json!({"move":{"reach":3,"effect":{"kind":"move","destination":[2,0,0]}}}),
        );
        w.spawn(root).unwrap();
        let mut child = w.get("chair").unwrap().clone();
        child.id = "bench/seat".into();
        child.parent = Some("bench".into());
        w.spawn(child).unwrap();
        let mut a = ActionState::default();
        let list = |a: &ActionState, w: &World| {
            a.choices(w, "b", |_, _, _| true)
                .unwrap()
                .into_iter()
                .map(|c| c.action)
                .collect::<Vec<_>>()
        };
        assert_eq!(list(&a, &w), ["move", "sit", "sit", "open"]);
        a.perform(&mut w, "a", "bench/seat", "sit", |_, _| true)
            .unwrap();
        assert_eq!(list(&a, &w), ["sit", "open"]);
        assert!(a
            .perform(&mut w, "b", "bench", "move", |_, _| true)
            .is_err());
        w.remove("a");
        assert_eq!(a.reconcile(&mut w).len(), 1);
        a.perform(&mut w, "b", "bench", "move", |_, _| true)
            .unwrap();
        assert_eq!(w.position("bench"), Some([2., 0., 0.]));
    }
    #[test]
    fn rewind_into_new_world_fences_even_released_generations() {
        let mut w = setup();
        let mut old = ActionState::after_generation(1 << 54);
        old.perform(&mut w, "a", "chair", "sit", |_, _| true)
            .unwrap();
        let checkpoint = old.checkpoint();
        assert_eq!(checkpoint["generation"], "18014398509481985");
        old.cancel(&mut w, "a", old.last_generation()).unwrap();
        old.perform(&mut w, "a", "chair", "sit", |_, _| true)
            .unwrap();
        let stale = old.last_generation();
        old.cancel(&mut w, "a", stale).unwrap();
        let mut replacement = ActionState::after_generation(old.last_generation());
        let mut fresh = setup();
        let mut changed = checkpoint.clone();
        changed["holds"][0]["slot"] = "different".into();
        assert!(replacement
            .restore(&mut fresh, changed, |_, _, _, _, _| true)
            .is_err());
        replacement
            .restore(&mut fresh, checkpoint, |_, _, _, _, _| true)
            .unwrap();
        assert!(replacement.last_generation() > stale);
        assert!(replacement.cancel(&mut fresh, "a", stale).is_none());
    }
}
