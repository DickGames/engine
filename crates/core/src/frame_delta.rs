//! Presentation history belongs to each consumer, independently of fixed simulation ticks.
use super::*;
use std::collections::{BTreeMap, HashSet};
use std::ops::Bound::{Excluded, Unbounded};

/// Each live slot occupies at most one entry. Independent or suspended consumers
/// find everything newer than their cursor without retaining a frame log.
#[derive(Default)]
pub(super) struct Changes {
    newest: u64,
    layout: u64,
    revisions: HashMap<SlotKey, u64>,
    by_time: BTreeMap<u64, SlotKey>,
}

impl Changes {
    pub(super) fn layout_changed(&mut self) {
        self.layout += 1;
    }

    pub(super) fn remove(&mut self, key: SlotKey) {
        self.layout_changed();
        if let Some(rev) = self.revisions.remove(&key) {
            self.by_time.remove(&rev);
        }
    }

    pub(super) fn mark(&mut self, key: SlotKey) {
        self.newest += 1;
        if let Some(rev) = self.revisions.insert(key, self.newest) {
            self.by_time.remove(&rev);
        }
        self.by_time.insert(self.newest, key);
    }
}

#[derive(Default)]
pub struct FrameHistory {
    mapped_light: Option<Lighting>,
    slots: HashMap<String, Previous>,
    sequence: u32,
    scene: u64,
    revision: u64,
    layout: u64,
    alpha: f32,
    examined: usize,
    full_scan: bool,
}

struct Previous {
    index: usize,
    position: V3,
    rotation: [f32; 4],
    scale: V3,
    color: [f32; 4],
    visible: bool,
    shape: Shape,
    asset: Option<String>,
    lod: Option<Lod>,
    animation: Option<String>,
    animated: bool,
}

impl Previous {
    fn matches(&self, draw: &DrawEntity<'_>) -> bool {
        self.color == draw.color
            && self.visible == draw.visible
            && self.shape == *draw.shape
            && self.asset.as_deref() == draw.asset
            && self.lod.as_ref() == draw.lod
            && self.animation.as_deref() == draw.animation
            && !self.animated
            && draw.playback.is_none()
    }
    fn new(index: usize, d: &DrawEntity<'_>) -> Self {
        Self {
            index,
            position: d.position,
            rotation: d.rotation,
            scale: d.scale,
            color: d.color,
            visible: d.visible,
            shape: d.shape.clone(),
            asset: d.asset.map(str::to_owned),
            lod: d.lod.cloned(),
            animation: d.animation.map(str::to_owned),
            animated: d.playback.is_some(),
        }
    }
}

#[derive(Serialize)]
struct Delta<'a> {
    version: u32,
    sequence: u32,
    reset: bool,
    tick: u64,
    camera: Camera,
    lighting: Option<&'a Lighting>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    reuse_lighting: bool,
    hud: &'a Hud,
    game_events: &'a [GameEvent],
    order: Option<Vec<&'a str>>,
    updates: Vec<(usize, DrawEntity<'a>)>,
    poses: Vec<(usize, V3, [f32; 4], V3)>,
}

type PoseUpdate = (usize, V3, [f32; 4], V3);

fn inspect<'a>(
    slots: &mut HashMap<String, Previous>,
    index: usize,
    draw: DrawEntity<'a>,
    updates: &mut Vec<(usize, DrawEntity<'a>)>,
    poses: &mut Vec<PoseUpdate>,
) {
    if let Some(old) = slots.get_mut(draw.id) {
        old.index = index;
        if old.matches(&draw) {
            if (old.position, old.rotation, old.scale) != (draw.position, draw.rotation, draw.scale)
            {
                poses.push((index, draw.position, draw.rotation, draw.scale));
                (old.position, old.rotation, old.scale) =
                    (draw.position, draw.rotation, draw.scale);
            }
            return;
        }
        *old = Previous::new(index, &draw);
    } else {
        slots.insert(draw.id.to_owned(), Previous::new(index, &draw));
    }
    updates.push((index, draw));
}

impl FrameHistory {
    /// Number of entity draws considered by the last encode (excluding camera tracking).
    pub fn entities_examined(&self) -> usize {
        self.examined
    }
    pub fn full_scan(&self) -> bool {
        self.full_scan
    }
    pub fn encode<G: GameLogic>(
        &mut self,
        runtime: &Runtime<G>,
        interpolate: bool,
        reset: bool,
    ) -> Vec<u8> {
        let reset = reset
            || self.sequence == 0
            || self.sequence == u32::MAX
            || self.scene != runtime.world.scene_id;
        if reset {
            self.slots.clear();
        }
        self.sequence = if reset { 1 } else { self.sequence + 1 };
        let alpha = if interpolate {
            runtime.render_alpha
        } else {
            1.
        };
        let world = &runtime.world;
        let mut updates = Vec::new();
        let mut poses = Vec::new();
        self.full_scan = reset || self.layout != world.presentation_changes.layout;
        self.examined = 0;
        let order = if self.full_scan {
            for (i, e) in world.iter().enumerate() {
                inspect(
                    &mut self.slots,
                    i,
                    world.draw_entity(e, alpha),
                    &mut updates,
                    &mut poses,
                );
            }
            self.examined = world.entities.len();
            let ids: Vec<_> = world.iter().map(|e| e.id.as_str()).collect();
            self.slots
                .retain(|id, old| ids.get(old.index) == Some(&id.as_str()));
            Some(ids)
        } else {
            let mut pending: Vec<_> = world
                .presentation_changes
                .by_time
                .range((Excluded(self.revision), Unbounded))
                .map(|(_, &k)| k)
                .collect();
            if alpha != self.alpha {
                pending.extend(world.previous.keys().copied());
            }
            let mut dirty = HashSet::new();
            while let Some(key) = pending.pop() {
                if dirty.insert(key) {
                    if let Some(children) = world.children.get(&world.entities[key].id) {
                        pending.extend(children.iter().copied());
                    }
                }
            }
            // Playback advances independently from local transforms.
            dirty.extend(world.animations.keys().copied());
            let mut candidates: Vec<_> = dirty
                .into_iter()
                .map(|key| {
                    let e = &world.entities[key];
                    (self.slots[&e.id].index, e)
                })
                .collect();
            candidates.sort_unstable_by_key(|(i, _)| *i);
            self.examined = candidates.len();
            for (i, e) in candidates {
                inspect(
                    &mut self.slots,
                    i,
                    world.draw_entity(e, alpha),
                    &mut updates,
                    &mut poses,
                );
            }
            None
        };
        self.scene = world.scene_id;
        self.revision = world.presentation_changes.newest;
        self.layout = world.presentation_changes.layout;
        self.alpha = alpha;
        let mapped = world
            .lighting
            .environment
            .as_ref()
            .is_some_and(|e| !e.maps().is_empty() || e.reflection.is_some());
        let reuse_lighting =
            !reset && mapped && self.mapped_light.as_ref() == Some(&world.lighting);
        if !reuse_lighting {
            self.mapped_light = mapped.then(|| world.lighting.clone());
        }
        rmp_serde::to_vec_named(&Delta {
            version: 1,
            sequence: self.sequence,
            reset,
            tick: world.tick,
            camera: world.presentation_camera(alpha),
            lighting: (!reuse_lighting).then_some(&world.lighting),
            reuse_lighting,
            hud: &world.hud,
            game_events: &world.game_events,
            order,
            updates,
            poses,
        })
        .expect("validated frame delta")
    }
}
