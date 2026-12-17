//! Pure Breakwater sea rules — exact port of `examples/breakwater/rules.mjs`.
//! Absent cells are `255` (JS uses `-1`). Status: 0 playing, 1 won, 2 lost.

const W: usize = 8;
const CELLS: usize = 64;
const MAX_STEP: u32 = 3;
const TURN_LIMIT: u8 = 12;
const UNREACHABLE: u32 = u32::MAX;
const ABSENT: u8 = 255;

// Reef cell indices from `islands.tilemap.json` sea layer.
include!(concat!(env!("OUT_DIR"), "/reefs.rs"));

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct State {
    pub turn: u8,
    pub boat: u8,
    pub people: [u8; 3],
    pub crates: [u8; 2],
    pub status: u8,
}

impl Default for State {
    fn default() -> Self {
        Self {
            turn: 0,
            boat: 57,
            people: [42, 20, 14],
            crates: [35, 36],
            status: 0,
        }
    }
}

impl State {
    pub fn forecast(&self, to: u8) -> Option<State> {
        if self.status != 0 || self.boat == ABSENT {
            return None;
        }
        let to_i = to as usize;
        if to_i >= CELLS || to == self.boat {
            return None;
        }
        let costs = costs_of(self);
        let distances = mauri_grid2::field(W, W, self.boat as usize, &costs).ok()?;
        if distances[to_i] > MAX_STEP {
            return None;
        }
        let mut next = self.clone();
        next.boat = to;
        rescue_at(&mut next, to);
        apply_push(&mut next);
        let landing = next.boat;
        rescue_at(&mut next, landing);
        settle(&mut next);
        Some(next)
    }

    pub fn hash(&self) -> u32 {
        let mut h: u32 = 2166136261;
        let bytes = [
            self.turn,
            self.boat,
            self.people[0],
            self.people[1],
            self.people[2],
            self.crates[0],
            self.crates[1],
            self.status,
        ];
        for b in bytes {
            h = (h ^ u32::from(b)).wrapping_mul(16777619);
        }
        h
    }

    pub fn reachable(&self) -> Vec<u8> {
        if self.status != 0 || self.boat == ABSENT {
            return Vec::new();
        }
        let costs = costs_of(self);
        let dist =
            mauri_grid2::field(W, W, self.boat as usize, &costs).expect("valid mission grid");
        let mut out = Vec::new();
        for i in 0..CELLS {
            let d = dist[i];
            if d != UNREACHABLE && d <= MAX_STEP && i != self.boat as usize {
                out.push(i as u8);
            }
        }
        out
    }
}

fn is_reef(i: usize) -> bool {
    REEFS.iter().any(|&r| r as usize == i)
}

fn flooded(state: &State, index: usize) -> bool {
    let n = (state.turn / 2) as usize;
    if n == 0 {
        return false;
    }
    (index / W) >= W - n
}

fn current_row(state: &State) -> usize {
    (5 + 3 * state.turn as usize) % W
}

fn costs_of(state: &State) -> [u8; CELLS] {
    let mut costs = [0u8; CELLS];
    for i in 0..CELLS {
        costs[i] = if is_reef(i) || flooded(state, i) {
            0
        } else {
            1
        };
    }
    for &c in &state.crates {
        if c != ABSENT {
            costs[c as usize] = 0;
        }
    }
    if state.boat != ABSENT {
        costs[state.boat as usize] = 1;
    }
    costs
}

fn rescue_at(state: &mut State, cell: u8) {
    if cell == ABSENT {
        return;
    }
    for p in &mut state.people {
        if *p == cell {
            *p = ABSENT;
        }
    }
}

fn all_rescued(state: &State) -> bool {
    state.people.iter().all(|&p| p == ABSENT)
}

fn apply_push(state: &mut State) {
    let boat = state.boat;
    if boat == ABSENT {
        return;
    }
    let boat_i = boat as usize;
    if boat_i / W != current_row(state) {
        return;
    }

    // movers: (kind_boat, from, crate_slot); kind_boat true = boat, false = crate
    let mut movers: Vec<(bool, usize, usize)> = Vec::new();
    movers.push((true, boat_i, usize::MAX));
    let mut tip = boat_i;
    while tip % W < W - 1 {
        let next = tip + 1;
        let slot = state.crates.iter().position(|&c| c as usize == next);
        match slot {
            Some(s) => {
                movers.push((false, next, s));
                tip = next;
            }
            None => break,
        }
    }

    let last = *movers.last().unwrap();
    if last.1 % W < W - 1 {
        let dest = last.1 + 1;
        if is_reef(dest) {
            return;
        }
        if !last.0 && state.people.iter().any(|&p| p as usize == dest) {
            return;
        }
    }

    let mut crates = state.crates;
    let mut next_boat = boat;
    for &(kind_boat, from, slot) in movers.iter().rev() {
        if from % W == W - 1 {
            if kind_boat {
                next_boat = ABSENT;
            } else {
                crates[slot] = ABSENT;
            }
        } else {
            let to = (from + 1) as u8;
            if kind_boat {
                next_boat = to;
            } else {
                crates[slot] = to;
            }
        }
    }
    state.boat = next_boat;
    state.crates = crates;
}

fn settle(state: &mut State) {
    state.turn = state.turn.wrapping_add(1);
    if all_rescued(state) {
        state.status = 1;
        return;
    }
    if state.boat == ABSENT || state.turn >= TURN_LIMIT {
        state.status = 2;
        return;
    }
    if flooded(state, state.boat as usize) {
        state.status = 2;
        return;
    }
    for &p in &state.people {
        if p != ABSENT && flooded(state, p as usize) {
            state.status = 2;
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sea_layer_cells() -> Vec<u8> {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../breakwater/islands.tilemap.json"
        );
        let text = std::fs::read_to_string(path).expect("read tilemap");
        let doc: serde_json::Value = serde_json::from_str(&text).unwrap();
        let sea = doc["layers"]
            .as_array()
            .unwrap()
            .iter()
            .find(|layer| layer["name"] == "sea")
            .unwrap();
        serde_json::from_value(sea["data"].clone()).unwrap()
    }

    #[test]
    fn reefs_correspond_to_tilemap_sea_layer() {
        let cells = sea_layer_cells();
        assert_eq!(cells.len(), 64);
        let expected: Vec<u8> = cells
            .iter()
            .enumerate()
            .filter_map(|(i, &v)| {
                assert!(v == 0 || v == 1, "cell {i}");
                (v == 1).then_some(i as u8)
            })
            .collect();
        assert_eq!(REEFS.as_slice(), expected.as_slice());
    }
}
