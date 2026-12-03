//! Versioned, game-owned checkpoints. Each slot refers to an authored scene.
use crate::{GameLogic, Runtime};
use serde::{Deserialize, Serialize};
pub use serde_json::Value as SaveValue;

#[derive(Deserialize, Serialize)]
pub struct SaveDocument {
    pub format: u32,
    pub game: String,
    pub scene: String,
    pub version: u32,
    pub tick: u64,
    pub state: SaveValue,
}

impl SaveDocument {
    pub fn parse(text: &str, expected_game: &str) -> Result<Self, String> {
        let document: Self =
            serde_json::from_str(text).map_err(|e| format!("Invalid save: {e}"))?;
        document.validate(expected_game)?;
        Ok(document)
    }

    fn validate(&self, expected_game: &str) -> Result<(), String> {
        if self.format != 1 {
            return Err(format!("Unsupported save format {}", self.format));
        }
        if expected_game.is_empty() || self.game != expected_game {
            return Err("Save belongs to a different game".into());
        }
        if self.version == 0 || self.tick > (1u64 << 53) - 1 {
            return Err("Invalid save schema version or tick".into());
        }
        if self.scene.contains(['\\', ':', '?', '#'])
            || self.scene.chars().any(char::is_control)
            || self
                .scene
                .split('/')
                .any(|s| s.is_empty() || s == "." || s == "..")
        {
            return Err("Save scene must be a project-relative path".into());
        }
        Ok(())
    }
}

impl<G: GameLogic> Runtime<G> {
    pub fn save_json(&self, game: &str, scene: &str) -> Result<String, String> {
        let document = SaveDocument {
            format: 1,
            game: game.into(),
            scene: scene.into(),
            version: G::SAVE_VERSION,
            tick: self.world.tick,
            state: self.game.save_state(&self.world)?,
        };
        document.validate(game)?;
        serde_json::to_string(&document).map_err(|e| e.to_string())
    }

    /// Construct a candidate. The caller replaces its live runtime only after success.
    pub fn from_save(
        source: &str,
        expected_game: &str,
        document: SaveDocument,
    ) -> Result<Self, String> {
        document.validate(expected_game)?;
        if document.version > G::SAVE_VERSION {
            return Err(format!(
                "Save version {} is newer than supported version {}",
                document.version,
                G::SAVE_VERSION
            ));
        }
        let mut state = document.state;
        for from in document.version..G::SAVE_VERSION {
            state = G::migrate_save(from, state)?;
        }
        let mut candidate = Self::from_json(source)?;
        candidate.world.tick = document.tick;
        candidate.game.load_state(&mut candidate.world, state)?;
        candidate.world.previous.clear();
        candidate.world.game_events.clear();
        Ok(candidate)
    }
}
