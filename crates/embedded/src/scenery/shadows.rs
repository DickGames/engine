//! Stable caster selection for cached directional shadows.
//!
//! A light has its own projection and LOD origin. Never use camera visibility
//! for this pass: a building behind the camera can cast a visible shadow.
use super::{Cell, CellKey, Group, Scene};
use glam::{Mat4, Vec3, Vec4};
use std::collections::HashSet;

#[derive(Clone, Copy, PartialEq)]
struct Light {
    planes: [Vec4; 6],
    anchor: Vec3,
    detail: f32,
    proxy: f32,
}
impl Light {
    fn new(view: Mat4, anchor: Vec3, detail: f32, proxy: f32) -> Self {
        let [x, y, z, w] = [0, 1, 2, 3].map(|i| view.row(i));
        Self {
            planes: [w + x, w - x, w + y, w - y, z, w - z],
            anchor,
            detail: detail.max(0.),
            proxy: proxy.max(detail).max(0.),
        }
    }

    fn eligible(&self, cell: &Cell, proxy: bool) -> bool {
        let limit = if proxy { self.proxy } else { self.detail };
        cell.bounds.distance(self.anchor) <= limit
            && (cell.key.always_visible || cell.bounds.visible(&self.planes))
    }
}

#[derive(Default)]
pub(super) struct Selection {
    light: Option<Light>,
    pub(super) detail: HashSet<CellKey>,
    pub(super) proxies: HashSet<CellKey>,
    dirty: bool,
}

impl Selection {
    pub(super) fn enabled(&self) -> bool {
        self.light.is_some()
    }

    // Check both the old and new groups for replacements. A reload may
    // change the mesh without changing its key, bounds or triangle count.
    pub(super) fn changed(&mut self, groups: &[Group]) {
        let Some(light) = self.light else { return };
        if !self.dirty {
            self.dirty = groups.iter().any(|group| {
                group
                    .cells
                    .iter()
                    .any(|cell| light.eligible(cell, group.proxy))
            });
        }
    }

    // Permanent silhouettes cast even beyond the light's detail/proxy radii.
    // Invalidate only if the changed page intersects the light frustum.
    pub(super) fn base_changed(&mut self, groups: &[Group]) {
        let Some(light) = self.light else { return };
        self.dirty |= groups.iter().any(|group| {
            group
                .cells
                .iter()
                .any(|cell| cell.key.always_visible || cell.bounds.visible(&light.planes))
        });
    }

    fn update<'a>(&mut self, light: Light, groups: impl Iterator<Item = &'a Group>) -> bool {
        if !self.dirty && self.light == Some(light) {
            return false;
        }
        self.light = Some(light);
        self.dirty = false;
        self.detail.clear();
        self.proxies.clear();
        for group in groups {
            let dest = if group.proxy {
                &mut self.proxies
            } else {
                &mut self.detail
            };
            dest.extend(
                group
                    .cells
                    .iter()
                    .filter(|cell| light.eligible(cell, group.proxy))
                    .map(|cell| cell.key),
            );
        }
        true
    }
}

impl Scene {
    /// Opt into independent mode-2 LOD. Call before deciding whether to bake
    /// static depth and OR the result into the target's dirty flag. Clear that
    /// flag only after recording the pass. Recreated targets always need a bake.
    /// Keep the anchor snapped with the light, independent of camera yaw.
    /// Distances are measured to cell bounds. Outside the proxy radius the
    /// permanent silhouette is used, even for loaded regions.
    pub fn select_shadows(
        &mut self,
        view: Mat4,
        anchor: Vec3,
        detail_radius: f32,
        proxy_radius: f32,
    ) -> bool {
        self.shadow.update(
            Light::new(view, anchor, detail_radius, proxy_radius),
            self.chunks
                .iter()
                .filter(|(id, _)| matches!(id, super::PageId::District(_)))
                .flat_map(|(_, map)| map.groups.iter()),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scenery::{selected_tier, Bounds, Tier};

    fn group(x: f32, proxy: bool) -> Group {
        let key = CellKey {
            layer: 0,
            x: x as i32,
            z: 0,
            always_visible: false,
        };
        let bounds = Bounds {
            lo: Vec3::new(x, 0., 0.),
            hi: Vec3::new(x + 0.1, 0.1, 0.1),
        };
        Group {
            proxy,
            bounds,
            cells: vec![Cell {
                key,
                bounds,
                draws: vec![],
            }],
        }
    }

    #[test]
    fn base_arrivals_outside_detail_radius_still_invalidate_visible_shadows() {
        let mut selection = Selection::default();
        let light = Light::new(Mat4::IDENTITY, Vec3::splat(100.), 1., 2.);
        assert!(selection.update(light, std::iter::empty()));
        selection.base_changed(&[group(2., false)]);
        assert!(!selection.update(light, std::iter::empty()));
        selection.base_changed(&[group(0., false)]);
        assert!(selection.update(light, std::iter::empty()));
        assert!(selection.detail.is_empty() && selection.proxies.is_empty());
    }

    #[test]
    fn camera_streaming_outside_light_or_range_preserves_cache() {
        let mut selection = Selection::default();
        let light = Light::new(Mat4::IDENTITY, Vec3::ZERO, 4., 6.);
        assert!(selection.update(light, std::iter::empty()));
        let outside = group(2., false);
        selection.changed(std::slice::from_ref(&outside));
        assert!(!selection.update(light, std::iter::once(&outside)));
        let distant = Light::new(Mat4::IDENTITY, Vec3::X * 10., 4., 6.);
        assert!(selection.update(distant, std::iter::empty()));
        let inside = group(0., false);
        selection.changed(std::slice::from_ref(&inside));
        assert!(!selection.update(distant, std::iter::once(&inside)));
        let rotated = Light::new(Mat4::from_rotation_y(0.2), distant.anchor, 4., 6.);
        assert!(selection.update(rotated, std::iter::once(&inside)));
    }

    #[test]
    fn replacing_and_removing_casters_rebakes_and_restores_silhouettes() {
        let mut s = Selection::default();
        let light = Light::new(Mat4::from_scale(Vec3::splat(0.1)), Vec3::ZERO, 2., 5.);
        let groups = [
            group(1., false),
            group(1., true),
            group(4., false),
            group(4., true),
            group(7., false),
            group(7., true),
        ];
        let tier =
            |s: &Selection, i: usize| selected_tier(groups[i].cells[0].key, &s.detail, &s.proxies);
        assert!(s.update(light, groups.iter()));
        assert_eq!(tier(&s, 0), Tier::Detail);
        assert_eq!(tier(&s, 2), Tier::Proxy);
        assert_eq!(tier(&s, 4), Tier::Resident);
        assert!(!s.update(light, groups.iter()));
        s.changed(&groups);
        assert!(s.update(light, groups.iter()));
        s.changed(&groups);
        assert!(s.update(light, std::iter::empty()));
        assert_eq!(tier(&s, 0), Tier::Resident);
        assert_eq!(tier(&s, 2), Tier::Resident);
    }
}
