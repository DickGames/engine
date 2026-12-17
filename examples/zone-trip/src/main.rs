//! Additive dock and cafe zones share local ids; a bootstrapped guard visits both.

#[cfg(feature = "physics")]
use engine_core::BodyKind;
use engine_core::{
    zones::{ZoneSet, ZoneSnapshot},
    Contact, DataResource, Entity, GameLogic, Input, PrefabPose, Runtime, Scene, SignalReader,
    World,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Stable consumer id for the zone-visit `&'static str` signal reader.
const VISIT_SUB_ID: &str = "visit";

const DOCK_SCENE: &str = include_str!("../dock.json");
const CAFE_SCENE: &str = include_str!("../cafe.json");
const DOCK_AUTHOR_ENTITY_COUNT: usize = 12;
const BOOTSTRAP_ENTITY_COUNT: usize = 13;
const DOCK_ZONE_ENTITY_COUNT: usize = DOCK_AUTHOR_ENTITY_COUNT + BOOTSTRAP_ENTITY_COUNT;
#[cfg(test)]
const CAFE_AUTHOR_ENTITY_COUNT: usize = 10;

const BOOTSTRAP_ENTITIES: &str = r#"[
  {"id":"guard","position":[0.75,0.55,0.15],"scale":[0.4,0.4,0.4],"body":{"kind":"dynamic","velocity":[0,0,0],"colliders":[{"shape":"capsule","radius":0.22,"height":1.08}]},"color":[0.045,0.21,0.41,1]},
  {"id":"torso","parent":"guard","position":[0.0,-0.4,0.0],"scale":[1.05,0.2125,1.05],"color":[0.95,0.46,0.055,1]},
  {"id":"head","parent":"guard","position":[0.0,0.9,0.0],"scale":[0.775,0.775,0.775],"shape":"sphere","color":[0.85,0.7,0.58,1]},
  {"id":"cap","parent":"guard","position":[0.0,1.15,0.0],"scale":[0.875,0.35,0.8],"color":[0.96,0.37,0.045,1]},
  {"id":"cap_brim","parent":"guard","position":[0.0,1.0125,0.375],"scale":[0.9,0.125,0.45],"color":[0.9,0.24,0.025,1]},
  {"id":"legs","parent":"guard","position":[0.0,-0.85,0.0],"scale":[0.85,0.95,0.55],"color":[0.16,0.22,0.38,1]},
  {"id":"arm_l","parent":"guard","position":[-0.7,0.2,0.2],"scale":[0.3,0.85,0.3],"color":[0.2,0.32,0.5,1]},
  {"id":"arm_r","parent":"guard","position":[0.6125,0.0875,0.4],"scale":[0.3,0.45,0.8],"color":[0.2,0.32,0.5,1]},
  {"id":"cup","parent":"guard","position":[0.775,0.25,0.775],"scale":[0.475,0.55,0.475],"shape":"sphere","color":[0.98,0.94,0.86,1]},
  {"id":"cup_rim","parent":"cup","position":[0,0.42,0],"scale":[1.15,0.22,1.15],"color":[0.96,0.9,0.78,1]},
  {"id":"cup_handle","parent":"cup","position":[0.38,0,0],"scale":[0.35,0.55,0.18],"color":[0.94,0.88,0.76,1]},
  {"id":"eye_0","parent":"guard","position":[-0.15,0.86,0.34],"scale":[0.065,0.085,0.05],"color":[0.025,0.02,0.01,1]},
  {"id":"eye_1","parent":"guard","position":[0.15,0.86,0.34],"scale":[0.065,0.085,0.05],"color":[0.025,0.02,0.01,1]}
]"#;

const HOST_SCENE: &str = r#"{"version":1,"camera":{"eye":[0,7,16],"target":[0,0,0],"fov":48},
  "gravity":[0,-9.81,0]}"#;

const DOCK_POSE: PrefabPose = PrefabPose {
    position: [-10., 0., 0.],
    rotation: [0., 0., 0., 1.],
    scale: 1.,
};
const CAFE_POSE: PrefabPose = PrefabPose {
    position: [10., 0., 0.],
    rotation: [0., 0., 0., 1.],
    scale: 1.,
};

const GUARD_DOCK_POS: [f32; 3] = [-9.25, 0.55, 0.55];
const GUARD_CAFE_POS: [f32; 3] = [10.88, 0.56, 0.4];

const DOCK_CAMERA_EYE: [f32; 3] = [-10.8, 1.95, 4.75];
const DOCK_CAMERA_TARGET: [f32; 3] = [-9.7, 0.55, 0.40];
const CAFE_CAMERA_EYE: [f32; 3] = [12.4, 1.94, 3.8];
const CAFE_CAMERA_TARGET: [f32; 3] = [10.28, 0.73, -0.15];

#[derive(Default)]
struct Trip;
impl GameLogic for Trip {
    fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
}

#[derive(Debug, Deserialize)]
struct StopNote {
    venue: String,
    accent: String,
}

/// Strip author `body` components so a zone scene can load for display without physics.
pub fn clear_author_bodies(scene: &mut Scene) {
    for entity in &mut scene.entities {
        entity.body = None;
    }
}

/// Prepare a zone author scene for load: keep bodies with physics; otherwise body-free display.
pub fn compose_zone_scene(scene: Scene) -> Result<Scene, String> {
    #[cfg(not(feature = "physics"))]
    let mut scene = scene;
    #[cfg(not(feature = "physics"))]
    {
        clear_author_bodies(&mut scene);
        if let Some(id) = scene
            .entities
            .iter()
            .find_map(|entity| entity.body.as_ref().map(|_| entity.id.as_str()))
        {
            return Err(format!("{id}: display scene retained author body"));
        }
    }
    for entity in &scene.entities {
        entity.validate()?;
    }
    Ok(scene)
}

fn dock_scene(with_bootstrap: bool) -> Result<Scene, String> {
    let mut scene = Scene::parse(DOCK_SCENE)?;
    if with_bootstrap {
        let extra: Vec<Entity> =
            serde_json::from_str(BOOTSTRAP_ENTITIES).map_err(|e| e.to_string())?;
        for entity in &extra {
            entity.validate()?;
        }
        scene.entities.extend(extra);
    }
    compose_zone_scene(scene)
}

fn cafe_scene() -> Result<Scene, String> {
    compose_zone_scene(Scene::parse(CAFE_SCENE)?)
}

fn cafe_scene_unresolved_reference() -> Result<Scene, String> {
    let mut scene = cafe_scene()?;
    scene.entities.push(Entity {
        components: serde_json::Map::from_iter([("anchor".into(), json!({ "$entity": "ghost" }))]),
        ..Entity::new("sign")
    });
    Ok(scene)
}

fn count_suffix(world: &World, leaf: &str) -> usize {
    world
        .iter()
        .filter(|entity| {
            entity
                .id
                .rsplit_once('/')
                .is_some_and(|(_, tail)| tail == leaf)
        })
        .count()
}

fn frame_entity_ids(frame: &Value) -> Vec<String> {
    frame
        .get("entities")
        .and_then(|v| v.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|row| row.get("id").and_then(|id| id.as_str()).map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

fn assert_camera(frame: &Value) {
    for key in ["eye", "target"] {
        let cam = frame
            .get("camera")
            .and_then(|c| c.get(key))
            .and_then(|v| v.as_array())
            .unwrap_or_else(|| panic!("frame camera.{key}"));
        assert_eq!(cam.len(), 3);
        assert!(cam.iter().all(|n| n.as_f64().is_some()));
    }
}

fn sync_guard_pose(world: &mut World, pos: [f32; 3]) -> Result<(), String> {
    const ID: &str = "dock/guard";
    if !world.set_position(ID, pos) {
        return Err(format!("missing entity {ID}"));
    }
    #[cfg(feature = "physics")]
    if world
        .get(ID)
        .and_then(|e| e.body.as_ref())
        .is_some_and(|b| b.kind == BodyKind::Dynamic)
    {
        let state = world.dynamic_body_state(ID)?;
        world.restore_dynamic_body(ID, state)?;
    }
    Ok(())
}

fn capture_frame(
    runtime: &mut Runtime<Trip>,
    guard_pos: [f32; 3],
    eye: [f32; 3],
    target: [f32; 3],
) -> Result<Value, String> {
    sync_guard_pose(&mut runtime.world, guard_pos)?;
    runtime.world.camera.eye = eye;
    runtime.world.camera.target = target;
    runtime.step_fixed(Input::default());
    let frame: Value = serde_json::from_str(&runtime.frame_json()).map_err(|e| e.to_string())?;
    assert_camera(&frame);
    for id in ["dock/guard", "dock/head", "dock/cup"] {
        assert!(
            frame["entities"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["id"] == id && e["visible"] == true),
            "hidden or missing {id}"
        );
    }
    Ok(frame)
}

fn assert_stop_notes(rt: &Runtime<Trip>) -> Result<(), String> {
    let dock_note: StopNote = rt.world.read_resource("dock/stop_note", 1)?;
    let cafe_note: StopNote = rt.world.read_resource("cafe/stop_note", 1)?;
    if dock_note.venue != "dock"
        || dock_note.accent != "harbor-teal"
        || cafe_note.venue != "cafe"
        || cafe_note.accent != "espresso"
    {
        return Err("scoped stop_note mismatch".into());
    }
    Ok(())
}

fn fresh_host() -> Result<Runtime<Trip>, String> {
    Runtime::from_json(HOST_SCENE)
}

fn assert_world_stats(world: &World, bodies: usize, colliders: usize, entities: usize) {
    let stats = world.stats();
    assert_eq!(stats.bodies, bodies);
    assert_eq!(stats.colliders, colliders);
    assert_eq!(stats.entities, entities);
}

/// One zone-owned data resource in a lifetime snapshot.
///
/// `bytes` is the JSON serialization length of the `DataResource` (wire size),
/// not an in-process RAM estimate.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LifetimeResource {
    pub id: String,
    pub owner: String,
    pub bytes: usize,
}

/// One consumer-tracked signal reader in a lifetime snapshot.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LifetimeSubscription {
    pub id: String,
    pub owner: String,
    pub event: String,
}

/// Host-supplied lifetime snapshot for `tools/scene-diagnostics.mjs` `inspectLifetime`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LifetimeSnapshot {
    pub owners: Vec<String>,
    pub resources: Vec<LifetimeResource>,
    pub subscriptions: Vec<LifetimeSubscription>,
}

/// First dock→cafe unload pair captured for lifetime diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TripLifetime {
    pub before: LifetimeSnapshot,
    pub after: LifetimeSnapshot,
}

/// One dynamic body row for `tools/zone-physics.mjs` (no `sleeping`; Rapier wrapper omits it).
#[cfg(feature = "physics")]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhysicsBody {
    pub id: String,
    pub owner: String,
    pub position: [f32; 3],
    pub velocity: [f32; 3],
}

/// Zone owners plus dynamic bodies at one transfer boundary.
#[cfg(feature = "physics")]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PhysicsSnapshot {
    pub owners: Vec<String>,
    pub bodies: Vec<PhysicsBody>,
}

/// First-cycle dynamic body telemetry around dock→cafe transfer and dock unload.
#[cfg(feature = "physics")]
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TripPhysics {
    pub before: PhysicsSnapshot,
    pub after: PhysicsSnapshot,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TripReport {
    pub cycles: u32,
    pub guards: usize,
    pub cups: usize,
    pub bodies: usize,
    pub entities: usize,
    pub stale_rejected: bool,
    pub rollback: bool,
    pub lifetime: TripLifetime,
    #[cfg(feature = "physics")]
    pub physics: TripPhysics,
    pub frames: [Value; 2],
}

/// JSON wire length of a `DataResource` (serialized bytes, not RAM).
pub fn serialized_resource_bytes(resource: &DataResource) -> Result<usize, String> {
    serde_json::to_vec(resource)
        .map(|bytes| bytes.len())
        .map_err(|e| e.to_string())
}

/// Channel event label for the visit reader, derived from the subscribed type.
pub fn visit_signal_event() -> &'static str {
    std::any::type_name::<&'static str>()
}

fn track_visit_subscription(owner: &str, subscriptions: &mut Vec<LifetimeSubscription>) {
    subscriptions.retain(|row| row.id != VISIT_SUB_ID);
    subscriptions.push(LifetimeSubscription {
        id: VISIT_SUB_ID.to_owned(),
        owner: owner.to_owned(),
        event: visit_signal_event().to_owned(),
    });
    subscriptions.sort_by(|a, b| a.id.cmp(&b.id));
}

/// Map `ZoneSnapshot` dynamic rows into the zone-physics body contract (id, owner, position, velocity).
#[cfg(feature = "physics")]
pub fn physics_snapshot(snap: &ZoneSnapshot) -> PhysicsSnapshot {
    let owners: Vec<String> = snap.zones.keys().cloned().collect();
    let mut bodies = Vec::new();
    for (owner, zone) in &snap.zones {
        for entry in &zone.entities {
            if let Some(state) = entry.dynamic {
                bodies.push(PhysicsBody {
                    id: entry.id.clone(),
                    owner: owner.clone(),
                    position: state.position,
                    velocity: state.linear_velocity,
                });
            }
        }
    }
    bodies.sort_by(|a, b| a.id.cmp(&b.id));
    PhysicsSnapshot { owners, bodies }
}

/// Build a diagnostics snapshot from loaded zone names, a `ZoneSnapshot`, and
/// the consumer's currently tracked signal readers.
pub fn lifetime_snapshot(
    zones: &ZoneSet,
    snap: &ZoneSnapshot,
    subscriptions: &[LifetimeSubscription],
) -> Result<LifetimeSnapshot, String> {
    let owners: Vec<String> = zones.names().map(str::to_owned).collect();
    for name in snap.zones.keys() {
        if !owners.iter().any(|owner| owner == name) {
            return Err(format!("snapshot zone not loaded: {name}"));
        }
    }
    for owner in &owners {
        if !snap.zones.contains_key(owner) {
            return Err(format!("loaded zone missing from snapshot: {owner}"));
        }
    }
    let mut resources = Vec::new();
    for (owner, zone) in &snap.zones {
        for (local, resource) in &zone.resources {
            resources.push(LifetimeResource {
                id: format!("{owner}/{local}"),
                owner: owner.clone(),
                bytes: serialized_resource_bytes(resource)?,
            });
        }
    }
    resources.sort_by(|a, b| a.id.cmp(&b.id));
    let mut subscriptions = subscriptions.to_vec();
    subscriptions.sort_by(|a, b| a.id.cmp(&b.id));
    let mut seen = std::collections::BTreeSet::new();
    for row in &subscriptions {
        if !seen.insert(row.id.as_str()) {
            return Err(format!("duplicate subscription id: {}", row.id));
        }
    }
    Ok(LifetimeSnapshot {
        owners,
        resources,
        subscriptions,
    })
}

/// Author-facing zone trip: load, transfer, snapshot round-trip, and restore.
pub fn zone_trip_scenario() -> Result<TripReport, String> {
    let mut rt = fresh_host()?;
    let mut zones = ZoneSet::default();
    let mut subscriptions = Vec::new();
    track_visit_subscription("dock", &mut subscriptions);
    let mut reader: SignalReader<&'static str> = rt.world.subscribe();
    let mut bootstrap_pending = true;
    let mut stale_rejected = false;
    let mut rollback = false;
    let mut lifetime = None;
    #[cfg(feature = "physics")]
    let mut physics = None;
    let mut dock_frame = json!(null);
    let mut cafe_frame = json!(null);
    let mut expected_bodies = 0usize;
    let mut expected_colliders = 0usize;
    let mut expected_entities = 0usize;

    for cycle in 0..20 {
        if !zones.contains("dock") {
            let scene = dock_scene(bootstrap_pending)?;
            bootstrap_pending = false;
            zones.load(&mut rt.world, "dock", &scene, DOCK_POSE)?;
        }
        assert!(
            !zones.contains("cafe"),
            "cafe must not load before the dock render frame (cycle {cycle})"
        );

        if cycle == 0 {
            assert_eq!(zones.entity_count("dock"), Some(DOCK_ZONE_ENTITY_COUNT));
            assert_eq!(zones.resource_count("dock"), Some(1));
            let duplicate = dock_scene(false)?;
            let entities_before = rt.world.stats().entities;
            assert!(zones
                .load(&mut rt.world, "dock", &duplicate, DOCK_POSE)
                .is_err());
            assert_eq!(rt.world.stats().entities, entities_before);
            assert!(zones.contains("dock"));
            assert!(rt.world.get("dock/guard").is_some());
            stale_rejected = true;
        }

        let cycle_guard_key = rt
            .world
            .key("dock/guard")
            .ok_or_else(|| "dock/guard handle missing".to_string())?;
        let dock_post_key = rt
            .world
            .key("dock/post")
            .ok_or_else(|| "dock/post handle missing".to_string())?;

        assert!(rt.world.read_signals(&mut reader).is_empty());

        sync_guard_pose(&mut rt.world, GUARD_DOCK_POS)?;
        rt.world.emit_signal("dock");
        rt.step_fixed(Input::default());
        let dock_hits = rt.world.read_signals(&mut reader);
        assert_eq!(dock_hits, ["dock"]);
        assert!(rt.world.read_signals(&mut reader).is_empty());

        dock_frame = capture_frame(&mut rt, GUARD_DOCK_POS, DOCK_CAMERA_EYE, DOCK_CAMERA_TARGET)?;
        let dock_ids = frame_entity_ids(&dock_frame);
        assert!(dock_ids.iter().all(|id| id.starts_with("dock/")));
        assert!(!dock_ids.iter().any(|id| id.starts_with("cafe/")));
        assert!(dock_ids.iter().any(|id| id == "dock/pier"));
        assert!(dock_ids.iter().any(|id| id == "dock/guard"));
        assert!(dock_ids.iter().any(|id| id == "dock/cup"));

        if cycle == 0 {
            let stats_before = rt.world.stats();
            let snap_before = zones.snapshot(&rt.world)?;
            let snap_wire = serde_json::to_string(&snap_before).map_err(|e| e.to_string())?;
            assert!(zones
                .load(
                    &mut rt.world,
                    "cafe",
                    &cafe_scene_unresolved_reference()?,
                    CAFE_POSE,
                )
                .is_err());
            assert_eq!(rt.world.stats(), stats_before);
            let snap_after = zones.snapshot(&rt.world)?;
            assert_eq!(
                snap_wire,
                serde_json::to_string(&snap_after).map_err(|e| e.to_string())?
            );
            assert!(!zones.contains("cafe"));
            assert!(rt.world.resource("dock/stop_note").is_some());
        }

        zones.load(&mut rt.world, "cafe", &cafe_scene()?, CAFE_POSE)?;
        assert_stop_notes(&rt)?;

        #[cfg(feature = "physics")]
        let physics_before = if cycle == 0 {
            Some(physics_snapshot(&zones.snapshot(&rt.world)?))
        } else {
            None
        };

        zones.transfer(&mut rt.world, "dock", "cafe", "guard")?;
        sync_guard_pose(&mut rt.world, GUARD_CAFE_POS)?;
        rt.world.emit_signal("cafe");
        rt.step_fixed(Input::default());
        assert_eq!(rt.world.read_signals(&mut reader), ["cafe"]);
        assert!(rt.world.read_signals(&mut reader).is_empty());

        assert_eq!(
            rt.world.key("dock/guard"),
            Some(cycle_guard_key),
            "guard key before dock unload"
        );

        let before_snap = if cycle == 0 {
            Some(lifetime_snapshot(
                &zones,
                &zones.snapshot(&rt.world)?,
                &subscriptions,
            )?)
        } else {
            None
        };

        zones.unload(&mut rt.world, "dock")?;
        assert!(rt.world.entity(dock_post_key).is_none());
        assert!(rt.world.get("dock/post").is_none());
        assert!(rt.world.get("dock/guard").is_some());
        assert!(rt.world.resource("dock/stop_note").is_none());
        assert!(rt.world.resource("cafe/stop_note").is_some());

        #[cfg(feature = "physics")]
        if let Some(before) = physics_before {
            physics = Some(TripPhysics {
                before,
                after: physics_snapshot(&zones.snapshot(&rt.world)?),
            });
        }

        // Close old visit reader on unload; open a cafe-owned reader with no stale events.
        drop(std::mem::replace(&mut reader, {
            track_visit_subscription("cafe", &mut subscriptions);
            rt.world.subscribe::<&'static str>()
        }));
        assert!(
            rt.world.read_signals(&mut reader).is_empty(),
            "stale event after visit reader reopen"
        );

        if let Some(before) = before_snap {
            let after = lifetime_snapshot(&zones, &zones.snapshot(&rt.world)?, &subscriptions)?;
            lifetime = Some(TripLifetime { before, after });
        }

        cafe_frame = capture_frame(&mut rt, GUARD_CAFE_POS, CAFE_CAMERA_EYE, CAFE_CAMERA_TARGET)?;
        let cafe_ids = frame_entity_ids(&cafe_frame);
        assert!(cafe_ids.iter().any(|id| id == "cafe/floor"));
        assert!(cafe_ids.iter().any(|id| id == "dock/guard"));
        assert!(!cafe_ids.iter().any(|id| id == "dock/floor"));
        assert!(!cafe_ids.iter().any(|id| id == "dock/post"));

        let snap = zones.snapshot(&rt.world)?;
        assert_eq!(
            rt.world.key("dock/guard"),
            Some(cycle_guard_key),
            "guard key before save"
        );

        let wire = serde_json::to_string(&snap).map_err(|e| e.to_string())?;
        let snap_round: ZoneSnapshot = serde_json::from_str(&wire).map_err(|e| e.to_string())?;

        let old_scene = rt.world.scene_id();

        let mut fresh = fresh_host()?;
        let mut fresh_zones = ZoneSet::default();
        fresh_zones.restore(&mut fresh.world, snap_round.clone())?;

        assert_ne!(fresh.world.scene_id(), old_scene);
        assert_eq!(
            fresh.world.read_signals(&mut reader),
            &[] as &[&str],
            "stale reader on prior scene"
        );
        drop(std::mem::replace(&mut reader, {
            track_visit_subscription("dock", &mut subscriptions);
            fresh.world.subscribe::<&'static str>()
        }));
        assert!(fresh.world.read_signals(&mut reader).is_empty());

        assert!(fresh_zones.restore(&mut fresh.world, snap_round).is_err());
        assert!(fresh.world.get("dock/guard").is_some());
        rollback = true;

        fresh_zones.load(&mut fresh.world, "dock", &dock_scene(false)?, DOCK_POSE)?;
        assert!(fresh.world.entity(dock_post_key).is_none());
        let fresh_post_key = fresh
            .world
            .key("dock/post")
            .ok_or_else(|| "dock/post missing after reload".to_string())?;
        assert_ne!(dock_post_key, fresh_post_key);

        fresh_zones.transfer(&mut fresh.world, "cafe", "dock", "dock/guard")?;
        fresh_zones.unload(&mut fresh.world, "cafe")?;
        assert!(!fresh_zones.contains("cafe"));
        assert!(fresh.world.resource("cafe/stop_note").is_none());
        assert!(fresh.world.resource("dock/stop_note").is_some());

        assert_eq!(count_suffix(&fresh.world, "guard"), 1);
        assert_eq!(count_suffix(&fresh.world, "cup"), 1);
        assert_eq!(
            fresh_zones.entity_count("dock"),
            Some(DOCK_ZONE_ENTITY_COUNT)
        );

        let stats = fresh.world.stats();
        if cycle == 0 {
            expected_bodies = stats.bodies;
            expected_colliders = stats.colliders;
            expected_entities = stats.entities;
        } else {
            assert_eq!(stats.bodies, expected_bodies);
            assert_eq!(stats.colliders, expected_colliders);
            assert_eq!(stats.entities, expected_entities);
        }

        sync_guard_pose(&mut fresh.world, GUARD_DOCK_POS)?;
        fresh.step_fixed(Input::default());

        rt = fresh;
        zones = fresh_zones;
    }

    assert_eq!(count_suffix(&rt.world, "guard"), 1);
    assert_eq!(count_suffix(&rt.world, "cup"), 1);
    assert!(!bootstrap_pending);
    assert_world_stats(
        &rt.world,
        expected_bodies,
        expected_colliders,
        expected_entities,
    );

    Ok(TripReport {
        cycles: 20,
        guards: count_suffix(&rt.world, "guard"),
        cups: count_suffix(&rt.world, "cup"),
        bodies: expected_bodies,
        entities: expected_entities,
        stale_rejected,
        rollback,
        lifetime: lifetime.ok_or_else(|| "missing first-transition lifetime".to_string())?,
        #[cfg(feature = "physics")]
        physics: physics.ok_or_else(|| "missing first-transition physics".to_string())?,
        frames: [dock_frame, cafe_frame],
    })
}

/// Serialize a trip report to the standard one-line JSON contract.
pub fn report_json(report: &TripReport) -> Result<String, String> {
    serde_json::to_string(report).map_err(|e| e.to_string())
}

/// Parse a previously emitted trip report JSON.
pub fn parse_report_json(text: &str) -> Result<TripReport, String> {
    serde_json::from_str(text).map_err(|e| e.to_string())
}

fn main() {
    match zone_trip_scenario() {
        Ok(report) => match report_json(&report) {
            Ok(line) => println!("{line}"),
            Err(err) => {
                eprintln!("{err}");
                std::process::exit(1);
            }
        },
        Err(err) => {
            eprintln!("{err}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod report_tests {
    use super::*;
    use serde_json::json;

    fn sample_lifetime() -> TripLifetime {
        TripLifetime {
            before: LifetimeSnapshot {
                owners: vec!["cafe".into(), "dock".into()],
                resources: vec![
                    LifetimeResource {
                        id: "cafe/stop_note".into(),
                        owner: "cafe".into(),
                        bytes: 48,
                    },
                    LifetimeResource {
                        id: "dock/stop_note".into(),
                        owner: "dock".into(),
                        bytes: 52,
                    },
                ],
                subscriptions: vec![LifetimeSubscription {
                    id: VISIT_SUB_ID.into(),
                    owner: "dock".into(),
                    event: visit_signal_event().into(),
                }],
            },
            after: LifetimeSnapshot {
                owners: vec!["cafe".into()],
                resources: vec![LifetimeResource {
                    id: "cafe/stop_note".into(),
                    owner: "cafe".into(),
                    bytes: 48,
                }],
                subscriptions: vec![LifetimeSubscription {
                    id: VISIT_SUB_ID.into(),
                    owner: "cafe".into(),
                    event: visit_signal_event().into(),
                }],
            },
        }
    }

    #[cfg(feature = "physics")]
    fn sample_physics() -> TripPhysics {
        TripPhysics {
            before: PhysicsSnapshot {
                owners: vec!["cafe".into(), "dock".into()],
                bodies: vec![PhysicsBody {
                    id: "dock/guard".into(),
                    owner: "dock".into(),
                    position: [-9.25, 0.55, 0.55],
                    velocity: [0.0, 0.0, 0.0],
                }],
            },
            after: PhysicsSnapshot {
                owners: vec!["cafe".into()],
                bodies: vec![PhysicsBody {
                    id: "dock/guard".into(),
                    owner: "cafe".into(),
                    position: [10.88, 0.56, 0.4],
                    velocity: [0.0, 0.0, 0.0],
                }],
            },
        }
    }

    fn sample_report() -> TripReport {
        TripReport {
            cycles: 20,
            guards: 1,
            cups: 1,
            bodies: 2,
            entities: 7,
            stale_rejected: true,
            rollback: true,
            lifetime: sample_lifetime(),
            #[cfg(feature = "physics")]
            physics: sample_physics(),
            frames: [
                json!({
                    "camera": { "eye": [0.0, 1.0, 2.0], "target": [0.0, 0.0, 0.0] },
                    "entities": [{ "id": "dock/pier" }, { "id": "dock/guard" }, { "id": "dock/cup" }]
                }),
                json!({
                    "camera": { "eye": [3.0, 1.0, 2.0], "target": [1.0, 0.0, 0.0] },
                    "entities": [{ "id": "cafe/floor" }, { "id": "dock/guard" }, { "id": "dock/cup" }]
                }),
            ],
        }
    }

    #[test]
    fn report_json_uses_camel_case_contract_keys() {
        let text = report_json(&sample_report()).expect("serialize");
        let value: Value = serde_json::from_str(&text).expect("parse");
        assert_eq!(value["cycles"], 20);
        assert_eq!(value["guards"], 1);
        assert_eq!(value["cups"], 1);
        assert_eq!(value["staleRejected"], true);
        assert_eq!(value["rollback"], true);
        assert!(value.get("stale_rejected").is_none());
        assert!(value["lifetime"]["before"]["owners"].is_array());
        assert!(value["lifetime"]["after"]["owners"].is_array());
        assert!(value["frames"].as_array().is_some_and(|f| f.len() == 2));
        #[cfg(feature = "physics")]
        {
            assert!(value["physics"]["before"]["owners"].is_array());
            assert!(value["physics"]["after"]["bodies"].is_array());
            let body = &value["physics"]["before"]["bodies"][0];
            assert!(body.get("sleeping").is_none());
            assert!(body.get("id").is_some());
            assert!(body.get("owner").is_some());
            assert!(body.get("position").is_some());
            assert!(body.get("velocity").is_some());
        }
        #[cfg(not(feature = "physics"))]
        assert!(value.get("physics").is_none());
    }

    #[test]
    fn report_json_round_trip_preserves_fields() {
        let report = sample_report();
        let text = report_json(&report).expect("serialize");
        let parsed = parse_report_json(&text).expect("parse");
        assert_eq!(parsed, report);
        assert_eq!(parsed.guards, 1);
        assert_eq!(parsed.cups, 1);
        assert!(parsed.stale_rejected);
        assert!(parsed.rollback);
        assert_eq!(parsed.lifetime, sample_lifetime());
        #[cfg(feature = "physics")]
        assert_eq!(parsed.physics, sample_physics());
    }

    #[cfg(feature = "physics")]
    #[test]
    fn parse_report_json_rejects_missing_physics() {
        let err = parse_report_json(
            r#"{
              "cycles":20,"guards":1,"cups":1,"bodies":2,"entities":7,
              "staleRejected":true,"rollback":true,
              "lifetime":{
                "before":{"owners":[],"resources":[],"subscriptions":[]},
                "after":{"owners":[],"resources":[],"subscriptions":[]}
              },
              "frames":[{
                "camera":{"eye":[0,1,2],"target":[0,0,0]},
                "entities":[{"id":"dock/pier"}]
              },{
                "camera":{"eye":[3,1,2],"target":[1,0,0]},
                "entities":[{"id":"cafe/floor"}]
              }]
            }"#,
        )
        .expect_err("missing physics");
        assert!(!err.is_empty());
    }

    #[test]
    fn parse_report_json_rejects_empty_input() {
        let err = parse_report_json("").expect_err("empty");
        assert!(!err.is_empty());
    }

    #[test]
    fn parse_report_json_rejects_missing_required_fields() {
        let err = parse_report_json(r#"{"cycles":20,"guards":1}"#).expect_err("incomplete");
        assert!(!err.is_empty());
    }

    #[test]
    fn parse_report_json_rejects_missing_lifetime() {
        let err = parse_report_json(
            r#"{
              "cycles":20,"guards":1,"cups":1,"bodies":2,"entities":7,
              "staleRejected":true,"rollback":true,
              "frames":[{
                "camera":{"eye":[0,1,2],"target":[0,0,0]},
                "entities":[{"id":"dock/pier"}]
              },{
                "camera":{"eye":[3,1,2],"target":[1,0,0]},
                "entities":[{"id":"cafe/floor"}]
              }]
            }"#,
        )
        .expect_err("missing lifetime");
        assert!(!err.is_empty());
    }

    #[test]
    fn parse_report_json_rejects_wrong_frame_arity() {
        let err = parse_report_json(
            r#"{
              "cycles":20,"guards":1,"cups":1,"bodies":2,"entities":7,
              "staleRejected":true,"rollback":true,
              "lifetime":{
                "before":{"owners":[],"resources":[],"subscriptions":[]},
                "after":{"owners":[],"resources":[],"subscriptions":[]}
              },
              "frames":[{}]
            }"#,
        )
        .expect_err("one frame");
        assert!(!err.is_empty());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_zone_trip_scenario_matches_contract() {
        let report = zone_trip_scenario().expect("scenario");
        assert_eq!(report.cycles, 20);
        assert_eq!(report.guards, 1);
        assert_eq!(report.cups, 1);
        assert!(report.stale_rejected);
        assert!(report.rollback);
        #[cfg(feature = "physics")]
        assert!(report.bodies >= 2);
        #[cfg(not(feature = "physics"))]
        assert_eq!(report.bodies, 0);
        assert!(report.entities >= DOCK_ZONE_ENTITY_COUNT);
        for frame in &report.frames {
            assert_camera(frame);
        }
        let dock_ids = frame_entity_ids(&report.frames[0]);
        assert!(dock_ids.iter().any(|id| id == "dock/pier"));
        assert!(!dock_ids.iter().any(|id| id.starts_with("cafe/")));
        let cafe_ids = frame_entity_ids(&report.frames[1]);
        assert!(cafe_ids.iter().any(|id| id == "cafe/floor"));
        assert!(!cafe_ids.iter().any(|id| id == "dock/floor"));

        assert_eq!(
            report.lifetime.before.owners,
            vec!["cafe".to_string(), "dock".to_string()]
        );
        assert_eq!(report.lifetime.after.owners, vec!["cafe".to_string()]);
        assert!(report
            .lifetime
            .before
            .resources
            .iter()
            .any(|row| row.id == "dock/stop_note" && row.owner == "dock" && row.bytes > 0));
        assert!(report
            .lifetime
            .before
            .resources
            .iter()
            .any(|row| row.id == "cafe/stop_note" && row.owner == "cafe" && row.bytes > 0));
        assert!(!report
            .lifetime
            .after
            .resources
            .iter()
            .any(|row| row.id == "dock/stop_note"));
        assert_eq!(report.lifetime.after.resources.len(), 1);
        assert_eq!(report.lifetime.after.resources[0].id, "cafe/stop_note");
        assert_eq!(
            report.lifetime.before.subscriptions,
            vec![LifetimeSubscription {
                id: VISIT_SUB_ID.into(),
                owner: "dock".into(),
                event: visit_signal_event().into(),
            }]
        );
        assert_eq!(
            report.lifetime.after.subscriptions,
            vec![LifetimeSubscription {
                id: VISIT_SUB_ID.into(),
                owner: "cafe".into(),
                event: visit_signal_event().into(),
            }]
        );
        let again = zone_trip_scenario().expect("scenario");
        assert_eq!(
            serde_json::to_string(&report.lifetime).unwrap(),
            serde_json::to_string(&again.lifetime).unwrap()
        );
        #[cfg(feature = "physics")]
        assert_eq!(
            serde_json::to_string(&report.physics).unwrap(),
            serde_json::to_string(&again.physics).unwrap()
        );
    }

    #[cfg(feature = "physics")]
    #[test]
    fn physics_telemetry_records_guard_owner_change() {
        let report = zone_trip_scenario().expect("scenario");
        assert_eq!(
            report.physics.before.owners,
            vec!["cafe".to_string(), "dock".to_string()]
        );
        assert_eq!(report.physics.after.owners, vec!["cafe".to_string()]);
        let before_guard = report
            .physics
            .before
            .bodies
            .iter()
            .find(|row| row.id == "dock/guard")
            .expect("guard before transfer");
        let after_guard = report
            .physics
            .after
            .bodies
            .iter()
            .find(|row| row.id == "dock/guard")
            .expect("guard after unload");
        assert_eq!(before_guard.owner, "dock");
        assert_eq!(after_guard.owner, "cafe");
        assert_eq!(before_guard.position.len(), 3);
        assert_eq!(after_guard.velocity.len(), 3);
        let wire = report_json(&report).expect("serialize");
        let value: Value = serde_json::from_str(&wire).expect("parse");
        for side in ["before", "after"] {
            for body in value["physics"][side]["bodies"].as_array().expect("bodies") {
                assert!(body.get("sleeping").is_none());
                assert!(body.get("id").is_some());
                assert!(body.get("owner").is_some());
                assert!(body.get("position").is_some());
                assert!(body.get("velocity").is_some());
            }
        }
    }

    #[cfg(not(feature = "physics"))]
    #[test]
    fn report_omits_physics_without_feature() {
        let report = zone_trip_scenario().expect("scenario");
        assert_eq!(report.bodies, 0);
        let wire = report_json(&report).expect("serialize");
        let value: Value = serde_json::from_str(&wire).expect("parse");
        assert!(value.get("physics").is_none());
        assert_eq!(value["bodies"], 0);
    }

    #[cfg(feature = "physics")]
    #[test]
    fn physics_snapshot_maps_dynamic_only_and_sorts_bodies() {
        let mut rt = fresh_host().unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(&mut rt.world, "dock", &dock_scene(true).unwrap(), DOCK_POSE)
            .unwrap();
        zones
            .load(&mut rt.world, "cafe", &cafe_scene().unwrap(), CAFE_POSE)
            .unwrap();
        let snap = zones.snapshot(&rt.world).unwrap();
        let physics = physics_snapshot(&snap);
        assert_eq!(physics.owners, vec!["cafe".to_string(), "dock".to_string()]);
        assert!(
            physics
                .bodies
                .iter()
                .any(|row| row.id == "dock/guard" && row.owner == "dock"),
            "expected dynamic guard under dock"
        );
        assert!(
            physics.bodies.iter().all(|row| snap.zones[&row.owner]
                .entities
                .iter()
                .any(|e| e.id == row.id && e.dynamic.is_some())),
            "only dynamic snapshot rows"
        );
        let ids: Vec<_> = physics.bodies.iter().map(|row| row.id.as_str()).collect();
        let mut sorted = ids.clone();
        sorted.sort();
        assert_eq!(ids, sorted);
        zones
            .transfer(&mut rt.world, "dock", "cafe", "guard")
            .unwrap();
        zones.unload(&mut rt.world, "dock").unwrap();
        let after = physics_snapshot(&zones.snapshot(&rt.world).unwrap());
        assert_eq!(after.owners, vec!["cafe".to_string()]);
        let guard = after
            .bodies
            .iter()
            .find(|row| row.id == "dock/guard")
            .expect("transferred guard");
        assert_eq!(guard.owner, "cafe");
    }

    #[test]
    fn dock_scene_without_bootstrap_excludes_guard() {
        let scene = dock_scene(false).unwrap();
        assert_eq!(scene.entities.len(), DOCK_AUTHOR_ENTITY_COUNT);
        assert!(scene.resources.contains_key("stop_note"));
        assert!(scene.entities.iter().any(|e| e.id == "pier"));
        assert!(scene.entities.iter().any(|e| e.id == "post"));
        assert!(scene.entities.iter().any(|e| e.id == "post_b"));
        assert!(!scene.entities.iter().any(|e| e.id == "guard"));
    }

    #[test]
    fn bootstrap_entities_validate_and_merge() {
        let scene = dock_scene(true).unwrap();
        assert_eq!(scene.entities.len(), DOCK_ZONE_ENTITY_COUNT);
        let guard = scene
            .entities
            .iter()
            .find(|e| e.id == "guard")
            .expect("guard");
        #[cfg(feature = "physics")]
        assert!(guard.body.is_some());
        #[cfg(not(feature = "physics"))]
        assert!(guard.body.is_none());
        assert!(guard.visible);
        assert!(scene
            .entities
            .iter()
            .any(|e| e.id == "cup" && e.parent.as_deref() == Some("guard")));
        assert!(scene
            .entities
            .iter()
            .any(|e| e.id == "cup_rim" && e.parent.as_deref() == Some("cup")));
    }

    #[test]
    fn clear_author_bodies_strips_every_entity_body() {
        let mut scene = Scene::parse(DOCK_SCENE).unwrap();
        assert!(scene.entities.iter().any(|e| e.body.is_some()));
        clear_author_bodies(&mut scene);
        assert!(scene.entities.iter().all(|e| e.body.is_none()));
        let composed = compose_zone_scene(scene).unwrap();
        assert!(composed.entities.iter().all(|e| e.body.is_none()));
    }

    #[cfg(not(feature = "physics"))]
    #[test]
    fn composed_scenes_are_body_free_for_display() {
        let dock = dock_scene(true).unwrap();
        assert!(dock.entities.iter().all(|e| e.body.is_none()));
        assert!(dock.entities.iter().any(|e| e.id == "guard"));
        let cafe = cafe_scene().unwrap();
        assert!(cafe.entities.iter().all(|e| e.body.is_none()));
        assert!(cafe.entities.iter().any(|e| e.id == "floor"));
    }

    #[cfg(not(feature = "physics"))]
    #[test]
    fn raw_author_bodies_rejected_without_physics_feature() {
        let mut rt = fresh_host().unwrap();
        let mut zones = ZoneSet::default();
        let scene = Scene::parse(DOCK_SCENE).unwrap();
        assert!(scene
            .entities
            .iter()
            .any(|e| e.id == "floor" && e.body.is_some()));
        let err = zones
            .load(&mut rt.world, "dock", &scene, DOCK_POSE)
            .expect_err("author bodies need physics");
        assert!(err.contains("physics"), "unexpected rejection: {err}");
    }

    #[cfg(feature = "physics")]
    #[test]
    fn composed_scenes_keep_author_bodies_with_physics() {
        let dock = dock_scene(true).unwrap();
        assert!(dock
            .entities
            .iter()
            .any(|e| e.id == "floor" && e.body.is_some()));
        assert!(dock
            .entities
            .iter()
            .any(|e| e.id == "guard" && e.body.is_some()));
        let cafe = cafe_scene().unwrap();
        assert!(cafe
            .entities
            .iter()
            .any(|e| e.id == "floor" && e.body.is_some()));
    }

    #[test]
    fn cafe_author_scene_covers_interior_ids() {
        let scene = cafe_scene().unwrap();
        assert_eq!(scene.entities.len(), CAFE_AUTHOR_ENTITY_COUNT);
        for id in ["floor", "post", "counter", "stool", "window", "back_wall"] {
            assert!(
                scene.entities.iter().any(|e| e.id == id),
                "missing cafe entity {id}"
            );
        }
    }

    #[test]
    fn dock_bootstrap_rejects_child_with_body() {
        let bad = r#"[{"id":"guard","body":{"kind":"dynamic","colliders":[{"shape":"capsule","radius":0.2,"height":0.6}]}},
          {"id":"shadow","parent":"guard","body":{"kind":"fixed","colliders":[{"shape":"box","size":[1,1,1]}]}}]"#;
        let entities: Vec<Entity> = serde_json::from_str(bad).unwrap();
        assert!(entities[0].validate().is_ok());
        assert_eq!(
            entities[1].validate().unwrap_err(),
            "shadow: physical bodies must be scene roots"
        );
    }

    #[test]
    fn stop_note_resource_versions_are_strict() {
        let mut rt = fresh_host().unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(
                &mut rt.world,
                "dock",
                &dock_scene(false).unwrap(),
                DOCK_POSE,
            )
            .unwrap();
        assert!(rt
            .world
            .read_resource::<StopNote>("dock/stop_note", 2)
            .is_err());
    }

    #[test]
    fn cafe_scene_unresolved_reference_fails_before_load() {
        let mut rt = fresh_host().unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(&mut rt.world, "dock", &dock_scene(true).unwrap(), DOCK_POSE)
            .unwrap();
        let before = rt.world.stats();
        let snap = zones.snapshot(&rt.world).unwrap();
        assert!(zones
            .load(
                &mut rt.world,
                "cafe",
                &cafe_scene_unresolved_reference().unwrap(),
                CAFE_POSE,
            )
            .is_err());
        assert_eq!(rt.world.stats(), before);
        assert_eq!(
            serde_json::to_string(&zones.snapshot(&rt.world).unwrap()).unwrap(),
            serde_json::to_string(&snap).unwrap()
        );
        assert!(!zones.contains("cafe"));
    }

    #[test]
    fn signal_reader_delivers_one_event_per_emit() {
        let mut rt = fresh_host().unwrap();
        let mut reader = rt.world.subscribe::<&'static str>();
        assert!(rt.world.read_signals(&mut reader).is_empty());
        rt.world.emit_signal("dock");
        rt.step_fixed(Input::default());
        assert_eq!(rt.world.read_signals(&mut reader), ["dock"]);
        assert!(rt.world.read_signals(&mut reader).is_empty());
        rt.world.emit_signal("cafe");
        rt.step_fixed(Input::default());
        assert_eq!(rt.world.read_signals(&mut reader), ["cafe"]);
        assert!(rt.world.read_signals(&mut reader).is_empty());

        let mut fresh = fresh_host().unwrap();
        let mut fresh_reader = fresh.world.subscribe::<&'static str>();
        assert!(fresh.world.read_signals(&mut fresh_reader).is_empty());
        fresh.step_fixed(Input::default());
        assert!(fresh.world.read_signals(&mut fresh_reader).is_empty());
    }

    #[test]
    fn lifetime_snapshot_uses_serialized_resource_bytes_not_ram() {
        let mut rt = fresh_host().unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(
                &mut rt.world,
                "dock",
                &dock_scene(false).unwrap(),
                DOCK_POSE,
            )
            .unwrap();
        zones
            .load(&mut rt.world, "cafe", &cafe_scene().unwrap(), CAFE_POSE)
            .unwrap();
        let snap = zones.snapshot(&rt.world).unwrap();
        let mut subscriptions = Vec::new();
        track_visit_subscription("dock", &mut subscriptions);
        let lifetime = lifetime_snapshot(&zones, &snap, &subscriptions).unwrap();
        assert_eq!(
            lifetime.owners,
            vec!["cafe".to_string(), "dock".to_string()]
        );
        let dock_note = snap.zones["dock"].resources.get("stop_note").unwrap();
        let cafe_note = snap.zones["cafe"].resources.get("stop_note").unwrap();
        let dock_bytes = serialized_resource_bytes(dock_note).unwrap();
        let cafe_bytes = serialized_resource_bytes(cafe_note).unwrap();
        assert_ne!(dock_bytes, std::mem::size_of_val(dock_note));
        assert_eq!(
            lifetime.resources,
            vec![
                LifetimeResource {
                    id: "cafe/stop_note".into(),
                    owner: "cafe".into(),
                    bytes: cafe_bytes,
                },
                LifetimeResource {
                    id: "dock/stop_note".into(),
                    owner: "dock".into(),
                    bytes: dock_bytes,
                },
            ]
        );
        assert_eq!(
            lifetime.subscriptions,
            vec![LifetimeSubscription {
                id: VISIT_SUB_ID.into(),
                owner: "dock".into(),
                event: visit_signal_event().into(),
            }]
        );
    }

    #[test]
    fn lifetime_snapshot_rejects_zone_set_mismatch_and_duplicate_subs() {
        let mut rt = fresh_host().unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(
                &mut rt.world,
                "dock",
                &dock_scene(false).unwrap(),
                DOCK_POSE,
            )
            .unwrap();
        let snap = zones.snapshot(&rt.world).unwrap();
        let err = lifetime_snapshot(&ZoneSet::default(), &snap, &[]).expect_err("unloaded owners");
        assert!(err.contains("snapshot zone not loaded"));

        let err = lifetime_snapshot(
            &zones,
            &ZoneSnapshot {
                zones: Default::default(),
            },
            &[],
        )
        .expect_err("empty snapshot");
        assert!(err.contains("missing from snapshot"));

        let dup = vec![
            LifetimeSubscription {
                id: "visit".into(),
                owner: "dock".into(),
                event: visit_signal_event().into(),
            },
            LifetimeSubscription {
                id: "visit".into(),
                owner: "cafe".into(),
                event: visit_signal_event().into(),
            },
        ];
        let err = lifetime_snapshot(&zones, &snap, &dup).expect_err("duplicate");
        assert!(err.contains("duplicate subscription id"));
    }

    #[test]
    fn visit_reader_reopen_after_unload_has_no_stale_event() {
        let mut rt = fresh_host().unwrap();
        let mut zones = ZoneSet::default();
        let mut subscriptions = Vec::new();
        track_visit_subscription("dock", &mut subscriptions);
        let mut reader = rt.world.subscribe::<&'static str>();
        zones
            .load(&mut rt.world, "dock", &dock_scene(true).unwrap(), DOCK_POSE)
            .unwrap();
        zones
            .load(&mut rt.world, "cafe", &cafe_scene().unwrap(), CAFE_POSE)
            .unwrap();
        rt.world.emit_signal("dock");
        rt.step_fixed(Input::default());
        assert_eq!(rt.world.read_signals(&mut reader), ["dock"]);
        zones
            .transfer(&mut rt.world, "dock", "cafe", "guard")
            .unwrap();
        zones.unload(&mut rt.world, "dock").unwrap();
        drop(std::mem::replace(&mut reader, {
            track_visit_subscription("cafe", &mut subscriptions);
            rt.world.subscribe::<&'static str>()
        }));
        assert!(rt.world.read_signals(&mut reader).is_empty());
        assert_eq!(
            subscriptions,
            vec![LifetimeSubscription {
                id: VISIT_SUB_ID.into(),
                owner: "cafe".into(),
                event: visit_signal_event().into(),
            }]
        );
    }

    #[test]
    fn stale_post_key_invalid_after_dock_unload() {
        let mut rt = fresh_host().unwrap();
        let mut zones = ZoneSet::default();
        zones
            .load(&mut rt.world, "dock", &dock_scene(true).unwrap(), DOCK_POSE)
            .unwrap();
        zones
            .load(&mut rt.world, "cafe", &cafe_scene().unwrap(), CAFE_POSE)
            .unwrap();
        zones
            .transfer(&mut rt.world, "dock", "cafe", "guard")
            .unwrap();
        let post_key = rt.world.key("dock/post").expect("post");
        let guard_key = rt.world.key("dock/guard").expect("guard");
        zones.unload(&mut rt.world, "dock").unwrap();
        assert!(rt.world.entity(post_key).is_none());
        assert!(rt.world.entity(guard_key).is_some());
    }
}
