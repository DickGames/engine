//! Player-specific physical keyboard mappings for the desktop host.
use engine_core::SlotStore;
use engine_core::FileSlots;
use std::collections::{BTreeMap, HashSet};
use winit::keyboard::KeyCode::{self, *};

pub(crate) const ACTIONS: [&str; 6] = ["left", "right", "up", "down", "interact", "restart"];
pub(crate) const KEYS: &[KeyCode] = &[
    KeyA, KeyB, KeyC, KeyD, KeyE, KeyF, KeyG, KeyH, KeyI, KeyJ, KeyK, KeyL, KeyM, KeyN, KeyO, KeyP,
    KeyQ, KeyR, KeyS, KeyT, KeyU, KeyV, KeyW, KeyX, KeyY, KeyZ, Digit0, Digit1, Digit2, Digit3,
    Digit4, Digit5, Digit6, Digit7, Digit8, Digit9, ArrowLeft, ArrowRight, ArrowUp, ArrowDown,
    Space, Enter, ShiftLeft, ShiftRight,
];

#[derive(Clone)]
pub(crate) struct Bindings([Vec<KeyCode>; 6]);

impl Default for Bindings {
    fn default() -> Self {
        Self([
            vec![ArrowLeft, KeyA],
            vec![ArrowRight, KeyD],
            vec![ArrowUp, KeyW],
            vec![ArrowDown, KeyS],
            vec![Space, KeyE],
            vec![KeyR],
        ])
    }
}

impl Bindings {
    pub fn keys(&self, action: usize) -> &[KeyCode] {
        &self.0[action]
    }

    pub fn held(&self, action: usize, held: &HashSet<KeyCode>) -> bool {
        self.keys(action).iter().any(|key| held.contains(key))
    }

    pub fn change(&self, name: &str, code: &str) -> Result<Self, String> {
        let index = ACTIONS
            .iter()
            .position(|name_| *name_ == name)
            .ok_or("Unknown action")?;
        let mut next = self.clone();
        next.0[index].clear();
        if !code.is_empty() {
            let key = parse_key(code)?;
            if next.0.iter().any(|keys| keys.contains(&key)) {
                return Err(format!("{code} is already assigned"));
            }
            next.0[index].push(key);
        }
        Ok(next)
    }

    pub fn load(slots: &FileSlots) -> Result<Self, String> {
        let source = match slots.read("keyboard-v1") {
            Ok(source) => source,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::default())
            }
            Err(error) => return Err(error.to_string()),
        };
        let record: BTreeMap<String, Vec<String>> =
            serde_json::from_str(&source).map_err(|e| e.to_string())?;
        let mut seen = HashSet::new();
        let mut map = Self(Default::default());
        for (index, name) in ACTIONS.iter().enumerate() {
            for code in record
                .get(*name)
                .ok_or("Missing action in keyboard settings")?
            {
                let key = parse_key(code)?;
                if !seen.insert(key) {
                    return Err(format!("Repeated key {code}"));
                }
                map.0[index].push(key);
            }
        }
        Ok(map)
    }

    pub fn save(&self, slots: &FileSlots) -> Result<(), String> {
        let record: BTreeMap<_, Vec<_>> = ACTIONS
            .iter()
            .zip(&self.0)
            .map(|(name, keys)| (name, keys.iter().map(|key| format!("{key:?}")).collect()))
            .collect();
        slots
            .write(
                "keyboard-v1",
                &serde_json::to_string(&record).map_err(|e| e.to_string())?,
            )
            .map_err(|e| e.to_string())
    }
}

fn parse_key(name: &str) -> Result<KeyCode, String> {
    KEYS.iter()
        .copied()
        .find(|key| format!("{key:?}") == name)
        .ok_or_else(|| format!("Unsupported physical key {name}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn player_keyboard_rebind_round_trip() {
        let path = std::env::temp_dir().join(format!("sdk-keyboard-test-{}", std::process::id()));
        let slots = FileSlots::new(&path);
        let profile = Bindings::default().change("interact", "KeyF").unwrap();
        assert!(profile.change("down", "KeyF").is_err());
        profile.save(&slots).unwrap();
        let loaded = Bindings::load(&slots).unwrap();
        assert!(loaded.held(4, &HashSet::from([KeyF])));
        assert!(!loaded.held(4, &HashSet::from([Space])));
        assert!(loaded.held(0, &HashSet::from([KeyA])));
        assert!(loaded.change("left", "").unwrap().keys(0).is_empty());
        std::fs::remove_dir_all(path).unwrap();
    }
}
