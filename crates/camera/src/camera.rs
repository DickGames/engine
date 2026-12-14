//! Collision-aware camera arm and independent visibility groups for streamed scenes.
use crate::collision::TrianglePage;
use glam::Vec3;
use std::collections::BTreeMap;

mod adaptive;
pub use adaptive::{AdaptiveOrbit, OrbitFrame, OrbitProfile, OrbitRequest};

#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
pub struct Obstacles {
    sections: BTreeMap<u16, TrianglePage>,
    permanent: Option<TrianglePage>,
    conditional: Option<TrianglePage>,
}
impl Obstacles {
    pub fn build(triangles: impl IntoIterator<Item = (bool, [[f32; 3]; 3])>) -> Self {
        let mut groups = [Vec::new(), Vec::new()];
        for (conditional, triangle) in triangles {
            groups[conditional as usize].push(triangle);
        }
        let [permanent, conditional] = groups.map(TrianglePage::build);
        Self {
            sections: Default::default(),
            permanent,
            conditional,
        }
    }

    /// Build both query indexes used by a scene with authored cutaways.
    /// Tags store the cutaway section in the upper 16 bits and the
    /// physical visibility group in the lower 16 bits.
    pub fn build_sectioned(
        triangles: impl IntoIterator<Item = (u32, [[f32; 3]; 3])>,
    ) -> (Self, VisibilityPage) {
        let mut parts = BTreeMap::<u16, Vec<_>>::new();
        let mut fixed = vec![];
        let mut physical = vec![];
        for (tag, triangle) in triangles {
            let id = (tag >> 16) as u16;
            let group = tag & 65535;
            if group != 0 {
                physical.push((group, triangle));
            }
            if id == 0 {
                fixed.push((group != 0, triangle));
            } else {
                parts.entry(id).or_default().push(triangle);
            }
        }
        let mut obstacles = Self::build(fixed);
        obstacles.sections = parts
            .into_iter()
            .filter_map(|(id, triangles)| Some((id, TrianglePage::build(triangles)?)))
            .collect();
        (obstacles, VisibilityPage::build(physical))
    }
}
#[derive(Default)]
pub struct CameraCollision {
    sections: BTreeMap<Option<usize>, BTreeMap<u16, TrianglePage>>,
    meshes: BTreeMap<Option<usize>, TrianglePage>,
    interiors: BTreeMap<Option<usize>, TrianglePage>,
    indoor: bool,
    compression: f32,
    lift: f32,
    last_frame: Option<f64>,
    release_hold: f32,
}

impl CameraCollision {
    pub fn reset(&mut self) {
        self.compression = 0.;
        self.lift = 0.;
        self.release_hold = 0.;
        self.last_frame = None;
    }

    pub fn insert(&mut self, key: Option<usize>, page: Obstacles) {
        self.sections.insert(key, page.sections);
        for (mesh, store) in [
            (page.permanent, &mut self.meshes),
            (page.conditional, &mut self.interiors),
        ] {
            if let Some(mesh) = mesh {
                store.insert(key, mesh);
            } else {
                store.remove(&key);
            }
        }
    }
    pub fn evict(&mut self, key: usize) {
        self.sections.remove(&Some(key));
        self.meshes.remove(&Some(key));
        self.interiors.remove(&Some(key));
    }
    pub fn enable_conditional(&mut self, indoor: bool) {
        if indoor != self.indoor {
            self.reset();
            self.indoor = indoor;
        }
    }
    fn obstacles(&self) -> impl Iterator<Item = &TrianglePage> {
        self.meshes
            .values()
            .chain(self.interiors.values().filter(|_| self.indoor))
            .chain(self.sections.values().flat_map(|s| s.values()))
    }
    /// None means permanent scenery blocks this ray. An empty list is clear.
    pub fn covering(&self, start: Vec3, end: Vec3) -> Option<Vec<u16>> {
        let d = end - start;
        let len = d.length();
        if len < 0.05 {
            return Some(vec![]);
        }
        let hit =
            |page: &TrianglePage| page.blocks(start.to_array(), (d / len).to_array(), len - 0.05);
        if self
            .meshes
            .values()
            .chain(self.interiors.values().filter(|_| self.indoor))
            .any(hit)
        {
            return None;
        }
        let mut ids = vec![];
        for pages in self.sections.values() {
            for (&id, page) in pages {
                if !ids.contains(&id) && hit(page) {
                    ids.push(id)
                }
            }
        }
        ids.sort_unstable();
        Some(ids)
    }
    pub fn visible(&self, start: Vec3, end: Vec3) -> bool {
        let delta = end - start;
        let length = delta.length();
        if length < 0.05 {
            return true;
        }
        let direction = (delta / length).to_array();
        self.obstacles()
            .all(|page| !page.blocks(start.to_array(), direction, length - 0.05))
    }
    pub fn clearance(&self, start: Vec3, direction: Vec3, length: f32, radius: f32) -> f32 {
        self.obstacles().fold(length, |limit, page| {
            page.clearance(start.to_array(), direction.to_array(), limit, radius)
        })
    }
    pub fn camera_lift(&mut self, start: Vec3, horizontal: f32, distance: f32, dt: f32) -> f32 {
        // atan has slope at most one: bounding rise/run in radians limits
        // the pitch change even when the boom collapses in a single frame.
        let limit = (horizontal * 3_f32.to_radians()).min(0.12);
        let desired = (1.8 - distance).clamp(0., limit);
        let eased = self.lift + (desired - self.lift) * (1. - (-6. * dt.clamp(0., 0.1)).exp());
        let lift = eased.min(limit);
        if lift < 0.001 {
            self.lift = 0.;
            return 0.;
        }
        self.lift = (self.clearance(start, Vec3::Y, lift + 0.05, 0.10) - 0.05).max(0.);
        self.lift
    }

    pub fn fraction(&mut self, start: Vec3, end: Vec3, now: f64) -> f32 {
        let delta = end - start;
        let length = delta.length().max(0.001);
        let direction = delta / length;
        let soft = self.clearance(start, direction, length, 0.42);
        let hard = if soft < length {
            self.clearance(start, direction, length, 0.15)
        } else {
            length
        };
        let desired = if soft < length {
            (soft - 0.10).max(0.) / length
        } else {
            1.
        };
        let dt = self
            .last_frame
            .replace(now)
            .map_or(1., |t| (now - t).clamp(0., 0.1) as f32);
        let previous = 1. - self.compression;
        // Hold a retraction briefly when a sweep grazes a doorway or wall edge.
        self.release_hold = if desired <= previous + 0.001 && desired < 1. {
            0.12
        } else {
            (self.release_hold - dt).max(0.)
        };
        let desired = if self.release_hold > 0. {
            desired.min(previous)
        } else {
            desired
        };
        let speed = if desired < previous { 14. } else { 3.8 };
        let eased = desired + (previous - desired) * (-speed * dt).exp();
        let fraction = eased.min(hard / length).clamp(0.0001, 1.);
        self.compression = 1. - fraction;
        fraction
    }
}

#[derive(Default)]
#[cfg_attr(feature = "baking", derive(serde::Serialize, serde::Deserialize))]
pub struct VisibilityPage(BTreeMap<u32, TrianglePage>);
impl VisibilityPage {
    /// Group zero is always visible. Groups 1..31 map directly to mask bits.
    pub fn build(triangles: impl IntoIterator<Item = (u32, [[f32; 3]; 3])>) -> Self {
        let mut groups = BTreeMap::<u32, Vec<_>>::new();
        for (id, triangle) in triangles {
            if (1..32).contains(&id) {
                groups.entry(id).or_default().push(triangle);
            }
        }
        Self(
            groups
                .into_iter()
                .filter_map(|(id, tris)| Some((id, TrianglePage::build(tris)?)))
                .collect(),
        )
    }
}
#[derive(Default)]
pub struct VisibilityGroups(BTreeMap<Option<usize>, VisibilityPage>);
impl VisibilityGroups {
    pub fn insert(&mut self, key: Option<usize>, page: VisibilityPage) {
        self.0.insert(key, page);
    }
    pub fn remove(&mut self, key: Option<usize>) {
        self.0.remove(&key);
    }
    pub fn blockers(&self, start: Vec3, end: Vec3, skip: f32) -> u32 {
        let delta = end - start;
        let distance = delta.length();
        let skip = skip.max(0.);
        if distance <= skip {
            return 0;
        }
        let dir = delta / distance;
        let origin = (start + skip * dir).to_array();
        self.mask(|mesh| mesh.blocks(origin, dir.to_array(), distance - skip))
    }
    pub fn containing_bounds(&self, eye: Vec3) -> u32 {
        self.mask(|mesh| mesh.contains_bounds(eye.to_array()))
    }
    fn mask(&self, hit: impl Fn(&TrianglePage) -> bool) -> u32 {
        let mut mask = 0;
        for page in self.0.values() {
            for (&id, mesh) in &page.0 {
                if mask & (1 << id) == 0 && hit(mesh) {
                    mask |= 1 << id;
                }
            }
        }
        mask
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn removal_restores_sight_and_arm() {
        let wall = [[-2., -2., 1.], [2., -2., 1.], [0., 2., 1.]];
        let mut groups = VisibilityGroups::default();
        let mut arm = CameraCollision::default();
        groups.insert(Some(0), VisibilityPage::build([(31, wall)]));
        arm.insert(Some(0), Obstacles::build([(true, wall)]));
        let end = Vec3::Z * 3.;
        assert_eq!(groups.blockers(Vec3::ZERO, end, 0.), 1 << 31);
        assert!(arm.visible(Vec3::ZERO, end));
        arm.enable_conditional(true);
        assert!(arm.fraction(Vec3::ZERO, end, 0.) < 0.34);
        arm.evict(0);
        groups.remove(Some(0));
        assert_eq!(groups.blockers(Vec3::ZERO, end, 0.), 0);
        for i in 1..121 {
            arm.fraction(Vec3::ZERO, end, i as f64 / 60.);
        }
        assert!(arm.fraction(Vec3::ZERO, end, 3.) > 0.99);
    }
}

/// Lossless transport for streamed camera geometry. The same indexed source
/// feeds both queries. Only the worker constructs the two acceleration sets.
#[cfg(feature = "baking")]
#[derive(serde::Serialize, serde::Deserialize)]
pub struct QuerySource {
    points: Vec<[f32; 3]>,
    faces: Vec<(u32, [u32; 3])>,
}
#[cfg(feature = "baking")]
impl QuerySource {
    pub fn pack(triangles: impl IntoIterator<Item = (u32, [[f32; 3]; 3])>) -> Result<Self, String> {
        let mut points = crate::collision::Positions::default();
        let mut faces = vec![];
        for (group, triangle) in triangles {
            faces.push((group, points.index(triangle).ok_or("Too many positions")?));
        }
        Ok(Self {
            points: points.values,
            faces,
        })
    }
    /// Upper 16 bits carry the visual section, lower bits the physical visibility group.
    pub fn build_sections(&self) -> Result<(Obstacles, VisibilityPage), String> {
        if self
            .faces
            .iter()
            .any(|(_, face)| face.iter().any(|&i| i as usize >= self.points.len()))
        {
            return Err("Invalid section triangle".into());
        }
        Ok(Obstacles::build_sectioned(self.faces.iter().map(
            |&(tag, face)| (tag, face.map(|i| self.points[i as usize])),
        )))
    }
    pub fn build(&self) -> Result<(Obstacles, VisibilityPage), String> {
        if self
            .faces
            .iter()
            .any(|(_, face)| face.iter().any(|&i| i as usize >= self.points.len()))
        {
            return Err("Invalid camera triangle".into());
        }
        let triangles = || {
            self.faces
                .iter()
                .map(|&(group, face)| (group, face.map(|i| self.points[i as usize])))
        };
        Ok((
            Obstacles::build(triangles().map(|(group, tri)| (group != 0, tri))),
            VisibilityPage::build(triangles()),
        ))
    }
}

/// Distances in scene units. Use the returned cut flag to clip remaining foreground.
pub struct ArmLimits {
    pub near: f32,
    pub outside: f32,
    pub inside: f32,
    pub ceiling_probe: f32,
    pub comfort: f32,
}

impl CameraCollision {
    /// Remove complete authored sections, then sweep against the remaining scene.
    /// The returned IDs must be hidden for this view only. If the mask is full,
    /// further sections remain solid. Always retract immediately, ease out only.
    pub fn section_arm(
        &mut self,
        pivot: Vec3,
        back: Vec3,
        requested: f32,
        limits: ArmLimits,
        radius: f32,
        dt: f32,
    ) -> (f32, [u16; 4], bool) {
        self.section_arm_with::<4>(pivot, back, requested, limits, radius, dt, WallMode::Auto)
    }

    /// A wider subject probe protects shoulders and accessories at grazing angles.
    /// Full keeps structural geometry solid. Low expands the result by building
    /// through WallSelection, so unrelated houses keep their exterior.
    #[allow(clippy::too_many_arguments)]
    pub fn section_arm_with<const N: usize>(
        &mut self,
        pivot: Vec3,
        back: Vec3,
        requested: f32,
        limits: ArmLimits,
        radius: f32,
        dt: f32,
        mode: WallMode,
    ) -> (f32, [u16; N], bool) {
        let mut ids = [0; N];
        let mut roofs = Vec::new();
        for parts in self.sections.values() {
            for (&id, page) in parts {
                if page.blocks(pivot.to_array(), Vec3::Y.to_array(), limits.ceiling_probe)
                    && !roofs.contains(&id)
                {
                    roofs.push(id)
                }
            }
        }
        let max = if roofs.is_empty() {
            limits.outside
        } else {
            limits.inside
        };
        let length = requested.clamp(limits.near, max);
        let mut hits = Vec::new();
        for parts in self.sections.values() {
            for (&id, page) in parts {
                let t = page.clearance(pivot.to_array(), back.to_array(), length, 0.54);
                if t < length {
                    hits.push((t, id))
                }
            }
        }
        hits.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));
        for id in roofs.into_iter().chain(hits.into_iter().map(|h| h.1)) {
            if mode != WallMode::Full && !ids.contains(&id) {
                if let Some(slot) = ids.iter_mut().find(|v| **v == 0) {
                    *slot = id
                } else {
                    break;
                }
            }
        }
        let remaining = self
            .sections
            .values()
            .flat_map(|p| p.iter())
            .filter(|(id, _)| !ids.contains(id))
            .map(|(_, p)| p);
        let clear = self
            .meshes
            .values()
            .chain(self.interiors.values().filter(|_| self.indoor))
            .chain(remaining)
            .fold(length, |limit, p| {
                p.clearance(pivot.to_array(), back.to_array(), limit, radius)
            });
        let safe = if clear < length {
            (clear - 0.035).max(0.)
        } else {
            length
        };
        let minimum = limits.comfort.clamp(0., length);
        let cut = safe < minimum;
        let safe = safe.max(minimum);
        let previous = (length * (1. - self.compression)).max(minimum);
        let actual =
            safe.min(previous + (safe - previous) * (1. - (-14. * dt.clamp(0., 0.1)).exp()));
        self.compression = 1. - actual / length;
        (actual, ids, cut)
    }
}

#[test]
fn section_arm_keeps_solid_walls_and_releases() {
    let mut c = CameraCollision::default();
    let wall = [[-4., -4., 2.], [4., -4., 2.], [0., 4., 2.]];
    c.insert(None, Obstacles::build([(false, wall)]));
    let run = |c: &mut CameraCollision| {
        c.section_arm(
            Vec3::ZERO,
            Vec3::Z,
            9.,
            ArmLimits {
                near: 2.2,
                outside: 5.5,
                inside: 4.,
                ceiling_probe: 5.,
                comfort: 2.8,
            },
            0.15,
            0.016,
        )
    };
    let (distance, _, cut) = run(&mut c);
    assert_eq!(distance, 2.8);
    assert!(cut);
    let mut page = Obstacles::build([]);
    page.sections
        .insert(7, TrianglePage::build(vec![wall]).unwrap());
    c.insert(None, page);
    let (d, ids, cut) = run(&mut c);
    assert!(!cut);
    assert_eq!(ids[0], 7);
    assert!(d < 5.5);
    for _ in 0..40 {
        run(&mut c);
    }
    assert!((run(&mut c).0 - 5.5).abs() < 0.01);
}

#[derive(Default, Clone, Copy, Debug, PartialEq, Eq)]
pub enum WallMode {
    #[default]
    Auto,
    Full,
    Low,
}

impl WallMode {
    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "auto" => Some(Self::Auto),
            "full" => Some(Self::Full),
            "low" => Some(Self::Low),
            _ => None,
        }
    }
}

/// Sections own removable geometry only. Closed plinths and walkable floors
/// stay in the permanent mesh. A contiguous range denotes the active building.
#[derive(Default, Copy, Clone)]
pub struct WallSelection {
    pub ids: [u16; 12],
    pub building: [u16; 2],
}
impl WallSelection {
    pub fn new(mode: WallMode, ids: [u16; 12], building: [u16; 2]) -> Self {
        match mode {
            WallMode::Full => Self::default(),
            WallMode::Auto => Self {
                ids,
                building: [0; 2],
            },
            WallMode::Low => Self { ids, building },
        }
    }
    pub fn hides(self, id: u16) -> bool {
        id != 0 && (self.ids.contains(&id) || (id >= self.building[0] && id <= self.building[1]))
    }
    pub fn uniform(self) -> [[f32; 4]; 4] {
        let mut rows = [[0.; 4]; 4];
        for (i, id) in self.ids.into_iter().enumerate() {
            rows[i / 4][i % 4] = id as f32;
        }
        rows[3] = [self.building[0] as f32, self.building[1] as f32, 0., 0.];
        rows
    }
}
#[test]
fn wall_modes_keep_support_and_neighbours() {
    let mut ids = [0; 12];
    ids[9] = 12;
    let auto = WallSelection::new(WallMode::Auto, ids, [10, 19]);
    assert!(auto.hides(12) && !auto.hides(11) && !auto.hides(0));
    assert_eq!(auto.uniform()[2][1], 12.);
    let low = WallSelection::new(WallMode::Low, ids, [10, 19]);
    assert!(low.hides(11) && !low.hides(20) && !low.hides(0));
    assert!(!WallSelection::new(WallMode::Full, ids, [10, 19]).hides(12));
}

/// Oriented building footprint in XZ. The local forward axis is perpendicular
/// to right. A small exterior margin keeps low walls stable at doorways.
pub fn wall_building(point: Vec3, zones: &[([f32; 6], [u16; 2])], margin: f32) -> [u16; 2] {
    zones
        .iter()
        .find_map(|&(bounds, ids)| in_footprint(point, bounds, margin).then_some(ids))
        .unwrap_or_default()
}

/// Tests an oriented footprint described by X/Z centre, right axis and half extents.
pub fn in_footprint(point: Vec3, [x, z, c, s, w, d]: [f32; 6], margin: f32) -> bool {
    let (a, b) = (point.x - x, point.z - z);
    (a * c + b * s).abs() <= w + margin && (b * c - a * s).abs() <= d + margin
}
#[test]
fn rotated_building_is_local() {
    let zones = [([0., 0., 0., 1., 4., 1.], [1, 16])];
    assert_eq!(wall_building(Vec3::Z * 4.2, &zones, 0.3), [1, 16]);
    assert_eq!(wall_building(Vec3::X * 4.2, &zones, 0.3), [0; 2]);
}

/// IDs first..last are cutaway sections. Optional intermediate IDs cover
/// upper floors. The final body ID owns permanent indoor furniture and bases.
pub type BuildingZone = ([f32; 6], [u16; 3]);

impl CameraCollision {
    /// Outside, switch the whole building only on a real silhouette hit.
    /// The wide arm sweep is a candidate list, never sufficient on its own.
    pub fn building_view(
        &self,
        mode: WallMode,
        ids: [u16; 12],
        zones: &[BuildingZone],
        eye: Vec3,
        avatar: Vec3,
    ) -> WallSelection {
        let right = (eye - avatar).cross(Vec3::Y).normalize_or_zero();
        building_selection(mode, ids, zones, avatar, 0., |first, body| {
            self.sections.values().any(|pages| {
                pages.range(first..=body).any(|(_, page)| {
                    [-0.55, 0.25, 0.85].into_iter().any(|height| {
                        [-0.29, 0., 0.29].into_iter().any(|side| {
                            let delta = avatar + Vec3::Y * height + right * side - eye;
                            let length = delta.length();
                            length > 0.05
                                && page.blocks(
                                    eye.to_array(),
                                    (delta / length).to_array(),
                                    length - 0.05,
                                )
                        })
                    })
                })
            })
        })
    }
}

fn building_selection(
    mode: WallMode,
    mut ids: [u16; 12],
    zones: &[BuildingZone],
    subject: Vec3,
    margin: f32,
    exterior_hit: impl Fn(u16, u16) -> bool,
) -> WallSelection {
    if mode == WallMode::Full {
        return WallSelection::default();
    }
    let mut range = [0; 2];
    for &(bounds, [first, last, body]) in zones {
        let inside = in_footprint(subject, bounds, margin);
        let owns = |id: u16| id >= first && id <= body;
        let candidate = ids.iter().copied().any(owns);
        for id in &mut ids {
            if *id == body || (!inside && owns(*id)) {
                *id = 0;
            }
        }
        if inside {
            if mode == WallMode::Low {
                range = [first, last];
            }
            continue;
        }
        if candidate && exterior_hit(first, body) {
            range = [first, body];
        }
    }
    WallSelection {
        ids,
        building: range,
    }
}

#[test]
fn exterior_switch_requires_an_actual_foreground_hit() {
    let mut c = CameraCollision::default();
    let mut page = Obstacles::build([]);
    page.sections.insert(
        1,
        TrianglePage::build(vec![[[-2., -2., 1.], [2., -2., 1.], [0., 3., 1.]]]).unwrap(),
    );
    c.insert(None, page);
    let zones = [([0., 2., 1., 0., 2., 1.], [1, 2, 4])];
    let mut ids = [0; 12];
    ids[0] = 1;
    ids[1] = 4;
    let view = |eye, actor| c.building_view(WallMode::Auto, ids, &zones, eye, actor);
    let outside = view(Vec3::Z * 2., Vec3::ZERO);
    assert!(outside.hides(1) && outside.hides(4) && !outside.hides(5));
    assert!(!view(-Vec3::Z * 2., Vec3::ZERO).hides(1));
    assert!(!view(Vec3::X * 3., Vec3::ZERO).hides(4));
    let inside = view(Vec3::ZERO, Vec3::Z * 2.);
    assert!(inside.hides(1) && !inside.hides(4));
}
