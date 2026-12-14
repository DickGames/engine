use super::{
    building_selection, in_footprint, BuildingZone, CameraCollision, WallMode, WallSelection,
};
use crate::collision::TrianglePage;
use crate::orbit::{Framing, Orbit};
use glam::Vec3;
use std::collections::BTreeMap;

/// Settings for an outdoor or interior orbit. Distances are in scene units,
/// angles are in radians. Set ceiling_probe to zero to leave overhead sections alone.
pub struct OrbitProfile {
    /// Preserve player angles. In cutaway modes the host must apply
    /// foreground_coverage to scenery using the returned foreground flag.
    pub fixed_angles: bool,
    /// Horizontal speed at which automatic angular corrections run at half
    /// speed. Zero keeps the same response at every speed.
    pub steering_half_speed: f32,
    pub max_distance: f32,
    pub comfort_distance: f32,
    pub ceiling_probe: f32,
    pub pitch_lift: f32,
}

pub struct OrbitRequest<'a> {
    pub feet: Vec3,
    pub yaw: f32,
    pub framing: Framing,
    pub aspect: f32,
    pub near: f32,
    pub far: f32,
    pub dt: f32,
    /// World-space landmarks on the subject, ordered with the most important first.
    pub landmarks: &'a [Vec3],
    pub walls: WallMode,
    pub buildings: &'a [BuildingZone],
    /// Section for narrow foreground props. Its meshes can obscure the subject
    /// but keep the arm extended while the lens itself has room. Zero disables it.
    pub silhouette_section: u16,
    /// The renderer clears this section at the lens, so it can cross the orbit.
    pub pass_silhouette: bool,
    /// Optional height above the feet for a horizontal wall probe through
    /// window sills. Only applies inside the active building.
    pub sill_probe: Option<f32>,
}

pub struct OrbitFrame {
    pub orbit: Orbit,
    pub walls: WallSelection,
    pub distance: f32,
    pub pitch: f32,
    pub yaw_offset: f32,
    pub lens_clear: bool,
    pub visible_landmarks: usize,
    pub silhouette: bool,
    /// Open a local sight corridor through unsectioned foreground scenery.
    pub foreground: bool,
}

/// State for one tracked subject. Reset after a teleport or a camera-mode change.
#[derive(Default)]
pub struct AdaptiveOrbit {
    speed: f32,
    range: Option<f32>,
    last: Option<Pose>,
    last_eye: Vec3,
    last_pivot: Vec3,
    release_hold: f32,
    blocked_for: f32,
    last_input_yaw: f32,
    last_input_pitch: f32,
    still_for: f32,
    correction_time: f32,
    walls: WallHistory,
}

#[derive(Clone, Copy, Default)]
struct Pose {
    yaw: f32,
    lift: f32,
    distance: f32,
}

#[derive(Default)]
struct WallHistory {
    mode: Option<WallMode>,
    ids: BTreeMap<u16, (bool, f32)>,
    building: [u16; 2],
    next_building: [u16; 2],
    building_elapsed: f32,
}

impl WallHistory {
    fn resolve(&mut self, desired: WallSelection, mode: WallMode, dt: f32) -> WallSelection {
        if self.mode != Some(mode) {
            *self = Self {
                mode: Some(mode),
                ids: desired
                    .ids
                    .into_iter()
                    .filter(|&id| id != 0)
                    .map(|id| (id, (true, 0.)))
                    .collect(),
                building: desired.building,
                next_building: desired.building,
                building_elapsed: 0.,
            };
            return desired;
        }
        for id in desired.ids.into_iter().filter(|&id| id != 0) {
            self.ids.entry(id).or_default();
        }
        self.ids.retain(|id, (hidden, elapsed)| {
            let want = desired.ids.contains(id);
            if want == *hidden {
                *elapsed = 0.;
            } else {
                *elapsed += dt;
                if *elapsed >= if want { 0.105 } else { 0.19 } {
                    *hidden = want;
                    *elapsed = 0.;
                }
            }
            want || *hidden
        });
        if self.next_building != desired.building {
            self.next_building = desired.building;
            self.building_elapsed = 0.;
        } else if self.building != self.next_building {
            self.building_elapsed += dt;
            if self.building_elapsed >= 0.15 {
                self.building = self.next_building;
            }
        }
        let mut ids = [0; 12];
        for (slot, (&id, _)) in ids
            .iter_mut()
            .zip(self.ids.iter().filter(|(_, entry)| entry.0))
        {
            *slot = id;
        }
        WallSelection {
            ids,
            building: self.building,
        }
    }
}

impl AdaptiveOrbit {
    fn reveal_if_blocked(&mut self, query: &Query<'_>, shot: &mut Shot, ceiling_probe: f32) {
        if let Some(revealed) = query.reveal_blocked_subject(shot, ceiling_probe) {
            for id in revealed
                .frame
                .walls
                .ids
                .into_iter()
                .filter(|&id| id != 0 && !shot.frame.walls.hides(id))
            {
                self.walls.ids.insert(id, (true, 0.));
            }
            *shot = revealed;
        }
    }

    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// Resolve a rendered orbit from the input yaw. A bounded visual yaw correction
    /// can orbit around solid obstacles without changing the input yaw.
    pub fn resolve(
        &mut self,
        collision: &CameraCollision,
        request: OrbitRequest<'_>,
        profile: OrbitProfile,
    ) -> OrbitFrame {
        self.resolve_with_policy(collision, request, profile, false)
    }

    /// Preserve manual angles in cutaway interiors. While orbiting, show a
    /// depth-tested silhouette behind remaining solids. Once stationary, ease
    /// inward only if a closer view actually improves visibility. Full walls
    /// retain the supplied profile's physical collision response.
    pub fn resolve_interior(
        &mut self,
        collision: &CameraCollision,
        request: OrbitRequest<'_>,
        mut profile: OrbitProfile,
    ) -> OrbitFrame {
        let stable = request.walls != WallMode::Full;
        profile.fixed_angles |= stable;
        self.resolve_with_policy(collision, request, profile, stable)
    }

    fn resolve_with_policy(
        &mut self,
        collision: &CameraCollision,
        request: OrbitRequest<'_>,
        profile: OrbitProfile,
        stable: bool,
    ) -> OrbitFrame {
        let dt = request.dt.clamp(0., 0.1);
        let pivot = request.feet + Vec3::Y * request.framing.height;
        if self.last.is_some() && dt > 0. {
            let travel = pivot - self.last_pivot;
            self.speed = approach(self.speed, travel.x.hypot(travel.z) / dt, 9., dt);
        }
        let steering = if profile.steering_half_speed > 0. {
            1. / (1. + (self.speed / profile.steering_half_speed).powi(2))
        } else {
            1.
        };
        let range = self.range.get_or_insert(profile.max_distance);
        *range = approach(*range, profile.max_distance, 14., dt);
        let length = request.framing.distance.min(*range).max(0.001);
        let comfort = length.min(profile.comfort_distance);
        // Enclose all four corners of the perspective near plane plus clearance.
        let radius = (request.near
            * (1.
                + (1. + request.aspect.powi(2))
                    * (request.framing.vertical_fov / 2.).tan().powi(2))
            .sqrt()
            + 0.04)
            .max(0.14);
        // All candidate arms, including a retreat on the previous bearing,
        // fit inside this box. Include off-axis probes before filtering once
        // for the whole frame. Preserve page order for ties and section limits.
        let mut reach = length;
        if let Some(last) = self.last {
            reach = reach.max(last.distance).max(pivot.distance(self.last_eye));
        }
        let extent = Vec3::splat(reach + radius + 0.001);
        let mut low = pivot - extent;
        let mut high = pivot + extent;
        high.y = high.y.max(pivot.y + profile.ceiling_probe);
        if let Some(h) = request.sill_probe {
            low.y = low.y.min(request.feet.y + h);
            high.y = high.y.max(request.feet.y + h);
        }
        for &point in request.landmarks {
            low = low.min(point);
            high = high.max(point);
        }
        let nearby = |page: &TrianglePage| page.intersects_bounds(low.to_array(), high.to_array());
        let solids = collision
            .meshes
            .values()
            .chain(collision.interiors.values().filter(|_| collision.indoor))
            .filter(|page| nearby(page))
            .collect();
        let sections = collision
            .sections
            .values()
            .flat_map(|parts| parts.iter())
            .filter(|(_, page)| nearby(page))
            .map(|(&id, page)| (id, page))
            .collect();
        let query = Query {
            solids,
            sections,
            request,
            length,
            comfort,
            pivot,
            radius,
        };
        let turning = (query.request.yaw - self.last_input_yaw).sin().abs() > 0.0001;
        let pitch = query.request.framing.pitch;
        let moving = turning
            || (pitch - self.last_input_pitch).abs() > 0.0001
            || pivot.distance_squared(self.last_pivot) > 0.000001;
        self.still_for = if stable && !moving {
            self.still_for + dt
        } else {
            0.
        };
        self.last_input_pitch = pitch;
        self.last_input_yaw = query.request.yaw;
        if profile.fixed_angles {
            self.correction_time = 0.;
            // Never reconstruct yaw from a stationary world-space eye while
            // the subject moves. Ease out any correction inherited at a door.
            let last = self.last.unwrap_or(Pose {
                distance: length,
                ..Pose::default()
            });
            let mut pose = Pose {
                yaw: step_towards(last.yaw, 0., 2. * dt),
                lift: step_towards(last.lift, 0., 1.5 * dt),
                distance: step_towards(last.distance, length, 5. * dt),
            };
            let desired = query.sections(pose, profile.ceiling_probe);
            let walls = self.walls.resolve(desired, query.request.walls, dt);
            let full = query.request.walls == WallMode::Full;
            // Always evaluate the requested distance. Testing only the shortened
            // arm would alternate between clear and blocked on successive frames.
            let requested = if stable {
                Pose {
                    distance: length,
                    ..pose
                }
            } else {
                pose
            };
            let mut shot = query.shot(requested, profile.ceiling_probe, Some(walls), full);
            if !full
                && (shot.frame.visible_landmarks < 2 || (stable && !query.comfortable(&shot.frame)))
            {
                self.reveal_if_blocked(&query, &mut shot, profile.ceiling_probe);
            }
            if stable {
                let cut = shot.frame.walls;
                let mut goal = length;
                if self.still_for >= 0.16 && !query.comfortable(&shot.frame) {
                    let closer = query.shot(requested, profile.ceiling_probe, Some(cut), true);
                    if closer.frame.distance >= 1.1 && closer.score > shot.score {
                        goal = closer.frame.distance;
                    }
                }
                pose.distance = step_towards(last.distance, goal, 5. * dt);
                if pose.distance != length {
                    shot = query.shot(pose, profile.ceiling_probe, Some(cut), false);
                }
                // Keep furniture intact. Only the lens itself needs clearance.
                shot.frame.silhouette |=
                    shot.frame.visible_landmarks < query.request.landmarks.len();
            }
            let mut frame = shot.frame;
            if !full && !stable {
                let eye = frame.orbit.eye;
                frame.foreground = query.geometry(walls).any(|(id, page)| {
                    id == 0
                        && (page.overlaps_sphere(eye.to_array(), radius)
                            || query
                                .request
                                .landmarks
                                .iter()
                                .any(|&p| ray_hits(page, eye, p)))
                });
                frame.silhouette = query.silhouette_geometry().any(|page| {
                    query
                        .request
                        .landmarks
                        .iter()
                        .any(|&p| ray_hits(page, eye, p))
                });
            }
            pose.distance = frame.distance;
            self.last = Some(pose);
            self.last_eye = frame.orbit.eye;
            self.last_pivot = pivot;
            self.blocked_for = 0.;
            self.release_hold = 0.;
            return frame;
        }
        let measure = |yaw, lift| {
            query.shot(
                Pose {
                    yaw,
                    lift,
                    distance: length,
                },
                profile.ceiling_probe,
                None,
                true,
            )
        };
        let mut best = measure(0., 0.);
        // During a manual orbit a corner can touch the arm for just a few
        // frames. Wait for sustained obstruction before steering away from
        // a neutral pose. The actual lens sweep below remains immediate.
        self.correction_time = if query.comfortable(&best.frame) {
            0.
        } else {
            self.correction_time + dt
        };
        let grazing = turning
            && self.correction_time < 0.09
            && self.last.is_some_and(|last| {
                last.yaw.abs() < 0.001
                    && last.lift.abs() < 0.001
                    && last.distance >= comfort - 0.005
            });
        if grazing {
            best = query.shot(
                Pose {
                    distance: length,
                    ..Pose::default()
                },
                profile.ceiling_probe,
                None,
                false,
            );
        }
        if !grazing && !query.comfortable(&best.frame) {
            for lift in [profile.pitch_lift * 0.5, profile.pitch_lift] {
                let shot = measure(0., lift);
                if shot.score > best.score {
                    best = shot;
                }
                if query.comfortable(&best.frame) {
                    break;
                }
            }
        }
        let preferred_side = self
            .last
            .filter(|pose| pose.yaw.abs() > 0.035)
            .map(|pose| pose.yaw.signum());
        let steering_distance = comfort.min(2.15);
        let needs_side = best.frame.distance < steering_distance
            || best.frame.visible_landmarks < query.request.landmarks.len().div_ceil(2);
        if needs_side && !grazing {
            // Keep the previous side while the direct orbit is blocked. Switch
            // only if that side still leaves an unusable view.
            let side = preferred_side.unwrap_or(1.);
            'search: for degrees in [28_f32, 54., 80., 108.] {
                for sign in [side, -side] {
                    if preferred_side.is_some()
                        && sign != side
                        && best.pose.yaw.abs() > 0.
                        && best.frame.distance >= steering_distance
                    {
                        continue;
                    }
                    let shot = measure(
                        sign * degrees.to_radians(),
                        best.pose.lift.min(profile.pitch_lift * 0.5),
                    );
                    if shot.score > best.score {
                        best = shot;
                    }
                    if query.comfortable(&best.frame) {
                        break 'search;
                    }
                }
            }
        }

        let dt = dt.min(1. / 30.);
        let previous = self.last;
        let mut pose = best.pose;
        let shortened = best.frame.distance + 0.06 < length;
        self.release_hold = if shortened {
            0.13
        } else {
            (self.release_hold - dt).max(0.)
        };
        if let Some(last) = previous {
            pose.yaw = step_towards(last.yaw, pose.yaw, 3.5 * dt * steering);
            pose.lift = step_towards(last.lift, pose.lift, 2.4 * dt * steering);
            let goal = if self.release_hold > 0. && !shortened {
                last.distance.min(length)
            } else {
                best.frame.distance
            };
            pose.distance = step_towards(last.distance, goal, 7. * dt);
        } else {
            pose.distance = best.frame.distance;
        }
        let desired = query.sections(pose, profile.ceiling_probe);
        let walls = self.walls.resolve(desired, query.request.walls, dt);
        let measure_pose = |pose| query.shot(pose, profile.ceiling_probe, Some(walls), false);
        let mut shot = measure_pose(pose);
        if previous.is_some()
            && (!shot.frame.lens_clear
                || !query.travel_clear(self.last_eye, shot.frame.orbit.eye, walls))
        {
            // Follow the actual lens path around a corner. If it contacts a
            // wall, retreat along the previous bearing before turning again.
            let last_safe = query.pose_at(self.last_eye);
            let retreat = Pose {
                distance: (last_safe.distance - 7. * dt).max(0.),
                ..last_safe
            };
            let alternate = measure_pose(retreat);
            shot = if alternate.frame.lens_clear
                && query.travel_clear(self.last_eye, alternate.frame.orbit.eye, walls)
            {
                alternate
            } else {
                measure_pose(last_safe)
            };
        }
        if previous.is_some()
            && query.pivot.distance_squared(self.last_pivot) < 0.001_f32.powi(2)
            && shot.frame.visible_landmarks < 2
        {
            self.reveal_if_blocked(&query, &mut shot, profile.ceiling_probe);
        }
        self.blocked_for = if shot.score.0 == 0 && !query.request.landmarks.is_empty() {
            self.blocked_for + dt
        } else {
            0.
        };
        if !shot.frame.lens_clear || self.blocked_for > 0.14 {
            let direct = query.shot(pose, profile.ceiling_probe, Some(walls), true);
            if direct.frame.lens_clear && (!shot.frame.lens_clear || direct.score > shot.score) {
                shot = direct;
            }
        }
        self.last_eye = shot.frame.orbit.eye;
        self.last_pivot = query.pivot;
        self.last = Some(Pose {
            distance: shot.frame.distance,
            ..shot.pose
        });
        shot.frame
    }
}

fn approach(from: f32, to: f32, speed: f32, dt: f32) -> f32 {
    to + (from - to) * (-speed * dt).exp()
}

fn step_towards(from: f32, to: f32, step: f32) -> f32 {
    from + (to - from).clamp(-step, step)
}

struct Query<'a> {
    solids: Vec<&'a TrianglePage>,
    sections: Vec<(u16, &'a TrianglePage)>,
    request: OrbitRequest<'a>,
    length: f32,
    comfort: f32,
    pivot: Vec3,
    radius: f32,
}

struct Shot {
    pose: Pose,
    // Prioritize the major landmarks, then consider usable distance.
    score: (usize, u32),
    frame: OrbitFrame,
}

impl Query<'_> {
    fn comfortable(&self, frame: &OrbitFrame) -> bool {
        frame.visible_landmarks == self.request.landmarks.len()
            && frame.distance >= self.comfort - 0.005
    }

    fn reveal_blocked_subject(&self, shot: &Shot, ceiling_probe: f32) -> Option<Shot> {
        if self.request.walls != WallMode::Auto {
            return None;
        }
        let &(_, [first, _, body]) = self
            .request
            .buildings
            .iter()
            .find(|&&(bounds, _)| in_footprint(self.request.feet, bounds, -0.38))?;
        let mut walls = shot.frame.walls;
        let desired = self.select_sections(&shot.frame.orbit, ceiling_probe);
        for id in desired
            .ids
            .into_iter()
            .filter(|id| (first..body).contains(id))
        {
            if !walls.hides(id) {
                if let Some(slot) = walls.ids.iter_mut().find(|slot| **slot == 0) {
                    *slot = id;
                }
            }
        }
        if walls.ids == shot.frame.walls.ids {
            return None;
        }
        let pose = Pose {
            distance: shot.frame.distance,
            ..shot.pose
        };
        let revealed = self.shot(pose, ceiling_probe, Some(walls), false);
        (revealed.score.0 > shot.score.0).then_some(revealed)
    }

    fn orbit(&self, pose: Pose) -> (Orbit, f32) {
        let r = &self.request;
        let mut framing = r.framing;
        framing.pitch += pose.lift.min((80_f32.to_radians() - framing.pitch).max(0.));
        framing.distance = pose.distance;
        (
            framing.orbit(r.feet, r.yaw + pose.yaw, r.aspect, r.near, r.far),
            framing.pitch,
        )
    }

    fn sections(&self, pose: Pose, ceiling_probe: f32) -> WallSelection {
        let (preferred, _) = self.orbit(Pose {
            distance: self.length,
            ..pose
        });
        self.select_sections(&preferred, ceiling_probe)
    }

    fn pose_at(&self, eye: Vec3) -> Pose {
        let offset = eye - self.pivot;
        let yaw = offset.x.atan2(offset.z) - self.request.yaw;
        Pose {
            yaw: (yaw + std::f32::consts::PI).rem_euclid(std::f32::consts::TAU)
                - std::f32::consts::PI,
            lift: offset.y.atan2(offset.x.hypot(offset.z)) - self.request.framing.pitch,
            distance: offset.length(),
        }
    }

    fn geometry(
        &self,
        cut: WallSelection,
    ) -> impl Iterator<Item = (u16, &crate::collision::TrianglePage)> + '_ {
        self.solids.iter().map(|&page| (0, page)).chain(
            self.sections
                .iter()
                .copied()
                .filter(move |&(id, _)| id != self.request.silhouette_section && !cut.hides(id)),
        )
    }

    fn silhouette_geometry(&self) -> impl Iterator<Item = &TrianglePage> + '_ {
        self.sections
            .iter()
            .filter_map(|&(id, page)| (id == self.request.silhouette_section).then_some(page))
    }

    fn solid_silhouettes(&self) -> impl Iterator<Item = &crate::collision::TrianglePage> + '_ {
        self.silhouette_geometry()
            .filter(|_| !self.request.pass_silhouette)
    }

    fn travel_clear(&self, from: Vec3, to: Vec3, cut: WallSelection) -> bool {
        let delta = to - from;
        let distance = delta.length();
        distance < 0.001
            || self
                .geometry(cut)
                .map(|(_, page)| page)
                .chain(self.solid_silhouettes())
                .all(|page| {
                    page.clearance(
                        from.to_array(),
                        (delta / distance).to_array(),
                        distance,
                        self.radius,
                    ) >= distance - 0.001
                })
    }

    fn shot(
        &self,
        pose: Pose,
        ceiling_probe: f32,
        applied: Option<WallSelection>,
        sweep_arm: bool,
    ) -> Shot {
        let r = &self.request;
        let (preferred, _) = self.orbit(Pose {
            distance: self.length,
            ..pose
        });
        let desired = if sweep_arm || applied.is_none() {
            self.select_sections(&preferred, ceiling_probe)
        } else {
            WallSelection::default()
        };
        let cut = applied.unwrap_or(desired);
        let sweep = |page: &crate::collision::TrianglePage, limit| {
            page.clearance(
                self.pivot.to_array(),
                preferred.backward.to_array(),
                limit,
                self.radius,
            )
        };
        let clear = if sweep_arm {
            let clear = self.geometry(cut).fold(pose.distance, |limit, (id, page)| {
                // Pending authored cutaways may sit between the lens and the
                // subject during their debounce. Still enforce lens clearance.
                if id != 0
                    && desired.hides(id)
                    && !page.overlaps_sphere(
                        (self.pivot + preferred.backward * limit).to_array(),
                        self.radius,
                    )
                {
                    return limit;
                }
                sweep(page, limit)
            });
            let contact = self.pivot + preferred.backward * clear;
            let clear = if self
                .geometry(cut)
                .any(|(_, page)| page.overlaps_sphere(contact.to_array(), self.radius))
            {
                self.geometry(cut)
                    .fold(clear, |limit, (_, page)| sweep(page, limit))
            } else {
                clear
            };
            clear
        } else {
            pose.distance
        };
        let clear = if sweep_arm {
            self.solid_silhouettes().fold(clear, |limit, page| {
                let eye = self.pivot + preferred.backward * limit;
                if page.overlaps_sphere(eye.to_array(), self.radius) {
                    // Probe only the end of the arm so another trunk on this
                    // streamed page cannot collapse the entire distance.
                    let start = (limit - 0.7).max(0.);
                    start
                        + page.clearance(
                            (self.pivot + preferred.backward * start).to_array(),
                            preferred.backward.to_array(),
                            limit - start,
                            self.radius,
                        )
                } else {
                    limit
                }
            })
        } else {
            clear
        };
        let distance = if clear < pose.distance {
            (clear - 0.035).max(0.)
        } else {
            pose.distance
        };
        // A cast can start in contact with a wall and travel out of it. Check
        // the actual resting position, including those initial-overlap cases.
        let (orbit, pitch) = self.orbit(Pose { distance, ..pose });
        let clear_lens = !self
            .geometry(cut)
            .map(|(_, page)| page)
            .chain(self.solid_silhouettes())
            .any(|page| page.overlaps_sphere(orbit.eye.to_array(), self.radius));
        let mut visible_landmarks = 0;
        let mut weight = 0;
        if clear_lens {
            for (index, &point) in r.landmarks.iter().enumerate() {
                let p = orbit.view.project_point3(point);
                if (0. ..1.).contains(&p.z)
                    && p.x.abs() < 0.97
                    && p.y.abs() < 0.97
                    && !self
                        .geometry(cut)
                        .any(|(_, page)| ray_hits(page, orbit.eye, point))
                {
                    visible_landmarks += 1;
                    weight += r.landmarks.len() - index;
                }
            }
        }
        let silhouette = !r.landmarks.is_empty()
            && visible_landmarks == r.landmarks.len()
            && self.silhouette_geometry().any(|page| {
                r.landmarks
                    .iter()
                    .any(|&point| ray_hits(page, orbit.eye, point))
            });
        Shot {
            pose,
            score: (
                weight,
                if clear_lens {
                    (100. * distance.min(self.comfort)).round() as u32
                } else {
                    0
                },
            ),
            frame: OrbitFrame {
                orbit,
                walls: cut,
                distance,
                pitch,
                yaw_offset: pose.yaw,
                lens_clear: clear_lens,
                visible_landmarks,
                silhouette,
                foreground: false,
            },
        }
    }

    fn select_sections(&self, preferred: &Orbit, ceiling_probe: f32) -> WallSelection {
        let r = &self.request;
        if r.walls == WallMode::Full {
            return WallSelection::default();
        }
        let margin = 0.36;
        let active = r
            .buildings
            .iter()
            .find(|&&(bounds, _)| in_footprint(r.feet, bounds, margin));
        let inside = active.is_some_and(|&(bounds, _)| in_footprint(r.feet, bounds, -0.20));
        let mut ids = [0; 12];
        let mut next = 0;
        for &(id, page) in &self.sections {
            if id == r.silhouette_section || active.is_some_and(|&(_, [_, _, body])| id == body) {
                continue;
            }
            let overhead = ceiling_probe > 0.
                && inside
                && active.is_some_and(|&(_, [first, _, body])| (first..body).contains(&id))
                && page.blocks(self.pivot.to_array(), Vec3::Y.to_array(), ceiling_probe);
            let mut hits = r
                .landmarks
                .iter()
                .map(|&point| ray_hits(page, preferred.eye, point));
            let blocks = if active.is_some_and(|&(_, [first, _, body])| (first..body).contains(&id))
                && !inside
                && r.landmarks.len() >= 2
            {
                // At a doorway, a jamb grazing a shoulder is not grounds
                // for taking down the entire facade.
                hits.take(2).all(|hit| hit)
            } else {
                hits.any(|hit| hit)
            };
            // A clear ray through glass should not restore the whole wall.
            // A horizontal sample below the opening still passes through doors.
            let sill = !blocks
                && !overhead
                && inside
                && active.is_some_and(|&(_, [first, _, body])| (first..body).contains(&id))
                && r.sill_probe.is_some_and(|height| {
                    let target = r.feet + Vec3::Y * height;
                    ray_hits(
                        page,
                        Vec3::new(preferred.eye.x, target.y, preferred.eye.z),
                        target,
                    )
                });
            if (overhead || blocks || sill) && !ids[..next].contains(&id) {
                ids[next] = id;
                next += 1;
                if next == ids.len() {
                    break;
                }
            }
        }
        // Exterior candidates are already confirmed by the subject sight rays.
        building_selection(r.walls, ids, r.buildings, r.feet, margin, |_, _| true)
    }
}

fn ray_hits(page: &crate::collision::TrianglePage, eye: Vec3, point: Vec3) -> bool {
    let delta = point - eye;
    let length = delta.length();
    length > 0.025 && page.blocks(eye.to_array(), (delta / length).to_array(), length - 0.025)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{camera::Obstacles, collision::TrianglePage, orbit::Preset};

    fn wall(z: f32, height: f32) -> [[[f32; 3]; 3]; 2] {
        let a = [-4., 0., z];
        let b = [4., 0., z];
        let c = [4., height, z];
        let d = [-4., height, z];
        [[a, b, c], [a, c, d]]
    }

    const POINTS: [Vec3; 4] = [
        Vec3::new(0., 1.52, 0.),
        Vec3::new(0., 0.95, 0.),
        Vec3::new(-0.19, 1.24, 0.),
        Vec3::new(0.19, 1.24, 0.),
    ];

    fn frame(
        state: &mut AdaptiveOrbit,
        scene: &CameraCollision,
        mode: WallMode,
        buildings: &[BuildingZone],
        aspect: f32,
    ) -> OrbitFrame {
        test_frame(state, scene, mode, buildings, aspect, false)
    }

    fn test_frame(
        state: &mut AdaptiveOrbit,
        scene: &CameraCollision,
        mode: WallMode,
        buildings: &[BuildingZone],
        aspect: f32,
        pass_silhouette: bool,
    ) -> OrbitFrame {
        let mut framing = Preset::Follow.framing();
        framing.pitch = 0.;
        state.resolve(
            scene,
            OrbitRequest {
                feet: Vec3::ZERO,
                yaw: 0.,
                framing,
                aspect,
                near: 0.035,
                far: 100.,
                dt: 1. / 60.,
                landmarks: &POINTS,
                walls: mode,
                buildings,
                silhouette_section: 31,
                pass_silhouette,
                sill_probe: Some(0.55),
            },
            OrbitProfile {
                fixed_angles: false,
                steering_half_speed: 0.,
                max_distance: 4.,
                comfort_distance: 2.8,
                ceiling_probe: 4.,
                pitch_lift: 55_f32.to_radians(),
            },
        )
    }

    #[test]
    fn raises_over_a_partition_and_eases_back_at_the_same_bearing() {
        let mut scene = CameraCollision::default();
        let mut state = AdaptiveOrbit::default();
        let first = frame(&mut state, &scene, WallMode::Auto, &[], 0.5);
        scene.insert(
            Some(1),
            Obstacles::build(wall(1.6, 1.72).map(|t| (false, t))),
        );
        let first_step = frame(&mut state, &scene, WallMode::Auto, &[], 0.5);
        assert!(first_step.lens_clear && first_step.pitch <= 2.4 / 60. + 0.001);
        for _ in 0..45 {
            frame(&mut state, &scene, WallMode::Auto, &[], 0.5);
        }
        let raised = frame(&mut state, &scene, WallMode::Auto, &[], 0.5);
        assert!(raised.pitch > 0.2 && raised.orbit.eye.x == 0.);
        assert!(raised.lens_clear && raised.distance > 2.8 && raised.visible_landmarks == 4);
        scene.evict(1);
        let recovering = frame(&mut state, &scene, WallMode::Auto, &[], 0.5);
        assert!(recovering.pitch > 0. && recovering.pitch < raised.pitch);
        for _ in 0..60 {
            frame(&mut state, &scene, WallMode::Auto, &[], 0.5);
        }
        let free = frame(&mut state, &scene, WallMode::Auto, &[], 0.5);
        assert!((free.pitch - first.pitch).abs() < 0.001);
    }

    #[test]
    fn solid_wall_retracts_below_comfort_and_releases_smoothly() {
        let mut scene = CameraCollision::default();
        let mut state = AdaptiveOrbit::default();
        let empty = frame(
            &mut AdaptiveOrbit::default(),
            &scene,
            WallMode::Full,
            &[],
            1.8,
        );
        scene.insert(
            Some(0),
            Obstacles::build(
                wall(1.25, 9.)
                    .into_iter()
                    .chain([-1.25, 1.25].into_iter().flat_map(|side| {
                        wall(side, 9.).map(|triangle| triangle.map(|[x, y, z]| [z, y, x]))
                    }))
                    .map(|triangle| (false, triangle)),
            ),
        );
        let blocked = frame(&mut state, &scene, WallMode::Full, &[], 1.8);
        assert!(blocked.distance < 2.8 && blocked.orbit.eye.z < 1.10);
        assert!(blocked.lens_clear && blocked.visible_landmarks == 4);
        scene.evict(0);
        let held = frame(&mut state, &scene, WallMode::Full, &[], 1.8);
        assert_eq!(held.distance, blocked.distance);
        for _ in 0..8 {
            frame(&mut state, &scene, WallMode::Full, &[], 1.8);
        }
        let releasing = frame(&mut state, &scene, WallMode::Full, &[], 1.8);
        assert!(blocked.distance < releasing.distance && releasing.distance < empty.distance);
    }

    #[test]
    fn wall_history_rejects_a_single_frame_and_delays_restoring_sections() {
        let mut state = WallHistory::default();
        let empty = WallSelection::default();
        let mut section = empty;
        section.ids[0] = 12;
        section.building = [20, 31];
        let dt = 1. / 60.;
        state.resolve(empty, WallMode::Auto, dt);
        assert!(!state.resolve(section, WallMode::Auto, dt).hides(12));
        assert!(!state.resolve(empty, WallMode::Auto, dt).hides(21));
        for _ in 0..12 {
            state.resolve(section, WallMode::Auto, dt);
        }
        assert!(state.resolve(empty, WallMode::Auto, dt).hides(12));
        assert!(!state.resolve(empty, WallMode::Full, dt).hides(12));
    }

    #[test]
    fn sill_keeps_window_section_open_but_an_empty_doorway_stays_visible() {
        let zones = [([0., 0., 1., 0., 2., 1.], [5, 6, 7])];
        for (height, hidden) in [(0.86, true), (0.25, false)] {
            let mut scene = CameraCollision::default();
            scene.insert(
                None,
                Obstacles::build_sectioned(wall(1., height).map(|t| (5 << 16, t))).0,
            );
            let view = frame(
                &mut AdaptiveOrbit::default(),
                &scene,
                WallMode::Auto,
                &zones,
                1.8,
            );
            assert_eq!(view.walls.hides(5), hidden);
        }
    }

    #[test]
    fn ceiling_probe_reaches_beyond_the_arm() {
        let mut scene = CameraCollision::default();
        let y = Preset::Follow.framing().height + 3.99;
        let roof = [[-1., y, -1.], [0., y, 1.], [1., y, -1.]];
        scene.insert(None, Obstacles::build_sectioned([(5 << 16, roof)]).0);
        let zones = [([0., 0., 1., 0., 2., 2.], [5, 6, 7])];
        let view = frame(
            &mut AdaptiveOrbit::default(),
            &scene,
            WallMode::Auto,
            &zones,
            1.8,
        );
        assert!(view.walls.hides(5));
    }

    #[test]
    fn narrow_foreground_keeps_the_lens_and_reports_a_silhouette() {
        let mut scene = CameraCollision::default();
        let panel = [
            [[-0.19, 0., 1.], [0.19, 0., 1.], [0.19, 3., 1.]],
            [[-0.19, 0., 1.], [0.19, 3., 1.], [-0.19, 3., 1.]],
        ];
        let cold = |scene: &CameraCollision| {
            frame(
                &mut AdaptiveOrbit::default(),
                scene,
                WallMode::Auto,
                &[],
                1.8,
            )
        };
        let clear = cold(&scene);
        scene.insert(
            None,
            Obstacles::build_sectioned(panel.map(|triangle| (31 << 16, triangle))).0,
        );
        let occluded = cold(&scene);
        assert_eq!(occluded.distance, clear.distance);
        assert!(occluded.silhouette && occluded.lens_clear && !occluded.walls.hides(31));
        scene.insert(
            None,
            Obstacles::build_sectioned(panel.map(|triangle| {
                (
                    31 << 16,
                    triangle.map(|[x, y, _]| [x, y, clear.orbit.eye.z]),
                )
            }))
            .0,
        );
        let lens_contact = cold(&scene);
        assert!(lens_contact.lens_clear && lens_contact.distance > 3.4);
        assert!(lens_contact.distance < clear.distance);
        let mut state = AdaptiveOrbit::default();
        test_frame(
            &mut state,
            &CameraCollision::default(),
            WallMode::Auto,
            &[],
            1.8,
            true,
        );
        let through = test_frame(&mut state, &scene, WallMode::Auto, &[], 1.8, true);
        assert_eq!(through.distance, clear.distance);
        assert_eq!(through.yaw_offset, 0.);
        assert!(through.lens_clear);
    }

    #[test]
    fn fixed_angles_keep_the_requested_orbit_across_a_wall() {
        let mut scene = CameraCollision::default();
        scene.insert(None, Obstacles::build(wall(0.60, 9.).map(|t| (false, t))));
        let mut state = AdaptiveOrbit::default();
        for i in 0..90 {
            let feet = Vec3::X * (i as f32 * 0.09);
            let landmarks = POINTS.map(|p| p + feet);
            let framing = Preset::Follow.framing();
            let view = state.resolve(
                &scene,
                OrbitRequest {
                    feet,
                    yaw: 0.,
                    framing,
                    aspect: 1.8,
                    near: 0.035,
                    far: 100.,
                    dt: 1. / 60.,
                    landmarks: &landmarks,
                    walls: WallMode::Auto,
                    buildings: &[],
                    silhouette_section: 31,
                    pass_silhouette: false,
                    sill_probe: Some(0.55),
                },
                OrbitProfile {
                    fixed_angles: true,
                    steering_half_speed: 4.,
                    max_distance: 5.,
                    comfort_distance: 2.8,
                    ceiling_probe: 0.,
                    pitch_lift: 0.,
                },
            );
            assert_eq!(view.yaw_offset, 0.);
            assert_eq!(view.pitch, framing.pitch);
            assert_eq!(view.distance, framing.distance);
            if i == 0 || i == 89 {
                assert_eq!(view.foreground, i == 0);
            }
        }
    }

    #[test]
    fn interior_keeps_manual_angles_and_only_retracts_after_settling() {
        let mut scene = CameraCollision::default();
        scene.insert(None, Obstacles::build(wall(2., 9.).map(|t| (false, t))));
        let mut state = AdaptiveOrbit::default();
        let mut framing = Preset::Follow.framing();
        framing.pitch = 0.15;
        let mut previous = framing.distance;
        for i in 0..120 {
            let yaw = (30 - i.min(30)) as f32 * 0.01;
            let view = state.resolve_interior(
                &scene,
                OrbitRequest {
                    feet: Vec3::ZERO,
                    yaw,
                    framing,
                    aspect: 1.8,
                    near: 0.035,
                    far: 100.,
                    dt: 1. / 60.,
                    landmarks: &POINTS,
                    walls: WallMode::Auto,
                    buildings: &[],
                    silhouette_section: 31,
                    pass_silhouette: true,
                    sill_probe: None,
                },
                OrbitProfile {
                    fixed_angles: false,
                    steering_half_speed: 0.,
                    max_distance: 4.,
                    comfort_distance: 2.8,
                    ceiling_probe: 4.,
                    pitch_lift: 0.7,
                },
            );
            assert_eq!((view.yaw_offset, view.pitch), (0., framing.pitch));
            assert!(!view.foreground);
            assert!((view.distance - previous).abs() < 0.085);
            if i < 38 {
                assert_eq!(view.distance, framing.distance);
                assert!(view.silhouette);
            }
            if i > 90 {
                assert!(view.distance < 2. && view.distance == previous);
                assert_eq!(view.visible_landmarks, POINTS.len());
                assert!(!view.silhouette);
            }
            previous = view.distance;
        }
    }

    #[test]
    fn solid_wall_turns_the_lens_without_cutting_the_wall() {
        let mut scene = CameraCollision::default();
        let mut orbit = AdaptiveOrbit::default();
        frame(&mut orbit, &scene, WallMode::Full, &[], 1.8);
        scene.insert(None, Obstacles::build(wall(0.60, 9.).map(|t| (false, t))));
        let mut previous = 0.;
        for _ in 0..90 {
            let view = frame(&mut orbit, &scene, WallMode::Full, &[], 1.8);
            assert!((view.yaw_offset - previous).abs() <= 3.5 / 60. + 0.001);
            assert!(view.lens_clear);
            previous = view.yaw_offset;
        }
        let view = frame(&mut orbit, &scene, WallMode::Full, &[], 1.8);
        assert!(view.orbit.eye.z < 0.48 && view.distance >= 2.8 && view.visible_landmarks == 4);
    }

    #[test]
    fn renders_and_sweeps_the_same_sections_and_keeps_furniture_solid() {
        let mut scene = CameraCollision::default();
        let mut page = Obstacles::build([]);
        page.sections
            .insert(5, TrianglePage::build(wall(2., 9.)).unwrap());
        page.sections
            .insert(7, TrianglePage::build(wall(1.6, 1.72)).unwrap());
        scene.insert(None, page);
        let zones = [([0., 0., 1., 0., 4., 4.], [5, 6, 7])];
        let auto = frame(
            &mut AdaptiveOrbit::default(),
            &scene,
            WallMode::Auto,
            &zones,
            1.8,
        );
        assert!(auto.walls.hides(5) && !auto.walls.hides(7));
        assert!(auto.pitch > 0.2 && auto.lens_clear && auto.visible_landmarks == 4);
        let full = frame(
            &mut AdaptiveOrbit::default(),
            &scene,
            WallMode::Full,
            &zones,
            1.8,
        );
        assert!(!full.walls.hides(5));
        assert!(full.orbit.eye.z < 1.86 && full.lens_clear && full.visible_landmarks == 4);
    }
}
