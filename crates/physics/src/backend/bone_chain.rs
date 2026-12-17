use super::*;
use std::collections::{HashMap, HashSet};

/// One named hinge between existing parent and child bodies.
#[derive(Clone, Debug, PartialEq)]
pub struct BoneLink {
    pub name: String,
    pub parent: String,
    pub child: String,
    pub hinge: Hinge,
}

/// Handles for a validated hinge chain. Detach to release joints.
pub struct BoneChain {
    links: Vec<Record>,
}

struct Record {
    name: String,
    child: String,
    constraint: Constraint,
}

fn validate_topology(links: &[BoneLink]) -> Result<(), String> {
    if links.is_empty() {
        return Err("empty bone chain".into());
    }
    let mut names = HashSet::new();
    let mut parent_of = HashMap::new();
    for link in links {
        if link.name.is_empty() || link.parent.is_empty() || link.child.is_empty() {
            return Err("invalid bone link".into());
        }
        if !names.insert(link.name.clone()) {
            return Err("duplicate link name".into());
        }
        if link.parent == link.child {
            return Err("self constraint".into());
        }
        if parent_of.insert(link.child.clone(), link.parent.clone()).is_some() {
            return Err("duplicate child".into());
        }
    }
    for link in links {
        let mut cur = link.parent.as_str();
        let mut seen = HashSet::new();
        while let Some(parent) = parent_of.get(cur) {
            if parent == &link.child {
                return Err("cycle".into());
            }
            if !seen.insert(cur) {
                return Err("cycle".into());
            }
            cur = parent.as_str();
        }
    }
    Ok(())
}

impl BoneChain {
    /// Release every hinge in this chain.
    pub fn detach(&mut self, physics: &mut Physics) {
        for link in self.links.drain(..) {
            physics.detach(link.constraint);
        }
    }

    /// Motor target in radians for the named link's child hinge.
    pub fn set_motor_target(
        &self,
        physics: &mut Physics,
        name: &str,
        target: f32,
    ) -> Result<(), String> {
        let constraint = self
            .links
            .iter()
            .find(|link| link.name == name)
            .map(|link| link.constraint)
            .ok_or_else(|| "missing link".to_string())?;
        physics.set_hinge_target(constraint, target)
    }

    /// World pose of the child body for skeleton mapping.
    pub fn world_pose(&self, physics: &Physics, name: &str) -> Result<DynamicBodyState, String> {
        let child = self
            .links
            .iter()
            .find(|link| link.name == name)
            .map(|link| link.child.as_str())
            .ok_or_else(|| "missing link".to_string())?;
        physics.dynamic_body_state(child)
    }
}

impl Physics {
    /// Build a hinge chain from existing bodies. Rolls back partial work on error.
    pub fn bone_chain(&mut self, links: &[BoneLink]) -> Result<BoneChain, String> {
        validate_topology(links)?;
        let mut built = Vec::new();
        for link in links {
            match self.hinge(&link.parent, &link.child, link.hinge) {
                Ok(constraint) => built.push(Record {
                    name: link.name.clone(),
                    child: link.child.clone(),
                    constraint,
                }),
                Err(error) => {
                    for record in built {
                        self.detach(record.constraint);
                    }
                    return Err(error);
                }
            }
        }
        Ok(BoneChain { links: built })
    }
}