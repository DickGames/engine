//! Named text slots shared by in-memory and file adapters.

use std::{
    collections::BTreeMap,
    io,
    sync::Mutex,
};

/// Read/write named UTF-8 save slots.
pub trait SlotStore {
    fn write(&self, slot: &str, text: &str) -> io::Result<()>;
    fn read(&self, slot: &str) -> io::Result<String>;
    fn remove(&self, slot: &str) -> io::Result<()>;
    fn list(&self) -> io::Result<Vec<String>>;
}

/// 1–64 lowercase ASCII letters, digits, dashes or underscores.
pub fn validate_slot(slot: &str) -> io::Result<()> {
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
    Ok(())
}

/// Process-local slots. Independent instances do not share state.
#[derive(Default)]
pub struct MemorySlots {
    entries: Mutex<BTreeMap<String, String>>,
}

impl MemorySlots {
    fn lock(&self) -> io::Result<std::sync::MutexGuard<'_, BTreeMap<String, String>>> {
        self.entries
            .lock()
            .map_err(|_| io::Error::new(io::ErrorKind::Other, "memory slots lock poisoned"))
    }
}

impl SlotStore for MemorySlots {
    fn write(&self, slot: &str, text: &str) -> io::Result<()> {
        validate_slot(slot)?;
        self.lock()?.insert(slot.to_owned(), text.to_owned());
        Ok(())
    }

    fn read(&self, slot: &str) -> io::Result<String> {
        validate_slot(slot)?;
        self.lock()?
            .get(slot)
            .cloned()
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "No save in slot"))
    }

    fn remove(&self, slot: &str) -> io::Result<()> {
        validate_slot(slot)?;
        self.lock()?.remove(slot);
        Ok(())
    }

    fn list(&self) -> io::Result<Vec<String>> {
        Ok(self.lock()?.keys().cloned().collect())
    }
}

#[cfg(test)]
mod tests {
    use super::{validate_slot, MemorySlots, SlotStore};
    use std::io::ErrorKind;

    fn assert_conformance(store: &impl SlotStore) {
        assert!(store.list().unwrap().is_empty());
        assert_eq!(
            store.read("missing").unwrap_err().kind(),
            ErrorKind::NotFound
        );
        store.remove("missing").unwrap();

        let exact = "привет\n\t🎯";
        store.write("quick", exact).unwrap();
        store.write("chapter-2", "other").unwrap();
        assert_eq!(store.read("quick").unwrap(), exact);
        assert_eq!(store.list().unwrap(), vec!["chapter-2", "quick"]);

        store.write("quick", "replaced").unwrap();
        assert_eq!(store.read("quick").unwrap(), "replaced");

        for bad in ["", "Quick", "../x", "a/b", "x.y", &"a".repeat(65)] {
            assert!(validate_slot(bad).is_err(), "{bad}");
            assert!(store.write(bad, "no").is_err(), "{bad}");
            assert!(store.read(bad).is_err(), "{bad}");
            assert!(store.remove(bad).is_err(), "{bad}");
        }

        store.remove("quick").unwrap();
        store.remove("quick").unwrap();
        assert_eq!(
            store.read("quick").unwrap_err().kind(),
            ErrorKind::NotFound
        );
        assert_eq!(store.read("chapter-2").unwrap(), "other");
        assert_eq!(store.list().unwrap(), vec!["chapter-2"]);
    }

    #[test]
    fn memory_slots_conformance() {
        let a = MemorySlots::default();
        let b = MemorySlots::default();
        assert_conformance(&a);
        assert!(b.list().unwrap().is_empty());
        b.write("solo", "only").unwrap();
        assert_eq!(b.read("solo").unwrap(), "only");
        assert!(a.read("solo").unwrap_err().kind() == ErrorKind::NotFound);
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn file_slots_conformance() {
        let dir = tempfile::tempdir().unwrap();
        assert_conformance(&crate::save_files::FileSlots::new(dir.path()));
    }
}
