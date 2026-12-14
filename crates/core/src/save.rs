use crate::{GameLogic, Runtime, SaveDocument};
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
