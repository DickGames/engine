//! Optional SQLite save slots. Durability is table rows keyed by game, not file locks.

use std::{
    io,
    path::Path,
    sync::Mutex,
};

use rusqlite::Connection;

use crate::{validate_slot, SlotStore};

/// Named UTF-8 slots for one game inside a shared SQLite file.
pub struct SqliteSlots {
    conn: Mutex<Connection>,
    game: String,
}

impl SqliteSlots {
    pub fn open(path: impl AsRef<Path>, game: &str) -> io::Result<Self> {
        let path = path.as_ref();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
        let conn = Connection::open(path).map_err(to_io)?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS slots (
                game TEXT NOT NULL,
                slot TEXT NOT NULL,
                content TEXT NOT NULL,
                PRIMARY KEY (game, slot)
            )",
        )
        .map_err(to_io)?;
        Ok(Self {
            conn: Mutex::new(conn),
            game: game.to_owned(),
        })
    }

    fn lock(&self) -> io::Result<std::sync::MutexGuard<'_, Connection>> {
        self.conn
            .lock()
            .map_err(|_| io::Error::new(io::ErrorKind::Other, "sqlite slots lock poisoned"))
    }
}

fn to_io(err: rusqlite::Error) -> io::Error {
    io::Error::new(io::ErrorKind::Other, err)
}

impl SlotStore for SqliteSlots {
    fn write(&self, slot: &str, text: &str) -> io::Result<()> {
        validate_slot(slot)?;
        self.lock()?.execute(
            "INSERT INTO slots(game, slot, content) VALUES(?1, ?2, ?3)
             ON CONFLICT(game, slot) DO UPDATE SET content = excluded.content",
            rusqlite::params![self.game, slot, text],
        )
        .map_err(to_io)?;
        Ok(())
    }

    fn read(&self, slot: &str) -> io::Result<String> {
        validate_slot(slot)?;
        self.lock()?
            .query_row(
                "SELECT content FROM slots WHERE game = ?1 AND slot = ?2",
                rusqlite::params![self.game, slot],
                |row| row.get(0),
            )
            .map_err(|err| match err {
                rusqlite::Error::QueryReturnedNoRows => {
                    io::Error::new(io::ErrorKind::NotFound, "No save in slot")
                }
                other => to_io(other),
            })
    }

    fn remove(&self, slot: &str) -> io::Result<()> {
        validate_slot(slot)?;
        self.lock()?
            .execute(
                "DELETE FROM slots WHERE game = ?1 AND slot = ?2",
                rusqlite::params![self.game, slot],
            )
            .map_err(to_io)?;
        Ok(())
    }

    fn list(&self) -> io::Result<Vec<String>> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare("SELECT slot FROM slots WHERE game = ?1 ORDER BY slot")
            .map_err(to_io)?;
        let rows = stmt
            .query_map(rusqlite::params![self.game], |row| row.get(0))
            .map_err(to_io)?;
        let mut slots = Vec::new();
        for row in rows {
            slots.push(row.map_err(to_io)?);
        }
        Ok(slots)
    }
}

#[cfg(test)]
mod tests {
    use super::SqliteSlots;
    use crate::{validate_slot, SlotStore};
    use std::io::ErrorKind;

    #[test]
    fn game_isolation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saves.db");
        let alpha = SqliteSlots::open(&path, "alpha").unwrap();
        let beta = SqliteSlots::open(&path, "beta").unwrap();

        alpha.write("quick", "only-alpha").unwrap();
        assert!(beta.list().unwrap().is_empty());
        assert_eq!(
            beta.read("quick").unwrap_err().kind(),
            ErrorKind::NotFound
        );
        assert_eq!(alpha.read("quick").unwrap(), "only-alpha");
        assert_eq!(alpha.list().unwrap(), vec!["quick"]);
    }

    #[test]
    fn reopen_preserves_exact_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saves.db");
        let exact = "привет\n\t🎯";

        {
            let store = SqliteSlots::open(&path, "relay").unwrap();
            store.write("quick", exact).unwrap();
            store.write("chapter-2", "other").unwrap();
            assert_eq!(store.list().unwrap(), vec!["chapter-2", "quick"]);
        }

        let store = SqliteSlots::open(&path, "relay").unwrap();
        assert_eq!(store.read("quick").unwrap(), exact);
        assert_eq!(store.read("chapter-2").unwrap(), "other");
        assert_eq!(store.list().unwrap(), vec!["chapter-2", "quick"]);
    }

    #[test]
    fn two_connections_share_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saves.db");
        let a = SqliteSlots::open(&path, "shared").unwrap();
        let b = SqliteSlots::open(&path, "shared").unwrap();

        a.write("quick", "from-a").unwrap();
        assert_eq!(b.read("quick").unwrap(), "from-a");
        b.write("quick", "from-b").unwrap();
        assert_eq!(a.read("quick").unwrap(), "from-b");

        b.remove("quick").unwrap();
        b.remove("missing").unwrap();
        assert_eq!(
            a.read("quick").unwrap_err().kind(),
            ErrorKind::NotFound
        );
        assert!(a.list().unwrap().is_empty());
    }

    #[test]
    fn invalid_slot_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("saves.db");
        let store = SqliteSlots::open(&path, "game").unwrap();

        for bad in ["", "Quick", "../x", "a/b", "x.y", &"a".repeat(65)] {
            assert!(validate_slot(bad).is_err(), "{bad}");
            assert!(store.write(bad, "no").is_err(), "{bad}");
            assert!(store.read(bad).is_err(), "{bad}");
            assert!(store.remove(bad).is_err(), "{bad}");
        }
    }
}
