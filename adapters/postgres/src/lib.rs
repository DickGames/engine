//! Optional PostgreSQL save slots. Caller supplies a connected client and creates
//! the table from [`SCHEMA`]; this adapter never opens sockets or stores secrets.

use std::{io, sync::Mutex};

use engine_persistence::{validate_slot, SlotStore};

mod codec {
    use std::io;

    pub fn encode(text: &str) -> &[u8] {
        text.as_bytes()
    }

    pub fn decode(bytes: Vec<u8>) -> io::Result<String> {
        String::from_utf8(bytes).map_err(|err| {
            io::Error::new(io::ErrorKind::InvalidData, err.utf8_error())
        })
    }
}

mod errors {
    use std::io;

    pub fn to_io(err: postgres::Error) -> io::Error {
        io::Error::new(io::ErrorKind::Other, err)
    }

    pub fn not_found() -> io::Error {
        io::Error::new(io::ErrorKind::NotFound, "No save in slot")
    }

    pub fn poisoned() -> io::Error {
        io::Error::new(io::ErrorKind::Other, "postgres slots lock poisoned")
    }
}

/// Caller-run DDL for the single slots table. Exact UTF-8 lives in BYTEA columns.
pub const SCHEMA: &str = "CREATE TABLE slots (
    game BYTEA NOT NULL,
    slot BYTEA NOT NULL,
    content BYTEA NOT NULL,
    PRIMARY KEY (game, slot)
)";

/// Named UTF-8 slots for one game inside a shared PostgreSQL table.
pub struct PostgresSlots {
    client: Mutex<postgres::Client>,
    game: String,
}

impl PostgresSlots {
    /// Takes an already connected, configured client. Does not create tables or
    /// change data; run [`SCHEMA`] (or a TEMPORARY shadow) before use.
    pub fn new(client: postgres::Client, game: &str) -> io::Result<Self> {
        Ok(Self {
            client: Mutex::new(client),
            game: game.to_owned(),
        })
    }

    fn lock(&self) -> io::Result<std::sync::MutexGuard<'_, postgres::Client>> {
        self.client.lock().map_err(|_| errors::poisoned())
    }
}

impl SlotStore for PostgresSlots {
    fn write(&self, slot: &str, text: &str) -> io::Result<()> {
        validate_slot(slot)?;
        let game = codec::encode(&self.game);
        let slot_bytes = codec::encode(slot);
        let content = codec::encode(text);
        self.lock()?
            .execute(
                "INSERT INTO slots (game, slot, content) VALUES ($1, $2, $3)
                 ON CONFLICT (game, slot) DO UPDATE SET content = EXCLUDED.content",
                &[&game, &slot_bytes, &content],
            )
            .map_err(errors::to_io)?;
        Ok(())
    }

    fn read(&self, slot: &str) -> io::Result<String> {
        validate_slot(slot)?;
        let game = codec::encode(&self.game);
        let slot_bytes = codec::encode(slot);
        let row = self
            .lock()?
            .query_opt(
                "SELECT content FROM slots WHERE game = $1 AND slot = $2",
                &[&game, &slot_bytes],
            )
            .map_err(errors::to_io)?;
        match row {
            Some(row) => codec::decode(row.get(0)),
            None => Err(errors::not_found()),
        }
    }

    fn remove(&self, slot: &str) -> io::Result<()> {
        validate_slot(slot)?;
        let game = codec::encode(&self.game);
        let slot_bytes = codec::encode(slot);
        self.lock()?
            .execute(
                "DELETE FROM slots WHERE game = $1 AND slot = $2",
                &[&game, &slot_bytes],
            )
            .map_err(errors::to_io)?;
        Ok(())
    }

    fn list(&self) -> io::Result<Vec<String>> {
        let game = codec::encode(&self.game);
        let rows = self
            .lock()?
            .query(
                "SELECT slot FROM slots WHERE game = $1 ORDER BY slot",
                &[&game],
            )
            .map_err(errors::to_io)?;
        let mut slots = Vec::with_capacity(rows.len());
        for row in rows {
            slots.push(codec::decode(row.get(0))?);
        }
        Ok(slots)
    }
}

#[cfg(test)]
mod tests {
    use super::{codec, PostgresSlots, SCHEMA};
    use engine_persistence::{validate_slot, SlotStore};
    use std::io::ErrorKind;

    #[test]
    fn schema_bytea_primary_key() {
        assert!(SCHEMA.contains("CREATE TABLE slots"));
        assert!(SCHEMA.contains("BYTEA"));
        assert!(SCHEMA.contains("PRIMARY KEY (game, slot)"));
        let temporary = SCHEMA.replacen("CREATE TABLE", "CREATE TEMPORARY TABLE", 1);
        assert!(temporary.contains("CREATE TEMPORARY TABLE slots"));
        assert!(!temporary.contains("CREATE TABLE slots"));
    }

    #[test]
    fn codec_round_trip_utf8() {
        let exact = "привет\n\t🎯";
        assert_eq!(codec::decode(codec::encode(exact).to_vec()).unwrap(), exact);
        assert!(codec::decode(vec![0xff]).is_err());
    }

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

    /// Lead supplies an isolated disposable DB via `MAURI_TEST_PG`. Uses a
    /// TEMPORARY table so existing schemas are never touched.
    #[test]
    #[ignore]
    fn postgres_slots_integration() {
        let url = std::env::var("MAURI_TEST_PG").expect(
            "MAURI_TEST_PG must point at an isolated local disposable Postgres socket",
        );
        assert!(
            !url.is_empty(),
            "MAURI_TEST_PG must be non-empty for the integration test"
        );

        let mut client =
            postgres::Client::connect(&url, postgres::NoTls).expect("connect MAURI_TEST_PG");
        let ddl = SCHEMA.replacen("CREATE TABLE", "CREATE TEMPORARY TABLE", 1);
        client.batch_execute(&ddl).expect("create temporary slots table");

        client
            .execute(
                "INSERT INTO slots (game, slot, content) VALUES ($1, $2, $3)",
                &[&b"other".as_slice(), &b"foreign".as_slice(), &b"x".as_slice()],
            )
            .expect("seed other game row");

        let store = PostgresSlots::new(client, "relay").unwrap();
        assert!(store.list().unwrap().is_empty());
        assert_eq!(
            store.read("foreign").unwrap_err().kind(),
            ErrorKind::NotFound
        );

        assert_conformance(&store);
        assert!(store.list().unwrap() == vec!["chapter-2"]);
    }
}

pub mod world;
