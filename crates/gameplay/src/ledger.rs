//! Resource and cooldown ledger for ability energy, reserves, and ticks.
//!
//! Mirrors `web/gameplay/abilities.mjs`: energy is spent on [`Abilities::reserve`],
//! cooldown starts only on [`Abilities::commit`], and [`Abilities::cancel`] refunds
//! without applying cooldown. [`Abilities::tick`] regenerates energy (capped at max)
//! and decays cooldowns.

use std::collections::BTreeMap;

const UNSAFE: &[&str] = &["__proto__", "constructor", "prototype"];

#[derive(Clone, Debug)]
struct Reserved {
    id: String,
    cost: u32,
    cooldown: u32,
}

/// Ability energy, cooldown, and reserve/commit/cancel book.
#[derive(Clone, Debug)]
pub struct Abilities {
    energy: u32,
    max: u32,
    regen: u32,
    cooldowns: BTreeMap<String, u32>,
    reserved: BTreeMap<String, Reserved>,
}

impl Abilities {
    /// Create a book with `energy` (≤ `max`), positive `max`, and per-tick `regen`.
    pub fn new(energy: u32, max: u32, regen: u32) -> Result<Self, String> {
        if max == 0 {
            return Err("max must be positive".into());
        }
        if energy > max {
            return Err("energy exceeds max".into());
        }
        Ok(Self {
            energy,
            max,
            regen,
            cooldowns: BTreeMap::new(),
            reserved: BTreeMap::new(),
        })
    }

    /// Spend `cost` and hold `id` under `token` until commit or cancel.
    ///
    /// Fails when the token is already reserved, the ability is busy or on
    /// cooldown, or energy is insufficient. Timing matches JS: energy is
    /// deducted immediately; cooldown is not started here.
    pub fn reserve(
        &mut self,
        token: &str,
        id: &str,
        cost: u32,
        cooldown: u32,
    ) -> Result<(), String> {
        require_key(token, "token")?;
        if self.reserved.contains_key(token) {
            return Err(format!("duplicate reserve token \"{token}\""));
        }
        require_key(id, "ability id")?;
        if self.busy(id) {
            return Err("Cannot reserve: busy".into());
        }
        if self.cooldowns.get(id).copied().unwrap_or(0) > 0 {
            return Err("Cannot reserve: cooldown".into());
        }
        if self.energy < cost {
            return Err("Cannot reserve: energy".into());
        }
        self.energy -= cost;
        self.reserved.insert(
            token.into(),
            Reserved {
                id: id.into(),
                cost,
                cooldown,
            },
        );
        Ok(())
    }

    /// Drop a reservation and start its cooldown (if any). Energy stays spent.
    pub fn commit(&mut self, token: &str) -> Result<(), String> {
        require_key(token, "token")?;
        let row = self
            .reserved
            .remove(token)
            .ok_or_else(|| format!("unknown reserve token \"{token}\""))?;
        if row.cooldown > 0 {
            self.cooldowns.insert(row.id, row.cooldown);
        }
        Ok(())
    }

    /// Drop a reservation, refund its cost (capped at max), and skip cooldown.
    pub fn cancel(&mut self, token: &str) -> Result<(), String> {
        require_key(token, "token")?;
        let row = self
            .reserved
            .remove(token)
            .ok_or_else(|| format!("unknown reserve token \"{token}\""))?;
        let next = self
            .energy
            .checked_add(row.cost)
            .ok_or_else(|| "integer overflow in energy".to_string())?;
        self.energy = next.min(self.max);
        Ok(())
    }

    /// Advance `n` ticks: add `regen * n` energy (capped at max) and decay cooldowns.
    ///
    /// `n == 0` is a no-op. Cooldown entries that reach zero are removed.
    pub fn tick(&mut self, n: u32) {
        if n == 0 {
            return;
        }
        if self.regen > 0 {
            let gain = self.regen.saturating_mul(n);
            let room = self.max.saturating_sub(self.energy);
            self.energy += gain.min(room);
        }
        let mut next = BTreeMap::new();
        for (id, left) in &self.cooldowns {
            if *left > n {
                next.insert(id.clone(), left - n);
            }
        }
        self.cooldowns = next;
    }

    /// Current available energy (after reserves and refunds).
    pub fn energy(&self) -> u32 {
        self.energy
    }

    fn busy(&self, id: &str) -> bool {
        self.reserved.values().any(|row| row.id == id)
    }
}

fn require_key(key: &str, label: &str) -> Result<(), String> {
    if key.is_empty() {
        return Err(format!("empty {label}"));
    }
    if UNSAFE.contains(&key) {
        return Err(format!("unsafe key \"{key}\""));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_rejects_zero_max_and_energy_over_capacity() {
        assert_eq!(Abilities::new(0, 0, 0).unwrap_err(), "max must be positive");
        assert_eq!(Abilities::new(5, 3, 0).unwrap_err(), "energy exceeds max");
        let ab = Abilities::new(0, 1, 0).unwrap();
        assert_eq!(ab.energy(), 0);
    }

    #[test]
    fn reserve_commit_starts_cooldown_tick_regens_and_decays() {
        let mut ab = Abilities::new(10, 10, 1).unwrap();
        ab.reserve("u1", "dash", 4, 3).unwrap();
        assert_eq!(ab.energy(), 6);
        ab.commit("u1").unwrap();
        assert_eq!(
            ab.reserve("u2", "dash", 1, 0).unwrap_err(),
            "Cannot reserve: cooldown"
        );
        ab.tick(2);
        assert_eq!(ab.energy(), 8);
        assert_eq!(
            ab.reserve("u2", "dash", 1, 0).unwrap_err(),
            "Cannot reserve: cooldown"
        );
        ab.tick(1);
        assert_eq!(ab.energy(), 9);
        ab.reserve("u2", "dash", 1, 0).unwrap();
        assert_eq!(ab.energy(), 8);
    }

    #[test]
    fn busy_and_duplicate_token_block_reserve() {
        let mut ab = Abilities::new(20, 20, 0).unwrap();
        ab.reserve("a", "fire", 5, 1).unwrap();
        assert_eq!(
            ab.reserve("b", "fire", 1, 0).unwrap_err(),
            "Cannot reserve: busy"
        );
        assert_eq!(
            ab.reserve("a", "ice", 1, 0).unwrap_err(),
            "duplicate reserve token \"a\""
        );
        ab.reserve("c", "ice", 2, 0).unwrap();
        assert_eq!(ab.energy(), 13);
    }

    #[test]
    fn cancel_refunds_without_cooldown_and_caps_at_max() {
        let mut ab = Abilities::new(6, 10, 0).unwrap();
        ab.reserve("cast", "heal", 6, 4).unwrap();
        assert_eq!(ab.energy(), 0);
        ab.cancel("cast").unwrap();
        assert_eq!(ab.energy(), 6);
        ab.reserve("cast", "heal", 6, 4).unwrap();
        ab.commit("cast").unwrap();
        assert_eq!(
            ab.cancel("cast").unwrap_err(),
            "unknown reserve token \"cast\""
        );
        assert_eq!(
            ab.reserve("x", "heal", 1, 0).unwrap_err(),
            "Cannot reserve: cooldown"
        );

        let mut full = Abilities::new(8, 10, 2).unwrap();
        full.reserve("t", "a", 3, 0).unwrap();
        full.tick(3); // regen fills to max while reserved
        assert_eq!(full.energy(), 10);
        full.cancel("t").unwrap();
        assert_eq!(full.energy(), 10);
    }

    #[test]
    fn energy_blocks_reserve_tick_zero_is_noop() {
        let mut ab = Abilities::new(2, 10, 0).unwrap();
        assert_eq!(
            ab.reserve("t", "bolt", 3, 0).unwrap_err(),
            "Cannot reserve: energy"
        );
        ab.tick(0);
        assert_eq!(ab.energy(), 2);
    }

    #[test]
    fn rejects_empty_and_unsafe_keys_unknown_tokens() {
        let mut ab = Abilities::new(10, 10, 0).unwrap();
        assert_eq!(ab.reserve("", "a", 0, 0).unwrap_err(), "empty token");
        assert_eq!(ab.reserve("t", "", 0, 0).unwrap_err(), "empty ability id");
        assert_eq!(
            ab.reserve("__proto__", "a", 0, 0).unwrap_err(),
            "unsafe key \"__proto__\""
        );
        assert_eq!(
            ab.reserve("t", "constructor", 0, 0).unwrap_err(),
            "unsafe key \"constructor\""
        );
        assert_eq!(
            ab.commit("missing").unwrap_err(),
            "unknown reserve token \"missing\""
        );
        assert_eq!(
            ab.cancel("missing").unwrap_err(),
            "unknown reserve token \"missing\""
        );
    }

    #[test]
    fn tick_respects_capacity_and_clears_finished_cooldowns() {
        let mut ab = Abilities::new(9, 10, 5).unwrap();
        ab.reserve("r", "dash", 1, 2).unwrap();
        ab.commit("r").unwrap();
        assert_eq!(ab.energy(), 8);
        ab.tick(1);
        assert_eq!(ab.energy(), 10);
        ab.tick(1);
        assert_eq!(ab.energy(), 10);
        ab.reserve("r2", "dash", 1, 0).unwrap();
    }

    #[test]
    fn zero_cost_zero_cooldown_commit_leaves_no_cooldown() {
        let mut ab = Abilities::new(5, 5, 0).unwrap();
        ab.reserve("z", "noop", 0, 0).unwrap();
        assert_eq!(ab.energy(), 5);
        ab.commit("z").unwrap();
        ab.reserve("z2", "noop", 1, 0).unwrap();
        assert_eq!(ab.energy(), 4);
    }
}
