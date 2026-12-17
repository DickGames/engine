use engine_core::SlotStore;
use engine_core::{district_state::*, FileSlots};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    process::Command,
};

fn initial() -> District {
    let mut d = District::new("port", "v1");
    let mut r = Record::new(
        0,
        json!({"owner":"Ada","chair":[2,0,4],"distance":0,"events":0}),
    );
    for key in ["a", "b"] {
        r.schedule(key, 10, json!(1)).unwrap();
    }
    d.records.insert("old".into(), r);
    d
}
fn update(u: Update<'_>, data: &mut Value) -> Result<(), String> {
    data["distance"] = json!(data["distance"].as_u64().unwrap() + u.to - u.from);
    if u.event.is_some() {
        data["events"] = json!(data["events"].as_u64().unwrap() + 1);
    }
    Ok(())
}
#[test]
fn restart() {
    if let Some(dir) = std::env::var_os("ENGINE_DISTRICT_TEST_DIR") {
        let slots = FileSlots::new(dir);
        let mut d = District::parse(&slots.read("live").unwrap(), "port").unwrap();
        visit(&d, "new", "visitor");
        assert_eq!(d.advance(20, 1, |_| Rate::Dormant, update).unwrap(), 1);
        assert_eq!(
            d.advance(20, 2, |_| Rate::Every(5.try_into().unwrap()), update)
                .unwrap(),
            2
        );
        assert!(!d
            .records
            .get_mut("new")
            .unwrap()
            .schedule("a", 10, json!(1))
            .unwrap());
        slots
            .write("live", &serde_json::to_string(&d).unwrap())
            .unwrap();
        return;
    }
    let dir = std::env::temp_dir().join(format!(
        "district-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    let slots = FileSlots::new(&dir);
    let mut continuous = initial();
    continuous.advance(20, 30, |_| Rate::Full, update).unwrap();
    let mut d = initial();
    visit(&d, "old", "Ada");
    assert_eq!(d.advance(20, 1, |_| Rate::Dormant, update).unwrap(), 1);
    let saved = d.clone();
    assert!(d
        .advance(
            20,
            1,
            |_| Rate::Dormant,
            |_, v| {
                *v = Value::Null;
                Err("interrupted".into())
            }
        )
        .is_err());
    assert_eq!(saved, d);
    d.records
        .insert("retired".into(), Record::new(0, Value::Null));
    let original = serde_json::to_string(&d).unwrap();
    slots.write("live", &original).unwrap();
    let known = BTreeSet::from(["new".into()]);
    let migrate = |m: &BTreeMap<String, Option<String>>| {
        slots.migrate_district("live", "backup", "port", "v1", "v2", &known, m)
    };
    assert!(migrate(&BTreeMap::new()).is_err());
    assert_eq!(slots.read("live").unwrap(), original);
    migrate(&BTreeMap::from([
        ("old".into(), Some("new".into())),
        ("retired".into(), None),
    ]))
    .unwrap();
    assert!(Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "restart"])
        .env("ENGINE_DISTRICT_TEST_DIR", &dir)
        .status()
        .unwrap()
        .success());
    let resumed = District::parse(&slots.read("live").unwrap(), "port").unwrap();
    assert_eq!(resumed.records["new"], continuous.records["old"]);
    assert_eq!(resumed.records["new"].data["events"], 2);
    assert_eq!(resumed.records.len(), 1);
    slots.write("live", &slots.read("backup").unwrap()).unwrap();
    assert_eq!(
        District::parse(&slots.read("live").unwrap(), "port").unwrap(),
        d
    );
    assert!(District::parse(&original.replace("\"format\":1", "\"format\":99"), "port").is_err());
    std::fs::remove_dir_all(dir).unwrap();
}

// Rebuild a changed authored scene. Apply only durable furniture data and
// acquire the same seat as a different visitor after the original host exits.
fn visit(d: &District, id: &str, actor: &str) {
    use engine_core::{actions::ActionState, HostedScene, Scene};
    let source = json!({"version":1,"entities":[{"id":actor,"position":[2,0,4]},
 {"id":id,"components":{"actions":{"sit":{"reach":2,"effect":{
 "kind":"hold","slot":"seat","anchor":[0,0.5,0],"pose":"sit"}}}}}]});
    let mut host = HostedScene::new(
        Scene::parse(&source.to_string()).unwrap(),
        ActionState::default(),
    )
    .unwrap();
    let data = &d.records[id].data;
    assert_eq!(data["owner"], "Ada");
    assert!(host
        .world
        .set_position(id, serde_json::from_value(data["chair"].clone()).unwrap()));
    assert_eq!(host.game.snapshot().count(), 0);
    host.game
        .perform(&mut host.world, actor, id, "sit", |_, _| true)
        .unwrap();
    assert_eq!(host.game.snapshot().next().unwrap().position, [2., 0.5, 4.]);
}

#[test]
fn reserved_work_keeps_live_actor_current_without_starving_old_events() {
    let mut d = initial();
    d.records.insert(
        "live".into(),
        Record::new(19, json!({"distance":0,"events":0})),
    );
    let rate = |id: &str| {
        if id == "live" {
            Rate::Full
        } else {
            Rate::Dormant
        }
    };
    let mut baseline = d.clone();
    baseline.advance(20, 2, rate, update).unwrap();
    assert_eq!(baseline.records["live"].tick, 19);
    assert_eq!(
        d.advance_reserved(20, 2, 1, rate, |id| id == "live", update)
            .unwrap(),
        2
    );
    assert_eq!(d.records["live"].tick, 20);
    assert_eq!(d.records["old"].data["events"], 1);
    d.advance_reserved(20, 2, 1, rate, |id| id == "live", update)
        .unwrap();
    baseline.advance(20, 2, rate, update).unwrap();
    assert_eq!(d, baseline);
}
