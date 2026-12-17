//! Whole-world JSON revisions with idempotent commit receipts.
//!
//! Missing worlds read as revision 0. A successful commit stores opaque UTF-8
//! JSON and a receipt keyed by world/request. Exact replays return the original
//! new revision without further writes.

use std::{
    collections::BTreeMap,
    io,
    sync::Mutex,
};

/// Loaded world body and its current revision.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Snapshot {
    pub revision: u64,
    pub body: String,
}

/// Atomic load/commit for opaque whole-world JSON text.
pub trait WorldStore {
    fn load(&self, world: &str) -> io::Result<Option<Snapshot>>;

    fn commit(
        &self,
        world: &str,
        expected: u64,
        request: &str,
        body: &str,
    ) -> io::Result<u64>;
}

const MAX_ID_BYTES: usize = 128;

fn validate_id(id: &str) -> io::Result<()> {
    if id.is_empty() || id.len() > MAX_ID_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "world and request ids must be 1–128 bytes",
        ));
    }
    Ok(())
}

/// Rejects empty or oversized world ids (>128 bytes).
pub fn validate_world(world: &str) -> io::Result<()> {
    validate_id(world)
}

/// Rejects empty/oversized ids, invalid JSON bodies, and expected ≥ i64::MAX.
pub fn validate(world: &str, expected: u64, request: &str, body: &str) -> io::Result<()> {
    validate_id(world)?;
    validate_id(request)?;
    if expected >= i64::MAX as u64 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "expected revision must be less than i64::MAX",
        ));
    }
    serde_json::from_str::<serde_json::Value>(body).map_err(|err| {
        io::Error::new(io::ErrorKind::InvalidInput, format!("invalid world JSON: {err}"))
    })?;
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Receipt {
    expected: u64,
    body: String,
    revision: u64,
}

#[derive(Default)]
struct MemoryState {
    worlds: BTreeMap<String, Snapshot>,
    receipts: BTreeMap<(String, String), Receipt>,
}

/// Process-local world store. Independent instances do not share state.
#[derive(Default)]
pub struct MemoryWorldStore {
    state: Mutex<MemoryState>,
}

impl MemoryWorldStore {
    fn lock(&self) -> io::Result<std::sync::MutexGuard<'_, MemoryState>> {
        self.state
            .lock()
            .map_err(|_| io::Error::new(io::ErrorKind::Other, "memory world store lock poisoned"))
    }
}

impl WorldStore for MemoryWorldStore {
    fn load(&self, world: &str) -> io::Result<Option<Snapshot>> {
        validate_world(world)?;
        Ok(self.lock()?.worlds.get(world).cloned())
    }

    fn commit(
        &self,
        world: &str,
        expected: u64,
        request: &str,
        body: &str,
    ) -> io::Result<u64> {
        validate(world, expected, request, body)?;
        let mut state = self.lock()?;
        let key = (world.to_owned(), request.to_owned());

        if let Some(receipt) = state.receipts.get(&key) {
            if receipt.expected == expected && receipt.body == body {
                return Ok(receipt.revision);
            }
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "request already used with a different expected or body",
            ));
        }

        let current = state
            .worlds
            .get(world)
            .map(|snap| snap.revision)
            .unwrap_or(0);
        if current != expected {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "stale world revision",
            ));
        }

        let revision = expected + 1;
        state.worlds.insert(
            world.to_owned(),
            Snapshot {
                revision,
                body: body.to_owned(),
            },
        );
        state.receipts.insert(
            key,
            Receipt {
                expected,
                body: body.to_owned(),
                revision,
            },
        );
        Ok(revision)
    }
}

#[cfg(test)]
mod tests {
    use super::{validate, validate_world, MemoryWorldStore, Snapshot, WorldStore};
    use std::{
        io::ErrorKind,
        sync::{Arc, Barrier},
        thread,
    };

    #[test]
    fn missing_loads_none_and_commits_from_zero() {
        let store = MemoryWorldStore::default();
        assert!(store.load("harbor").unwrap().is_none());

        let rev = store
            .commit("harbor", 0, "boot", r#"{"districts":[],"owners":{}}"#)
            .unwrap();
        assert_eq!(rev, 1);
        assert_eq!(
            store.load("harbor").unwrap(),
            Some(Snapshot {
                revision: 1,
                body: r#"{"districts":[],"owners":{}}"#.into(),
            })
        );
    }

    #[test]
    fn exact_replay_returns_original_revision_without_writes() {
        let store = MemoryWorldStore::default();
        let body = r#"{"a":1}"#;
        let first = store.commit("w", 0, "req-1", body).unwrap();
        assert_eq!(first, 1);

        let later = store
            .commit("w", 1, "req-2", r#"{"a":2,"owners":{"n":1}}"#)
            .unwrap();
        assert_eq!(later, 2);

        let replay = store.commit("w", 0, "req-1", body).unwrap();
        assert_eq!(replay, 1);
        assert_eq!(
            store.load("w").unwrap(),
            Some(Snapshot {
                revision: 2,
                body: r#"{"a":2,"owners":{"n":1}}"#.into(),
            })
        );
    }

    #[test]
    fn conflicting_receipt_is_already_exists() {
        let store = MemoryWorldStore::default();
        store.commit("w", 0, "once", r#"{"v":1}"#).unwrap();

        let different_body = store.commit("w", 0, "once", r#"{"v":2}"#).unwrap_err();
        assert_eq!(different_body.kind(), ErrorKind::AlreadyExists);

        let different_expected = store.commit("w", 1, "once", r#"{"v":1}"#).unwrap_err();
        assert_eq!(different_expected.kind(), ErrorKind::AlreadyExists);
    }

    #[test]
    fn stale_expected_is_would_block() {
        let store = MemoryWorldStore::default();
        store.commit("w", 0, "a", r#"{}"#).unwrap();
        let err = store.commit("w", 0, "b", r#"{"x":1}"#).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::WouldBlock);
    }

    #[test]
    fn validate_rejects_bad_ids_json_and_expected() {
        assert!(validate_world("").is_err());
        assert!(validate_world(&"x".repeat(129)).is_err());
        assert!(validate_world(&"x".repeat(128)).is_ok());

        assert_eq!(
            validate("", 0, "ok", "{}").unwrap_err().kind(),
            ErrorKind::InvalidInput
        );
        assert_eq!(
            validate("ok", 0, "", "{}").unwrap_err().kind(),
            ErrorKind::InvalidInput
        );
        assert_eq!(
            validate("ok", 0, "r", "not-json").unwrap_err().kind(),
            ErrorKind::InvalidInput
        );
        assert_eq!(
            validate("ok", i64::MAX as u64, "r", "{}")
                .unwrap_err()
                .kind(),
            ErrorKind::InvalidInput
        );
        validate("ok", (i64::MAX as u64) - 1, "r", "{}").unwrap();
    }

    #[test]
    fn concurrent_commits_race_on_revision() {
        let store = Arc::new(MemoryWorldStore::default());
        let barrier = Arc::new(Barrier::new(2));
        let mut handles = Vec::new();

        for request in ["left", "right"] {
            let store = Arc::clone(&store);
            let barrier = Arc::clone(&barrier);
            let request = request.to_owned();
            handles.push(thread::spawn(move || {
                barrier.wait();
                store.commit("race", 0, &request, r#"{"owners":{"a":1,"b":2}}"#)
            }));
        }

        let mut ok = 0;
        let mut blocked = 0;
        for handle in handles {
            match handle.join().unwrap() {
                Ok(rev) => {
                    assert_eq!(rev, 1);
                    ok += 1;
                }
                Err(err) if err.kind() == ErrorKind::WouldBlock => blocked += 1,
                Err(err) => panic!("unexpected error: {err}"),
            }
        }
        assert_eq!(ok, 1);
        assert_eq!(blocked, 1);
        assert_eq!(store.load("race").unwrap().unwrap().revision, 1);
    }

    #[test]
    fn concurrent_exact_replay_shares_revision() {
        let store = Arc::new(MemoryWorldStore::default());
        let barrier = Arc::new(Barrier::new(2));
        let mut handles = Vec::new();

        for _ in 0..2 {
            let store = Arc::clone(&store);
            let barrier = Arc::clone(&barrier);
            handles.push(thread::spawn(move || {
                barrier.wait();
                store.commit("idem", 0, "same", r#"{"k":true}"#)
            }));
        }

        let revisions: Vec<u64> = handles
            .into_iter()
            .map(|h| h.join().unwrap().unwrap())
            .collect();
        assert_eq!(revisions, vec![1, 1]);
        assert_eq!(store.load("idem").unwrap().unwrap().revision, 1);
    }
}
