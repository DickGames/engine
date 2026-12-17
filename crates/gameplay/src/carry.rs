//! Deterministic 3D prop ownership for two-hand attach, transfer, and drop.
//!
//! Each character has left/right hand slots. Commands that mutate a hold carry a
//! generation so stale retries fail. [`Carry::clone`] / [`Carry::snapshot`] are
//! bit-identical for equal histories. Grip poses come from [`crate::ik::solve`].

use std::collections::BTreeMap;

use crate::ik::{self, Pose};

const UNSAFE: &[&str] = &["__proto__", "constructor", "prototype"];

/// Which hand slot holds (or will hold) a prop.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Hand {
    /// Character's left hand.
    Left,
    /// Character's right hand.
    Right,
}

impl Hand {
    fn index(self) -> usize {
        match self {
            Self::Left => 0,
            Self::Right => 1,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Left => "left",
            Self::Right => "right",
        }
    }
}

/// One occupied hand slot.
#[derive(Clone, Debug, PartialEq)]
pub struct Hold {
    /// Prop id currently gripped.
    pub prop: String,
    /// Generation issued when this hold was created or last transferred in.
    pub generation: u64,
}

/// Free or held prop bookkeeping.
#[derive(Clone, Debug, PartialEq)]
struct Prop {
    mass: f32,
    pose: [f32; 3],
    holder: Option<(String, Hand)>,
}

/// Two-hand prop ownership book with mass limits and generation fencing.
#[derive(Clone, Debug, PartialEq)]
pub struct Carry {
    next: u64,
    max_hand_mass: f32,
    characters: BTreeMap<String, [Option<Hold>; 2]>,
    props: BTreeMap<String, Prop>,
}

impl Carry {
    /// Create an empty book. `max_hand_mass` must be finite and `> 0`.
    pub fn new(max_hand_mass: f32) -> Result<Self, String> {
        if !max_hand_mass.is_finite() || max_hand_mass <= 0.0 {
            return Err("max_hand_mass must be finite and > 0".into());
        }
        Ok(Self {
            next: 0,
            max_hand_mass,
            characters: BTreeMap::new(),
            props: BTreeMap::new(),
        })
    }

    /// Register a character with two empty hand slots.
    pub fn register_character(&mut self, id: &str) -> Result<(), String> {
        require_key(id, "character")?;
        if self.characters.contains_key(id) {
            return Err(format!("duplicate character \"{id}\""));
        }
        self.characters.insert(id.into(), [None, None]);
        Ok(())
    }

    /// Register a free prop at world `pose` with positive finite `mass`.
    pub fn register_prop(&mut self, id: &str, mass: f32, pose: [f32; 3]) -> Result<(), String> {
        require_key(id, "prop")?;
        if self.props.contains_key(id) {
            return Err(format!("duplicate prop \"{id}\""));
        }
        if !mass.is_finite() || mass <= 0.0 {
            return Err("prop mass must be finite and > 0".into());
        }
        require_vec3(pose, "pose")?;
        self.props.insert(
            id.into(),
            Prop {
                mass,
                pose,
                holder: None,
            },
        );
        Ok(())
    }

    /// Attach a free prop to an empty hand. Returns the new hold generation.
    pub fn attach(&mut self, character: &str, hand: Hand, prop: &str) -> Result<u64, String> {
        require_key(character, "character")?;
        require_key(prop, "prop")?;
        self.require_character(character)?;
        if self.slot(character, hand)?.is_some() {
            return Err(format!(
                "{} hand of \"{character}\" is occupied",
                hand.label()
            ));
        }
        let entry = self
            .props
            .get(prop)
            .ok_or_else(|| format!("unknown prop \"{prop}\""))?;
        if entry.holder.is_some() {
            return Err(format!("prop \"{prop}\" is already held"));
        }
        if entry.mass > self.max_hand_mass {
            return Err(format!(
                "prop \"{prop}\" mass exceeds max_hand_mass {}",
                self.max_hand_mass
            ));
        }
        let generation = self.issue()?;
        self.props.get_mut(prop).unwrap().holder = Some((character.into(), hand));
        self.slot_mut(character, hand)?.replace(Hold {
            prop: prop.into(),
            generation,
        });
        Ok(generation)
    }

    /// Move a held prop to another empty hand. Requires matching `generation`.
    pub fn transfer(
        &mut self,
        from_character: &str,
        from_hand: Hand,
        generation: u64,
        to_character: &str,
        to_hand: Hand,
    ) -> Result<u64, String> {
        require_key(from_character, "character")?;
        require_key(to_character, "character")?;
        let hold = self.require_hold(from_character, from_hand)?.clone();
        if hold.generation != generation {
            return Err("stale generation".into());
        }
        if from_character == to_character && from_hand == to_hand {
            return Err("transfer source and destination are the same".into());
        }
        self.require_character(to_character)?;
        if self.slot(to_character, to_hand)?.is_some() {
            return Err(format!(
                "{} hand of \"{to_character}\" is occupied",
                to_hand.label()
            ));
        }
        let new_gen = self.issue()?;
        *self.slot_mut(from_character, from_hand)? = None;
        self.props.get_mut(&hold.prop).unwrap().holder = Some((to_character.into(), to_hand));
        self.slot_mut(to_character, to_hand)?.replace(Hold {
            prop: hold.prop,
            generation: new_gen,
        });
        Ok(new_gen)
    }

    /// Release a held prop to world `pose` (e.g. a table). Requires matching generation.
    pub fn drop(
        &mut self,
        character: &str,
        hand: Hand,
        generation: u64,
        pose: [f32; 3],
    ) -> Result<(), String> {
        require_key(character, "character")?;
        require_vec3(pose, "pose")?;
        let hold = self.require_hold(character, hand)?.clone();
        if hold.generation != generation {
            return Err("stale generation".into());
        }
        *self.slot_mut(character, hand)? = None;
        let prop = self.props.get_mut(&hold.prop).unwrap();
        prop.holder = None;
        prop.pose = pose;
        Ok(())
    }

    /// Ensure `hand` is empty so the character can operate a control (e.g. open a door).
    pub fn assert_free(&self, character: &str, hand: Hand) -> Result<(), String> {
        require_key(character, "character")?;
        if self.slot(character, hand)?.is_some() {
            return Err(format!(
                "{} hand of \"{character}\" is occupied",
                hand.label()
            ));
        }
        Ok(())
    }

    /// First empty hand in left-then-right order, if any.
    pub fn free_hand(&self, character: &str) -> Result<Option<Hand>, String> {
        require_key(character, "character")?;
        let slots = self.require_character(character)?;
        if slots[Hand::Left.index()].is_none() {
            return Ok(Some(Hand::Left));
        }
        if slots[Hand::Right.index()].is_none() {
            return Ok(Some(Hand::Right));
        }
        Ok(None)
    }

    /// Borrow the hold in `hand`, if any.
    pub fn hold(&self, character: &str, hand: Hand) -> Result<Option<&Hold>, String> {
        Ok(self.slot(character, hand)?.as_ref())
    }

    /// World pose of a free prop, or last placed pose while held.
    pub fn pose(&self, prop: &str) -> Result<[f32; 3], String> {
        require_key(prop, "prop")?;
        self.props
            .get(prop)
            .map(|p| p.pose)
            .ok_or_else(|| format!("unknown prop \"{prop}\""))
    }

    /// Current holder of `prop`, if any.
    pub fn owner(&self, prop: &str) -> Result<Option<(String, Hand)>, String> {
        require_key(prop, "prop")?;
        self.props
            .get(prop)
            .map(|p| p.holder.clone())
            .ok_or_else(|| format!("unknown prop \"{prop}\""))
    }

    /// Clone this book as a deterministic snapshot.
    pub fn snapshot(&self) -> Self {
        self.clone()
    }

    /// Grip pose from shoulder `root` toward `target` via [`ik::solve`].
    pub fn grip_pose(
        root: [f32; 3],
        target: [f32; 3],
        pole: [f32; 3],
        upper: f32,
        lower: f32,
    ) -> Result<Pose, String> {
        ik::solve(root, target, pole, upper, lower)
    }

    /// Solve a grip for a held prop using its recorded pose as the IK target.
    pub fn grip_held(
        &self,
        character: &str,
        hand: Hand,
        root: [f32; 3],
        pole: [f32; 3],
        upper: f32,
        lower: f32,
    ) -> Result<Pose, String> {
        let hold = self.require_hold(character, hand)?;
        let target = self.props.get(&hold.prop).unwrap().pose;
        Self::grip_pose(root, target, pole, upper, lower)
    }

    fn issue(&mut self) -> Result<u64, String> {
        self.next = self
            .next
            .checked_add(1)
            .ok_or_else(|| "carry generation exhausted".to_string())?;
        Ok(self.next)
    }

    fn require_character(&self, id: &str) -> Result<&[Option<Hold>; 2], String> {
        self.characters
            .get(id)
            .ok_or_else(|| format!("unknown character \"{id}\""))
    }

    fn slot(&self, character: &str, hand: Hand) -> Result<&Option<Hold>, String> {
        Ok(&self.require_character(character)?[hand.index()])
    }

    fn slot_mut(&mut self, character: &str, hand: Hand) -> Result<&mut Option<Hold>, String> {
        let slots = self
            .characters
            .get_mut(character)
            .ok_or_else(|| format!("unknown character \"{character}\""))?;
        Ok(&mut slots[hand.index()])
    }

    fn require_hold(&self, character: &str, hand: Hand) -> Result<&Hold, String> {
        self.slot(character, hand)?
            .as_ref()
            .ok_or_else(|| format!("{} hand of \"{character}\" is empty", hand.label()))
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

fn require_vec3(v: [f32; 3], label: &str) -> Result<(), String> {
    if v.iter().all(|c| c.is_finite()) {
        Ok(())
    } else {
        Err(format!("{label} must be finite"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book() -> Carry {
        let mut c = Carry::new(2.0).unwrap();
        c.register_character("hero").unwrap();
        c.register_prop("cup", 0.35, [1.0, 1.0, 0.5]).unwrap();
        c
    }

    #[test]
    fn cup_in_one_hand_opens_door_with_free_hand_puts_on_table() {
        let mut c = book();
        let gen = c.attach("hero", Hand::Right, "cup").unwrap();
        assert_eq!(c.hold("hero", Hand::Right).unwrap().unwrap().prop, "cup");
        assert!(c.hold("hero", Hand::Left).unwrap().is_none());

        // Free hand operates the door while the cup stays gripped.
        assert_eq!(c.free_hand("hero").unwrap(), Some(Hand::Left));
        c.assert_free("hero", Hand::Left).unwrap();
        assert_eq!(
            c.assert_free("hero", Hand::Right).unwrap_err(),
            "right hand of \"hero\" is occupied"
        );

        let shoulder = [0.2, 1.4, 0.0];
        let pole = [0.2, 2.0, 0.0];
        let held_grip = c
            .grip_held("hero", Hand::Right, shoulder, pole, 0.35, 0.35)
            .unwrap();
        assert!(held_grip.hand.iter().all(|v| v.is_finite()));

        let table = [0.4, 0.9, 0.2];
        let place_grip = Carry::grip_pose(shoulder, table, pole, 0.3, 0.3).unwrap();
        assert!(place_grip.reached);
        assert_eq!(place_grip.hand, table);

        c.drop("hero", Hand::Right, gen, table).unwrap();
        assert!(c.hold("hero", Hand::Right).unwrap().is_none());
        assert_eq!(c.owner("cup").unwrap(), None);
        assert_eq!(c.pose("cup").unwrap(), table);
    }

    #[test]
    fn transfer_and_stale_generation() {
        let mut c = book();
        c.register_character("ally").unwrap();
        let gen = c.attach("hero", Hand::Left, "cup").unwrap();
        assert_eq!(
            c.drop("hero", Hand::Left, gen + 1, [0.0, 0.0, 0.0])
                .unwrap_err(),
            "stale generation"
        );
        let next = c
            .transfer("hero", Hand::Left, gen, "ally", Hand::Right)
            .unwrap();
        assert_eq!(c.owner("cup").unwrap(), Some(("ally".into(), Hand::Right)));
        assert_eq!(
            c.transfer("ally", Hand::Right, gen, "hero", Hand::Left)
                .unwrap_err(),
            "stale generation"
        );
        c.drop("ally", Hand::Right, next, [2.0, 1.0, 0.0]).unwrap();
        assert_eq!(c.pose("cup").unwrap(), [2.0, 1.0, 0.0]);
    }

    #[test]
    fn ownership_limits_and_errors() {
        assert!(Carry::new(0.0).is_err());
        assert!(Carry::new(f32::NAN).is_err());
        let mut c = book();
        assert_eq!(
            c.register_character("hero").unwrap_err(),
            "duplicate character \"hero\""
        );
        assert_eq!(
            c.register_prop("cup", 1.0, [0.0, 0.0, 0.0]).unwrap_err(),
            "duplicate prop \"cup\""
        );
        c.register_prop("crate", 5.0, [0.0, 0.0, 0.0]).unwrap();
        assert!(c
            .attach("hero", Hand::Left, "crate")
            .unwrap_err()
            .contains("max_hand_mass"));
        c.attach("hero", Hand::Left, "cup").unwrap();
        assert!(c
            .attach("hero", Hand::Left, "cup")
            .unwrap_err()
            .contains("occupied"));
        assert_eq!(
            c.attach("", Hand::Left, "cup").unwrap_err(),
            "empty character"
        );
        assert_eq!(
            Carry::grip_pose([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], 0.0, 1.0)
                .unwrap_err(),
            "upper length must be finite and > 0"
        );
    }

    #[test]
    fn snapshot_clone_is_deterministic() {
        let mut c = book();
        let gen = c.attach("hero", Hand::Right, "cup").unwrap();
        let a = c.snapshot();
        let b = c.clone();
        assert_eq!(a, b);
        c.drop("hero", Hand::Right, gen, [3.0, 0.8, 1.0]).unwrap();
        assert_ne!(c, a);
        assert_eq!(
            a.hold("hero", Hand::Right).unwrap().unwrap().generation,
            gen
        );
    }
}
