//! One atomic refinement per independently resident page. Keep the complete
//! parent cut while a request is pending and throughout the child's residency.
use super::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const SCHEMA: u32 = 0x43555401;
type Trees = Vec<(usize, clusters::Tree)>;

#[derive(Serialize, Deserialize)]
pub(super) struct Descriptor {
    digest: [u8; 32],
    bytes: u64,
    errors: Vec<(Bounds, f32)>,
}
pub(super) struct Residency {
    descriptor: Descriptor,
    parents: Trees,
    wanted: bool,
}
impl From<Descriptor> for Residency {
    fn from(descriptor: Descriptor) -> Self {
        Self {
            descriptor,
            parents: vec![],
            wanted: false,
        }
    }
}
impl Residency {
    pub(super) fn retained(&self) -> u64 {
        self.parents.iter().map(|(_, tree)| tree.bytes()).sum()
    }
}

impl PreparedPage {
    /// Call once before encoding the parent. Store the returned bytes separately.
    pub fn split_detail(&mut self) -> Result<Option<Vec<u8>>, String> {
        if self.detail.is_some() {
            return Err("Page already split".into());
        }
        let mut parents = vec![];
        let mut errors = vec![];
        for (id, tree) in self.clusters.iter().enumerate() {
            if let Some((parent, bounds, error)) = tree.parent() {
                parents.push((id, parent));
                errors.push((bounds, error));
            }
        }
        if parents.is_empty() {
            return Ok(None);
        }
        let children: Vec<_> = parents
            .iter()
            .map(|(id, _)| (*id, &self.clusters[*id]))
            .collect();
        let bytes = children
            .iter()
            .map(|(_, tree)| tree.bytes() + std::mem::size_of::<clusters::Tree>() as u64)
            .sum();
        let payload = crate::baking::encode(SCHEMA, &children)?;
        self.detail = Some(Descriptor {
            digest: Sha256::digest(&payload).into(),
            bytes,
            errors,
        });
        for (id, parent) in parents {
            self.clusters[id] = parent;
        }
        Ok(Some(payload))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Request {
    Base(usize),
    District(usize),
}
impl Scene {
    /// Whether ranking needs recomputing. Existing missing requests can still
    /// be retrieved from plan_detail for retry after a failed transfer.
    pub fn needs_detail_plan(&self, view: Mat4, budget: u64) -> bool {
        self.detail_plan.as_ref().is_none_or(|(v, h, q, b, _)| {
            (*v, *h, *q, *b) != (view, self.height, self.quality, budget)
        })
    }
    /// Ranked missing children. Recompute when the view, budget or residency
    /// changes. A small hysteresis avoids repeated transfers near one pixel.
    pub fn plan_detail(&mut self, view: Mat4, budget: u64) -> Vec<Request> {
        if !self.needs_detail_plan(view, budget) {
            return self.detail_plan.as_ref().unwrap().4.clone();
        }
        let cut = clusters::Cut::new(view, self.height, self.quality);
        let mut ranked = vec![];
        let mut evicted = false;
        for (&id, map) in &mut self.chunks {
            let Some(r) = &mut map.refinement else {
                continue;
            };
            r.wanted = false;
            let error = r
                .descriptor
                .errors
                .iter()
                .map(|&(b, e)| cut.projected_error(b, e))
                .fold(0., f32::max);
            let score = if r.parents.is_empty() {
                error
            } else {
                error * 1.25
            };
            if score > 1. {
                ranked.push((id, score));
            }
        }
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
        let mut remaining = budget;
        let mut requests = vec![];
        for (id, _) in ranked {
            let r = self
                .chunks
                .get_mut(&id)
                .unwrap()
                .refinement
                .as_mut()
                .unwrap();
            if r.descriptor.bytes > remaining {
                continue;
            }
            remaining -= r.descriptor.bytes;
            r.wanted = true;
            if r.parents.is_empty() {
                requests.push(match id {
                    PageId::Base(i) => Request::Base(i),
                    PageId::District(i) => Request::District(i),
                });
            }
        }
        for (&id, map) in &mut self.chunks {
            let Some(r) = &mut map.refinement else {
                continue;
            };
            if !r.wanted && !r.parents.is_empty() {
                evicted = true;
                for (id, parent) in std::mem::take(&mut r.parents) {
                    map.clusters[id] = parent;
                }
                match id {
                    PageId::Base(_) => self.shadow.base_changed(&map.groups),
                    PageId::District(_) => self.shadow.changed(&map.groups),
                }
            }
        }
        if evicted {
            // Dropping the retention bonus can reorder budget choices next frame.
            self.invalidate();
        } else {
            self.detail_plan = Some((view, self.height, self.quality, budget, requests.clone()));
        }
        requests
    }

    /// Reject late responses, including reused IDs and preview-to-detail swaps.
    pub fn install_detail(&mut self, request: Request, bytes: &[u8]) -> Result<bool, String> {
        let id = match request {
            Request::Base(i) => PageId::Base(i),
            Request::District(i) => PageId::District(i),
        };
        let Some(map) = self.chunks.get_mut(&id) else {
            return Ok(false);
        };
        let Some(r) = &mut map.refinement else {
            return Ok(false);
        };
        if !r.wanted || !r.parents.is_empty() {
            return Ok(false);
        }
        if <[u8; 32]>::from(Sha256::digest(bytes)) != r.descriptor.digest {
            return Err("Wrong refinement payload".into());
        }
        let children: Trees = crate::baking::decode(SCHEMA, bytes)?;
        if children.len() != r.descriptor.errors.len()
            || children.iter().any(|(i, _)| *i >= map.clusters.len())
            || children.windows(2).any(|pair| pair[0].0 >= pair[1].0)
        {
            return Err("Invalid refinement table".into());
        }
        let base = map.slot.as_ref().map_or(0, |s| {
            s.range.start / std::mem::size_of::<crate::packed::PackedVertex>() as u64
        });
        for (i, mut child) in children {
            child.relocate(base as u32);
            r.parents
                .push((i, std::mem::replace(&mut map.clusters[i], child)));
        }
        match id {
            PageId::Base(_) => self.shadow.base_changed(&map.groups),
            PageId::District(_) => self.shadow.changed(&map.groups),
        }
        self.invalidate();
        Ok(true)
    }
}
