//! Pure action eligibility. Games assign fact bits to actor and environment
//! state. Hosts derive those facts independently. Never trust a remote mask.
#[derive(Clone, Copy, Debug, Default)]
pub struct Context {
    pub position: [f32; 3],
    pub facts: u64,
    pub target: Option<[f32; 3]>,
}
#[derive(Clone, Copy, Debug)]
pub struct Reach {
    pub horizontal: f32,
    pub vertical: f32,
}
impl Reach {
    pub fn contains(self, a: [f32; 3], b: [f32; 3]) -> bool {
        a.into_iter().chain(b).all(f32::is_finite)
            && self.horizontal.is_finite()
            && self.vertical.is_finite()
            && (a[1] - b[1]).abs() <= self.vertical
            && (a[0] - b[0]).hypot(a[2] - b[2]) <= self.horizontal
    }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct Rule {
    pub require: u64,
    pub exclude: u64,
    pub reach: Option<Reach>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Denied {
    InvalidPosition,
    Missing(u64),
    Blocked(u64),
    MissingTarget,
    OutOfReach,
}
impl Rule {
    pub fn check(self, c: Context) -> Result<(), Denied> {
        if !c.position.into_iter().all(f32::is_finite) {
            return Err(Denied::InvalidPosition);
        }
        let missing = self.require & !c.facts;
        if missing != 0 {
            return Err(Denied::Missing(missing));
        }
        let blocked = self.exclude & c.facts;
        if blocked != 0 {
            return Err(Denied::Blocked(blocked));
        }
        if let Some(reach) = self.reach {
            let target = c.target.ok_or(Denied::MissingTarget)?;
            if !reach.contains(c.position, target) {
                return Err(Denied::OutOfReach);
            }
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn medium_and_actor_are_independent() {
        let land = Rule {
            require: 1,
            exclude: 2,
            ..Default::default()
        };
        let water = Rule {
            require: 2,
            ..Default::default()
        };
        let mut c = Context {
            facts: 1,
            ..Default::default()
        };
        assert!(land.check(c).is_ok());
        assert_eq!(water.check(c), Err(Denied::Missing(2)));
        c.facts |= 2;
        assert_eq!(land.check(c), Err(Denied::Blocked(2)));
        assert!(water.check(c).is_ok());
    }
    #[test]
    fn target_is_rechecked_in_three_dimensions() {
        let r = Rule {
            reach: Some(Reach {
                horizontal: 2.,
                vertical: 0.5,
            }),
            ..Default::default()
        };
        let mut c = Context::default();
        assert_eq!(r.check(c), Err(Denied::MissingTarget));
        c.target = Some([2., 0.5, 0.]);
        assert!(r.check(c).is_ok());
        for q in [[2.01, 0., 0.], [0., 0.51, 0.], [f32::NAN, 0., 0.]] {
            c.target = Some(q);
            assert_eq!(r.check(c), Err(Denied::OutOfReach))
        }
    }
}
