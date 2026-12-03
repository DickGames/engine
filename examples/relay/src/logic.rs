//! Lantern Run. Each scene supplies its piers, signal lamps and departure flag.
use engine_core::{Contact, GameLogic, Input, SaveValue, World};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub struct Relay {
    walkable: BTreeSet<[i32; 2]>,
    lamps: BTreeMap<[i32; 2], String>,
    lit: BTreeSet<String>,
    exit: [i32; 2],
    level: u64,
    next_scene: Option<String>,
    next_move: u64,
}

fn cell(p: [f32; 3]) -> [i32; 2] {
    [p[0].round() as i32, p[2].round() as i32]
}
impl Relay {
    fn raise_pennant(w: &mut World, lamp: &str) -> Result<(), String> {
        let [x, y, z] = w.position(lamp).ok_or("Missing signal lamp")?;
        let tile = cell([x, y, z]);
        let name = format!("signal-{}-{}", tile[0], tile[1]);
        let pose = engine_core::PrefabPose {
            position: [x, y + 0.43, z],
            ..Default::default()
        };
        w.instantiate("pennant", &name, pose)?;
        Ok(())
    }

    fn paint(&self, w: &mut World) {
        for lamp in self.lamps.values() {
            let color = if self.lit.contains(lamp) {
                [1., 0.88, 0.26, 1.]
            } else {
                [0.82, 0.17, 0.10, 1.]
            };
            w.set_color(lamp, color);
        }
        w.hud.score = self.lit.len() as i32;
        for (key, value) in [
            ("level", self.level),
            ("count", self.lit.len() as u64),
            ("total", self.lamps.len() as u64),
        ] {
            w.hud.values.insert(key.into(), value.into());
        }
        if w.hud.status == "won" {
            w.hud.message = if self.next_scene.is_some() {
                "Путь открыт. Можно отплывать."
            } else {
                "Все три пристани снова видят огни."
            }
            .into();
            w.hud.action_label = if self.next_scene.is_some() {
                "Отплыть"
            } else {
                ""
            }
            .into();
        } else if self.lit.len() == self.lamps.len() {
            w.hud.message = "Дойдите до бирюзового флага".into();
        } else {
            w.hud.message = "Стрелки — шаг. У фонаря — пробел или «Зажечь»".into();
        }
    }
}

impl GameLogic for Relay {
    const SAVE_VERSION: u32 = 2;
    fn start(&mut self, w: &mut World) {
        for e in w.iter() {
            let tile = cell(e.position);
            if e.components.contains_key("walkable") {
                self.walkable.insert(tile);
            }
            if let Some(lamp) = e.components.get("bulb").and_then(|v| v.as_str()) {
                self.lamps.insert(tile, lamp.into());
            }
            if e.components.contains_key("exit") {
                self.exit = tile;
            }
        }
        if let Some(config) = w.get("voyage") {
            self.level = config
                .components
                .get("level")
                .and_then(|v| v.as_u64())
                .unwrap_or(1);
            self.next_scene = config
                .components
                .get("next")
                .and_then(|v| v.as_str())
                .map(str::to_owned);
        }
        self.paint(w);
    }
    fn fixed_update(&mut self, w: &mut World, input: Input, _: &[Contact]) {
        if w.hud.status == "won" {
            if input.interact {
                if let Some(next) = &self.next_scene {
                    w.emit("load_scene", next);
                }
            }
            return;
        }
        let Some(position) = w.position("player") else {
            return;
        };
        let mut tile = cell(position);
        if w.tick >= self.next_move {
            let dx = if input.x.abs() > 0.35 {
                input.x.signum() as i32
            } else {
                0
            };
            let dz = if dx == 0 && input.z.abs() > 0.35 {
                input.z.signum() as i32
            } else {
                0
            };
            let dest = [tile[0] + dx, tile[1] + dz];
            if dest != tile && self.walkable.contains(&dest) {
                tile = dest;
                w.set_position("player", [tile[0] as f32, position[1], tile[1] as f32]);
                self.next_move = w.tick + 9;
            }
        }
        if input.interact {
            if let Some(lamp) = self.lamps.get(&tile) {
                if !self.lit.contains(lamp) {
                    if let Err(error) = Self::raise_pennant(w, lamp) {
                        w.hud.message = error;
                        return;
                    }
                    self.lit.insert(lamp.clone());
                    self.paint(w);
                }
            }
        }
        if w.ui_actions().iter().any(|a| a == "scan") {
            w.hud.message = self
                .lamps
                .iter()
                .filter(|(_, id)| !self.lit.contains(*id))
                .min_by_key(|(p, _)| (p[0] - tile[0]).abs() + (p[1] - tile[1]).abs())
                .map(|(p, _)| {
                    format!(
                        "Ближайший огонь: от вас по X {:+}, по Z {:+}",
                        p[0] - tile[0],
                        p[1] - tile[1]
                    )
                })
                .unwrap_or_else(|| "Все огни горят — к флагу!".into());
        }
        if tile == self.exit && !self.lamps.is_empty() && self.lit.len() == self.lamps.len() {
            w.hud.status = "won".into();
            self.paint(w);
        }
    }
    fn save_state(&self, w: &World) -> Result<SaveValue, String> {
        let tile = cell(w.position("player").ok_or("missing player")?);
        let mut m = std::collections::BTreeMap::new();
        m.insert("cooldown", self.next_move.saturating_sub(w.tick).into());
        m.insert("tile", SaveValue::from(tile.to_vec()));
        m.insert(
            "lit",
            SaveValue::from(self.lit.iter().cloned().collect::<Vec<_>>()),
        );
        Ok(m.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
    }
    fn migrate_save(from: u32, mut state: SaveValue) -> Result<SaveValue, String> {
        if from != 1 {
            return Err("Unknown voyage save version".into());
        }
        let obj = state.as_object_mut().ok_or("Invalid voyage record")?;
        let legacy = obj.remove("lamps").ok_or("Missing legacy lamps")?;
        obj.insert("lit".into(), legacy);
        obj.insert("cooldown".into(), 0u32.into());
        Ok(state)
    }
    fn load_state(&mut self, w: &mut World, state: SaveValue) -> Result<(), String> {
        let tile = state
            .get("tile")
            .and_then(|v| v.as_array())
            .ok_or("Missing saved tile")?;
        if tile.len() != 2 {
            return Err("Invalid tile".into());
        }
        let coord = |i: usize| {
            tile[i]
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .ok_or("Invalid coordinate")
        };
        let cell = [coord(0)?, coord(1)?];
        if !self.walkable.contains(&cell) {
            return Err("Saved position is outside the pier".into());
        }
        let mut lit = BTreeSet::new();
        for v in state
            .get("lit")
            .and_then(|v| v.as_array())
            .ok_or("Missing lamps")?
        {
            let id = v.as_str().ok_or("Invalid lamp name")?;
            if !self.lamps.values().any(|lamp| lamp == id) || !lit.insert(id.to_owned()) {
                return Err("Unknown or duplicate lamp".into());
            }
        }
        let cooldown = state
            .get("cooldown")
            .and_then(|v| v.as_u64())
            .filter(|n| *n <= 9)
            .ok_or("Invalid movement cooldown")?;
        self.next_move = w.tick + cooldown;
        for lamp in &lit {
            Self::raise_pennant(w, lamp)?;
        }
        self.lit = lit;
        w.set_position("player", [cell[0] as f32, 0.48, cell[1] as f32]);
        w.hud.status = if cell == self.exit && self.lit.len() == self.lamps.len() {
            "won"
        } else {
            "playing"
        }
        .into();
        self.paint(w);
        Ok(())
    }
}
