//! Optional PostgreSQL whole-world commits. Caller supplies a connected client and
//! creates tables from [`SCHEMA`]; this adapter never opens sockets or runs DDL.

use std::{io, sync::Mutex};

use engine_persistence::world_store::{validate, validate_world, Snapshot, WorldStore};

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

    pub fn poisoned() -> io::Error {
        io::Error::new(io::ErrorKind::Other, "postgres world lock poisoned")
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

/// Caller-run DDL for world snapshots and idempotent receipts. Exact UTF-8 IDs
/// and bodies live in BYTEA columns.
pub const SCHEMA: &str = "CREATE TABLE mauri_worlds (
    world BYTEA NOT NULL,
    revision BIGINT NOT NULL,
    body BYTEA NOT NULL,
    PRIMARY KEY (world)
);
CREATE TABLE mauri_world_receipts (
    world BYTEA NOT NULL,
    request BYTEA NOT NULL,
    expected BIGINT NOT NULL,
    body BYTEA NOT NULL,
    revision BIGINT NOT NULL,
    PRIMARY KEY (world, request)
)";

/// Opaque whole-world UTF-8 JSON commits with per-request receipts.
pub struct PostgresWorldStore {
    client: Mutex<postgres::Client>,
}

impl PostgresWorldStore {
    /// Takes an already connected, configured client. Does not create tables or
    /// change data; run [`SCHEMA`] (or a TEMPORARY shadow) before use.
    pub fn new(client: postgres::Client) -> Self {
        Self {
            client: Mutex::new(client),
        }
    }

    fn lock(&self) -> io::Result<std::sync::MutexGuard<'_, postgres::Client>> {
        self.client.lock().map_err(|_| errors::poisoned())
    }
}

impl WorldStore for PostgresWorldStore {
    fn load(&self, world: &str) -> io::Result<Option<Snapshot>> {
        validate_world(world)?;
        let world_bytes = codec::encode(world);
        let row = self
            .lock()?
            .query_opt(
                "SELECT revision, body FROM mauri_worlds WHERE world = $1",
                &[&world_bytes],
            )
            .map_err(errors::to_io)?;
        match row {
            Some(row) => {
                let revision: i64 = row.get(0);
                let body = codec::decode(row.get(1))?;
                Ok(Some(Snapshot {
                    revision: revision as u64,
                    body,
                }))
            }
            None => Ok(None),
        }
    }

    fn commit(
        &self,
        world: &str,
        expected: u64,
        request: &str,
        body: &str,
    ) -> io::Result<u64> {
        validate(world, expected, request, body)?;
        let world_bytes = codec::encode(world);
        let request_bytes = codec::encode(request);
        let body_bytes = codec::encode(body);
        let expected_i = expected as i64;

        let mut client = self.lock()?;
        let mut tx = client.transaction().map_err(errors::to_io)?;

        // Serialize commits for this world across connections for the txn life.
        tx.execute(
            "SELECT pg_advisory_xact_lock(hashtext($1))",
            &[&world],
        )
        .map_err(errors::to_io)?;

        if let Some(row) = tx
            .query_opt(
                "SELECT expected, body, revision FROM mauri_world_receipts
                 WHERE world = $1 AND request = $2",
                &[&world_bytes, &request_bytes],
            )
            .map_err(errors::to_io)?
        {
            let got_expected: i64 = row.get(0);
            let got_body: Vec<u8> = row.get(1);
            let got_revision: i64 = row.get(2);
            if got_expected == expected_i && got_body.as_slice() == body_bytes {
                // Exact replay: return the original revision; drop rolls back.
                return Ok(got_revision as u64);
            }
            return Err(errors::already_exists());
        }

        let current = match tx
            .query_opt(
                "SELECT revision FROM mauri_worlds WHERE world = $1",
                &[&world_bytes],
            )
            .map_err(errors::to_io)?
        {
            Some(row) => {
                let revision: i64 = row.get(0);
                revision as u64
            }
            None => 0,
        };
        if current != expected {
            return Err(errors::would_block());
        }

        let new_revision = expected + 1;
        let new_revision_i = new_revision as i64;
        tx.execute(
            "INSERT INTO mauri_worlds (world, revision, body) VALUES ($1, $2, $3)
             ON CONFLICT (world) DO UPDATE
             SET revision = EXCLUDED.revision, body = EXCLUDED.body",
            &[&world_bytes, &new_revision_i, &body_bytes],
        )
        .map_err(errors::to_io)?;
        tx.execute(
            "INSERT INTO mauri_world_receipts
             (world, request, expected, body, revision)
             VALUES ($1, $2, $3, $4, $5)",
            &[
                &world_bytes,
                &request_bytes,
                &expected_i,
                &body_bytes,
                &new_revision_i,
            ],
        )
        .map_err(errors::to_io)?;
        tx.commit().map_err(errors::to_io)?;
        Ok(new_revision)
    }
}

#[cfg(test)]
mod tests {
    use super::{codec, PostgresWorldStore, SCHEMA};
    use engine_persistence::world_store::{validate, validate_world, WorldStore};
    use std::io::ErrorKind;

    #[test]
    fn schema_bytea_world_tables() {
        assert!(SCHEMA.contains("CREATE TABLE mauri_worlds"));
        assert!(SCHEMA.contains("CREATE TABLE mauri_world_receipts"));
        assert!(SCHEMA.contains("BYTEA"));
        assert!(SCHEMA.contains("PRIMARY KEY (world)"));
        assert!(SCHEMA.contains("PRIMARY KEY (world, request)"));
        let temporary = SCHEMA.replace("CREATE TABLE", "CREATE TEMPORARY TABLE");
        assert!(temporary.contains("CREATE TEMPORARY TABLE mauri_worlds"));
        assert!(temporary.contains("CREATE TEMPORARY TABLE mauri_world_receipts"));
        assert!(!temporary.contains("CREATE TABLE mauri_"));
    }

    #[test]
    fn codec_round_trip_utf8() {
        let exact = "привет\n\t🎯";
        assert_eq!(codec::decode(codec::encode(exact).to_vec()).unwrap(), exact);
        assert!(codec::decode(vec![0xff]).is_err());
    }

    fn assert_conformance(store: &impl WorldStore) {
        assert!(store.load("harbor").unwrap().is_none());

        let body = r#"{"districts":{"pier":{"owners":["a"]}}}"#;
        assert_eq!(store.commit("harbor", 0, "req-1", body).unwrap(), 1);
        let snap = store.load("harbor").unwrap().unwrap();
        assert_eq!(snap.revision, 1);
        assert_eq!(snap.body, body);

        assert_eq!(store.commit("harbor", 0, "req-1", body).unwrap(), 1);
        assert_eq!(store.load("harbor").unwrap().unwrap().revision, 1);

        assert_eq!(
            store
                .commit("harbor", 0, "req-1", r#"{"districts":{}}"#)
                .unwrap_err()
                .kind(),
            ErrorKind::AlreadyExists
        );
        assert_eq!(
            store
                .commit("harbor", 1, "req-1", body)
                .unwrap_err()
                .kind(),
            ErrorKind::AlreadyExists
        );
        assert_eq!(
            store
                .commit("harbor", 0, "req-2", body)
                .unwrap_err()
                .kind(),
            ErrorKind::WouldBlock
        );

        let next = r#"{"districts":{"pier":{"owners":["a","b"]}}}"#;
        assert_eq!(store.commit("harbor", 1, "req-2", next).unwrap(), 2);
        assert_eq!(store.load("harbor").unwrap().unwrap().body, next);
        assert_eq!(store.commit("harbor", 0, "req-1", body).unwrap(), 1);

        for bad in ["", &"a".repeat(129)] {
            assert!(validate_world(bad).is_err(), "{bad}");
            assert!(store.load(bad).is_err(), "{bad}");
            assert!(store.commit(bad, 0, "r", "{}").is_err(), "{bad}");
        }
        assert!(validate("harbor", 0, "", "{}").is_err());
        assert!(validate("harbor", 0, "r", "not-json").is_err());
        assert!(validate("harbor", i64::MAX as u64, "r", "{}").is_err());
        assert!(store.commit("harbor", 0, "", "{}").is_err());
        assert!(store.commit("harbor", 2, "r", "not-json").is_err());
    }

    /// Lead supplies an isolated disposable DB via `MAURI_TEST_PG`. Uses
    /// TEMPORARY tables so existing schemas are never touched.
    #[test]
    #[ignore]
    fn postgres_world_integration() {
        let url = std::env::var("MAURI_TEST_PG").expect(
            "MAURI_TEST_PG must point at an isolated local disposable Postgres socket",
        );
        assert!(
            !url.is_empty(),
            "MAURI_TEST_PG must be non-empty for the integration test"
        );

        let mut client =
            postgres::Client::connect(&url, postgres::NoTls).expect("connect MAURI_TEST_PG");
        let ddl = SCHEMA.replace("CREATE TABLE", "CREATE TEMPORARY TABLE");
        client
            .batch_execute(&ddl)
            .expect("create temporary world tables");

        client
            .execute(
                "INSERT INTO mauri_worlds (world, revision, body) VALUES ($1, $2, $3)",
                &[
                    &b"other".as_slice(),
                    &1i64,
                    &br#"{"districts":{}}"#.as_slice(),
                ],
            )
            .expect("seed other world row");

        let store = PostgresWorldStore::new(client);
        assert!(store.load("harbor").unwrap().is_none());
        assert!(store.load("other").unwrap().is_some());

        assert_conformance(&store);
        assert_eq!(store.load("harbor").unwrap().unwrap().revision, 2);
    }
}
