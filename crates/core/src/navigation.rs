//! Heightfield navigation. Coordinates are foot positions in world metres.
use crate::{SlotKey, World, V3};
use glam::Vec3;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};
use std::sync::Arc;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NavSurface {
    /// World position of the centre of row 0, column 0.
    pub origin: V3,
    pub cell_size: f32,
    /// Rows run along +Z, columns along +X. Heights are relative to origin.y.
    pub rows: Vec<Vec<Option<f32>>>,
    #[serde(default)]
    pub obstacles: Vec<NavObstacle>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub layers: Vec<NavLayer>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<NavLink>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NavLayer {
    pub rows: Vec<Vec<Option<f32>>>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NavLink {
    /// Both endpoints use [layer, column, row]. The base rows are layer zero.
    pub from: [usize; 3],
    pub to: [usize; 3],
    #[serde(default = "enabled")]
    pub bidirectional: bool,
    /// A vertically moving platform. Ordinary walking links omit this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NavObstacle {
    pub id: String,
    pub min: V3,
    pub max: V3,
    #[serde(default = "enabled")]
    pub enabled: bool,
}
fn enabled() -> bool {
    true
}

fn valid_bounds(min: V3, max: V3) -> bool {
    (0..3).all(|i| min[i].is_finite() && max[i].is_finite() && min[i] < max[i])
}

impl NavSurface {
    fn rows_on(&self, layer: usize) -> &[Vec<Option<f32>>] {
        if layer == 0 {
            &self.rows
        } else {
            &self.layers[layer - 1].rows
        }
    }
    fn index(&self, [layer, x, z]: [usize; 3]) -> usize {
        (layer * self.rows.len() + z) * self.rows[0].len() + x
    }
    pub fn validate(&self) -> Result<(), String> {
        let width = self.rows.first().map_or(0, Vec::len);
        if width == 0
            || width
                .saturating_mul(self.rows.len())
                .saturating_mul(self.layers.len() + 1)
                > 1_048_576
            || !self.cell_size.is_finite()
            || self.cell_size <= 0.
            || !Vec3::from(self.origin).is_finite()
            || self.layers.iter().any(|l| l.rows.len() != self.rows.len())
            || (0..=self.layers.len())
                .flat_map(|l| self.rows_on(l))
                .any(|r| {
                    r.len() != width
                        || r.iter()
                            .flatten()
                            .any(|h| !(h + self.origin[1]).is_finite())
                })
            || !(self.origin[0] + self.cell_size * width as f32).is_finite()
            || !(self.origin[2] + self.cell_size * self.rows.len() as f32).is_finite()
        {
            return Err("Invalid navigation heightfield geometry".into());
        }
        if !self.layers.is_empty() {
            let mut heights = HashSet::new();
            for z in 0..self.rows.len() {
                for x in 0..width {
                    heights.clear();
                    for layer in 0..=self.layers.len() {
                        if let Some(h) = self.rows_on(layer)[z][x] {
                            let world = h + self.origin[1];
                            let key = if world == 0. { 0 } else { world.to_bits() };
                            if !heights.insert(key) {
                                return Err(
                                    "Navigation layers share a floor height in one cell".into()
                                );
                            }
                        }
                    }
                }
            }
        }
        let mut edges = HashSet::new();
        for link in &self.links {
            let height_at = |[l, x, z]: [usize; 3]| {
                (l <= self.layers.len())
                    .then(|| self.rows_on(l))?
                    .get(z)?
                    .get(x)
                    .copied()
                    .flatten()
            };
            let (Some(a), Some(b)) = (height_at(link.from), height_at(link.to)) else {
                return Err("Navigation link endpoint is outside the walkable grid".into());
            };
            let dx = link.from[1].abs_diff(link.to[1]);
            let dz = link.from[2].abs_diff(link.to[2]);
            let valid_span = match &link.platform {
                Some(id) => dx == 0 && dz == 0 && a != b && !id.trim().is_empty(),
                None => dx.max(dz) == 1,
            };
            if link.from[0] == link.to[0] || !valid_span {
                return Err("Invalid navigation link span or platform".into());
            }
            if !edges.insert((link.from, link.to))
                || (link.bidirectional && !edges.insert((link.to, link.from)))
            {
                return Err("Duplicate navigation link direction".into());
            }
        }
        let mut seen = HashSet::new();
        for ob in &self.obstacles {
            if ob.id.trim().is_empty() || !seen.insert(&ob.id) || !valid_bounds(ob.min, ob.max) {
                return Err(format!(
                    "Invalid or duplicate navigation obstacle {}",
                    ob.id
                ));
            }
        }
        Ok(())
    }
}

/// Radius is the half-width of a conservative square footprint. Height measures
/// required clearance above the floor. Adjacent centres must satisfy both limits.
#[derive(Clone, Copy, Debug)]
pub struct NavProfile {
    pub radius: f32,
    pub height: f32,
    pub max_step: f32,
    pub max_slope_degrees: f32,
}
impl Default for NavProfile {
    fn default() -> Self {
        Self {
            radius: 0.22,
            height: 1.5,
            max_step: 0.4,
            max_slope_degrees: 45.,
        }
    }
}
impl NavProfile {
    fn valid(self) -> bool {
        self.radius.is_finite()
            && self.radius >= 0.
            && self.height.is_finite()
            && self.height > 0.
            && self.max_step.is_finite()
            && self.max_step >= 0.
            && (0.0..90.0).contains(&self.max_slope_degrees)
    }
}

pub struct Navigation {
    surface: Arc<NavSurface>,
    obstacles: Vec<NavObstacle>,
    live: Vec<(V3, V3)>,
    authored_revision: u64,
    outgoing: HashMap<usize, Vec<(usize, usize)>>,
    lift_arrivals: HashMap<[u32; 3], Vec<(Vec3, usize)>>,
    revision: u64,
    agents: HashMap<SlotKey, (NavProfile, f32)>,
}

impl World {
    /// Replace the shared moving blockers with current world-space collider bounds.
    /// Call after moving doors/props and before advancing agents. Pass an empty
    /// slice to clear. Sensors are ignored. Missing bodies leave the last set intact.
    #[cfg(feature = "physics")]
    pub fn sync_navigation_bodies(&mut self, ids: &[&str]) -> Result<bool, String> {
        let nav = self.navigation.as_mut().ok_or("Missing navigation surface")?;
        let mut next = if ids.is_empty() {
            Vec::new()
        } else {
            self.physics.as_ref().ok_or("Missing physics")?.navigation_bounds(ids)?
        };
        next.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
        next.dedup();
        if next == nav.live {
            return Ok(false);
        }
        nav.live = next;
        nav.revision = nav.revision.wrapping_add(1);
        Ok(true)
    }

    pub fn navigation(&self) -> Option<&Navigation> {
        self.navigation.as_ref()
    }
    pub fn navigation_mut(&mut self) -> Option<&mut Navigation> {
        self.navigation.as_mut()
    }
}

#[derive(Clone, Copy)]
struct Open {
    cell: usize,
    cost: f32,
    estimate: f32,
}
impl Ord for Open {
    fn cmp(&self, rhs: &Self) -> Ordering {
        rhs.estimate
            .total_cmp(&self.estimate)
            .then_with(|| self.cost.total_cmp(&rhs.cost))
            .then_with(|| rhs.cell.cmp(&self.cell))
    }
}
impl PartialOrd for Open {
    fn partial_cmp(&self, rhs: &Self) -> Option<Ordering> {
        Some(self.cmp(rhs))
    }
}
impl PartialEq for Open {
    fn eq(&self, rhs: &Self) -> bool {
        self.cmp(rhs) == Ordering::Equal
    }
}
impl Eq for Open {}

/// Slab test in world space. Open bounds allow standing on a support surface
/// or grazing an obstacle at exactly the configured clearance.
fn hits_box(from: Vec3, to: Vec3, min: Vec3, max: Vec3) -> bool {
    let delta = to - from;
    let (mut enter, mut exit) = (0.0f32, 1.0f32);
    for i in 0..3 {
        if delta[i] == 0. {
            if from[i] <= min[i] || from[i] >= max[i] {
                return false;
            }
        } else {
            let a = (min[i] - from[i]) / delta[i];
            let b = (max[i] - from[i]) / delta[i];
            enter = enter.max(a.min(b));
            exit = exit.min(a.max(b));
            if enter >= exit {
                return false;
            }
        }
    }
    true
}

impl Navigation {
    pub fn new(surface: NavSurface) -> Result<Self, String> {
        surface.validate()?;
        Ok(Self::from_surface(&Arc::new(surface)))
    }
    pub(crate) fn from_surface(surface: &Arc<NavSurface>) -> Self {
        let mut outgoing: HashMap<usize, Vec<(usize, usize)>> = HashMap::new();
        for (i, link) in surface.links.iter().enumerate() {
            let a = surface.index(link.from);
            let b = surface.index(link.to);
            outgoing.entry(a).or_default().push((b, i));
            if link.bidirectional {
                outgoing.entry(b).or_default().push((a, i));
            }
        }
        let mut nav = Self {
            outgoing,
            lift_arrivals: HashMap::new(),
            surface: Arc::clone(surface),
            obstacles: surface.obstacles.clone(),
            live: Vec::new(),
            authored_revision: 0,
            revision: 0,
            agents: HashMap::new(),
        };
        for (i, link) in surface
            .links
            .iter()
            .enumerate()
            .filter(|(_, l)| l.platform.is_some())
        {
            let a = nav
                .centre(surface.index(link.from))
                .expect("validated landing");
            let b = nav
                .centre(surface.index(link.to))
                .expect("validated landing");
            nav.lift_arrivals
                .entry(b.to_array().map(f32::to_bits))
                .or_default()
                .push((a, i));
            if link.bidirectional {
                nav.lift_arrivals
                    .entry(a.to_array().map(f32::to_bits))
                    .or_default()
                    .push((b, i));
            }
        }
        nav
    }
    pub(crate) fn remove_agent(&mut self, key: SlotKey) {
        self.agents.remove(&key);
    }
    pub fn revision(&self) -> u64 {
        self.revision
    }
    pub fn has_obstacle(&self, id: &str) -> bool {
        self.obstacles.iter().any(|o| o.id == id)
    }
    pub fn set_obstacle_enabled(&mut self, id: &str, enabled: bool) -> bool {
        let Some(ob) = self.obstacles.iter_mut().find(|o| o.id == id) else {
            return false;
        };
        if ob.enabled != enabled {
            ob.enabled = enabled;
            self.authored_revision = self.authored_revision.wrapping_add(1);
            self.revision = self.revision.wrapping_add(1);
        }
        true
    }
    pub fn set_obstacle_bounds(&mut self, id: &str, min: V3, max: V3) -> bool {
        if !valid_bounds(min, max) {
            return false;
        }
        let Some(ob) = self.obstacles.iter_mut().find(|o| o.id == id) else {
            return false;
        };
        if ob.min != min || ob.max != max {
            ob.min = min;
            ob.max = max;
            if ob.enabled {
                self.authored_revision = self.authored_revision.wrapping_add(1);
                self.revision = self.revision.wrapping_add(1);
            }
        }
        true
    }
    fn width(&self) -> usize {
        self.surface.rows[0].len()
    }
    fn height(&self) -> usize {
        self.surface.rows.len()
    }
    fn local(&self, p: Vec3) -> Vec3 {
        (p - Vec3::from(self.surface.origin)) / self.surface.cell_size
    }
    fn layer(&self, index: usize) -> usize {
        index / self.width() / self.height()
    }
    pub(crate) fn lift_for_segment(&self, from: V3, to: V3) -> Option<&str> {
        if self.lift_arrivals.is_empty() {
            return None;
        }
        // Route installation uses projected endpoints and includes the boarding
        // centre before the exit, so both graph coordinates are exact.
        let from = Vec3::from(from);
        let (_, link) = self.lift_arrivals.get(&to.map(f32::to_bits))?
            .iter().find(|(boarding, _)| from == *boarding)?;
        self.surface.links[*link].platform.as_deref()
    }
    fn centre(&self, index: usize) -> Option<Vec3> {
        let (x, z) = (index % self.width(), index / self.width() % self.height());
        let h = self.surface.rows_on(self.layer(index))[z][x]?;
        Some(
            Vec3::from(self.surface.origin)
                + Vec3::new(
                    x as f32 * self.surface.cell_size,
                    h,
                    z as f32 * self.surface.cell_size,
                ),
        )
    }
    fn locate(&self, p: Vec3, profile: NavProfile) -> Option<(usize, Vec3)> {
        if !p.is_finite() {
            return None;
        }
        let g = self.local(p);
        let (x, z) = ((g.x + 0.5).floor(), (g.z + 0.5).floor());
        if x < 0. || x >= self.width() as f32 || z < 0. || z >= self.height() as f32 {
            return None;
        }
        let (index, floor) = (0..=self.surface.layers.len())
            .filter_map(|l| {
                let index = self.surface.index([l, x as usize, z as usize]);
                Some((index, self.centre(index)?))
            })
            .min_by(|(_, a), (_, b)| (p.y - a.y).abs().total_cmp(&(p.y - b.y).abs()))?;
        if (p.y - floor.y).abs() > profile.max_step + 0.04 {
            return None;
        }
        Some((index, Vec3::new(p.x, floor.y, p.z)))
    }
    fn clear(
        &self,
        a: Vec3,
        b: Vec3,
        p: NavProfile,
        occupied: &[(Vec3, Vec3)],
        cells: (usize, usize),
        lift: bool,
    ) -> bool {
        let layers = (self.layer(cells.0), self.layer(cells.1));
        if occupied
            .iter()
            .any(|&(min, max)| hits_agent(a, b, p, min, max))
        {
            return false;
        }
        let unit = self.surface.cell_size;
        let radius = p.radius / unit;
        let (u, v) = (self.local(a), self.local(b));
        let low = u.min(v) - Vec3::splat(radius);
        let high = u.max(v) + Vec3::splat(radius);
        if low.x < -0.5
            || low.z < -0.5
            || high.x > self.width() as f32 - 0.5
            || high.z > self.height() as f32 - 0.5
        {
            return false;
        }
        // The search only tests one-cell moves. Check swept footprint against
        // holes and cliffs, including when the profile spans several cells.
        for z in ((low.z + 0.5).floor() as usize)
            ..=((high.z + 0.5).floor() as usize).min(self.height() - 1)
        {
            for x in ((low.x + 0.5).floor() as usize)
                ..=((high.x + 0.5).floor() as usize).min(self.width() - 1)
            {
                let extent = 0.5 + radius;
                let xmin = x as f32 - extent;
                let xmax = x as f32 + extent;
                let zmin = z as f32 - extent;
                let zmax = z as f32 + extent;
                if !hits_box(
                    u,
                    v,
                    Vec3::new(xmin, f32::NEG_INFINITY, zmin),
                    Vec3::new(xmax, f32::INFINITY, zmax),
                ) {
                    continue;
                }
                let mut supported = false;
                for layer in 0..=self.surface.layers.len() {
                    let Some(height) = self.surface.rows_on(layer)[z][x] else {
                        continue;
                    };
                    let h = height + self.surface.origin[1];
                    if (layer == layers.0 || layer == layers.1)
                        && h >= a.y.min(b.y) - p.max_step
                        && h <= a.y.max(b.y) + p.max_step
                    {
                        supported = true;
                        continue;
                    }
                    // Other traversable floors act as overhead slabs of zero thickness.
                    if hits_box(
                        u,
                        v,
                        Vec3::new(xmin, (height - p.height) / unit, zmin),
                        Vec3::new(xmax, height / unit, zmax),
                    ) {
                        return false;
                    }
                }
                if !lift && !supported {
                    return false;
                }
            }
        }
        self.live_clear(a, b, p) && !self.obstacles.iter().filter(|o| o.enabled).any(|o| {
            hits_box(
                a,
                b,
                Vec3::from(o.min) - Vec3::new(p.radius, p.height, p.radius),
                Vec3::from(o.max) + Vec3::new(p.radius, 0., p.radius),
            )
        })
    }

    fn live_clear(&self, a: Vec3, b: Vec3, p: NavProfile) -> bool {
        !self.live.iter().any(|&(min, max)| hits_box(
            a, b,
            Vec3::from(min) - Vec3::new(p.radius, p.height, p.radius),
            Vec3::from(max) + Vec3::new(p.radius, 0., p.radius),
        ))
    }

    /// A* over eight-connected centres, with exact world-space endpoints.
    /// Returns floor waypoints, excluding the start. A valid zero-length route is empty.
    pub fn find_path(&self, start: V3, goal: V3, profile: NavProfile) -> Option<Vec<V3>> {
        self.route(start, goal, profile, &[])
    }
    fn route(
        &self,
        start: V3,
        goal: V3,
        profile: NavProfile,
        occupied: &[(Vec3, Vec3)],
    ) -> Option<Vec<V3>> {
        if !profile.valid() {
            return None;
        }
        let (start_cell, from) = self.locate(start.into(), profile)?;
        let (goal_cell, to) = self.locate(goal.into(), profile)?;
        let within = |a, b, cell| self.clear(a, b, profile, occupied, (cell, cell), false);
        if !within(from, from, start_cell) || !within(to, to, goal_cell) {
            return None;
        }
        if start_cell == goal_cell && within(from, to, start_cell) {
            return Some(if from == to { vec![] } else { vec![to.into()] });
        }
        let start_mid = self.centre(start_cell)?;
        let goal_mid = self.centre(goal_cell)?;
        if !within(from, start_mid, start_cell) || !within(goal_mid, to, goal_cell) {
            return None;
        }
        let count = self.width() * self.height() * (self.surface.layers.len() + 1);
        let mut costs = vec![f32::INFINITY; count];
        let mut parents = vec![usize::MAX; count];
        let mut open = BinaryHeap::new();
        costs[start_cell] = 0.;
        open.push(Open {
            cell: start_cell,
            cost: 0.,
            estimate: start_mid.distance(goal_mid),
        });
        let slope = profile.max_slope_degrees.to_radians().tan();
        while let Some(current) = open.pop() {
            if current.cost > costs[current.cell] {
                continue;
            }
            if current.cell == goal_cell {
                let mut path = vec![];
                if to != goal_mid {
                    path.push(to.into());
                }
                let mut cell = goal_cell;
                while cell != start_cell {
                    path.push(self.centre(cell)?.into());
                    cell = parents[cell];
                }
                if from != start_mid {
                    path.push(start_mid.into());
                }
                path.reverse();
                return Some(path);
            }
            let mid = self.centre(current.cell)?;
            let (cx, cz) = (
                current.cell % self.width(),
                current.cell / self.width() % self.height(),
            );
            let layer = self.layer(current.cell);
            let walking = [
                (-1, 0),
                (1, 0),
                (0, -1),
                (0, 1),
                (-1, -1),
                (-1, 1),
                (1, -1),
                (1, 1),
            ]
            .into_iter()
            .filter_map(|(dx, dz)| {
                let x = cx.checked_add_signed(dx)?;
                let z = cz.checked_add_signed(dz)?;
                (x < self.width() && z < self.height())
                    .then(|| (self.surface.index([layer, x, z]), false))
            });
            let links = self
                .outgoing
                .get(&current.cell)
                .into_iter()
                .flatten()
                .map(|&(next, link)| (next, self.surface.links[link].platform.is_some()));
            for (next, lift) in walking.chain(links) {
                let dest_layer = self.layer(next);
                let x = next % self.width();
                let z = next / self.width() % self.height();
                let diagonal = x != cx && z != cz;
                let Some(dest) = self.centre(next) else {
                    continue;
                };
                let vertical = (dest.y - mid.y).abs();
                let horizontal = if diagonal {
                    self.surface.cell_size * std::f32::consts::SQRT_2
                } else {
                    self.surface.cell_size
                };
                if !lift && (vertical > profile.max_step || vertical > horizontal * slope) {
                    continue;
                }
                // A point profile cannot slip diagonally between two missing tiles.
                if diagonal
                    && [(cz, x), (z, cx)].into_iter().any(|(row, col)| {
                        [layer, dest_layer]
                            .iter()
                            .all(|&l| self.surface.rows_on(l)[row][col].is_none())
                    })
                {
                    continue;
                }
                let cost = current.cost + mid.distance(dest);
                if cost >= costs[next]
                    || !self.clear(mid, dest, profile, occupied, (current.cell, next), lift)
                {
                    continue;
                }
                costs[next] = cost;
                parents[next] = current.cell;
                open.push(Open {
                    cell: next,
                    cost,
                    estimate: cost + dest.distance(goal_mid),
                });
            }
        }
        None
    }
}
fn hits_agent(from: Vec3, to: Vec3, profile: NavProfile, min: Vec3, max: Vec3) -> bool {
    hits_box(
        from,
        to,
        min - Vec3::new(profile.radius, profile.height, profile.radius),
        max + Vec3::new(profile.radius, 0., profile.radius),
    )
}

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NavStatus {
    #[default]
    Idle,
    Moving,
    Arrived,
    Unreachable,
    Blocked,
}

/// Persistent per-NPC route cursor. The surface is shared across all NPCs.
pub struct NavAgent {
    profile: NavProfile,
    foot_offset: f32,
    target: Option<V3>,
    waypoints: Vec<V3>,
    /// Keyed by the index of the destination stop.
    lifts: HashMap<usize, (V3, String)>,
    riding_scene: Option<u64>,
    landed_at: Option<(u64, Vec3)>,
    next: usize,
    revision: Option<(u64, u64)>,
    authored_revision: u64,
    status: NavStatus,
    replans: u64,
    last_position: Option<Vec3>,
    retry_after: f32,
    reachable: bool,
}
impl Default for NavAgent {
    fn default() -> Self {
        Self::new(NavProfile::default(), 0.)
    }
}
impl NavAgent {
    pub fn new(profile: NavProfile, foot_offset_y: f32) -> Self {
        Self {
            profile,
            foot_offset: foot_offset_y,
            target: None,
            waypoints: vec![],
            lifts: HashMap::new(),
            riding_scene: None,
            landed_at: None,
            next: 0,
            revision: None,
            authored_revision: 0,
            status: NavStatus::Idle,
            replans: 0,
            last_position: None,
            retry_after: 0.,
            reachable: false,
        }
    }
    pub fn set_target(&mut self, goal: V3) {
        if self.target != Some(goal) {
            self.target = Some(goal);
            self.revision = None;
        }
    }
    pub fn stop(&mut self) {
        self.target = None;
        self.waypoints.clear();
        self.lifts.clear();
        self.riding_scene = None;
        self.next = 0;
        self.status = NavStatus::Idle;
        self.revision = None;
    }
    fn install_route(&mut self, mesh: &Navigation, start: Vec3, path: Vec<V3>) {
        self.lifts.clear();
        self.riding_scene = None;
        let mut from = mesh
            .locate(start, self.profile)
            .map_or(start, |(_, p)| p)
            .into();
        for (index, &to) in path.iter().enumerate() {
            if let Some(platform) = mesh.lift_for_segment(from, to) {
                self.lifts.insert(index, (from, platform.to_owned()));
            }
            from = to;
        }
        self.waypoints = path;
        self.next = 0;
    }

    pub fn status(&self) -> NavStatus {
        self.status
    }
    pub fn waypoints(&self) -> &[V3] {
        &self.waypoints[self.next..]
    }
    pub fn replans(&self) -> u64 {
        self.replans
    }
    pub fn advance(&mut self, world: &mut World, id: &str, speed: f32, seconds: f32) -> NavStatus {
        self.status = self.step(world, id, speed, seconds);
        self.status
    }
    fn step(&mut self, world: &mut World, id: &str, speed: f32, seconds: f32) -> NavStatus {
        let Some(entity) = world.get(id) else {
            return NavStatus::Blocked;
        };
        if entity.parent.is_some()
            || !self.foot_offset.is_finite()
            || !speed.is_finite()
            || speed <= 0.
            || !seconds.is_finite()
            || seconds < 0.
        {
            return NavStatus::Blocked;
        }
        let physical = entity.body.is_some();
        let ground_controller = entity.body.as_ref().and_then(|body| body.character);

        let foot = Vec3::Y * self.foot_offset;
        let mut pos = Vec3::from(entity.position) - foot;
        let key = world.key(id).expect("live NPC").slot;
        let Some(mesh) = world.navigation_mut() else {
            return NavStatus::Unreachable;
        };
        if !self.profile.valid() {
            return NavStatus::Unreachable;
        }
        mesh.agents.insert(key, (self.profile, self.foot_offset));
        let Some(goal) = self.target else {
            return NavStatus::Idle;
        };
        let mesh = world.navigation().expect("registered NPC");
        let version = (world.scene_id, mesh.revision());
        // Between stops there is no floor from which to plan. Apply changed
        // targets and obstacles at the landing, unless the actor was teleported.
        let displaced = self.last_position.is_some_and(|p| p.distance(pos) > 0.05);
        if displaced
            || self
                .landed_at
                .is_some_and(|(scene, _)| scene != world.scene_id)
        {
            self.landed_at = None;
        }
        // A moving prop elsewhere must not reset progress to the current
        // cell centre every tick. Keep a valid route until a segment is cut.
        if !displaced && self.reachable && self.riding_scene.is_none()
            && self.revision.is_some_and(|v| v.0 == world.scene_id && v != version)
            && self.authored_revision == mesh.authored_revision
        {
            let mut from = pos;
            if self.waypoints().iter().all(|&point| {
                let to = Vec3::from(point);
                let clear = mesh.live_clear(from, to, self.profile);
                from = to;
                clear
            }) {
                self.revision = Some(version);
            }
        }
        if displaced
            || (self.revision != Some(version) && self.riding_scene != Some(world.scene_id))
        {
            let path = mesh.find_path(pos.into(), goal, self.profile);
            self.reachable = path.is_some();
            self.install_route(mesh, pos, path.unwrap_or_default());
            self.retry_after = 0.;
            self.revision = Some(version);
            self.authored_revision = mesh.authored_revision;
            self.replans += 1;
            self.last_position = Some(pos);
        }
        if !self.reachable {
            return NavStatus::Unreachable;
        }
        let mut budget = speed * seconds;
        let tolerance = 0.002;
        self.retry_after = (self.retry_after - seconds).max(0.);
        while self.next < self.waypoints.len() {
            let dest = Vec3::from(self.waypoints[self.next]);
            if self.lifts.contains_key(&self.next) {
                #[cfg(not(feature = "physics"))]
                return NavStatus::Blocked;
                #[cfg(feature = "physics")]
                {
                    let (boarding, platform) = &self.lifts[&self.next];
                    if !ground_controller.is_some_and(|s| s.move_with_platform) {
                        return NavStatus::Blocked;
                    }
                    let boarding_now = self.riding_scene.is_none();
                    if boarding_now {
                        if !lift_at(world, id, platform, (*boarding).into()) {
                            return NavStatus::Blocked;
                        }
                    }
                    // A small downward input establishes contact and lets the
                    // character controller sweep the rider with its real support.
                    let down = if boarding_now { -0.003 } else { 0. };
                    let Some(motion) = world.move_character(id, [0., down, 0.]) else {
                        return NavStatus::Blocked;
                    };
                    pos = Vec3::from(world.position(id).expect("live rider")) - foot;
                    self.last_position = Some(pos);
                    if !motion.grounded {
                        return NavStatus::Blocked;
                    }
                    self.riding_scene = Some(world.scene_id);
                    if (pos.y - dest.y).abs() > 0.035 || !lift_at(world, id, platform, dest) {
                        return NavStatus::Moving;
                    }
                    self.riding_scene = None;
                    self.landed_at = Some((world.scene_id, dest));
                    self.next += 1;
                    if self.revision != Some(version) {
                        return NavStatus::Moving;
                    }
                    continue;
                }
            }
            if let Some((_, platform)) = self.lifts.get(&(self.next + 1)) {
                // The next waypoint is the centre of the shaft. Stay on the
                // landing until the actual collider is in place.
                if !ground_controller.is_some_and(|s| s.move_with_platform)
                    || !lift_at(world, id, platform, dest)
                {
                    return NavStatus::Blocked;
                }
            }
            // The route gives floor heights. An authored walking controller follows
            // the real treads between waypoints, including their discontinuous rise.
            let mut delta = dest - pos;
            if ground_controller.is_some() {
                delta.y = 0.;
            }
            let distance = delta.length();
            if distance == 0. || (physical && distance <= tolerance) {
                if ground_controller.is_some()
                    && (dest.y - pos.y).abs() > self.profile.max_step.max(0.035)
                {
                    return NavStatus::Blocked;
                }
                if self
                    .landed_at
                    .is_some_and(|(_, landing)| landing.distance(dest) > 0.005)
                {
                    self.landed_at = None;
                }
                self.next += 1;
                continue;
            }
            if budget <= 0. {
                break;
            }
            // Check the whole next segment before entering a contested cell.
            // Only allocate peer bounds when a detour is actually necessary.
            let mesh = world.navigation().expect("registered NPC");
            let peers = mesh
                .agents
                .iter()
                .filter_map(|(&other, &(profile, offset))| {
                    if other == key {
                        return None;
                    }
                    let e = world.entities.get(other)?;
                    let p = Vec3::from(e.position) - Vec3::Y * offset;
                    let half = Vec3::new(profile.radius + 0.015, 0., profile.radius + 0.015);
                    Some((p - half, p + half + Vec3::Y * profile.height))
                });
            if peers
                .clone()
                .any(|(min, max)| hits_agent(pos, dest, self.profile, min, max))
            {
                if self.retry_after > 0. {
                    return NavStatus::Blocked;
                }
                self.retry_after = 0.15;
                let occupied: Vec<_> = peers.collect();
                self.replans += 1;
                let Some(detour) = mesh.route(pos.into(), goal, self.profile, &occupied) else {
                    return NavStatus::Blocked;
                };
                self.install_route(mesh, pos, detour);
                continue;
            }
            let amount = budget.min(distance);
            let desired = delta * (amount / distance);
            if physical {
                #[cfg(feature = "physics")]
                {
                    let before = pos;
                    let mut motion = desired;
                    let crossing =
                        self.lifts.contains_key(&(self.next + 1)) || self.landed_at.is_some();
                    if ground_controller.is_some() {
                        if crossing {
                            // Sweep just above the seam between the two colliders,
                            // then regain support. Coplanar box edges can otherwise
                            // catch a controller sitting at its separation margin.
                            world.move_character(id, [0., 0.005, 0.]);
                        } else {
                            motion.y = -amount.min(0.03);
                        }
                    }
                    let Some(_) = world.move_character(id, motion.into()) else {
                        return NavStatus::Blocked;
                    };
                    if crossing && ground_controller.is_some() {
                        world.move_character(id, [0., -0.01, 0.]);
                    }
                    pos = Vec3::from(world.position(id).expect("live moved NPC")) - foot;
                    self.last_position = Some(pos);
                    let mut error = pos - before - desired;
                    if ground_controller.is_some() {
                        error.y = 0.;
                        // Sliding up a slope may shorten the horizontal step.
                        // Re-evaluate the waypoint on the next tick after making progress.
                        if error.length() > tolerance && (pos - before).dot(desired) > 1e-6 {
                            return NavStatus::Moving;
                        }
                    }
                    if error.length() > tolerance {
                        return NavStatus::Blocked;
                    }
                }
                #[cfg(not(feature = "physics"))]
                return NavStatus::Blocked;
            } else {
                pos = if amount == distance {
                    dest
                } else {
                    pos + desired
                };
                world.set_position(id, (pos + foot).into());
            }
            self.last_position = Some(pos);
            budget -= amount;
        }
        if self.next == self.waypoints.len() {
            NavStatus::Arrived
        } else {
            NavStatus::Moving
        }
    }
}

/// Confirm the named deck at the authored foot point, including compound shapes.
#[cfg(feature = "physics")]
fn lift_at(world: &mut World, id: &str, platform: &str, stop: Vec3) -> bool {
    let Some(body) = world.get(id).and_then(|e| e.body.as_ref()) else {
        return false;
    };
    let filter = crate::RayFilter {
        layers: body.collision_layers,
        mask: body.collision_mask,
        exclude: Some(id),
        ..Default::default()
    };
    let margin = 0.015;
    world
        .raycast_filtered(
            (stop + Vec3::Y * margin).into(),
            [0., -1., 0.],
            2. * margin,
            filter,
        )
        .is_some_and(|(id, distance)| id == platform && distance > 0.)
}

#[cfg(not(feature = "physics"))]
fn lift_at(_: &mut World, _: &str, _: &str, _: Vec3) -> bool {
    false
}
