//! Read-only queries over authored entity components.
use crate::{Entity, EntityKey, World};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Component<'a> {
    Body,
    Animator,
    Animation,
    Asset,
    Lod,
    /// A key in the entity's authored `components` map. A null value is present.
    Custom(&'a str),
}

impl Component<'_> {
    fn present(self, e: &Entity) -> bool {
        match self {
            Self::Body => e.body.is_some(),
            Self::Animator => e.animator.is_some(),
            Self::Animation => e.animation.is_some(),
            Self::Asset => e.asset.is_some(),
            Self::Lod => e.lod.is_some(),
            Self::Custom(name) => e.components.contains_key(name),
        }
    }
}

impl World {
    /// Scan live entities and yield those that have every requested component.
    /// An empty slice matches all entities. The query allocates no result list.
    pub fn query<'a>(
        &'a self,
        required: &'a [Component<'a>],
    ) -> impl Iterator<Item = (EntityKey, &'a Entity)> + 'a {
        self.entities.iter().filter_map(move |(slot, entity)| {
            required.iter().all(|c| c.present(entity)).then_some((
                EntityKey {
                    scene: self.scene_id,
                    slot,
                },
                entity,
            ))
        })
    }
}
