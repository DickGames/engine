//! Optional SQLite whole-world snapshots. Durability is table rows, not file locks.

use std::{
    io,
    path::Path,
    sync::Mutex,
    time::Duration,
};

use rusqlite::{Connection, OptionalExtension, TransactionBehavior};

use crate::world_store::{validate, validate_world, Snapshot, WorldStore};

mod schema {
    pub const DDL: &str = include_str!("world.sql");
}

mod errors {
    use std::io;

    pub fn to_io(err: rusqlite::Error) -> io::Error {
        io::Error::new(io::ErrorKind::Other, err)
    }

    pub fn poisoned() -> io::Error {
        io::Error::new(io::ErrorKind::Other, "sqlite world store lock poisoned")
    }

    pub fn already_exists() -> io::Error {
        io::Error::new(
            io::ErrorKind::AlreadyExists,
            "request already used with a different expected or body",
        )
    }

    pub fn would_block() -> io::Error {
        io::Error::new(io::ErrorKind::WouldBlock, "stale world revision")
    }
}

/// Whole-world CAS commits and idempotent receipts inside one SQLite file.
pub struct SqliteWorldStore {
    conn: Mutex<Connection>,
}

impl SqliteWorldStore {
    pub fn open(path: impl AsRef<Path>) -> io::Result<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path).map_err(errors::to_io)?;
        conn.busy_timeout(Duration::from_millis(8000))
            .map_err(errors::to_io)?;
        conn.execute_batch(schema::DDL).map_err(errors::to_io)?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    fn lock(&self) -> io::Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| errors::poisoned())
    }
}

impl WorldStore for SqliteWorldStore {
    fn load(&self, world: &str) -> io::Result<Option<Snapshot>> {
        validate_world(world)?;
        let conn = self.lock()?;
        let row = conn
            .query_row(
                "SELECT revision, body FROM mauri_worlds WHERE world = ?1",
                rusqlite::params![world],
                |row| {
                    let revision: i64 = row.get(0)?;
                    let body: String = row.get(1)?;
                    Ok((revision, body))
                },
            )
            .optional()
            .map_err(errors::to_io)?;
        Ok(row.map(|(revision, body)| Snapshot {
            revision: revision as u64,
            body,
        }))
    }

    fn commit(
        &self,
        world: &str,
        expected: u64,
        request: &str,
        body: &str,
    ) -> io::Result<u64> {
        validate(world, expected, request, body)?;
        let mut conn = self.lock()?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(errors::to_io)?;

        let receipt = tx
            .query_row(
                "SELECT expected, body, revision FROM mauri_world_receipts
                 WHERE world = ?1 AND request = ?2",
                rusqlite::params![world, request],
                |row| {
                    let got_expected: i64 = row.get(0)?;
                    let got_body: String = row.get(1)?;
                    let got_revision: i64 = row.get(2)?;
                    Ok((got_expected, got_body, got_revision))
                },
            )
            .optional()
            .map_err(errors::to_io)?;

        if let Some((got_expected, got_body, got_revision)) = receipt {
            if got_expected as u64 == expected && got_body == body {
                // Exact replay: end the read-only transaction without writes.
                return Ok(got_revision as u64);
            }
            return Err(errors::already_exists());
        }

        let current = tx
            .query_row(
                "SELECT revision FROM mauri_worlds WHERE world = ?1",
                rusqlite::params![world],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(errors::to_io)?
            .unwrap_or(0) as u64;
        if current != expected {
            return Err(errors::would_block());
        }

        let revision = expected + 1;
        tx.execute(
            "INSERT INTO mauri_worlds(world, revision, body) VALUES(?1, ?2, ?3)
             ON CONFLICT(world) DO UPDATE SET
               revision = excluded.revision,
               body = excluded.body",
            rusqlite::params![world, revision as i64, body],
        )
        .map_err(errors::to_io)?;
        tx.execute(
            "INSERT INTO mauri_world_receipts(world, request, expected, body, revision)
             VALUES(?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![world, request, expected as i64, body, revision as i64],
        )
        .map_err(errors::to_io)?;
        tx.commit().map_err(errors::to_io)?;
        Ok(revision)
    }
}

#[cfg(test)]
mod tests {
    use super::SqliteWorldStore;
    use crate::world_store::{Snapshot, WorldStore};
    use std::io::ErrorKind;

    #[test]
    fn missing_loads_none_and_commits_from_zero() {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteWorldStore::open(dir.path().join("world.db")).unwrap();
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
    fn restart_preserves_snapshot_and_exact_replay() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("world.db");
        let body = r#"{"districts":["pier"],"owners":{"a":1}}"#;

        {
            let store = SqliteWorldStore::open(&path).unwrap();
            assert_eq!(store.commit("harbor", 0, "boot", body).unwrap(), 1);
            assert_eq!(
                store
                    .commit("harbor", 1, "shift", r#"{"districts":["pier","yard"],"owners":{"a":1}}"#)
                    .unwrap(),
                2
            );
        }

        let store = SqliteWorldStore::open(&path).unwrap();
        assert_eq!(
            store.load("harbor").unwrap(),
            Some(Snapshot {
                revision: 2,
                body: r#"{"districts":["pier","yard"],"owners":{"a":1}}"#.into(),
            })
        );
        assert_eq!(store.commit("harbor", 0, "boot", body).unwrap(), 1);
        assert_eq!(
            store.load("harbor").unwrap().unwrap().revision,
            2,
            "replay must not rewrite the world"
        );
    }

    #[test]
    fn conflicting_receipt_is_already_exists() {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteWorldStore::open(dir.path().join("world.db")).unwrap();
        store.commit("w", 0, "once", r#"{"v":1}"#).unwrap();

        let different_body = store.commit("w", 0, "once", r#"{"v":2}"#).unwrap_err();
        assert_eq!(different_body.kind(), ErrorKind::AlreadyExists);

        let different_expected = store.commit("w", 1, "once", r#"{"v":1}"#).unwrap_err();
        assert_eq!(different_expected.kind(), ErrorKind::AlreadyExists);
    }

    #[test]
    fn stale_expected_is_would_block() {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteWorldStore::open(dir.path().join("world.db")).unwrap();
        store.commit("w", 0, "a", r#"{}"#).unwrap();
        let err = store.commit("w", 0, "b", r#"{"x":1}"#).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::WouldBlock);
    }

    #[test]
    fn invalid_inputs_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let store = SqliteWorldStore::open(dir.path().join("world.db")).unwrap();

        assert_eq!(
            store.load("").unwrap_err().kind(),
            ErrorKind::InvalidInput
        );
        assert_eq!(
            store
                .commit("ok", 0, "r", "not-json")
                .unwrap_err()
                .kind(),
            ErrorKind::InvalidInput
        );
        assert_eq!(
            store
                .commit("ok", i64::MAX as u64, "r", "{}")
                .unwrap_err()
                .kind(),
            ErrorKind::InvalidInput
        );
    }

    #[test]
    fn two_handles_cas_race() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("world.db");
        let a = SqliteWorldStore::open(&path).unwrap();
        let b = SqliteWorldStore::open(&path).unwrap();
        let body = r#"{"owners":{"a":1,"b":2}}"#;

        let left = a.commit("race", 0, "left", body);
        let right = b.commit("race", 0, "right", body);

        let mut ok = 0;
        let mut blocked = 0;
        for result in [left, right] {
            match result {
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
        assert_eq!(a.load("race").unwrap().unwrap().revision, 1);
        assert_eq!(b.load("race").unwrap().unwrap().revision, 1);
    }

    #[test]
    fn two_handles_exact_replay_shares_revision() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("world.db");
        let a = SqliteWorldStore::open(&path).unwrap();
        let b = SqliteWorldStore::open(&path).unwrap();
        let body = r#"{"k":true}"#;

        assert_eq!(a.commit("idem", 0, "same", body).unwrap(), 1);
        assert_eq!(b.commit("idem", 0, "same", body).unwrap(), 1);
        assert_eq!(b.load("idem").unwrap().unwrap().revision, 1);
    }
}
