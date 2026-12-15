//! Validate authored instances independently of the renderer and storage.
//! Persist the pair of keys. Compact numbers are only for a single build.
use std::collections::HashSet;

pub struct InstanceRef<'a> {
    pub id: u8,
    pub key: &'a str,
    pub kind: &'a str,
    pub position: [f32; 3],
}

pub struct SpaceRef<'a> {
    pub key: &'a str,
    pub items: Vec<InstanceRef<'a>>,
}

#[derive(Debug)]
pub struct CatalogIndex(Vec<(usize, usize)>);

pub fn valid_key(key: &str) -> bool {
    key.len() <= 48
        && key.starts_with(|c: char| c.is_ascii_lowercase())
        && key
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
}

impl CatalogIndex {
    /// Validate unique spaces, locally unique keys and dense one-based wire ids.
    pub fn build<'a>(
        spaces: impl IntoIterator<Item = SpaceRef<'a>>,
        known: impl Fn(&str) -> bool,
    ) -> Result<Self, String> {
        let mut seen = HashSet::new();
        let mut slots = Vec::new();
        for (s, space) in spaces.into_iter().enumerate() {
            if !valid_key(space.key) || !seen.insert(space.key) {
                return Err(format!("invalid or repeated space {}", space.key));
            }
            let mut keys = HashSet::new();
            for (i, item) in space.items.into_iter().enumerate() {
                if !valid_key(item.key)
                    || !keys.insert(item.key)
                    || !valid_key(item.kind)
                    || !known(item.kind)
                    || !item.position.iter().all(|x| x.is_finite())
                {
                    return Err(format!(
                        "invalid instance {}/{} of {}",
                        space.key, item.key, item.kind
                    ));
                }
                slots.push((item.id, (s, i)));
            }
        }
        slots.sort_unstable();
        if slots
            .iter()
            .enumerate()
            .any(|(i, (id, _))| usize::from(*id) != i + 1)
        {
            return Err("expected unique consecutive ids starting at one".into());
        }
        Ok(Self(slots.into_iter().map(|(_, slot)| slot).collect()))
    }
    pub fn resolve(&self, id: u8) -> Option<(usize, usize)> {
        self.0.get(usize::from(id.checked_sub(1)?)).copied()
    }
    pub fn slots(&self) -> &[(usize, usize)] {
        &self.0
    }
}

/// Target velocity of a grounded object struck in the actor's forward direction.
/// A tap passes along the ground. Longer charges add lift within the speed cap.
pub fn kick_velocity(yaw: f32, charge: f32, speed_cap: f32) -> Option<[f32; 3]> {
    if !yaw.is_finite()
        || !(0.0..=1.0).contains(&charge)
        || !speed_cap.is_finite()
        || speed_cap <= 0.0
    {
        return None;
    }
    let speed = speed_cap * (0.33 + 0.67 * charge);
    let pitch = charge * charge * 0.38;
    let forward = speed * pitch.cos();
    Some([
        yaw.sin() * forward,
        speed * pitch.sin(),
        yaw.cos() * forward,
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    fn space(key: &'static str, ids: &[u8]) -> SpaceRef<'static> {
        SpaceRef {
            key,
            items: ids
                .iter()
                .map(|id| InstanceRef {
                    id: *id,
                    key: "one",
                    kind: "toy",
                    position: [0.; 3],
                })
                .collect(),
        }
    }
    #[test]
    fn keys_are_local_and_wire_order_is_explicit() {
        let idx =
            CatalogIndex::build([space("b", &[2]), space("a", &[1])], |k| k == "toy").unwrap();
        assert_eq!(idx.resolve(1), Some((1, 0)));
        assert_eq!(idx.resolve(0), None);
        for spaces in [
            vec![space("a", &[1, 2])],
            vec![space("a", &[1]), space("b", &[1])],
            vec![space("a", &[2])],
            vec![space("../", &[])],
            vec![space("a", &[]), space("a", &[])],
        ] {
            assert!(CatalogIndex::build(spaces, |_| true).is_err());
        }
        assert!(CatalogIndex::build([space("a", &[1])], |_| false).is_err());
    }
    #[test]
    fn charge_controls_lift_and_range() {
        let tap = kick_velocity(0., 0., 9.).unwrap();
        let full = kick_velocity(0., 1., 9.).unwrap();
        assert_eq!(tap[1], 0.);
        assert!(full[1] > 0. && full[2] > tap[2]);
        assert!(kick_velocity(0., 1.01, 9.).is_none());
    }
}
