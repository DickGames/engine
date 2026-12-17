//! Harbor convoy mission: deterministic integer state shared by JS and Rust.
//! Core-only (`no_std`, no `alloc`). Layout:
//! `[version, tick, position, velocity, npc, energy, hp, district, done]`.

/// Fresh mission: version 1, full energy/hp, idle at the origin.
pub const INITIAL: [i32; 9] = [1, 0, 0, 0, 0, 12, 6, 0, 0];

#[inline]
fn clamp(v: i32, lo: i32, hi: i32) -> i32 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

#[inline]
fn derived_done(tick: i32, position: i32, hp: i32) -> i32 {
    if hp <= 0 || tick >= 50 {
        2
    } else if position == 20 {
        1
    } else {
        0
    }
}

/// Advance one tick with simultaneous thrusts `a` and `b` in `-1..=1`.
/// Rejects when the mission is already finished or thrusts are out of range.
pub fn step(state: [i32; 9], a: i32, b: i32) -> Result<[i32; 9], &'static str> {
    if !valid(state) {
        return Err("state");
    }
    if state[8] != 0 {
        return Err("done");
    }
    if !(-1..=1).contains(&a) || !(-1..=1).contains(&b) {
        return Err("thrust");
    }

    let old_pos = state[2];
    let tick = state[1] + 1;
    let npc = if old_pos < 8 {
        1
    } else if old_pos < 14 {
        -1
    } else {
        0
    };
    let push = if state[5] > 0 { a + b } else { 0 };
    let energy = clamp(state[5] - if push == 0 { -1 } else { 1 }, 0, 12);
    let mut velocity = clamp(state[3] + push + npc, -3, 3);
    let mut hp = state[6];
    if old_pos < 10 && old_pos + velocity >= 10 && velocity == 3 {
        hp -= 2;
        velocity = 1;
    }
    let position = clamp(old_pos + velocity, 0, 20);
    let district = if position >= 10 { 1 } else { 0 };
    let done = derived_done(tick, position, hp);

    Ok([
        state[0], tick, position, velocity, npc, energy, hp, district, done,
    ])
}

/// True when `state` matches all field ranges and derived district/done invariants.
pub fn valid(state: [i32; 9]) -> bool {
    let [version, tick, position, velocity, npc, energy, hp, district, done] = state;
    version == 1
        && (0..=50).contains(&tick)
        && (0..=20).contains(&position)
        && (-3..=3).contains(&velocity)
        && (-1..=1).contains(&npc)
        && (0..=12).contains(&energy)
        && (0..=6).contains(&hp)
        && hp % 2 == 0
        && (district == 0 || district == 1)
        && district == if position >= 10 { 1 } else { 0 }
        && (0..=2).contains(&done)
        && done == derived_done(tick, position, hp)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_is_valid() {
        assert!(valid(INITIAL));
        assert_eq!(INITIAL, [1, 0, 0, 0, 0, 12, 6, 0, 0]);
    }

    #[test]
    fn immutable_input() {
        let before = INITIAL;
        let next = step(before, 1, 1).unwrap();
        assert_eq!(before, INITIAL);
        assert_ne!(next, before);
        assert!(valid(next));
    }

    #[test]
    fn invalid_thrust_and_done() {
        assert!(step(INITIAL, 2, 0).is_err());
        assert!(step(INITIAL, 0, -2).is_err());
        let mut won = INITIAL;
        for _ in 0..8 {
            won = step(won, 1, 1).unwrap();
        }
        assert_eq!(won[8], 1);
        assert!(step(won, 0, 0).is_err());
    }

    #[test]
    fn invalid_restore() {
        assert!(!valid([0, 0, 0, 0, 0, 12, 6, 0, 0]));
        assert!(!valid([1, 0, 0, 0, 0, 12, 6, 1, 0])); // district mismatch
        assert!(!valid([1, 0, 20, 0, 0, 12, 6, 1, 0])); // done should be 1
        assert!(!valid([1, 50, 0, 0, 0, 12, 6, 0, 0])); // done should be 2
        assert!(!valid([1, 0, 0, 4, 0, 12, 6, 0, 0])); // velocity
        assert!(!valid([1, 0, 0, 0, 0, 13, 6, 0, 0])); // energy
    }

    #[test]
    fn winning_trace() {
        let mut s = INITIAL;
        for _ in 0..8 {
            s = step(s, 1, 1).unwrap();
            assert!(valid(s));
            assert_eq!(s[8], if s[2] == 20 { 1 } else { 0 });
        }
        assert_eq!(s[2], 20);
        assert_eq!(s[8], 1);
        assert!(s[6] > 0);
        assert!(s[1] < 50);
        // Expected mid-crossing collision damage (hp 6 → 4) then win.
        assert_eq!(s, [1, 8, 20, 3, 0, 4, 4, 1, 1]);
    }

    #[test]
    fn loss_on_timeout() {
        // Park just shy of the finish with tick 49; next step hits the limit.
        let parked = [1, 49, 19, 0, 0, 12, 6, 1, 0];
        assert!(valid(parked));
        let lost = step(parked, 0, 0).unwrap();
        assert!(valid(lost));
        assert_eq!(lost[1], 50);
        assert_eq!(lost[8], 2);
    }

    #[test]
    fn loss_on_hull() {
        // Enter the gate at velocity 3 with 2 hp → collision sets hp to 0 → loss.
        let fragile = [1, 3, 9, 3, 1, 9, 2, 0, 0];
        assert!(valid(fragile));
        // npc from pos 9 is -1; push 1+1=2 → vel clamp(3+2-1)=3 → collision.
        let lost = step(fragile, 1, 1).unwrap();
        assert!(valid(lost));
        assert!(lost[6] <= 0);
        assert_eq!(lost[8], 2);
    }
}
