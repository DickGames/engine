#![cfg_attr(target_family = "wasm", no_std)]
extern crate alloc;
use alloc::vec::Vec;
use dg_match_sdk::{decode, encode, Game, RulesResult, Value};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[path = "../../../crates/gameplay/src/convoy.rs"]
mod convoy;

#[derive(Serialize, Deserialize)]
struct Crew {
    state: [i32; 9],
    online: [bool; 2],
    inputs: [Option<i32>; 2],
    bots: u32,
    launched: bool,
}
impl Game for Crew {
    fn start(config: Value) -> RulesResult<Self> {
        if config["players"] != 2 {
            return Err("two players required".into());
        }
        Ok(Self {
            state: convoy::INITIAL,
            online: [false; 2],
            inputs: [None; 2],
            bots: 0,
            launched: false,
        })
    }
    fn advance(&mut self, _: u64, _: u32, events: &[Value]) -> RulesResult<Option<Value>> {
        for e in events {
            let Some(i) = e["seat"].as_u64().filter(|&n| n < 2).map(|n| n as usize) else {
                continue;
            };
            match e["type"].as_str() {
                Some("presence") => {
                    self.online[i] = e["online"] == true;
                    self.launched |= self.online == [true, true];
                }
                Some("input")
                    if self.launched
                        && self.online[i]
                        && self.inputs[i].is_none()
                        && self.state[8] == 0 =>
                {
                    let p = &e["payload"];
                    if p["tick"] != self.state[1] {
                        continue;
                    }
                    let Some(v) = p["thrust"].as_i64().filter(|v| (-1..=1).contains(v)) else {
                        continue;
                    };
                    self.inputs[i] = Some(v as i32);
                }
                _ => continue,
            }
            if self.online == [false, false] || self.inputs == [None, None] {
                continue;
            }
            for k in 0..2 {
                if !self.online[k] && self.inputs[k].is_none() {
                    self.inputs[k] = Some(if self.state[3] < 2 { 1 } else { 0 });
                    self.bots += 1;
                }
            }
            if let [Some(a), Some(b)] = self.inputs {
                self.state = convoy::step(self.state, a, b)?;
                self.inputs = [None, None];
                if self.state[8] != 0 {
                    return Ok(Some(json!({"won":self.state[8]==1})));
                }
            }
        }
        Ok(None)
    }
    fn view(&self, seat: u32) -> RulesResult<Value> {
        if seat >= 2 {
            return Err("invalid seat".into());
        }
        Ok(
            json!({"state":self.state,"online":self.online,"ready":self.inputs[seat as usize].is_some(),"bots":self.bots,"seat":seat}),
        )
    }
    fn save(&self) -> RulesResult<Vec<u8>> {
        encode(self)
    }
    fn restore(bytes: &[u8]) -> RulesResult<Self> {
        let mut s: Self = decode(bytes)?;
        if !convoy::valid(s.state) || s.inputs.iter().flatten().any(|v| !(-1..=1).contains(v)) {
            return Err("invalid saved convoy".into());
        }
        s.online = [false; 2];
        Ok(s)
    }
}
dg_match_sdk::export_rules!(Crew);
