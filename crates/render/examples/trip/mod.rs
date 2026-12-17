//! Shared input contract of the two consumer probes.
use engine_render::{Entity, Frame};
use serde::Deserialize;
use std::path::{Path, PathBuf};
pub(super) const GUARD_ID: &str = "dock/guard";
pub(super) const CUP_ID: &str = "dock/cup";
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TripWire {
    guards: usize,
    cups: usize,
    frames: Vec<Frame>,
}

pub(super) fn trip_path(args: &[String]) -> Result<PathBuf, String> {
    match args {
        [path] => Ok(PathBuf::from(path)),
        _ => Err("expected one path to trip.json".into()),
    }
}

pub(super) fn load_trip_text(text: &str) -> Result<[Frame; 2], String> {
    let doc: TripWire = serde_json::from_str(text).map_err(|e| e.to_string())?;
    if doc.guards != 1 {
        return Err(format!("expected guards=1, got {}", doc.guards));
    }
    if doc.cups != 1 {
        return Err(format!("expected cups=1, got {}", doc.cups));
    }
    if doc.frames.len() != 2 {
        return Err(format!(
            "expected exactly 2 frames, got {}",
            doc.frames.len()
        ));
    }
    for (index, frame) in doc.frames.iter().enumerate() {
        contract_frame(frame, index)?;
    }
    let mut frames = doc.frames;
    let cafe = frames.pop().unwrap();
    let dock = frames.pop().unwrap();
    Ok([dock, cafe])
}

pub(super) fn load_trip_path(path: &Path) -> Result<[Frame; 2], String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("{}: {e}", path.display()))?;
    load_trip_text(&text)
}

pub(super) fn contract_frame(frame: &Frame, index: usize) -> Result<(), String> {
    let guard =
        find_entity(frame, GUARD_ID).ok_or_else(|| format!("frame[{index}] missing {GUARD_ID}"))?;
    if !guard.visible {
        return Err(format!("frame[{index}] {GUARD_ID} must stay visible"));
    }
    let cup =
        find_entity(frame, CUP_ID).ok_or_else(|| format!("frame[{index}] missing {CUP_ID}"))?;
    if !cup.visible {
        return Err(format!("frame[{index}] {CUP_ID} must survive visible"));
    }
    Ok(())
}

pub(super) fn find_entity<'a>(frame: &'a Frame, id: &str) -> Option<&'a Entity> {
    frame.entities.iter().find(|e| e.id == id)
}

pub(super) fn guard_world_position(frame: &Frame) -> Result<[f32; 3], String> {
    find_entity(frame, GUARD_ID)
        .map(|e| e.position)
        .ok_or_else(|| format!("missing {GUARD_ID} position"))
}
