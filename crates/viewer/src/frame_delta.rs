use engine_render::{Camera, Entity, Frame, Lighting};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
struct Delta {
    version: u32,
    sequence: u32,
    reset: bool,
    camera: Camera,
    lighting: Option<Lighting>,
    #[serde(default)]
    reuse_lighting: bool,
    order: Option<Vec<String>>,
    updates: Vec<(usize, Entity)>,
    poses: Vec<(usize, [f32; 3], [f32; 4], [f32; 3])>,
}

#[derive(Default)]
pub(crate) struct Presentation {
    pub frame: Frame,
    sequence: u32,
}

impl Presentation {
    pub fn apply(&mut self, bytes: &[u8]) -> Result<(), String> {
        let d: Delta = rmp_serde::from_slice(bytes).map_err(|e| e.to_string())?;
        if d.reuse_lighting != d.lighting.is_none() || (d.reset && d.reuse_lighting) {
            return Err("Invalid lighting delta".into());
        }
        if d.version != 1
            || (d.reset && (d.order.is_none() || d.sequence != 1))
            || (!d.reset
                && (self.sequence == 0 || self.sequence.checked_add(1) != Some(d.sequence)))
        {
            return Err("Frame sequence mismatch; full state required".into());
        }
        let len = d.order.as_ref().map_or(self.frame.entities.len(), Vec::len);
        if d.updates.iter().any(|(i, _)| *i >= len) || d.poses.iter().any(|(i, ..)| *i >= len) {
            return Err("Invalid frame slot".into());
        }
        if let Some(order) = d.order {
            let mut known = HashSet::new();
            if !d.reset {
                known.extend(self.frame.entities.iter().map(|e| e.id.as_str()));
            }
            for (i, e) in &d.updates {
                if order[*i] != e.id {
                    return Err("Inconsistent frame layout".into());
                }
                known.insert(&e.id);
            }
            if order.iter().any(|id| !known.contains(id.as_str()))
                || order.iter().collect::<HashSet<_>>().len() != len
            {
                return Err("Missing or duplicate frame entity".into());
            }
            let mut by_id: HashMap<_, _> = self
                .frame
                .entities
                .drain(..)
                .map(|e| (e.id.clone(), e))
                .collect();
            for (_, e) in d.updates {
                by_id.insert(e.id.clone(), e);
            }
            self.frame.entities = order.iter().map(|id| by_id.remove(id).unwrap()).collect();
        } else {
            if d.updates
                .iter()
                .any(|(i, e)| self.frame.entities[*i].id != e.id)
            {
                return Err("Entity changed slots without a layout".into());
            }
            for (i, e) in d.updates {
                self.frame.entities[i] = e;
            }
        }
        for (i, position, rotation, scale) in d.poses {
            let e = &mut self.frame.entities[i];
            (e.position, e.rotation, e.scale) = (position, rotation, scale);
        }
        self.frame.camera = d.camera;
        if let Some(light) = d.lighting {
            self.frame.lighting = light;
        }
        self.sequence = d.sequence;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use engine_core::{Contact, FrameHistory, GameLogic, Input, Runtime, World};
    #[derive(Default)]
    struct Rules;
    impl GameLogic for Rules {
        fn fixed_update(&mut self, _: &mut World, _: Input, _: &[Contact]) {}
    }
    #[test]
    fn static_lightmap_is_sent_on_reset_and_change_only() {
        let scene = serde_json::json!({"version":1,"entities":[],"lighting":{"environment":{
            "outside":{"sky":[1,1,1],"ground":[0,0,0]},
            "lightmap":{"origin":[0,0,0],"axis":"y","size":[1,1],"thickness":0.1,
                "resolution":16,"pixels":vec![[1.,0.,0.];256]}
        }}});
        let mut game = Runtime::<Rules>::from_json(&scene.to_string()).unwrap();
        let mut history = FrameHistory::default();
        let mut view = Presentation::default();
        let full = history.encode(&game, false, true);
        view.apply(&full).unwrap();
        let idle = history.encode(&game, false, false);
        assert!(idle.len() * 4 < full.len());
        view.apply(&idle).unwrap();
        game.world
            .lighting
            .environment
            .as_mut()
            .unwrap()
            .lightmap
            .as_mut()
            .unwrap()
            .pixels[0] = [0., 1., 0.];
        view.apply(&history.encode(&game, false, false)).unwrap();
        assert_eq!(
            view.frame
                .lighting
                .environment
                .as_ref()
                .unwrap()
                .lightmap
                .as_ref()
                .unwrap()
                .pixels[0],
            [0., 1., 0.]
        );
        view.apply(&history.encode(&game, false, true)).unwrap();
        game.world.lighting.environment = None;
        view.apply(&history.encode(&game, false, false)).unwrap();
        assert!(view.frame.lighting.environment.is_none());
    }
    #[test]
    fn incremental_state_matches_snapshot_through_motion_and_membership_changes() {
        let entities: Vec<_> = (0..1000)
            .map(|i| serde_json::json!({"id":format!("item-{i}"),"position":[i,0,0]}))
            .collect();
        let scene = serde_json::json!({"version":1,"entities":entities}).to_string();
        let mut game = Runtime::<Rules>::from_json(&scene).unwrap();
        let mut history = FrameHistory::default();
        let mut view = Presentation::default();
        let mut check = |game: &Runtime<Rules>, reset, updates, poses| {
            let bytes = history.encode(game, false, reset);
            let packet: Delta = rmp_serde::from_slice(&bytes).unwrap();
            assert_eq!((packet.updates.len(), packet.poses.len()), (updates, poses));
            view.apply(&bytes).unwrap();
            if !reset {
                assert!(view.apply(&bytes).is_err());
            }
            let full: Frame = rmp_serde::from_slice(&game.frame_bytes(false)).unwrap();
            assert_eq!(view.frame.entities.len(), full.entities.len());
            for (a, b) in view.frame.entities.iter().zip(full.entities) {
                assert_eq!(
                    (&a.id, a.position, a.scale, a.rotation),
                    (&b.id, b.position, b.scale, b.rotation)
                );
            }
            bytes.len()
        };
        let baseline = check(&game, true, 1000, 0);
        let idle = check(&game, false, 0, 0);
        game.world.set_position("item-500", [4., 3., 2.]);
        let moving = check(&game, false, 0, 1);
        assert!(idle < moving && moving * 10 < baseline);
        game.world.remove("item-100");
        game.world
            .spawn(engine_core::Entity::new("replacement"))
            .unwrap();
        check(&game, false, 1, 0);
        game.world.remove("replacement");
        check(&game, false, 0, 0);
        game.replace_scene(r#"{"version":1,"entities":[{"id":"item-0","position":[7,8,9]}]}"#)
            .unwrap();
        check(&game, true, 1, 0);
        println!("Initial {baseline}, idle {idle}, moving {moving} bytes");
    }
}
