//! Additive authored scene slices scoped under named namespaces on a live world.

use crate::prefab::{
    prepare_entities_for_namespace, validate_namespace, PrefabInstance, PrefabPose,
};
use crate::{DataResource, Entity, Scene, World};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

#[cfg(feature = "physics")]
use crate::DynamicBodyState;

#[derive(Debug, Default)]
struct ZoneRecord {
    entity_ids: BTreeSet<String>,
    resource_keys: Vec<String>,
}

/// Tracks additive zone ownership on one runtime world.
#[derive(Debug, Default)]
pub struct ZoneSet {
    zones: BTreeMap<String, ZoneRecord>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct ZoneSnapshot {
    pub zones: BTreeMap<String, ZoneSnapshotZone>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct ZoneSnapshotZone {
    pub entities: Vec<ZoneEntitySnapshot>,
    pub resources: BTreeMap<String, DataResource>,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct ZoneEntitySnapshot {
    pub id: String,
    pub entity: Entity,
    #[cfg(feature = "physics")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dynamic: Option<DynamicBodyState>,
}

impl ZoneSet {
    pub fn len(&self) -> usize {
        self.zones.len()
    }

    pub fn is_empty(&self) -> bool {
        self.zones.is_empty()
    }

    pub fn contains(&self, name: &str) -> bool {
        self.zones.contains_key(name)
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.zones.keys().map(String::as_str)
    }

    pub fn entity_count(&self, name: &str) -> Option<usize> {
        self.zones.get(name).map(|z| z.entity_ids.len())
    }

    pub fn resource_count(&self, name: &str) -> Option<usize> {
        self.zones.get(name).map(|z| z.resource_keys.len())
    }

    pub fn load(
        &mut self,
        world: &mut World,
        name: &str,
        scene: &Scene,
        pose: PrefabPose,
    ) -> Result<(), String> {
        validate_namespace(name)?;
        if self.zones.contains_key(name) {
            return Err(format!("zone already loaded: {name}"));
        }
        validate_zone_payload(scene)?;
        let prefix = format!("{name}/");
        for key in scene.resources.keys() {
            let scoped = format!("{prefix}{key}");
            if world.resources.contains_key(&scoped) {
                return Err(format!("resource conflict: {scoped}"));
            }
        }
        let exists = |id: &str| world.names.contains_key(id);
        let prepared = prepare_entities_for_namespace(
            &scene.entities,
            name,
            pose,
            |id| world.names.contains_key(id),
            Some(&exists),
        )?;
        let entity_ids: BTreeSet<String> = prepared.iter().map(|e| e.id.clone()).collect();
        let instance = world.insert_prepared(prepared)?;
        let resource_keys = match merge_zone_resources(world, name, &scene.resources) {
            Ok(keys) => keys,
            Err(error) => {
                world.remove_instance(instance);
                return Err(error);
            }
        };
        self.zones.insert(
            name.to_owned(),
            ZoneRecord {
                entity_ids,
                resource_keys,
            },
        );
        Ok(())
    }

    pub fn transfer(
        &mut self,
        world: &mut World,
        from: &str,
        to: &str,
        root: &str,
    ) -> Result<(), String> {
        validate_namespace(from)?;
        validate_namespace(to)?;
        if from == to {
            return Err("transfer source and destination must differ".into());
        }
        if !self.zones.contains_key(from) {
            return Err(format!("unknown zone: {from}"));
        }
        if !self.zones.contains_key(to) {
            return Err(format!("unknown zone: {to}"));
        }
        let root_id = if root.contains('/') {
            root.to_owned()
        } else {
            format!("{from}/{root}")
        };
        if !world.names.contains_key(&root_id) {
            return Err(format!("missing transfer root: {root_id}"));
        }
        let world_ref: &World = world;
        let from_owned: BTreeSet<String> = self.zones.get(from).expect("zone").entity_ids.clone();
        if !from_owned.contains(&root_id) {
            return Err(format!("zone {from} does not own {root_id}"));
        }
        let subtree = collect_subtree_ids(world_ref, &root_id);
        for id in &subtree {
            if !from_owned.contains(id) {
                return Err(format!("zone {from} does not own {id}"));
            }
            if let Some(parent) = world_ref.get(id).and_then(|e| e.parent.as_deref()) {
                if !subtree.iter().any(|p| p == parent) {
                    return Err(format!("subtree entity {id} has external parent {parent}"));
                }
            }
        }
        let moving = subtree;
        {
            let from_record = self.zones.get_mut(from).expect("zone");
            for id in &moving {
                from_record.entity_ids.remove(id);
            }
        }
        {
            let to_record = self.zones.get_mut(to).expect("zone");
            for id in moving {
                to_record.entity_ids.insert(id);
            }
        }
        Ok(())
    }

    pub fn unload(&mut self, world: &mut World, name: &str) -> Result<(), String> {
        let owned = self
            .zones
            .get(name)
            .ok_or_else(|| format!("unknown zone: {name}"))?
            .entity_ids
            .clone();
        foreign_dependency(world, &owned)?;
        let record = self
            .zones
            .remove(name)
            .ok_or_else(|| format!("unknown zone: {name}"))?;
        for id in &record.entity_ids {
            if world.names.contains_key(id) {
                world.remove(id);
            }
        }
        if !record.resource_keys.is_empty() {
            let mut map = BTreeMap::clone(&world.resources);
            for key in &record.resource_keys {
                map.remove(key);
            }
            world.resources = Arc::new(map);
        }
        Ok(())
    }

    pub fn snapshot(&self, world: &World) -> Result<ZoneSnapshot, String> {
        let mut zones = BTreeMap::new();
        for (name, record) in &self.zones {
            let mut entities = Vec::with_capacity(record.entity_ids.len());
            let mut ids: Vec<_> = record.entity_ids.iter().cloned().collect();
            ids.sort();
            for id in ids {
                let entity = world
                    .get(&id)
                    .ok_or_else(|| format!("missing zone entity: {id}"))?
                    .clone();
                #[cfg(feature = "physics")]
                let dynamic = if entity
                    .body
                    .as_ref()
                    .is_some_and(|b| b.kind == crate::BodyKind::Dynamic)
                {
                    Some(world.dynamic_body_state(&id)?)
                } else {
                    None
                };
                entities.push(ZoneEntitySnapshot {
                    id: id.clone(),
                    entity,
                    #[cfg(feature = "physics")]
                    dynamic,
                });
            }
            let mut resources = BTreeMap::new();
            for key in &record.resource_keys {
                let resource = world
                    .resources
                    .get(key)
                    .ok_or_else(|| format!("missing zone resource: {key}"))?
                    .clone();
                let local = key
                    .strip_prefix(&format!("{name}/"))
                    .ok_or_else(|| format!("resource key not under zone: {key}"))?;
                resources.insert(local.to_owned(), resource);
            }
            zones.insert(
                name.clone(),
                ZoneSnapshotZone {
                    entities,
                    resources,
                },
            );
        }
        Ok(ZoneSnapshot { zones })
    }

    pub fn restore(&mut self, world: &mut World, snapshot: ZoneSnapshot) -> Result<(), String> {
        for name in snapshot.zones.keys() {
            if self.contains(name) {
                return Err(format!("zone namespace already loaded: {name}"));
            }
        }
        validate_zone_snapshot(&snapshot)?;
        for (name, zone) in &snapshot.zones {
            validate_namespace(name)?;
            for key in zone.resources.keys() {
                if key.trim().is_empty() {
                    return Err(format!("invalid resource key: {key:?}"));
                }
                let scoped = format!("{name}/{key}");
                if world.resources.contains_key(&scoped) {
                    return Err(format!("resource conflict: {scoped}"));
                }
            }
            for resource in zone.resources.values() {
                if resource.version == 0 {
                    return Err("invalid resource version".into());
                }
            }
            for entry in &zone.entities {
                if world.names.contains_key(&entry.id) {
                    return Err(format!("entity conflict: {}", entry.id));
                }
            }
        }
        #[cfg(feature = "physics")]
        let dynamic_rows: Vec<(String, DynamicBodyState)> = snapshot
            .zones
            .values()
            .flat_map(|zone| {
                zone.entities
                    .iter()
                    .filter_map(|entry| entry.dynamic.map(|dynamic| (entry.id.clone(), dynamic)))
            })
            .collect();
        let mut staged: Vec<StagedZone> = Vec::new();
        for (name, zone) in snapshot.zones {
            let mut entity_ids = BTreeSet::new();
            let mut prepared = Vec::with_capacity(zone.entities.len());
            for entry in zone.entities {
                entity_ids.insert(entry.id.clone());
                prepared.push(entry.entity);
            }
            let instance = match world.insert_prepared(prepared) {
                Ok(instance) => instance,
                Err(error) => {
                    while let Some(prior) = staged.pop() {
                        rollback_staged(world, &mut self.zones, prior);
                    }
                    return Err(error);
                }
            };
            let resources = Arc::new(zone.resources);
            let resource_keys = match merge_zone_resources(world, &name, &resources) {
                Ok(keys) => keys,
                Err(error) => {
                    world.remove_instance(instance);
                    while let Some(prior) = staged.pop() {
                        rollback_staged(world, &mut self.zones, prior);
                    }
                    return Err(error);
                }
            };
            staged.push(StagedZone {
                name: name.clone(),
                instance,
                resource_keys: resource_keys.clone(),
            });
            self.zones.insert(
                name,
                ZoneRecord {
                    entity_ids,
                    resource_keys,
                },
            );
        }
        #[cfg(feature = "physics")]
        for (id, state) in dynamic_rows {
            if let Err(error) = world.restore_dynamic_body(&id, state) {
                while let Some(prior) = staged.pop() {
                    rollback_staged(world, &mut self.zones, prior);
                }
                return Err(format!("restore dynamic state for {id}: {error}"));
            }
        }
        Ok(())
    }
}

struct StagedZone {
    name: String,
    instance: PrefabInstance,
    resource_keys: Vec<String>,
}

fn rollback_staged(
    world: &mut World,
    zones: &mut BTreeMap<String, ZoneRecord>,
    staged: StagedZone,
) {
    world.remove_instance(staged.instance);
    zones.remove(&staged.name);
    if staged.resource_keys.is_empty() {
        return;
    }
    let mut map = BTreeMap::clone(&world.resources);
    for key in staged.resource_keys {
        map.remove(&key);
    }
    world.resources = Arc::new(map);
}

fn validate_zone_payload(scene: &Scene) -> Result<(), String> {
    let probe = Scene {
        entities: scene.entities.clone(),
        resources: scene.resources.clone(),
        navigation: None,
        ..Scene::default()
    };
    probe.validate()
}

fn validate_zone_snapshot(snapshot: &ZoneSnapshot) -> Result<(), String> {
    let mut ids: BTreeMap<&str, &str> = BTreeMap::new();
    let mut entities: Vec<&Entity> = Vec::new();
    for (zone_name, zone) in &snapshot.zones {
        for entry in &zone.entities {
            if entry.id != entry.entity.id {
                return Err(format!(
                    "entity id mismatch: {} vs {}",
                    entry.id, entry.entity.id
                ));
            }
            entry.entity.validate()?;
            if let Some(other) = ids.insert(entry.id.as_str(), zone_name.as_str()) {
                return Err(format!(
                    "duplicate entity {} in zones {other} and {zone_name}",
                    entry.id
                ));
            }
            entities.push(&entry.entity);
        }
    }
    let mut done = BTreeSet::new();
    for entity in &entities {
        let mut chain = BTreeSet::new();
        let mut current = *entity;
        while !done.contains(current.id.as_str()) {
            if !chain.insert(current.id.as_str()) {
                return Err(format!("hierarchy cycle at {}", current.id));
            }
            let Some(parent) = current.parent.as_deref() else {
                break;
            };
            current = entities
                .iter()
                .copied()
                .find(|e| e.id == parent)
                .ok_or_else(|| format!("{}: missing parent {parent}", current.id))?;
        }
        done.extend(chain);
    }
    Ok(())
}

fn merge_zone_resources(
    world: &mut World,
    name: &str,
    resources: &std::collections::BTreeMap<String, DataResource>,
) -> Result<Vec<String>, String> {
    if resources.is_empty() {
        return Ok(Vec::new());
    }
    let prefix = format!("{name}/");
    let mut map = BTreeMap::clone(&world.resources);
    let mut keys = Vec::with_capacity(resources.len());
    for (key, resource) in resources {
        if key.trim().is_empty() || resource.version == 0 {
            return Err(format!("invalid resource key or version: {key:?}"));
        }
        let scoped = format!("{prefix}{key}");
        if map.contains_key(&scoped) {
            return Err(format!("resource conflict: {scoped}"));
        }
        keys.push(scoped.clone());
        map.insert(scoped, resource.clone());
    }
    keys.sort();
    world.resources = Arc::new(map);
    Ok(keys)
}

fn collect_subtree_ids(world: &World, root_id: &str) -> Vec<String> {
    let mut out = vec![root_id.to_owned()];
    let mut stack = vec![root_id.to_owned()];
    while let Some(id) = stack.pop() {
        if let Some(children) = world.children.get(&id) {
            for &key in children {
                let child_id = world.entities[key].id.clone();
                out.push(child_id.clone());
                stack.push(child_id);
            }
        }
    }
    out.sort();
    out
}

fn foreign_dependency(world: &World, owned: &BTreeSet<String>) -> Result<(), String> {
    for entity in world.iter() {
        if owned.contains(entity.id.as_str()) {
            continue;
        }
        if let Some(parent) = &entity.parent {
            if owned.contains(parent.as_str()) {
                return Err(format!(
                    "foreign entity {} depends on zone parent {}",
                    entity.id, parent
                ));
            }
        }
        if value_references_owned(&entity.components, owned) {
            return Err(format!(
                "foreign entity {} references zone content",
                entity.id
            ));
        }
    }
    Ok(())
}

fn value_references_owned(
    value: &serde_json::Map<String, Value>,
    owned: &BTreeSet<String>,
) -> bool {
    fn walk(value: &Value, owned: &BTreeSet<String>) -> bool {
        match value {
            Value::String(s) => owned.contains(s.as_str()),
            Value::Object(map) => map.values().any(|v| walk(v, owned)),
            Value::Array(array) => array.iter().any(|v| walk(v, owned)),
            _ => false,
        }
    }
    value.values().any(|v| walk(v, owned))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{GameLogic, Input, Runtime, World};
    use engine_physics::Contact;

    #[derive(Default)]
    struct Rules;
    impl GameLogic for Rules {
        fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
    }

    fn scene_json(entities: &str) -> Scene {
        Scene::parse(&format!(r#"{{"version":1,"entities":[{entities}]}}"#)).unwrap()
    }

    fn snapshot_serialized(snapshot: &ZoneSnapshot) -> String {
        serde_json::to_string(snapshot).unwrap()
    }

    #[test]
    fn load_scopes_ids_refs_and_resources() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let scene = Scene::parse(
            r#"{"version":1,"entities":[
          {"id":"lamp","parent":"root","position":[0,1,0]},
          {"id":"root","components":{"link":{"$entity":"lamp"}}}
        ],"resources":{"patrol":{"version":1,"data":{"route":"dock"}}}}"#,
        )
        .unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(&mut r.world, "dock", &scene, PrefabPose::default())
            .unwrap();
        assert_eq!(zones.len(), 1);
        assert_eq!(zones.entity_count("dock"), Some(2));
        assert_eq!(zones.resource_count("dock"), Some(1));
        assert_eq!(
            r.world.get("dock/root").unwrap().components["link"],
            "dock/lamp"
        );
        assert!(r.world.resource("dock/patrol").is_some());
    }

    #[test]
    fn load_rejects_duplicate_zone_and_conflicts() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        r.world.spawn(crate::Entity::new("harbor/crate")).unwrap();
        let scene = scene_json(r#"{"id":"crate","position":[0,0,0]}"#);
        let mut zones = ZoneSet::default();
        assert!(zones
            .load(&mut r.world, "harbor", &scene, PrefabPose::default())
            .is_err());
        let scene = scene_json(r#"{"id":"a","position":[0,0,0]}"#);
        zones
            .load(&mut r.world, "one", &scene, PrefabPose::default())
            .unwrap();
        assert!(zones
            .load(&mut r.world, "one", &scene, PrefabPose::default())
            .is_err());
    }

    #[test]
    fn unload_protects_foreign_parent_dependency() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let scene = scene_json(r#"{"id":"root","position":[0,0,0]}"#);
        let mut zones = ZoneSet::default();
        zones
            .load(&mut r.world, "dock", &scene, PrefabPose::default())
            .unwrap();
        r.world
            .spawn(crate::Entity {
                parent: Some("dock/root".into()),
                ..crate::Entity::new("stray")
            })
            .unwrap();
        assert!(zones.unload(&mut r.world, "dock").is_err());
        assert!(zones.contains("dock"));
        assert!(r.world.get("dock/root").is_some());
    }

    #[test]
    fn unload_rejects_foreign_component_reference_by_exact_id() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let scene = scene_json(r#"{"id":"marker","position":[0,0,0]}"#);
        let mut zones = ZoneSet::default();
        zones
            .load(&mut r.world, "dock", &scene, PrefabPose::default())
            .unwrap();
        r.world
            .spawn(crate::Entity {
                components: serde_json::Map::from_iter([(
                    "target".into(),
                    serde_json::Value::String("dock/marker".into()),
                )]),
                ..crate::Entity::new("observer")
            })
            .unwrap();
        assert!(zones.unload(&mut r.world, "dock").is_err());
        assert!(zones.contains("dock"));
        assert!(r.world.get("dock/marker").is_some());
    }

    #[test]
    fn transfer_moves_ownership_without_renaming_entities() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let scene = Scene::parse(
            r#"{"version":1,"entities":[
          {"id":"child","parent":"root"},
          {"id":"root"}
        ]}"#,
        )
        .unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(&mut r.world, "from", &scene, PrefabPose::default())
            .unwrap();
        zones
            .load(
                &mut r.world,
                "to",
                &scene_json(r#"{"id":"anchor"}"#),
                PrefabPose::default(),
            )
            .unwrap();
        zones.transfer(&mut r.world, "from", "to", "root").unwrap();
        assert!(r.world.get("from/root").is_some());
        assert!(r.world.get("from/child").is_some());
        assert_eq!(
            r.world.get("from/child").unwrap().parent.as_deref(),
            Some("from/root")
        );
        assert_eq!(zones.entity_count("from"), Some(0));
        assert_eq!(zones.entity_count("to"), Some(3));
    }

    #[test]
    fn transfer_accepts_scoped_root_id() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let scene = scene_json(r#"{"id":"guard","position":[0,0,0]}"#);
        let mut zones = ZoneSet::default();
        zones
            .load(&mut r.world, "dock", &scene, PrefabPose::default())
            .unwrap();
        zones
            .load(
                &mut r.world,
                "yard",
                &scene_json(r#"{"id":"post"}"#),
                PrefabPose::default(),
            )
            .unwrap();
        zones
            .transfer(&mut r.world, "dock", "yard", "dock/guard")
            .unwrap();
        assert!(r.world.get("dock/guard").is_some());
        assert!(zones.entity_count("dock").unwrap() == 0);
        assert!(zones.entity_count("yard").unwrap() == 2);
    }

    #[test]
    fn snapshot_restore_round_trip() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        #[cfg(not(feature = "physics"))]
        let scene = scene_json(r#"{"id":"guard","position":[1,2,3]}"#);
        #[cfg(feature = "physics")]
        let scene = scene_json(
            r#"{"id":"guard","position":[1,2,3],"body":{"kind":"dynamic","velocity":[0,1,0]}}"#,
        );
        let mut zones = ZoneSet::default();
        zones
            .load(&mut r.world, "yard", &scene, PrefabPose::default())
            .unwrap();
        let snap = zones.snapshot(&r.world).unwrap();
        let before = snapshot_serialized(&snap);
        zones.unload(&mut r.world, "yard").unwrap();
        assert!(r.world.get("yard/guard").is_none());
        zones.restore(&mut r.world, snap).unwrap();
        let after = snapshot_serialized(&zones.snapshot(&r.world).unwrap());
        assert_eq!(before, after);
        assert_eq!(r.world.position("yard/guard").unwrap(), [1., 2., 3.]);
        assert_eq!(zones.entity_count("yard"), Some(1));
    }

    #[test]
    fn transfer_back_after_reload_matches_original_snapshot() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let scene = Scene::parse(
            r#"{"version":1,"entities":[
          {"id":"child","parent":"root"},
          {"id":"root"}
        ]}"#,
        )
        .unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(&mut r.world, "alpha", &scene, PrefabPose::default())
            .unwrap();
        zones
            .load(
                &mut r.world,
                "bravo",
                &scene_json(r#"{"id":"post"}"#),
                PrefabPose::default(),
            )
            .unwrap();
        let original_wire = snapshot_serialized(&zones.snapshot(&r.world).unwrap());
        zones
            .transfer(&mut r.world, "alpha", "bravo", "root")
            .unwrap();
        let transferred = zones.snapshot(&r.world).unwrap();
        zones.unload(&mut r.world, "alpha").unwrap();
        zones.unload(&mut r.world, "bravo").unwrap();
        zones.restore(&mut r.world, transferred).unwrap();
        zones
            .transfer(&mut r.world, "bravo", "alpha", "alpha/root")
            .unwrap();
        let back = snapshot_serialized(&zones.snapshot(&r.world).unwrap());
        assert_eq!(original_wire, back);
        assert_eq!(zones.entity_count("alpha"), Some(2));
        assert_eq!(zones.entity_count("bravo"), Some(1));
    }

    #[test]
    fn restore_rejects_double_namespace() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let scene = scene_json(r#"{"id":"a"}"#);
        let mut zones = ZoneSet::default();
        zones
            .load(&mut r.world, "a", &scene, PrefabPose::default())
            .unwrap();
        let snap = zones.snapshot(&r.world).unwrap();
        assert!(zones.restore(&mut r.world, snap).is_err());
    }

    #[test]
    fn restore_rejects_duplicate_ids_across_zones() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let mut zones = ZoneSet::default();
        let mut snapshot = ZoneSnapshot {
            zones: BTreeMap::new(),
        };
        let entity = scene_json(r#"{"id":"piece","position":[0,0,0]}"#).entities[0].clone();
        let row = ZoneEntitySnapshot {
            id: "shared/piece".into(),
            entity: {
                let mut e = entity.clone();
                e.id = "shared/piece".into();
                e
            },
            #[cfg(feature = "physics")]
            dynamic: None,
        };
        snapshot.zones.insert(
            "one".into(),
            ZoneSnapshotZone {
                entities: vec![row.clone()],
                resources: BTreeMap::new(),
            },
        );
        snapshot.zones.insert(
            "two".into(),
            ZoneSnapshotZone {
                entities: vec![row],
                resources: BTreeMap::new(),
            },
        );
        assert!(zones.restore(&mut r.world, snapshot).is_err());
        assert!(zones.is_empty());
    }

    #[test]
    fn restore_allows_historic_entity_ids_after_transfer() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let mut zones = ZoneSet::default();
        let entity = scene_json(r#"{"id":"guard","position":[2,0,0]}"#).entities[0].clone();
        let snapshot = ZoneSnapshot {
            zones: BTreeMap::from([(
                "yard".into(),
                ZoneSnapshotZone {
                    entities: vec![ZoneEntitySnapshot {
                        id: "dock/guard".into(),
                        entity: {
                            let mut e = entity;
                            e.id = "dock/guard".into();
                            e
                        },
                        #[cfg(feature = "physics")]
                        dynamic: None,
                    }],
                    resources: BTreeMap::new(),
                },
            )]),
        };
        zones.restore(&mut r.world, snapshot).unwrap();
        assert!(r.world.get("dock/guard").is_some());
        assert_eq!(zones.entity_count("yard"), Some(1));
    }

    #[test]
    fn twenty_load_unload_cycles() {
        let mut r = Runtime::<Rules>::new(Scene::default()).unwrap();
        let scene = scene_json(r#"{"id":"piece","position":[0,0,0]}"#);
        let mut zones = ZoneSet::default();
        for i in 0..20 {
            let name = format!("cycle{i}");
            zones
                .load(&mut r.world, &name, &scene, PrefabPose::default())
                .unwrap();
            assert_eq!(zones.entity_count(&name), Some(1));
            zones.unload(&mut r.world, &name).unwrap();
            assert!(!zones.contains(&name));
        }
        assert!(zones.is_empty());
    }
}
