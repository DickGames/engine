//! Verify the game schema boundary independently of either platform's renderer.
use engine_core::SlotStore;
use engine_core::{Contact, FileSlots, GameLogic, Input, Runtime, SaveDocument, SaveValue, World};
use serde_json::json;
const SCENE: &str = r#"{"version":1,"entities":[{"id":"avatar"}]}"#;

#[derive(Default)]
struct Campaign {
    tokens: u32,
}
impl GameLogic for Campaign {
    const SAVE_VERSION: u32 = 3;
    fn fixed_update(&mut self, w: &mut World, _: Input, _: &[Contact]) {
        self.tokens += 1;
        w.hud.score = self.tokens as i32;
    }
    fn save_state(&self, w: &World) -> Result<SaveValue, String> {
        Ok(json!({"tokens": self.tokens, "x":w.position("avatar").unwrap()[0]}))
    }
    fn load_state(&mut self, w: &mut World, s: SaveValue) -> Result<(), String> {
        // Partial candidate mutations followed by an error must never leak to the live game.
        w.hud.score = -1;
        self.tokens = s["tokens"]
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .ok_or("Invalid tokens")?;
        let x = s["x"].as_f64().ok_or("Invalid position")? as f32;
        if !w.set_position("avatar", [x, 0., 0.]) {
            return Err("Missing avatar".into());
        }
        w.hud.score = self.tokens as i32;
        Ok(())
    }
    fn migrate_save(from: u32, s: SaveValue) -> Result<SaveValue, String> {
        match from {
            1 => Ok(json!({"coins":s["gems"]})),
            2 => Ok(json!({"tokens":s["coins"],"x":3})),
            _ => Err("Unknown version".into()),
        }
    }
}
#[test]
fn migrate_across_versions_and_resume_on_fixed_tick() {
    let text=json!({"format":1,"game":"demo","scene":"scenes/level-2.json","version":1,"state":{"gems":7},"tick":30}).to_string();
    let document = SaveDocument::parse(&text, "demo").unwrap();
    let scene = document.scene.clone();
    let mut restored = Runtime::<Campaign>::from_save(SCENE, "demo", document).unwrap();
    assert_eq!(restored.world.position("avatar"), Some([3., 0., 0.]));
    assert_eq!(restored.world.hud.score, 7);
    assert_eq!(restored.world.tick, 30);
    assert_eq!(restored.frame_json(), restored.render_frame_json());
    restored.step_fixed(Default::default());
    let saved = SaveDocument::parse(&restored.save_json("demo", &scene).unwrap(), "demo").unwrap();
    assert_eq!(
        (saved.tick, saved.version, saved.state),
        (31, 3, json!({"tokens":8,"x":3.0}))
    );
}
#[test]
fn reject_wrong_game_newer_format_or_schema_invalid_payload_and_scene_path() {
    let active = Runtime::<Campaign>::from_json(SCENE).unwrap();
    let text = active.save_json("demo", "scene.json").unwrap();
    assert!(SaveDocument::parse(&text, "different").is_err());
    for (k, bad) in [
        ("format", json!(2)),
        ("version", json!(0)),
        ("tick", json!(1u64 << 54)),
        ("scene", json!("../escape.json")),
        ("scene", json!("C:/scene.json")),
    ] {
        let mut object: SaveValue = serde_json::from_str(&text).unwrap();
        object[k] = bad;
        assert!(SaveDocument::parse(&object.to_string(), "demo").is_err());
    }
    for (k, bad) in [("version", json!(4)), ("state", json!({"tokens":"NaN"}))] {
        let mut object: SaveValue = serde_json::from_str(&text).unwrap();
        object[k] = bad;
        let document = SaveDocument::parse(&object.to_string(), "demo").unwrap();
        assert!(Runtime::<Campaign>::from_save(SCENE, "demo", document).is_err());
        assert_eq!(active.world.hud.score, 0);
        assert_eq!(active.save_json("demo", "scene.json").unwrap(), text);
    }
}
#[test]
fn native_slot_files_replace_atomically_and_are_independently_addressable() {
    let dir = std::env::temp_dir().join(format!(
        "engine-slots-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let slots = FileSlots::new(&dir);
    assert!(slots.list().unwrap().is_empty());
    slots.write("quick", "old").unwrap();
    slots.write("chapter-2", "other").unwrap();
    assert!(slots.write("../quick", "bad").is_err());
    assert_eq!(slots.read("quick").unwrap(), "old");
    std::thread::scope(|scope| {
        for value in ["one", "two", "three"] {
            scope.spawn(|| slots.write("quick", value).unwrap());
        }
    });
    assert!(["one", "two", "three"].contains(&slots.read("quick").unwrap().as_str()));
    assert_eq!(slots.list().unwrap(), vec!["chapter-2", "quick"]);
    slots.remove("quick").unwrap();
    slots.remove("quick").unwrap();
    assert_eq!(slots.read("chapter-2").unwrap(), "other");
    std::fs::remove_dir_all(dir).unwrap();
}
