//! Scene bindings for the navigation mesh.
use crate::{World,V3};
pub use engine_navigation::{NavLayer,NavLink,NavObstacle,NavProfile,NavSurface,Navigation};
use engine_navigation::hits_agent;
use glam::Vec3;
use serde::Serialize;
use std::collections::HashMap;
impl World {
    /// Replace the shared moving blockers with current world-space collider bounds.
    /// Call after moving doors/props and before advancing agents. Pass an empty
    /// slice to clear. Sensors are ignored. Missing bodies leave the last set intact.
    #[cfg(feature = "physics")]
    pub fn sync_navigation_bodies(&mut self, ids: &[&str]) -> Result<bool, String> {
        let nav = self.navigation.as_mut().ok_or("Missing navigation surface")?;
        let next = if ids.is_empty() {
            Vec::new()
        } else {
            self.physics.as_ref().ok_or("Missing physics")?.navigation_bounds(ids)?
        };
        nav.replace_live(next)
    }

    pub fn navigation(&self) -> Option<&Navigation> {
        self.navigation.as_ref()
    }
    pub fn navigation_mut(&mut self) -> Option<&mut Navigation> {
        self.navigation.as_mut()
    }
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
        if world.navigation().is_none() {
            return NavStatus::Unreachable;
        };
        if !self.profile.valid() {
            return NavStatus::Unreachable;
        }
        world.nav_agents.insert(key, (self.profile, self.foot_offset));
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
            && self.authored_revision == mesh.authored_revision()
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
            self.authored_revision = mesh.authored_revision();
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
            let peers = world
                .nav_agents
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
