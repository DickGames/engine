//! Headless fixed-step scene runtime shared by the web and native runners.
pub mod actions;
pub mod arena;
mod frame_delta;
pub use frame_delta::FrameHistory;
mod signals;
pub use signals::SignalReader;
mod locomotion;
pub use locomotion::{LocomotionAnimator, LocomotionPhase};
mod movement_audio;
pub use movement_audio::{MovementAudio, MovementClips};
mod animation;
pub use animation::{AnimationState, AnimationTransition, Animator};
mod physics_debug;
pub use physics_debug::{DebugCollider, DebugContact, DebugContactPoint, DebugSweep, PhysicsDebugSnapshot};
mod collider;
pub use collider::{ColliderGeometry, ColliderPart};
mod navigation;
pub use navigation::{NavAgent, NavLayer, NavLink, NavObstacle, NavProfile, NavStatus, NavSurface, Navigation};
mod query;
pub use query::Component;
mod prefab;
pub mod district_state;
mod district_support;
mod save;
pub use prefab::{PrefabInstance, PrefabPose};
mod scene;
pub use save::{SaveDocument, SaveValue};
#[cfg(not(target_arch = "wasm32"))]
mod save_files;
#[cfg(not(target_arch = "wasm32"))]
pub use save_files::FileSlots;
pub use scene::*;
#[cfg(feature = "physics")]
mod physics;
#[cfg(feature = "physics")]
mod character_motor;
#[cfg(feature = "physics")]
pub use character_motor::{CharacterMotor, CharacterMotorState};
#[cfg(feature = "physics")]
pub use physics::DynamicBodyState;
use glam::{Mat4, Quat, Vec3};
use serde::{Deserialize, Serialize};
use slotmap::SlotMap;
use std::collections::HashMap;

pub const DT: f32 = 1.0 / 60.;
slotmap::new_key_type! { struct SlotKey; }
/// A handle is scoped to one scene instance and stays invalid after restart.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct EntityKey {
    scene: u64,
    slot: SlotKey,
}
static NEXT_SCENE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct WorldStats {
    pub entities: usize,
    pub bodies: usize,
    pub colliders: usize,
}
#[derive(Clone, Copy)]
struct Pose {
    position: V3,
    rotation: [f32; 4],
}
impl Pose {
    fn of(e: &Entity) -> Self {
        Self {
            position: e.position,
            rotation: e.rotation,
        }
    }
    fn blend(self, to: Self, alpha: f32) -> Self {
        Self {
            position: Vec3::from(self.position)
                .lerp(to.position.into(), alpha)
                .into(),
            rotation: Quat::from_array(self.rotation)
                .slerp(Quat::from_array(to.rotation), alpha)
                .to_array(),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Input {
    pub x: f32,
    pub z: f32,
    pub interact: bool,
    pub restart: bool,
}
impl Input {
    fn normalized(self) -> Self {
        let x = if self.x.is_finite() {
            self.x.clamp(-1., 1.)
        } else {
            0.
        };
        let z = if self.z.is_finite() {
            self.z.clamp(-1., 1.)
        } else {
            0.
        };
        let size = (x * x + z * z).sqrt().max(1.);
        Self {
            x: x / size,
            z: z / size,
            ..self
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Contact {
    pub a: String,
    pub b: String,
    pub started: bool,
}
impl Contact {
    pub fn other<'a>(&'a self, id: &str) -> Option<&'a str> {
        if self.a == id {
            Some(&self.b)
        } else if self.b == id {
            Some(&self.a)
        } else {
            None
        }
    }
}
#[derive(Debug, Serialize)]
pub struct GameEvent {
    pub kind: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<V3>,
}
#[derive(Clone, Copy, Debug, Serialize)]
pub struct CharacterMotion {
    pub translation: V3,
    /// Swept world-space displacement contributed by a moving support.
    pub support_translation: V3,
    pub grounded: bool,
    pub hits: usize,
}

impl CharacterMotion {
    /// Displacement of the character relative to the surface carrying it.
    pub fn relative_translation(&self) -> V3 {
        (Vec3::from(self.translation) - Vec3::from(self.support_translation)).into()
    }
}

/// A translational sweep hit. Distance, obstacle contact point and outward normal are in world space.
#[cfg(feature = "physics")]
#[derive(Clone, Copy, Debug)]
pub struct ShapeHit<'a> {
    pub entity: &'a str,
    pub distance: f32,
    pub point: V3,
    pub normal: V3,
}

/// Collision groups, inclusion of triggers and optional ignored entity for scene queries.
#[cfg(feature = "physics")]
#[derive(Clone, Copy, Debug)]
pub struct RayFilter<'a> {
    pub layers: u32,
    pub mask: u32,
    pub include_sensors: bool,
    pub exclude: Option<&'a str>,
}

#[cfg(feature = "physics")]
impl Default for RayFilter<'_> {
    fn default() -> Self {
        Self {
            layers: u32::MAX,
            mask: u32::MAX,
            include_sensors: false,
            exclude: None,
        }
    }
}

pub trait GameLogic: Default {
    const SAVE_VERSION: u32 = 1;
    fn save_state(&self, _world: &World) -> Result<SaveValue, String> {
        Err("Game has not implemented save_state".into())
    }
    fn load_state(&mut self, _world: &mut World, _state: SaveValue) -> Result<(), String> {
        Err("Game has not implemented load_state".into())
    }
    /// Convert the game's payload from version `from` to the next version.
    fn migrate_save(from: u32, _state: SaveValue) -> Result<SaveValue, String> {
        Err(format!("Missing save migration from version {from}"))
    }
    fn start(&mut self, _world: &mut World) {}
    /// Runs once at the start of a fixed tick, before stepping the physics world.
    fn pre_physics(&mut self, _world: &mut World, _input: Input) {}
    /// Runs after physics has synchronized transforms and produced this tick's contacts.
    fn fixed_update(&mut self, world: &mut World, input: Input, events: &[Contact]);
    /// Runs after fixed_update, with the same input, contact batch and UI actions.
    fn post_update(&mut self, _world: &mut World, _input: Input, _events: &[Contact]) {}
}

mod follow_camera;
use follow_camera::FollowCamera;

pub struct World {
    resources: DataResources,
    navigation: Option<Navigation>,
    scene_id: u64,
    prefab_library: HashMap<String, std::sync::Arc<Vec<Entity>>>,
    entities: SlotMap<SlotKey, Entity>,
    names: HashMap<String, SlotKey>,
    previous: HashMap<SlotKey, Pose>,
    presentation_changes: frame_delta::Changes,
    animations: HashMap<SlotKey, animation::AnimationPlayer>,
    children: HashMap<String, Vec<SlotKey>>,
    pub hud: Hud,
    pub camera: Camera,
    follow_camera: Option<FollowCamera>,
    pub lighting: Lighting,
    pub tick: u64,
    pub game_events: Vec<GameEvent>,
    ui_actions: Vec<String>,
    signals: signals::Signals,
    #[cfg(feature = "physics")]
    debug_sweeps: Option<Vec<DebugSweep>>,
    #[cfg(feature = "physics")]
    physics: Option<physics::Physics>,
    #[cfg(feature = "physics")]
    gravity: V3,
}
impl World {
    /// Process-local identity of this world instance, including after a reset or checkpoint load.
    pub fn scene_id(&self) -> u64 {
        self.scene_id
    }

    fn from_scene(scene: &Scene) -> Result<Self, String> {
        let mut world = Self {
            resources: scene.resources.clone(),
            navigation: scene.navigation.as_ref().map(Navigation::from_surface),
            scene_id: NEXT_SCENE.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            prefab_library: scene.prefab_library.clone(),
            previous: HashMap::new(),
            presentation_changes: Default::default(),
            animations: HashMap::new(),
            children: HashMap::new(),
            entities: SlotMap::with_key(),
            names: HashMap::new(),
            hud: scene.hud.clone(),
            camera: scene.camera.clone(),
            follow_camera: None,
            lighting: scene.lighting.clone(),
            tick: 0,
            game_events: vec![],
            ui_actions: vec![],
            signals: Default::default(),
            #[cfg(feature = "physics")]
            gravity: scene.gravity,
            #[cfg(feature = "physics")]
            debug_sweeps: None,
            #[cfg(feature = "physics")]
            physics: None,
        };
        for e in &scene.entities {
            world.insert(e.clone())?;
        }
        Ok(world)
    }
    fn insert(&mut self, e: Entity) -> Result<EntityKey, String> {
        #[cfg(feature = "physics")]
        if self.physics.as_ref().is_some_and(|p| p.contains_body(&e.id)) {
            return Err(format!("occupied physics id {}", e.id));
        }
        if e.body.is_some() {
            #[cfg(feature = "physics")]
            self.physics
                .get_or_insert_with(|| physics::Physics::new(self.gravity))
                .add(&e);
            #[cfg(not(feature = "physics"))]
            return Err(format!("{}: scene needs the physics feature", e.id));
        }
        let name = e.id.clone();
        let key = self.entities.insert(e);
        if let Some(graph) = self.entities[key].animator.as_deref() {
            self.animations
                .insert(key, animation::AnimationPlayer::new(graph, self.tick));
        }
        if let Some(parent) = &self.entities[key].parent {
            self.children.entry(parent.clone()).or_default().push(key);
        }
        self.names.insert(name, key);
        self.presentation_changes.layout_changed();
        Ok(EntityKey {
            scene: self.scene_id,
            slot: key,
        })
    }
    pub fn spawn(&mut self, e: Entity) -> Result<EntityKey, String> {
        e.validate()?;
        if self.names.contains_key(&e.id) {
            return Err(format!("duplicate entity {}", e.id));
        }
        if let Some(p) = &e.parent {
            if !self.names.contains_key(p) {
                return Err(format!("missing parent {p}"));
            }
        }
        self.insert(e)
    }
    /// Borrow one immutable, level-scoped resource by its authored key.
    pub fn resource(&self, key: &str) -> Option<&DataResource> {
        self.resources.get(key)
    }

    /// Deserialize the expected game schema directly from the shared resource.
    pub fn read_resource<'a, T: Deserialize<'a>>(
        &'a self,
        key: &str,
        version: u32,
    ) -> Result<T, String> {
        let resource = self.resource(key)
            .ok_or_else(|| format!("missing resource {key:?}"))?;
        if resource.version != version {
            return Err(format!(
                "resource {key:?}: expected version {version}, found {}", resource.version
            ));
        }
        T::deserialize(&resource.data).map_err(|e| format!("resource {key:?} version {version}: {e}"))
    }

    pub fn key(&self, id: &str) -> Option<EntityKey> {
        Some(EntityKey {
            scene: self.scene_id,
            slot: *self.names.get(id)?,
        })
    }
    pub fn entity(&self, key: EntityKey) -> Option<&Entity> {
        if key.scene != self.scene_id {
            return None;
        };
        self.entities.get(key.slot)
    }
    pub fn get(&self, id: &str) -> Option<&Entity> {
        self.entity(self.key(id)?)
    }
    pub fn iter(&self) -> impl Iterator<Item = &Entity> {
        self.entities.values()
    }
    pub fn components_mut(&mut self, id: &str) -> Option<&mut Components> {
        let k = *self.names.get(id)?;
        Some(&mut self.entities[k].components)
    }
    pub fn remove(&mut self, id: &str) -> bool {
        let Some(&k) = self.names.get(id) else {
            return false;
        };
        if let Some(parent) = &self.entities[k].parent {
            if let Some(siblings) = self.children.get_mut(parent) {
                siblings.retain(|&child| child != k);
                if siblings.is_empty() {
                    self.children.remove(parent);
                }
            }
        }
        let mut pending = vec![k];
        while let Some(key) = pending.pop() {
            let e = self.entities.remove(key).expect("live descendant");
            if let Some(children) = self.children.remove(&e.id) {
                pending.extend(children);
            }
            #[cfg(feature = "physics")]
            if let Some(hits) = &mut self.debug_sweeps {
                hits.retain(|hit| hit.a != e.id && hit.b != e.id);
            }
            self.names.remove(&e.id);
            self.previous.remove(&key);
            self.presentation_changes.remove(key);
            self.animations.remove(&key);
            if let Some(nav) = &mut self.navigation {
                nav.remove_agent(key);
            }
            #[cfg(feature = "physics")]
            if let Some(p) = &mut self.physics {
                p.remove(&e.id);
            }
        }
        #[cfg(feature = "physics")]
        if self.physics.as_ref().is_some_and(|p| p.counts().0 == 0) {
            self.physics = None;
        }
        true
    }
    pub fn position(&self, id: &str) -> Option<V3> {
        Some(self.get(id)?.position)
    }
    /// Interpolate a local transform without constructing or serializing a render frame.
    pub fn interpolated_position(&self, id: &str, alpha: f32) -> Option<V3> {
        let key = *self.names.get(id)?;
        let current = self.entities[key].position;
        Some(self.previous.get(&key).map_or(current, |pose| {
            Vec3::from(pose.position)
                .lerp(current.into(), alpha.clamp(0., 1.))
                .into()
        }))
    }

    /// Install both interpolation endpoints after a teleport or authoritative correction.
    pub fn set_position_history(&mut self, id: &str, previous: V3, current: V3) -> bool {
        if !previous.iter().all(|v| v.is_finite()) || !self.set_position(id, current) {
            return false;
        }
        let key = self.names[id];
        let pose = self
            .previous
            .entry(key)
            .or_insert_with(|| Pose::of(&self.entities[key]));
        pose.position = previous;
        self.presentation_changes.mark(key);
        true
    }

    pub fn set_position(&mut self, id: &str, pos: V3) -> bool {
        let Some(&key) = self.names.get(id) else {
            return false;
        };
        if !pos.iter().all(|x| x.is_finite()) {
            return false;
        }
        if self.entities[key].position == pos {
            return true;
        }
        self.previous
            .entry(key)
            .or_insert_with(|| Pose::of(&self.entities[key]));
        self.presentation_changes.mark(key);
        self.entities[key].position = pos;
        #[cfg(feature = "physics")]
        if let Some(p) = &mut self.physics {
            p.move_to(id, pos);
        }
        true
    }
    pub fn set_rotation(&mut self, id: &str, rotation: [f32; 4]) -> bool {
        if !rotation.iter().all(|x| x.is_finite())
            || (Quat::from_array(rotation).length_squared() - 1.).abs() > 0.002
        {
            return false;
        }
        let Some(&k) = self.names.get(id) else {
            return false;
        };
        self.previous
            .entry(k)
            .or_insert_with(|| Pose::of(&self.entities[k]));
        self.presentation_changes.mark(k);
        self.entities[k].rotation = rotation;
        #[cfg(feature = "physics")]
        if let Some(p) = &mut self.physics {
            p.rotate_to(id, rotation);
        }
        true
    }
    pub fn stats(&self) -> WorldStats {
        #[cfg(feature = "physics")]
        let (bodies, colliders) = self.physics.as_ref().map_or((0, 0), |p| p.counts());
        #[cfg(not(feature = "physics"))]
        let (bodies, colliders) = (0, 0);
        WorldStats {
            entities: self.entities.len(),
            bodies,
            colliders,
        }
    }
    pub fn set_visible(&mut self, id: &str, visible: bool) -> bool {
        let Some(&k) = self.names.get(id) else {
            return false;
        };
        if self.entities[k].visible != visible {
            self.presentation_changes.mark(k);
            self.entities[k].visible = visible;
        }
        true
    }
    pub fn set_color(&mut self, id: &str, color: [f32; 4]) -> bool {
        let Some(&k) = self.names.get(id) else {
            return false;
        };
        if !color.iter().all(|v| v.is_finite()) {
            return false;
        }
        if self.entities[k].color != color {
            self.presentation_changes.mark(k);
            self.entities[k].color = color;
        }
        true
    }
    #[cfg(feature = "physics")]
    pub fn velocity(&self, id: &str) -> Option<V3> {
        self.physics.as_ref()?.velocity(id)
    }
    #[cfg(feature = "physics")]
    pub fn set_velocity(&mut self, id: &str, vel: V3) {
        if vel.iter().all(|v| v.is_finite()) {
            if let Some(p) = &mut self.physics {
                p.set_velocity(id, vel)
            }
        }
    }
    /// Probe the current pose with the same walkable slope and separation margin
    /// used for jumping. None means the character or physics is unavailable.
    pub fn character_on_floor(&mut self, id: &str) -> Option<bool> {
        #[cfg(feature = "physics")]
        {
            let (_, _, slope) = CharacterMotor::character(self, id)?;
            self.physics.as_mut()?.character_on_floor(id, slope)
        }
        #[cfg(not(feature = "physics"))]
        {
            let _ = id;
            None
        }
    }
    #[cfg(feature = "physics")]
    pub fn move_character(&mut self, id: &str, delta: V3) -> Option<CharacterMotion> {
        self.move_character_with_mass(id, delta, 0.).map(|(motion, _)| motion)
    }
    #[cfg(feature = "physics")]
    fn move_character_with_mass(&mut self, id: &str, delta: V3, mass: f32) -> Option<(CharacterMotion, bool)> {
        if !delta.iter().all(|v| v.is_finite()) {
            return None;
        }
        let p = Vec3::from(self.position(id)?);
        let settings = self.get(id)?.body.as_ref()?.character;
        let (result, ceiling) = self.physics.as_mut()?.character_motion(id, delta, settings.as_ref(), mass, self.debug_sweeps.as_mut())?;
        self.set_position(id, (p + Vec3::from(result.translation)).into());
        Some((result, ceiling))
    }
    #[cfg(feature = "physics")]
    pub fn raycast(&mut self, origin: V3, direction: V3, range: f32) -> Option<(&str, f32)> {
        self.raycast_filtered(origin, direction, range, RayFilter::default())
    }
    #[cfg(feature = "physics")]
    pub fn raycast_filtered(
        &mut self,
        origin: V3,
        direction: V3,
        range: f32,
        filter: RayFilter<'_>,
    ) -> Option<(&str, f32)> {
        if range < 0.
            || !range.is_finite()
            || !origin.iter().chain(direction.iter()).all(|n| n.is_finite())
        {
            return None;
        }
        self.physics.as_mut()?.raycast(origin, direction, range, filter)
    }
    /// Sweep a world-space primitive at constant orientation and return the first hit in metres.
    #[cfg(feature = "physics")]
    pub fn cast_shape(
        &mut self,
        shape: &ColliderPart,
        direction: V3,
        range: f32,
        filter: RayFilter<'_>,
    ) -> Option<ShapeHit<'_>> {
        if !shape.is_valid()
            || !range.is_finite()
            || range < 0.
            || !direction.iter().all(|v| v.is_finite())
        {
            return None;
        }
        self.physics.as_mut()?.cast_shape(shape, direction, range, filter)
    }
    /// Find bodies intersecting the given world-space shape, ordered by entity ID.
    #[cfg(feature = "physics")]
    pub fn overlap_shape(&mut self, shape: &ColliderPart, filter: RayFilter<'_>) -> Vec<&str> {
        if !shape.is_valid() {
            return Vec::new();
        }
        self.physics.as_mut().map_or_else(Vec::new, |p| p.overlap_shape(shape, filter))
    }

    /// Commands queued by authored UI for this fixed update, in input order.
    pub fn ui_actions(&self) -> &[String] {
        &self.ui_actions
    }
    pub fn emit(&mut self, kind: &str, name: &str) {
        self.game_events.push(GameEvent {
            kind: kind.into(),
            name: name.into(),
            position: None,
        })
    }
    /// Queue a project audio clip. A position makes the clip a 3D source.
    pub fn play_sound(&mut self, asset: &str, position: Option<V3>) {
        self.game_events.push(GameEvent {
            kind: "play_sound".into(),
            name: asset.into(),
            position,
        });
    }
    fn run_game_tick<G>(
        &mut self,
        game: &mut G,
        contacts: &mut Vec<Contact>,
        before_physics: impl FnOnce(&mut G, &mut Self),
        after_physics: impl FnOnce(&mut G, &mut Self, &[Contact]),
    ) {
        contacts.clear();
        #[cfg(feature = "physics")]
        if let Some(hits) = &mut self.debug_sweeps {
            hits.clear();
        }
        self.signals.advance();
        // A stopped object must leave its last interpolated pose, even on idle ticks.
        for &key in self.previous.keys() {
            self.presentation_changes.mark(key);
        }
        self.previous.clear();
        self.follow_camera = None;
        self.tick += 1;
        before_physics(game, self);
        self.simulate(contacts);
        after_physics(game, self, contacts);
        self.ui_actions.clear();
    }

    fn simulate(&mut self, _events: &mut Vec<Contact>) {
        #[cfg(feature = "physics")]
        if let Some(p) = &mut self.physics {
            p.step(_events);
            for (id, pos, rot) in p.poses() {
                if let Some(&k) = self.names.get(id) {
                    if self.entities[k].position == pos && self.entities[k].rotation == rot {
                        continue;
                    }
                    self.previous
                        .entry(k)
                        .or_insert_with(|| Pose::of(&self.entities[k]));
                    self.presentation_changes.mark(k);
                    self.entities[k].position = pos;
                    self.entities[k].rotation = rot;
                }
            }
        }
    }
    /// Authored transforms remain local. Frames return world-space draws (and hidden ancestors hide children).
    fn draw_entity<'a>(&'a self, e: &'a Entity, alpha: f32) -> DrawEntity<'a> {
        let playback = e.animator.as_deref().map(|graph| {
            animation::Playback::new(
                &self.animations[&self.names[&e.id]],
                graph,
                self.tick,
                alpha,
            )
        });
        let pose = |e: &Entity| {
            let current = Pose::of(e);
            if alpha >= 1. {
                return current;
            }
            self.names
                .get(&e.id)
                .and_then(|k| self.previous.get(k))
                .map_or(current, |prev| prev.blend(current, alpha))
        };
        let local = |e: &Entity| {
            let transform = pose(e);
            Mat4::from_scale_rotation_translation(
                e.scale.into(),
                Quat::from_array(transform.rotation).normalize(),
                transform.position.into(),
            )
        };
        if e.parent.is_none() {
            let transform = pose(e);
            return DrawEntity {
                position: transform.position,
                scale: e.scale,
                rotation: transform.rotation,
                visible: e.visible,
                id: &e.id,
                shape: &e.shape,
                color: e.color,
                asset: e.asset.as_deref(),
                lod: e.lod.as_ref(),
                animation: e.animation.as_deref(),
                playback,
            };
        }
        let mut matrix = local(e);
        let mut visible = e.visible;
        let mut current = e;
        while let Some(parent) = current.parent.as_deref().and_then(|p| self.get(p)) {
            visible &= parent.visible;
            matrix = local(parent) * matrix;
            current = parent;
        }
        let (scale, rotation, position) = matrix.to_scale_rotation_translation();
        DrawEntity {
            position: position.into(),
            scale: scale.into(),
            rotation: rotation.to_array(),
            visible,
            id: &e.id,
            shape: &e.shape,
            color: e.color,
            asset: e.asset.as_deref(),
            lod: e.lod.as_ref(),
            animation: e.animation.as_deref(),
            playback,
        }
    }
}
// MessagePack has single-byte encodings for common integral components (0 and 1).
// Preserve fractional values, signed zero and the public JSON representation.
fn frame_vector<S: serde::Serializer, const N: usize>(values: &[f32; N], serializer: S) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeSeq;
    if serializer.is_human_readable() {
        return values.as_slice().serialize(serializer);
    }
    let mut seq = serializer.serialize_seq(Some(N))?;
    for &value in values {
        let integer = value as i16;
        if (integer as f32).to_bits() == value.to_bits() {
            seq.serialize_element(&integer)?;
        } else {
            seq.serialize_element(&value)?;
        }
    }
    seq.end()
}
#[derive(Serialize)]
struct DrawEntity<'a> {
    id: &'a str,
    #[serde(serialize_with = "frame_vector")]
    position: V3,
    #[serde(serialize_with = "frame_vector")]
    rotation: [f32; 4],
    #[serde(serialize_with = "frame_vector")]
    scale: V3,
    shape: &'a Shape,
    #[serde(serialize_with = "frame_vector")]
    color: [f32; 4],
    asset: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lod: Option<&'a Lod>,
    #[serde(skip_serializing_if = "Option::is_none")]
    animation: Option<&'a str>,
    #[serde(flatten)]
    playback: Option<animation::Playback<'a>>,
    visible: bool,
}

/// A validated SDK scene with game state supplied by a native or browser host.
pub struct HostedScene<G> {
    pub world: World,
    pub game: G,
    contacts: Vec<Contact>,
}
impl<G> HostedScene<G> {
    pub fn new(scene: Scene, game: G) -> Result<Self, String> {
        scene.validate()?;
        let world = World::from_scene(&scene)?;
        Ok(Self {
            world,
            game,
            contacts: Vec::new(),
        })
    }
    pub fn step_fixed(&mut self, update: impl FnOnce(&mut G, &mut World, &[Contact])) {
        self.world.game_events.clear();
        self.world
            .run_game_tick(&mut self.game, &mut self.contacts, |_, _| {}, update);
    }
}

pub struct Runtime<G: GameLogic> {
    scene: Scene,
    pub world: World,
    game: G,
    clock: engine_embedded::FixedClock,
    render_alpha: f32,
    contacts: Vec<Contact>,
    pending_action: bool,
    held_interact: bool,
    held_restart: bool,
}
impl<G: GameLogic> Runtime<G> {
    pub fn from_json(source: &str) -> Result<Self, String> {
        Self::from_validated_scene(Scene::parse(source)?)
    }
    pub fn new(scene: Scene) -> Result<Self, String> {
        scene.validate()?;
        Self::from_validated_scene(scene)
    }
    fn from_validated_scene(scene: Scene) -> Result<Self, String> {
        let world = World::from_scene(&scene)?;
        let mut r = Self {
            scene,
            world,
            game: G::default(),
            clock: Default::default(),
            render_alpha: 1.,
            contacts: vec![],
            pending_action: false,
            held_interact: false,
            held_restart: false,
        };
        r.game.start(&mut r.world);
        Ok(r)
    }
    /// Replace only after the complete new scene has validated and initialized.
    pub fn replace_scene(&mut self, source: &str) -> Result<(), String> {
        let mut next = Self::from_json(source)?;
        next.world.set_physics_debug_enabled(self.world.physics_debug_enabled());
        *self = next;
        Ok(())
    }
    pub fn reset(&mut self) {
        let debug = self.world.physics_debug_enabled();
        self.world = World::from_scene(&self.scene).expect("validated original scene");
        self.world.set_physics_debug_enabled(debug);
        self.game = G::default();
        self.game.start(&mut self.world);
        self.contacts.clear();
        self.clock.reset();
        self.render_alpha = 1.;
        self.pending_action = false;
        self.held_interact = false;
        self.held_restart = false;
    }
    /// Queue a named game action. It survives sub-tick steps and is consumed once.
    pub fn command(&mut self, name: &str) -> Result<(), String> {
        if name.is_empty()
            || name.len() > 64
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        {
            return Err("UI command must be a 1–64 character identifier".into());
        }
        if self.world.ui_actions.len() >= 64 {
            return Err("UI command queue is full".into());
        }
        self.world.ui_actions.push(name.into());
        Ok(())
    }
    fn update(&mut self, input: Input) {
        self.world.run_game_tick(
            &mut self.game,
            &mut self.contacts,
            |game, world| game.pre_physics(world, input),
            |game, world, contacts| {
                game.fixed_update(world, input, contacts);
                game.post_update(world, input, contacts);
            },
        );
    }
    fn edges(&mut self, input: Input) -> bool {
        if input.restart && !self.held_restart {
            self.reset();
            self.held_restart = true;
            self.held_interact = input.interact;
            return true;
        }
        self.held_restart = input.restart;
        self.pending_action |= input.interact && !self.held_interact;
        self.held_interact = input.interact;
        false
    }
    pub fn step_fixed(&mut self, input: Input) {
        self.clock.reset();
        self.render_alpha = 1.;
        self.world.game_events.clear();
        if self.edges(input) {
            return;
        }
        let action = std::mem::take(&mut self.pending_action);
        self.update(Input {
            interact: action,
            ..input.normalized()
        });
    }
    pub fn step(&mut self, dt_seconds: f64, input: Input) {
        self.world.game_events.clear();
        if self.edges(input) || !dt_seconds.is_finite() {
            return;
        }
        let steps = self.clock.advance(dt_seconds);
        let input = input.normalized();
        for _ in 0..steps {
            let action = std::mem::take(&mut self.pending_action);
            self.update(Input {
                interact: action,
                ..input
            });
        }
        self.render_alpha = self.clock.alpha();
    }
    /// Separate from normal presentation packets; collected on demand by diagnostic hosts.
    pub fn physics_debug_bytes(&self) -> Vec<u8> {
        rmp_serde::to_vec_named(&self.world.physics_debug()).expect("serializable physics geometry")
    }
    pub fn frame_json(&self) -> String {
        serde_json::to_string(&self.frame_at(1.)).expect("validated game frame")
    }
    pub fn render_frame_json(&self) -> String {
        serde_json::to_string(&self.frame_at(self.render_alpha)).expect("validated game frame")
    }
    pub fn frame_bytes(&self, interpolate: bool) -> Vec<u8> {
        let alpha = if interpolate { self.render_alpha } else { 1. };
        rmp_serde::to_vec_named(&self.frame_at(alpha)).expect("validated game frame")
    }
    fn frame_at(&self, alpha: f32) -> Frame<'_> {
        Frame {
            version: 1,
            tick: self.world.tick,
            camera: self.world.presentation_camera(alpha),
            lighting: &self.world.lighting,
            hud: &self.world.hud,
            entities: Draws(&self.world, alpha),
            game_events: &self.world.game_events,
        }
    }
}

// Stream each draw directly into the output. A large scene otherwise allocates
// an additional per-entity staging vector on every render and inspector frame.
struct Draws<'a>(&'a World, f32);
impl Serialize for Draws<'_> {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.iter().map(|e| self.0.draw_entity(e, self.1)))
    }
}
#[derive(Serialize)]
struct Frame<'a> {
    version: u32,
    tick: u64,
    camera: Camera,
    lighting: &'a Lighting,
    entities: Draws<'a>,
    hud: &'a Hud,
    game_events: &'a [GameEvent],
}

/// Export a project's own Rust gameplay type as the standard browser player ABI.
#[macro_export]
macro_rules! export_game {
    ($logic:ty) => {
        /// Public game type for platform hosts generated by the SDK.
        pub type ProjectRules = $logic;
        #[cfg(target_arch = "wasm32")]
        mod browser_export {
            use super::*;
            use wasm_bindgen::prelude::*;
            #[wasm_bindgen]
            pub struct Game {
                inner: $crate::Runtime<$logic>,
                history: $crate::FrameHistory,
            }
            #[wasm_bindgen]
            impl Game {
                #[wasm_bindgen(constructor)]
                pub fn new(scene_json: &str) -> Result<Game, JsValue> {
                    Ok(Game {
                        history: Default::default(),
                        inner: $crate::Runtime::from_json(scene_json)
                            .map_err(|e| JsValue::from_str(&e))?,
                    })
                }
                pub fn step(&mut self, dt_seconds: f64, input_json: &str) -> Result<(), JsValue> {
                    self.inner.step(
                        dt_seconds,
                        $crate::parse_input(input_json).map_err(|e| JsValue::from_str(&e))?,
                    );
                    Ok(())
                }
                pub fn step_fixed(&mut self, input_json: &str) -> Result<(), JsValue> {
                    self.inner.step_fixed(
                        $crate::parse_input(input_json).map_err(|e| JsValue::from_str(&e))?,
                    );
                    Ok(())
                }
                pub fn command(&mut self, name: &str) -> Result<(), JsValue> {
                    self.inner.command(name).map_err(|e| JsValue::from_str(&e))
                }
                pub fn save_json(&self, game: &str, scene: &str) -> Result<String, JsValue> {
                    self.inner
                        .save_json(game, scene)
                        .map_err(|e| JsValue::from_str(&e))
                }
                #[wasm_bindgen(js_name = fromSave)]
                pub fn from_save(
                    scene_json: &str,
                    game: &str,
                    text: &str,
                ) -> Result<Game, JsValue> {
                    let document = $crate::SaveDocument::parse(text, game)
                        .map_err(|e| JsValue::from_str(&e))?;
                    Ok(Game {
                        history: Default::default(),
                        inner: $crate::Runtime::from_save(scene_json, game, document)
                            .map_err(|e| JsValue::from_str(&e))?,
                    })
                }
                pub fn reset(&mut self) {
                    self.inner.reset()
                }
                pub fn replace_scene(&mut self, source: &str) -> Result<(), JsValue> {
                    self.inner
                        .replace_scene(source)
                        .map_err(|e| JsValue::from_str(&e))
                }
                pub fn step_input(&mut self, dt: f64, x: f32, z: f32, interact: bool, restart: bool) {
                    self.inner.step(dt, $crate::Input { x, z, interact, restart });
                }
                pub fn frame_entities_examined(&self) -> usize {
                    self.history.entities_examined()
                }
                pub fn frame_full_scan(&self) -> bool {
                    self.history.full_scan()
                }
                pub fn frame_delta(&mut self, interpolate: bool, reset: bool) -> Vec<u8> {
                    self.history.encode(&self.inner, interpolate, reset)
                }
                pub fn set_physics_debug_enabled(&mut self, enabled: bool) {
                    self.inner.world.set_physics_debug_enabled(enabled);
                }
                pub fn static_draws(&self, scene: &str) -> Result<String, JsValue> {
                    $crate::World::static_draws(scene).map_err(|e| JsValue::from_str(&e))
                }
                pub fn support_world_id(&self) -> String {
                    self.inner.world.scene_id().to_string()
                }
                pub fn install_support(&mut self, key: &str, scene: &str) -> Result<usize, JsValue> {
                    self.inner.world.install_support(key, scene).map_err(|e| JsValue::from_str(&e))
                }
                pub fn remove_support(&mut self, key: &str) -> bool {
                    self.inner.world.remove_support(key)
                }
                pub fn character_on_floor(&mut self, id: &str) -> Option<bool> {
                    self.inner.world.character_on_floor(id)
                }
                pub fn physics_debug_bytes(&self) -> Vec<u8> {
                    self.inner.physics_debug_bytes()
                }
                pub fn frame_bytes(&self, interpolate: bool) -> Vec<u8> {
                    self.inner.frame_bytes(interpolate)
                }
                pub fn render_frame(&self) -> String {
                    self.inner.render_frame_json()
                }
                pub fn stats(&self) -> String {
                    $crate::stats_json(&self.inner.world)
                }
                pub fn frame(&self) -> String {
                    self.inner.frame_json()
                }
            }
        }
    };
}
pub fn parse_input(source: &str) -> Result<Input, String> {
    serde_json::from_str(source).map_err(|e| e.to_string())
}

pub fn stats_json(w: &World) -> String {
    serde_json::to_string(&w.stats()).expect("serializable counts")
}
