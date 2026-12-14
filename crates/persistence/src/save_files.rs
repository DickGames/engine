//! Local single-file slots. The caller chooses the game's save directory.
use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

pub struct FileSlots(PathBuf);

impl FileSlots {
    pub fn new(directory: impl AsRef<Path>) -> Self {
        Self(directory.as_ref().to_owned())
    }
    fn path(&self, slot: &str) -> io::Result<PathBuf> {
        if slot.is_empty()
            || slot.len() > 64
            || !slot
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Use 1–64 lowercase letters, digits, dashes or underscores for a slot",
            ));
        }
        // Prefix keeps reserved Windows names (e.g. "aux") usable as slots.
        Ok(self.0.join(format!("slot-{slot}.json")))
    }
    pub fn write(&self, slot: &str, text: &str) -> io::Result<()> {
        let target = self.path(slot)?;
        fs::create_dir_all(&self.0)?;
        let (tmp, mut file) = loop {
            let id = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
            let tmp = self.0.join(format!(".pending-{}-{id}", std::process::id()));
            match fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&tmp)
            {
                Ok(file) => break (tmp, file),
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        };
        let result = (|| {
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            drop(file);
            fs::rename(&tmp, target)
        })();
        if result.is_err() {
            let _ = fs::remove_file(tmp);
        }
        result
    }
    pub fn read(&self, slot: &str) -> io::Result<String> {
        fs::read_to_string(self.path(slot)?)
    }
    pub fn remove(&self, slot: &str) -> io::Result<()> {
        match fs::remove_file(self.path(slot)?) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }
    pub fn list(&self) -> io::Result<Vec<String>> {
        let entries = match fs::read_dir(&self.0) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(vec![]),
            Err(e) => return Err(e),
        };
        let mut slots = Vec::new();
        for entry in entries {
            let entry = entry?;
            let name = entry.file_name();
            if let Some(slot) = name
                .to_str()
                .and_then(|s| s.strip_prefix("slot-"))
                .and_then(|s| s.strip_suffix(".json"))
            {
                if self.path(slot).is_ok() && entry.file_type()?.is_file() {
                    slots.push(slot.into());
                }
            }
        }
        slots.sort();
        Ok(slots)
    }
}
