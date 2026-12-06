//! Serializable, author-facing scene format. Geometry sizes are full extents in metres.
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

pub type V3 = [f32; 3];
pub type Components = Map<String, Value>;
fn one() -> V3 {
    [1.; 3]
}
fn identity() -> [f32; 4] {
    [0., 0., 0., 1.]
}
fn white() -> [f32; 4] {
    [1.; 4]
}
fn yes() -> bool {
    true
}
fn gravity() -> V3 {
    [0., -9.81, 0.]
}
fn playing() -> String {
    "playing".into()
}

#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Shape {
    #[default]
    Box,
    Sphere,
    Mesh,
}
#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum BodyKind {
    Fixed,
    Kinematic,
    Dynamic,
}
/// Motion limits in world metres and degrees. Author on a kinematic character.
#[derive(Clone, Copy, Serialize, Deserialize, Debug)]
#[serde(default, deny_unknown_fields)]
pub struct CharacterSettings {
    pub step_height: f32,
    pub step_width: f32,
    pub max_slope_degrees: f32,
    pub snap_distance: Option<f32>,
    pub move_with_platform: bool,
}
impl Default for CharacterSettings {
    fn default() -> Self {
        Self { step_height: 0., step_width: 0.12, max_slope_degrees: 45., snap_distance: None, move_with_platform: false }
    }
}
impl CharacterSettings {
    fn valid(&self) -> bool {
        self.step_height.is_finite() && self.step_height >= 0.
            && self.step_width.is_finite() && self.step_width > 0.
            && (0.0..90.0).contains(&self.max_slope_degrees)
            && self.snap_distance.is_none_or(|v| v.is_finite() && v >= 0.)
    }
}

fn all_collision_layers() -> u32 {
    u32::MAX
}
fn all_layers_enabled(layers: &u32) -> bool {
    *layers == u32::MAX
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Body {
    /// Membership and accepted memberships, shared by all collider parts.
    #[serde(default = "all_collision_layers", skip_serializing_if = "all_layers_enabled")]
    pub collision_layers: u32,
    #[serde(default = "all_collision_layers", skip_serializing_if = "all_layers_enabled")]
    pub collision_mask: u32,
    pub kind: BodyKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub character: Option<CharacterSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub colliders: Option<Vec<crate::ColliderPart>>,
    #[serde(default)]
    pub sensor: bool,
    #[serde(default)]
    pub restitution: f32,
    #[serde(default)]
    pub friction: f32,
    #[serde(default)]
    pub velocity: V3,
    #[serde(default)]
    pub lock_rotation: bool,
    #[serde(default)]
    pub ccd: bool,
}
/// Optional alternate mesh selected by camera distance in world units.
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct ScreenLod {
    pub diameter: f32,
    pub pixels: f32,
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct Lod {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screen: Option<ScreenLod>,
    pub asset: String,
    pub distance: f32,
    /// Fractional dead band on either side of the threshold.
    #[serde(default = "default_lod_hysteresis")]
    pub hysteresis: f32,
}
fn default_lod_hysteresis() -> f32 {
    0.1
}
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Entity {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
    #[serde(default)]
    pub position: V3,
    #[serde(default = "one")]
    pub scale: V3,
    #[serde(default = "identity")]
    pub rotation: [f32; 4],
    #[serde(default)]
    pub shape: Shape,
    #[serde(default = "white")]
    pub color: [f32; 4],
    #[serde(default = "yes")]
    pub visible: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lod: Option<Lod>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub animation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub animator: Option<std::sync::Arc<crate::Animator>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<Body>,
    #[serde(default, skip_serializing_if = "Map::is_empty")]
    pub components: Components,
}
impl Entity {
    pub fn new(id: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            parent: None,
            position: [0.; 3],
            scale: one(),
            rotation: identity(),
            shape: Shape::Box,
            color: white(),
            visible: true,
            asset: None,
            lod: None,
            animation: None,
            animator: None,
            body: None,
            components: Map::new(),
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        if self.id.trim().is_empty() {
            return Err("entity requires a nonempty id".into());
        }
        if self.scale.iter().any(|x| !x.is_finite() || *x <= 0.)
            || self
                .position
                .iter()
                .chain(self.rotation.iter())
                .chain(self.color.iter())
                .any(|x| !x.is_finite())
            || (self.rotation.iter().map(|v| v * v).sum::<f32>() - 1.).abs() > 0.002
        {
            return Err(format!("{}: invalid transform or color", self.id));
        }
        if self.shape == Shape::Mesh && self.asset.as_deref().unwrap_or("").is_empty() {
            return Err(format!("{}: mesh requires an asset path", self.id));
        }
        if let Some(animator) = &self.animator {
            if self.shape != Shape::Mesh || self.animation.is_some() {
                return Err(format!(
                    "{}: animator requires a mesh and owns clip selection",
                    self.id
                ));
            }
            animator
                .validate()
                .map_err(|e| format!("{}: {e}", self.id))?;
        }
        if let Some(lod) = &self.lod {
            let primary = self.asset.as_deref().unwrap_or("");
            if primary.is_empty()
                || lod.asset.trim().is_empty()
                || lod.asset == primary
                || lod.screen.as_ref().is_some_and(|s| !s.diameter.is_finite() || s.diameter <= 0. || !s.pixels.is_finite() || s.pixels <= 0.)
                || !lod.distance.is_finite()
                || lod.distance <= 0.0
                || !(0.0..1.0).contains(&lod.hysteresis)
            {
                return Err(format!(
                    "{}: invalid alternate mesh or LOD distances",
                    self.id
                ));
            }
        }
        if let Some(body) = &self.body {
            if body.character.is_some_and(|c| !c.valid() || body.kind != BodyKind::Kinematic || body.sensor) {
                return Err(format!("{}: character settings require a solid kinematic body and valid motion limits", self.id));
            }
            if let Some(parts) = &body.colliders {
                if parts.is_empty() {
                    return Err(format!(
                        "{}: colliders must contain at least one part",
                        self.id
                    ));
                }
                if let Some(index) = parts.iter().position(|part| !part.is_valid()) {
                    return Err(format!("{}: invalid collider at index {}", self.id, index));
                }
            }
            if self.parent.is_some() {
                return Err(format!("{}: physical bodies must be scene roots", self.id));
            }
            if !(0.0..=1.).contains(&body.restitution)
                || !body.friction.is_finite()
                || body.friction < 0.
                || body.velocity.iter().any(|v| !v.is_finite())
            {
                return Err(format!("{}: invalid body coefficients", self.id));
            }
        }
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Camera {
    pub eye: V3,
    pub target: V3,
    pub fov: f32,
    pub ortho_height: Option<f32>,
    /// Preserve this much horizontal world space on narrow displays.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ortho_min_width: Option<f32>,
}
impl Default for Camera {
    fn default() -> Self {
        Self {
            eye: [0., 5., 8.],
            target: [0.; 3],
            fov: 50.,
            ortho_height: None,
            ortho_min_width: None,
        }
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(default)]
pub struct Hud {
    pub title: String,
    pub objective: String,
    pub message: String,
    pub status: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub action_label: String,
    /// Game-owned fields exposed to authored HUD bindings.
    #[serde(skip_serializing_if = "serde_json::Map::is_empty")]
    pub values: serde_json::Map<String, serde_json::Value>,
    pub score: i32,
    pub lives: i32,
}
impl Default for Hud {
    fn default() -> Self {
        Self {
            title: String::new(),
            objective: String::new(),
            message: String::new(),
            status: playing(),
            action_label: String::new(),
            values: serde_json::Map::new(),
            score: 0,
            lives: 0,
        }
    }
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
pub struct PointLight {
    pub position: V3,
    pub color: V3,
    pub intensity: f32,
    pub range: f32,
}
#[derive(Clone, Serialize, Deserialize, Debug, PartialEq)]
#[serde(default)]
pub struct Lighting {
    pub direction: V3,
    pub intensity: f32,
    pub ambient: f32,
    pub shadows: bool,
    /// Minimum world-space shadow coverage, [min, max]. Casters outside expand it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shadow_bounds: Option<[[f32; 3]; 2]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub environment: Option<engine_embedded::environment::Environment>,
    pub points: Vec<PointLight>,
}
impl Default for Lighting {
    fn default() -> Self {
        Self {
            direction: [0.35, 0.85, 0.5],
            intensity: 2.7,
            ambient: 0.31,
            shadows: false,
            shadow_bounds: None,
            environment: None,
            points: vec![],
        }
    }
}
/// Immutable game-owned data, keyed by a stable name in the root scene.
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct DataResource {
    pub version: u32,
    pub data: Value,
}

/// Cloning a scene or creating a world shares its authored data without copying payloads.
pub type DataResources = std::sync::Arc<std::collections::BTreeMap<String, DataResource>>;

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Scene {
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub resources: DataResources,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub navigation: Option<std::sync::Arc<crate::NavSurface>>,
    pub version: u32,
    #[serde(default)]
    pub lighting: Lighting,
    #[serde(default)]
    pub camera: Camera,
    #[serde(default = "gravity")]
    pub gravity: V3,
    #[serde(default)]
    pub entities: Vec<Entity>,
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    pub prefab_library: std::collections::HashMap<String, std::sync::Arc<Vec<Entity>>>,
    #[serde(default)]
    pub hud: Hud,
}
impl Default for Scene {
    fn default() -> Self {
        Self {
            version: 1,
            resources: Default::default(),
            navigation: None,
            lighting: Lighting::default(),
            camera: Camera::default(),
            gravity: gravity(),
            entities: Vec::new(),
            prefab_library: Default::default(),
            hud: Hud::default(),
        }
    }
}
impl Scene {
    pub fn parse(source: &str) -> Result<Self, String> {
        let scene: Self = serde_json::from_str(source).map_err(|e| e.to_string())?;
        scene.validate()?;
        Ok(scene)
    }
    pub fn validate(&self) -> Result<(), String> {
        for (key, resource) in self.resources.iter() {
            if key.trim().is_empty() || resource.version == 0 {
                return Err(format!("invalid resource key or version: {key:?}"));
            }
        }
        if let Some(surface) = &self.navigation {
            surface.validate()?;
            if surface.links.iter().any(|link| link.platform.is_some()) {
                let platforms: HashSet<_> = self.entities.iter()
                    .filter(|entity| entity.body.as_ref().is_some_and(|body|
                        body.kind == BodyKind::Kinematic && !body.sensor))
                    .map(|entity| entity.id.as_str())
                    .collect();
                for name in surface.links.iter().filter_map(|link| link.platform.as_deref()) {
                    if !platforms.contains(name) {
                        return Err(format!("navigation platform {name:?} must reference a solid kinematic entity"));
                    }
                }
            }
        }
        if self.version != 1 {
            return Err(format!("unsupported scene version {}", self.version));
        }
        if !(1.0..179.).contains(&self.camera.fov)
            || self.camera.eye == self.camera.target
            || self
                .gravity
                .iter()
                .chain(self.camera.eye.iter())
                .chain(self.camera.target.iter())
                .any(|f| !f.is_finite())
        {
            return Err("invalid camera or gravity".into());
        }
        let light = &self.lighting;
        if let Some(env) = &light.environment { env.validate()?; }
        if self
            .camera
            .ortho_height
            .is_some_and(|n| !n.is_finite() || n <= 0.)
            || self
                .camera
                .ortho_min_width
                .is_some_and(|n| self.camera.ortho_height.is_none() || !n.is_finite() || n <= 0.)
            || !light.direction.iter().all(|x| x.is_finite())
            || light.direction == [0.; 3]
            || !light.intensity.is_finite()
            || light.intensity < 0.
            || !light.ambient.is_finite()
            || light.ambient < 0.
            || light.points.len() > 4
            || light.points.iter().any(|p| {
                !p.position.iter().all(|x| x.is_finite())
                    || !p.color.iter().all(|x| x.is_finite() && *x >= 0.)
                    || !p.intensity.is_finite()
                    || p.intensity < 0.
                    || !p.range.is_finite()
                    || p.range <= 0.
            })
        {
            return Err("invalid lighting or orthographic camera".into());
        }
        for prefab in self.prefab_library.values() {
            validate_entities(prefab)?;
        }
        validate_entities(&self.entities)
    }
}

fn validate_entities(entities: &[Entity]) -> Result<(), String> {
    let mut ids = std::collections::HashMap::new();
    for e in entities {
        e.validate()?;
        if ids.insert(e.id.as_str(), e).is_some() {
            return Err(format!("duplicate entity {}", e.id));
        }
    }
    let mut done = HashSet::new();
    for e in entities {
        let mut chain = HashSet::new();
        let mut current = e;
        while !done.contains(current.id.as_str()) {
            if !chain.insert(current.id.as_str()) {
                return Err(format!("hierarchy cycle at {}", current.id));
            }
            let Some(p) = current.parent.as_deref() else {
                break;
            };
            current = *ids
                .get(p)
                .ok_or_else(|| format!("{}: missing parent {p}", current.id))?;
        }
        done.extend(chain);
    }
    Ok(())
}
