//! Shared migrate_district regression across slot backends.
use engine_persistence::district_state::{District, DistrictSlots, Record};
use engine_persistence::{MemorySlots, SlotStore};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

mod sample {
    use super::*;

    pub fn district() -> District {
        let mut d = District::new("port", "v1");
        let mut r = Record::new(
            0,
            json!({"owner":"Ada","chair":[2,0,4],"distance":0,"events":0}),
        );
        for key in ["a", "b"] {
            r.schedule(key, 10, json!(1)).unwrap();
        }
        d.records.insert("old".into(), r);
        d.records
            .insert("retired".into(), Record::new(0, Value::Null));
        d
    }

    pub fn known() -> BTreeSet<String> {
        BTreeSet::from(["new".into()])
    }

    pub fn mapping() -> BTreeMap<String, Option<String>> {
        BTreeMap::from([
            ("old".into(), Some("new".into())),
            ("retired".into(), None),
        ])
    }
}

mod contract {
    use super::*;

    /// Owner data survives rename, a stale expected revision leaves slots
    /// untouched, and the backup bytes restore the pre-migration district.
    pub fn migrate_district(slots: &impl SlotStore) {
        let source = sample::district();
        let original = serde_json::to_string(&source).unwrap();
        slots.write("live", &original).unwrap();
        assert!(slots.read("backup").is_err());

        let known = sample::known();
        let mapping = sample::mapping();
        let stale = slots.migrate_district(
            "live",
            "backup",
            "port",
            "stale",
            "v2",
            &known,
            &mapping,
        );
        assert!(stale.is_err(), "{stale:?}");
        assert_eq!(slots.read("live").unwrap(), original);
        assert!(slots.read("backup").is_err());
        assert_eq!(slots.list().unwrap(), vec!["live"]);

        let migrated = slots
            .migrate_district("live", "backup", "port", "v1", "v2", &known, &mapping)
            .unwrap();
        assert_eq!(migrated.revision, "v2");
        assert_eq!(migrated.records.len(), 1);
        assert_eq!(migrated.records["new"].data["owner"], "Ada");
        assert_eq!(
            migrated.records["new"],
            source.records["old"],
            "renamed record keeps owner payload and queues"
        );

        let live = District::parse(&slots.read("live").unwrap(), "port").unwrap();
        assert_eq!(live, migrated);
        assert_eq!(slots.read("backup").unwrap(), original);

        slots
            .write("live", &slots.read("backup").unwrap())
            .unwrap();
        assert_eq!(
            District::parse(&slots.read("live").unwrap(), "port").unwrap(),
            source
        );
    }
}

#[test]
fn memory_slots_migrate_district() {
    contract::migrate_district(&MemorySlots::default());
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn file_slots_migrate_district() {
    let dir = tempfile::tempdir().unwrap();
    contract::migrate_district(&engine_persistence::FileSlots::new(dir.path()));
}

#[cfg(all(feature = "sqlite", not(target_arch = "wasm32")))]
#[test]
fn sqlite_slots_migrate_district() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("district.db");
    let slots = engine_persistence::SqliteSlots::open(&path, "port").unwrap();
    contract::migrate_district(&slots);
}
