//! Deterministic vehicle crew modes, seat ownership, and motion (std-only).
//!
//! Crew cycles through [`Mode`]: walk near a vehicle, board into a seat, ride
//! with the hull, then disembark to a free world pose. Seats are exclusively
//! owned while boarding, riding, or disembarking. Ground vehicles integrate
//! planar thrust and friction; planes add lift and gravity. Free and
//! transitioning crew translate with swept AABB tests against static obstacles;
//! disembark into an overlapping wall is rejected.
//!
//! # Public API
//! - [`Mode`] — walk / board / ride / disembark
//! - [`Kind`] — ground or plane hull
//! - [`Aabb`] — axis-aligned volume (`min`/`max`)
//! - [`Controls`] — throttle in `[-1, 1]` and optional lift demand
//! - [`Params`] — mass, thrust, lift, gravity, friction, board range/duration
//! - [`Vehicle`] — seats, crew, ownership, motion, and mode transitions
//! - [`sweep_translate`] — move an AABB by a delta, clipped to the earliest hit

use std::collections::BTreeMap;

const EPS: f32 = 1e-8;
const UNSAFE: &[&str] = &["__proto__", "constructor", "prototype"];

/// Crew locomotion relative to a vehicle.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Mode {
    /// Standing in the world, not attached to a seat.
    Walk,
    /// Moving from world pose into a claimed seat.
    Board,
    /// Seated; world pose tracks the seat.
    Ride,
    /// Leaving a claimed seat toward a world exit pose.
    Disembark,
}

/// Hull locomotion model.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    /// Planar ground motion (XZ); Y held.
    Ground,
    /// 3D flight with thrust, dynamic lift, and gravity.
    Plane,
}

/// Inclusive axis-aligned box.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Aabb {
    /// Inclusive minimum corner.
    pub min: [f32; 3],
    /// Inclusive maximum corner (`max[i] >= min[i]`).
    pub max: [f32; 3],
}

impl Aabb {
    /// Build from center and positive half-extents.
    pub fn from_center(center: [f32; 3], half: [f32; 3]) -> Result<Self, String> {
        require_vec3(center, "center")?;
        require_half(half)?;
        Ok(Self {
            min: [
                center[0] - half[0],
                center[1] - half[1],
                center[2] - half[2],
            ],
            max: [
                center[0] + half[0],
                center[1] + half[1],
                center[2] + half[2],
            ],
        })
    }

    /// Geometric center.
    pub fn center(self) -> [f32; 3] {
        [
            0.5 * (self.min[0] + self.max[0]),
            0.5 * (self.min[1] + self.max[1]),
            0.5 * (self.min[2] + self.max[2]),
        ]
    }

    /// Half-extents along each axis.
    pub fn half(self) -> [f32; 3] {
        [
            0.5 * (self.max[0] - self.min[0]),
            0.5 * (self.max[1] - self.min[1]),
            0.5 * (self.max[2] - self.min[2]),
        ]
    }

    /// True when interiors or faces overlap (touching counts).
    pub fn overlaps(self, other: Self) -> bool {
        self.min[0] <= other.max[0]
            && self.max[0] >= other.min[0]
            && self.min[1] <= other.max[1]
            && self.max[1] >= other.min[1]
            && self.min[2] <= other.max[2]
            && self.max[2] >= other.min[2]
    }
}

/// Per-step driver input.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Controls {
    /// Drive / thrust demand in `[-1, 1]`.
    pub throttle: f32,
    /// Extra upward force demand in `[0, 1]` (planes only; scaled by thrust).
    pub lift: f32,
}

impl Default for Controls {
    fn default() -> Self {
        Self {
            throttle: 0.0,
            lift: 0.0,
        }
    }
}

/// Shared tunables for ground and plane integration plus boarding.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Params {
    /// Hull mass (`> 0`).
    pub mass: f32,
    /// Peak thrust force (N).
    pub thrust: f32,
    /// Dynamic lift scale: `lift_coeff * horizontal_speed²` along +Y (planes).
    pub lift_coeff: f32,
    /// World gravity acceleration (typically `[0, -g, 0]`).
    pub gravity: [f32; 3],
    /// Ground linear friction coefficient (`>= 0`); force ≈ `-friction * v * mass`.
    pub friction: f32,
    /// Maximum boarding distance from seat world position.
    pub board_range: f32,
    /// Seconds to complete board or disembark transitions (`> 0`).
    pub board_duration: f32,
}

impl Default for Params {
    fn default() -> Self {
        Self {
            mass: 800.0,
            thrust: 12_000.0,
            lift_coeff: 40.0,
            gravity: [0.0, -9.81, 0.0],
            friction: 2.0,
            board_range: 2.5,
            board_duration: 0.4,
        }
    }
}

/// Result of [`sweep_translate`].
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SweepHit {
    /// Fraction of the delta consumed in `[0, 1]` before contact.
    pub t: f32,
    /// Outward unit normal on the obstacle (approx. axis-aligned).
    pub normal: [f32; 3],
}

/// Translate `mover` by `delta`, stopping at the earliest obstacle contact.
///
/// Uses a Minkowski-expanded slab sweep. Initial overlap yields `t = 0` and a
/// separation normal. Returns the clipped center and optional hit. Errors on
/// non-finite inputs or invalid AABBs.
pub fn sweep_translate(
    mover: Aabb,
    delta: [f32; 3],
    obstacles: &[Aabb],
) -> Result<([f32; 3], Option<SweepHit>), String> {
    require_aabb(mover, "mover")?;
    require_vec3(delta, "delta")?;
    for (i, o) in obstacles.iter().enumerate() {
        require_aabb(*o, &format!("obstacles[{i}]"))?;
    }

    let start = mover.center();
    let half = mover.half();
    let mut best_t = 1.0_f32;
    let mut best_n = [0.0, 0.0, 0.0];
    let mut hit = false;

    for o in obstacles {
        if let Some((t, n)) = sweep_one(start, half, delta, *o) {
            if t < best_t {
                best_t = t;
                best_n = n;
                hit = true;
            }
        }
    }

    let t = if hit { best_t.max(0.0) } else { 1.0 };
    let end = [
        start[0] + delta[0] * t,
        start[1] + delta[1] * t,
        start[2] + delta[2] * t,
    ];
    Ok((
        end,
        if hit {
            Some(SweepHit { t, normal: best_n })
        } else {
            None
        },
    ))
}

#[derive(Clone, Debug, PartialEq)]
struct Seat {
    local: [f32; 3],
    occupant: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct Crew {
    mode: Mode,
    seat: Option<String>,
    position: [f32; 3],
    half: [f32; 3],
    /// Board/disembark blend in `[0, 1]`.
    progress: f32,
    /// World pose at transition start.
    from: [f32; 3],
    /// World pose at transition end.
    to: [f32; 3],
}

/// Vehicle hull with exclusive seats and crew mode machine.
#[derive(Clone, Debug, PartialEq)]
pub struct Vehicle {
    kind: Kind,
    hull_half: Option<[f32; 3]>,
    position: [f32; 3],
    velocity: [f32; 3],
    /// Unit forward on XZ (`[cos yaw, 0, sin yaw]` style); Y ignored for heading.
    forward: [f32; 3],
    params: Params,
    seats: BTreeMap<String, Seat>,
    crew: BTreeMap<String, Crew>,
}

impl Vehicle {
    /// Create a hull at `position` facing +X. Validates [`Params`].
    pub fn new(kind: Kind, position: [f32; 3], params: Params) -> Result<Self, String> {
        require_vec3(position, "position")?;
        validate_params(&params)?;
        Ok(Self {
            kind,
            hull_half: None,
            position,
            velocity: [0.0, 0.0, 0.0],
            forward: [1.0, 0.0, 0.0],
            params,
            seats: BTreeMap::new(),
            crew: BTreeMap::new(),
        })
    }

    /// Set the optional axis-aligned hull. Riders add their own volumes,
    /// including parts sticking out above the hull or beyond a side.
    pub fn set_hull_half(&mut self, half: [f32; 3]) -> Result<(), String> {
        require_half(half)?;
        self.hull_half = Some(half);
        Ok(())
    }

    /// Register an empty seat at hull-local `offset`.
    pub fn add_seat(&mut self, id: &str, offset: [f32; 3]) -> Result<(), String> {
        require_key(id, "seat")?;
        require_vec3(offset, "offset")?;
        if self.seats.contains_key(id) {
            return Err(format!("duplicate seat \"{id}\""));
        }
        self.seats.insert(
            id.into(),
            Seat {
                local: offset,
                occupant: None,
            },
        );
        Ok(())
    }

    /// Register walking crew at world `position` with collision `half` extents.
    pub fn add_crew(&mut self, id: &str, position: [f32; 3], half: [f32; 3]) -> Result<(), String> {
        require_key(id, "crew")?;
        require_vec3(position, "position")?;
        require_half(half)?;
        if self.crew.contains_key(id) {
            return Err(format!("duplicate crew \"{id}\""));
        }
        self.crew.insert(
            id.into(),
            Crew {
                mode: Mode::Walk,
                seat: None,
                position,
                half,
                progress: 0.0,
                from: position,
                to: position,
            },
        );
        Ok(())
    }

    /// Claim `seat` and begin boarding. Crew must be [`Mode::Walk`] and in range.
    pub fn board(&mut self, crew_id: &str, seat_id: &str) -> Result<(), String> {
        require_key(crew_id, "crew")?;
        require_key(seat_id, "seat")?;
        let seat_world = self.seat_world(seat_id)?;
        let crew = self
            .crew
            .get(crew_id)
            .ok_or_else(|| format!("unknown crew \"{crew_id}\""))?;
        if crew.mode != Mode::Walk {
            return Err(format!("crew \"{crew_id}\" is not walking"));
        }
        let dist = length(sub(crew.position, seat_world));
        if dist > self.params.board_range {
            return Err(format!("crew \"{crew_id}\" out of board range"));
        }
        let seat = self
            .seats
            .get_mut(seat_id)
            .ok_or_else(|| format!("unknown seat \"{seat_id}\""))?;
        if seat.occupant.is_some() {
            return Err(format!("seat \"{seat_id}\" is occupied"));
        }
        seat.occupant = Some(crew_id.into());
        let crew = self.crew.get_mut(crew_id).unwrap();
        crew.mode = Mode::Board;
        crew.seat = Some(seat_id.into());
        crew.progress = 0.0;
        crew.from = crew.position;
        crew.to = seat_world;
        Ok(())
    }

    /// Begin disembark toward `exit`. Rejects when the exit AABB hits a wall.
    pub fn disembark(
        &mut self,
        crew_id: &str,
        exit: [f32; 3],
        obstacles: &[Aabb],
    ) -> Result<(), String> {
        require_key(crew_id, "crew")?;
        require_vec3(exit, "exit")?;
        for (i, o) in obstacles.iter().enumerate() {
            require_aabb(*o, &format!("obstacles[{i}]"))?;
        }
        let crew = self
            .crew
            .get(crew_id)
            .ok_or_else(|| format!("unknown crew \"{crew_id}\""))?
            .clone();
        if crew.mode != Mode::Ride {
            return Err(format!("crew \"{crew_id}\" is not riding"));
        }
        let seat_id = crew
            .seat
            .as_deref()
            .ok_or_else(|| format!("crew \"{crew_id}\" has no seat"))?;
        let _ = self.seat_world(seat_id)?;
        let exit_box = Aabb::from_center(exit, crew.half)?;
        for o in obstacles {
            if exit_box.overlaps(*o) {
                return Err("disembark blocked by wall".into());
            }
        }
        let crew = self.crew.get_mut(crew_id).unwrap();
        crew.mode = Mode::Disembark;
        crew.progress = 0.0;
        crew.from = crew.position;
        crew.to = exit;
        Ok(())
    }

    /// Integrate hull and crew for `dt` seconds under `controls`.
    ///
    /// Riding crew snap to seats. Board/disembark blend toward targets; free and
    /// transitioning bodies use [`sweep_translate`] against `obstacles`. Ground
    /// hulls stay at constant Y; planes apply thrust, speed-based lift, gravity,
    /// and optional lift demand.
    pub fn step(&mut self, dt: f32, controls: Controls, obstacles: &[Aabb]) -> Result<(), String> {
        if !dt.is_finite() || dt <= 0.0 {
            return Err("dt must be finite and > 0".into());
        }
        validate_controls(controls)?;
        for (i, o) in obstacles.iter().enumerate() {
            require_aabb(*o, &format!("obstacles[{i}]"))?;
        }

        let start = self.position;
        self.integrate_hull(dt, controls)?;
        let delta = sub(self.position, start);
        let mut travel = 1.0_f32;
        let hull = self.hull_half.map(|half| (start, half));
        let riders = self
            .crew
            .values()
            .filter(|c| c.mode == Mode::Ride)
            .map(|c| (c.position, c.half));
        for (center, half) in hull.into_iter().chain(riders) {
            for obstacle in obstacles {
                if let Some((t, _)) = sweep_one(center, half, delta, *obstacle) {
                    travel = travel.min(t);
                }
            }
        }
        if travel < 1.0 {
            self.position = add(start, scale(delta, travel));
            self.velocity = [0.; 3];
        }

        let duration = self.params.board_duration;
        let seat_worlds: BTreeMap<String, [f32; 3]> = self
            .seats
            .iter()
            .map(|(id, s)| (id.clone(), add(self.position, s.local)))
            .collect();

        let mut finished_board: Vec<String> = Vec::new();
        let mut finished_disembark: Vec<(String, String)> = Vec::new();

        for (id, crew) in self.crew.iter_mut() {
            match crew.mode {
                Mode::Ride => {
                    let seat = crew.seat.as_ref().unwrap();
                    crew.position = seat_worlds[seat];
                }
                Mode::Board => {
                    let seat = crew.seat.as_ref().unwrap();
                    crew.to = seat_worlds[seat];
                    crew.progress = (crew.progress + dt / duration).min(1.0);
                    let target = lerp(crew.from, crew.to, crew.progress);
                    let delta = sub(target, crew.position);
                    let box_ = Aabb::from_center(crew.position, crew.half)?;
                    let (pos, hit) = sweep_translate(box_, delta, obstacles)?;
                    crew.position = pos;
                    if hit.is_some() {
                        continue;
                    }
                    if crew.progress >= 1.0 - 1e-6 {
                        crew.position = crew.to;
                        finished_board.push(id.clone());
                    }
                }
                Mode::Disembark => {
                    crew.progress = (crew.progress + dt / duration).min(1.0);
                    let target = lerp(crew.from, crew.to, crew.progress);
                    let delta = sub(target, crew.position);
                    let box_ = Aabb::from_center(crew.position, crew.half)?;
                    let (pos, hit) = sweep_translate(box_, delta, obstacles)?;
                    crew.position = pos;
                    if hit.is_some() {
                        // Blocked mid-exit: stay disembarking but do not complete.
                        continue;
                    }
                    if crew.progress >= 1.0 - 1e-6 {
                        let seat = crew.seat.clone().unwrap();
                        finished_disembark.push((id.clone(), seat));
                    }
                }
                Mode::Walk => {
                    // Walking crew is host-driven; optional zero delta sweep keeps pose valid.
                }
            }
        }

        for id in finished_board {
            let crew = self.crew.get_mut(&id).unwrap();
            crew.mode = Mode::Ride;
            crew.progress = 1.0;
            let seat = crew.seat.as_ref().unwrap();
            crew.position = seat_worlds[seat];
        }
        for (crew_id, seat_id) in finished_disembark {
            let crew = self.crew.get_mut(&crew_id).unwrap();
            crew.mode = Mode::Walk;
            crew.seat = None;
            crew.progress = 0.0;
            crew.position = crew.to;
            self.seats.get_mut(&seat_id).unwrap().occupant = None;
        }
        Ok(())
    }

    /// Hull world position.
    pub fn position(&self) -> [f32; 3] {
        self.position
    }

    /// Hull world velocity.
    pub fn velocity(&self) -> [f32; 3] {
        self.velocity
    }

    /// Crew mode, if registered.
    pub fn mode(&self, crew_id: &str) -> Result<Mode, String> {
        require_key(crew_id, "crew")?;
        self.crew
            .get(crew_id)
            .map(|c| c.mode)
            .ok_or_else(|| format!("unknown crew \"{crew_id}\""))
    }

    /// Crew world position.
    pub fn crew_position(&self, crew_id: &str) -> Result<[f32; 3], String> {
        require_key(crew_id, "crew")?;
        self.crew
            .get(crew_id)
            .map(|c| c.position)
            .ok_or_else(|| format!("unknown crew \"{crew_id}\""))
    }

    /// Occupant of `seat`, if any.
    pub fn occupant(&self, seat_id: &str) -> Result<Option<&str>, String> {
        require_key(seat_id, "seat")?;
        self.seats
            .get(seat_id)
            .map(|s| s.occupant.as_deref())
            .ok_or_else(|| format!("unknown seat \"{seat_id}\""))
    }

    /// Seat owned by `crew`, if any.
    pub fn seat_of(&self, crew_id: &str) -> Result<Option<&str>, String> {
        require_key(crew_id, "crew")?;
        self.crew
            .get(crew_id)
            .map(|c| c.seat.as_deref())
            .ok_or_else(|| format!("unknown crew \"{crew_id}\""))
    }

    /// Move walking crew by `delta`, clipped by swept obstacles.
    pub fn walk(
        &mut self,
        crew_id: &str,
        delta: [f32; 3],
        obstacles: &[Aabb],
    ) -> Result<[f32; 3], String> {
        require_key(crew_id, "crew")?;
        require_vec3(delta, "delta")?;
        for (i, o) in obstacles.iter().enumerate() {
            require_aabb(*o, &format!("obstacles[{i}]"))?;
        }
        let crew = self
            .crew
            .get(crew_id)
            .ok_or_else(|| format!("unknown crew \"{crew_id}\""))?;
        if crew.mode != Mode::Walk {
            return Err(format!("crew \"{crew_id}\" is not walking"));
        }
        let box_ = Aabb::from_center(crew.position, crew.half)?;
        let (pos, _) = sweep_translate(box_, delta, obstacles)?;
        self.crew.get_mut(crew_id).unwrap().position = pos;
        Ok(pos)
    }

    fn integrate_hull(&mut self, dt: f32, controls: Controls) -> Result<(), String> {
        let mass = self.params.mass;
        let forward = horizontal_forward(self.forward)?;
        self.forward = forward;

        match self.kind {
            Kind::Ground => {
                let mut force = scale(forward, controls.throttle * self.params.thrust);
                force = add(force, scale(self.velocity, -self.params.friction * mass));
                let accel = scale(force, 1.0 / mass);
                self.velocity = [
                    self.velocity[0] + accel[0] * dt,
                    0.0,
                    self.velocity[2] + accel[2] * dt,
                ];
                let delta = scale(self.velocity, dt);
                self.position = [
                    self.position[0] + delta[0],
                    self.position[1],
                    self.position[2] + delta[2],
                ];
            }
            Kind::Plane => {
                let speed_h = (self.velocity[0] * self.velocity[0]
                    + self.velocity[2] * self.velocity[2])
                    .sqrt();
                let mut force = scale(forward, controls.throttle * self.params.thrust);
                force = add(
                    force,
                    scale([0.0, 1.0, 0.0], self.params.lift_coeff * speed_h * speed_h),
                );
                force = add(
                    force,
                    scale([0.0, 1.0, 0.0], controls.lift * self.params.thrust),
                );
                force = add(force, scale(self.params.gravity, mass));
                let accel = scale(force, 1.0 / mass);
                self.velocity = add(self.velocity, scale(accel, dt));
                self.position = add(self.position, scale(self.velocity, dt));
            }
        }
        require_vec3(self.position, "position")?;
        require_vec3(self.velocity, "velocity")?;
        Ok(())
    }

    fn seat_world(&self, seat_id: &str) -> Result<[f32; 3], String> {
        let seat = self
            .seats
            .get(seat_id)
            .ok_or_else(|| format!("unknown seat \"{seat_id}\""))?;
        Ok(add(self.position, seat.local))
    }
}

fn sweep_one(
    start: [f32; 3],
    half: [f32; 3],
    delta: [f32; 3],
    obstacle: Aabb,
) -> Option<(f32, [f32; 3])> {
    let expanded = Aabb {
        min: [
            obstacle.min[0] - half[0],
            obstacle.min[1] - half[1],
            obstacle.min[2] - half[2],
        ],
        max: [
            obstacle.max[0] + half[0],
            obstacle.max[1] + half[1],
            obstacle.max[2] + half[2],
        ],
    };

    // Already overlapping: separate along shallowest axis.
    if point_in_aabb(start, expanded) {
        let dmin = [
            start[0] - expanded.min[0],
            start[1] - expanded.min[1],
            start[2] - expanded.min[2],
        ];
        let dmax = [
            expanded.max[0] - start[0],
            expanded.max[1] - start[1],
            expanded.max[2] - start[2],
        ];
        let mut best = f32::INFINITY;
        let mut normal = [0.0, 0.0, 0.0];
        for axis in 0..3 {
            if dmin[axis] < best {
                best = dmin[axis];
                normal = [0.0, 0.0, 0.0];
                normal[axis] = -1.0;
            }
            if dmax[axis] < best {
                best = dmax[axis];
                normal = [0.0, 0.0, 0.0];
                normal[axis] = 1.0;
            }
        }
        // Once stopped at a face, travelling away or along it is legal.
        if normal.iter().zip(delta).map(|(a, b)| a * b).sum::<f32>() >= 0.0 {
            return None;
        }
        return Some((0.0, normal));
    }

    raycast_aabb(start, delta, 1.0, expanded)
}

fn raycast_aabb(
    origin: [f32; 3],
    dir: [f32; 3],
    max_t: f32,
    box_: Aabb,
) -> Option<(f32, [f32; 3])> {
    let mut t_min = 0.0_f32;
    let mut t_max = max_t;
    let mut normal = [0.0_f32; 3];

    for axis in 0..3 {
        let o = origin[axis];
        let d = dir[axis];
        let min_b = box_.min[axis];
        let max_b = box_.max[axis];
        if d.abs() < EPS {
            if o < min_b || o > max_b {
                return None;
            }
            continue;
        }
        let inv = 1.0 / d;
        let mut t1 = (min_b - o) * inv;
        let mut t2 = (max_b - o) * inv;
        let mut n1 = -1.0_f32;
        let mut n2 = 1.0_f32;
        if t1 > t2 {
            std::mem::swap(&mut t1, &mut t2);
            std::mem::swap(&mut n1, &mut n2);
        }
        if t1 >= t_min {
            t_min = t1;
            normal = [0.0, 0.0, 0.0];
            normal[axis] = n1;
        }
        if t2 < t_max {
            t_max = t2;
        }
        if t_min > t_max {
            return None;
        }
    }

    if t_min > max_t || t_max < 0.0 {
        return None;
    }
    Some((t_min.clamp(0.0, max_t), normal))
}

fn point_in_aabb(p: [f32; 3], box_: Aabb) -> bool {
    p[0] >= box_.min[0]
        && p[0] <= box_.max[0]
        && p[1] >= box_.min[1]
        && p[1] <= box_.max[1]
        && p[2] >= box_.min[2]
        && p[2] <= box_.max[2]
}

fn validate_params(p: &Params) -> Result<(), String> {
    if !p.mass.is_finite() || p.mass <= 0.0 {
        return Err("mass must be finite and > 0".into());
    }
    if !p.thrust.is_finite() || p.thrust < 0.0 {
        return Err("thrust must be finite and >= 0".into());
    }
    if !p.lift_coeff.is_finite() || p.lift_coeff < 0.0 {
        return Err("lift_coeff must be finite and >= 0".into());
    }
    require_vec3(p.gravity, "gravity")?;
    if !p.friction.is_finite() || p.friction < 0.0 {
        return Err("friction must be finite and >= 0".into());
    }
    if !p.board_range.is_finite() || p.board_range < 0.0 {
        return Err("board_range must be finite and >= 0".into());
    }
    if !p.board_duration.is_finite() || p.board_duration <= 0.0 {
        return Err("board_duration must be finite and > 0".into());
    }
    Ok(())
}

fn validate_controls(c: Controls) -> Result<(), String> {
    if !c.throttle.is_finite() || !(-1.0..=1.0).contains(&c.throttle) {
        return Err("throttle must be finite and in [-1, 1]".into());
    }
    if !c.lift.is_finite() || !(0.0..=1.0).contains(&c.lift) {
        return Err("lift must be finite and in [0, 1]".into());
    }
    Ok(())
}

fn require_key(key: &str, label: &str) -> Result<(), String> {
    if key.is_empty() {
        return Err(format!("empty {label}"));
    }
    if UNSAFE.contains(&key) {
        return Err(format!("unsafe key \"{key}\""));
    }
    Ok(())
}

fn require_vec3(v: [f32; 3], label: &str) -> Result<(), String> {
    if v.iter().all(|c| c.is_finite()) {
        Ok(())
    } else {
        Err(format!("{label} must be finite"))
    }
}

fn require_half(half: [f32; 3]) -> Result<(), String> {
    require_vec3(half, "half")?;
    if half.iter().any(|&h| h <= 0.0) {
        return Err("half extents must be > 0".into());
    }
    Ok(())
}

fn require_aabb(box_: Aabb, label: &str) -> Result<(), String> {
    require_vec3(box_.min, &format!("{label}.min"))?;
    require_vec3(box_.max, &format!("{label}.max"))?;
    for axis in 0..3 {
        if box_.max[axis] < box_.min[axis] {
            return Err(format!("{label} max must be >= min"));
        }
    }
    Ok(())
}

fn horizontal_forward(v: [f32; 3]) -> Result<[f32; 3], String> {
    require_vec3(v, "forward")?;
    let h = [v[0], 0.0, v[2]];
    let len = length(h);
    if len <= EPS {
        return Err("forward must have horizontal length".into());
    }
    Ok(scale(h, 1.0 / len))
}

fn add(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

fn sub(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn scale(v: [f32; 3], s: f32) -> [f32; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}

fn length(v: [f32; 3]) -> f32 {
    (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt()
}

fn lerp(a: [f32; 3], b: [f32; 3], t: f32) -> [f32; 3] {
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ground() -> Vehicle {
        let mut v = Vehicle::new(Kind::Ground, [0.0, 0.0, 0.0], Params::default()).unwrap();
        v.add_seat("pilot", [0.0, 0.5, 0.0]).unwrap();
        v.add_crew("a", [1.0, 0.5, 0.0], [0.3, 0.9, 0.3]).unwrap();
        v
    }

    fn plane() -> Vehicle {
        let params = Params {
            mass: 500.0,
            thrust: 8_000.0,
            lift_coeff: 25.0,
            gravity: [0.0, -9.81, 0.0],
            friction: 0.0,
            board_range: 3.0,
            board_duration: 0.2,
        };
        Vehicle::new(Kind::Plane, [0.0, 10.0, 0.0], params).unwrap()
    }

    fn wall_at_x(x: f32) -> Aabb {
        Aabb {
            min: [x, -1.0, -2.0],
            max: [x + 1.0, 3.0, 2.0],
        }
    }

    fn step_until_ride(v: &mut Vehicle, crew: &str) {
        let empty: &[Aabb] = &[];
        for _ in 0..20 {
            v.step(0.05, Controls::default(), empty).unwrap();
            if v.mode(crew).unwrap() == Mode::Ride {
                return;
            }
        }
        panic!("did not reach Ride");
    }

    #[test]
    fn walk_board_ride_disembark_cycle_and_seat_ownership() {
        let mut v = ground();
        assert_eq!(v.mode("a").unwrap(), Mode::Walk);
        assert_eq!(v.occupant("pilot").unwrap(), None);

        v.board("a", "pilot").unwrap();
        assert_eq!(v.mode("a").unwrap(), Mode::Board);
        assert_eq!(v.occupant("pilot").unwrap(), Some("a"));
        assert_eq!(v.seat_of("a").unwrap(), Some("pilot"));

        // Second claim fails while seat is owned.
        v.add_crew("b", [0.5, 0.5, 0.0], [0.3, 0.9, 0.3]).unwrap();
        assert!(v.board("b", "pilot").unwrap_err().contains("occupied"));

        step_until_ride(&mut v, "a");
        assert_eq!(v.mode("a").unwrap(), Mode::Ride);
        assert_eq!(v.crew_position("a").unwrap(), [0.0, 0.5, 0.0]);

        // Riding crew tracks hull motion.
        v.step(
            0.1,
            Controls {
                throttle: 1.0,
                lift: 0.0,
            },
            &[],
        )
        .unwrap();
        let hull = v.position();
        assert!(hull[0] > 0.0);
        assert_eq!(v.crew_position("a").unwrap()[0], hull[0]);
        assert_eq!(v.crew_position("a").unwrap()[1], hull[1] + 0.5);

        let exit = [hull[0] + 1.5, 0.5, 0.0];
        v.disembark("a", exit, &[]).unwrap();
        assert_eq!(v.mode("a").unwrap(), Mode::Disembark);
        assert_eq!(v.occupant("pilot").unwrap(), Some("a"));

        for _ in 0..20 {
            v.step(0.05, Controls::default(), &[]).unwrap();
            if v.mode("a").unwrap() == Mode::Walk {
                break;
            }
        }
        assert_eq!(v.mode("a").unwrap(), Mode::Walk);
        assert_eq!(v.occupant("pilot").unwrap(), None);
        assert_eq!(v.seat_of("a").unwrap(), None);
        let pos = v.crew_position("a").unwrap();
        assert!((pos[0] - exit[0]).abs() < 1e-4);
        assert!((pos[2] - exit[2]).abs() < 1e-4);
    }

    #[test]
    fn disembark_into_wall_rejected() {
        let mut v = ground();
        v.board("a", "pilot").unwrap();
        step_until_ride(&mut v, "a");
        let wall = wall_at_x(1.0);
        let err = v.disembark("a", [1.4, 0.5, 0.0], &[wall]).unwrap_err();
        assert_eq!(err, "disembark blocked by wall");
        assert_eq!(v.mode("a").unwrap(), Mode::Ride);
        assert_eq!(v.occupant("pilot").unwrap(), Some("a"));
    }

    #[test]
    fn walk_swept_collision_stops_before_wall() {
        let mut v = ground();
        let wall = wall_at_x(2.0);
        let pos = v.walk("a", [3.0, 0.0, 0.0], &[wall]).unwrap();
        // Half-extent 0.3 → center cannot enter expanded wall starting at x=2.
        assert!(pos[0] < 2.0 - 0.3 + 1e-4);
        assert!(pos[0] > 1.0);
    }

    #[test]
    fn sweep_translate_reports_hit_normal() {
        let mover = Aabb::from_center([0.0, 0.0, 0.0], [0.5, 0.5, 0.5]).unwrap();
        let wall = Aabb {
            min: [2.0, -1.0, -1.0],
            max: [3.0, 1.0, 1.0],
        };
        let (end, hit) = sweep_translate(mover, [5.0, 0.0, 0.0], &[wall]).unwrap();
        let hit = hit.expect("expected hit");
        assert!(hit.t < 1.0);
        assert!((hit.normal[0] + 1.0).abs() < 1e-5);
        assert!((end[0] - (2.0 - 0.5)).abs() < 1e-4);
    }

    #[test]
    fn ground_throttle_moves_forward() {
        let mut v = ground();
        let p0 = v.position();
        v.step(
            0.25,
            Controls {
                throttle: 1.0,
                lift: 0.0,
            },
            &[],
        )
        .unwrap();
        assert!(v.position()[0] > p0[0]);
        assert_eq!(v.position()[1], p0[1]);
        assert!(v.velocity()[0] > 0.0);
    }

    #[test]
    fn plane_lift_thrust_gravity() {
        let mut v = plane();
        // Build horizontal speed with thrust, then observe lift vs gravity.
        for _ in 0..40 {
            v.step(
                0.05,
                Controls {
                    throttle: 1.0,
                    lift: 0.0,
                },
                &[],
            )
            .unwrap();
        }
        assert!(v.velocity()[0] > 1.0);
        let y_after_speed = v.position()[1];

        // With speed, lift_coeff * v_h² can exceed weight; climb or fall slower than freefall.
        let mut freefall = plane();
        for _ in 0..40 {
            freefall.step(0.05, Controls::default(), &[]).unwrap();
        }
        assert!(
            y_after_speed > freefall.position()[1],
            "powered plane should lose less altitude than freefall"
        );

        // Explicit lift demand raises vertical acceleration.
        let mut lifter = plane();
        lifter
            .step(
                0.1,
                Controls {
                    throttle: 0.0,
                    lift: 1.0,
                },
                &[],
            )
            .unwrap();
        assert!(lifter.velocity()[1] > -9.81 * 0.1);
    }

    #[test]
    fn mode_guards_and_param_errors() {
        assert!(Vehicle::new(
            Kind::Ground,
            [0.0, 0.0, 0.0],
            Params {
                mass: 0.0,
                ..Params::default()
            }
        )
        .is_err());
        let mut v = ground();
        assert_eq!(v.board("", "pilot").unwrap_err(), "empty crew");
        assert!(v
            .board("a", "missing")
            .unwrap_err()
            .contains("unknown seat"));
        v.board("a", "pilot").unwrap();
        assert!(v
            .disembark("a", [2.0, 0.5, 0.0], &[])
            .unwrap_err()
            .contains("not riding"));
        assert!(v
            .walk("a", [0.1, 0.0, 0.0], &[])
            .unwrap_err()
            .contains("not walking"));
        assert_eq!(
            v.step(
                0.1,
                Controls {
                    throttle: 2.0,
                    lift: 0.0
                },
                &[]
            )
            .unwrap_err(),
            "throttle must be finite and in [-1, 1]"
        );
    }

    #[test]
    fn crew_consistency_across_modes() {
        let mut v = ground();
        v.add_seat("gunner", [0.0, 0.5, 1.0]).unwrap();
        v.add_crew("b", [0.2, 0.5, 1.0], [0.3, 0.9, 0.3]).unwrap();

        v.board("a", "pilot").unwrap();
        v.board("b", "gunner").unwrap();
        assert_eq!(v.occupant("pilot").unwrap(), Some("a"));
        assert_eq!(v.occupant("gunner").unwrap(), Some("b"));

        step_until_ride(&mut v, "a");
        step_until_ride(&mut v, "b");

        // Move hull; both riders stay on their seats.
        v.step(
            0.2,
            Controls {
                throttle: 0.5,
                lift: 0.0,
            },
            &[],
        )
        .unwrap();
        let p = v.position();
        assert_eq!(v.crew_position("a").unwrap(), [p[0], p[1] + 0.5, p[2]]);
        assert_eq!(
            v.crew_position("b").unwrap(),
            [p[0], p[1] + 0.5, p[2] + 1.0]
        );

        v.disembark("a", [p[0] + 2.0, 0.5, p[2]], &[]).unwrap();
        for _ in 0..20 {
            v.step(0.05, Controls::default(), &[]).unwrap();
        }
        assert_eq!(v.mode("a").unwrap(), Mode::Walk);
        assert_eq!(v.mode("b").unwrap(), Mode::Ride);
        assert_eq!(v.occupant("pilot").unwrap(), None);
        assert_eq!(v.occupant("gunner").unwrap(), Some("b"));
    }

    #[test]
    fn obstruction_on_last_step_keeps_the_seat_reserved() {
        let mut v = ground();
        let fence = Aabb {
            min: [0.45, -1., -1.],
            max: [0.55, 2., 1.],
        };
        v.board("a", "pilot").unwrap();
        v.step(0.5, Controls::default(), &[fence]).unwrap();
        assert_eq!(v.mode("a").unwrap(), Mode::Board);
        assert!(v.crew_position("a").unwrap()[0] > 0.8);
        v.step(0.5, Controls::default(), &[]).unwrap();
        assert_eq!(v.mode("a").unwrap(), Mode::Ride);
        v.disembark("a", [1., 0.5, 0.], &[]).unwrap();
        v.step(0.5, Controls::default(), &[fence]).unwrap();
        assert_eq!(v.mode("a").unwrap(), Mode::Disembark);
        assert_eq!(v.occupant("pilot").unwrap(), Some("a"));
        v.step(0.5, Controls::default(), &[]).unwrap();
        assert_eq!(v.mode("a").unwrap(), Mode::Walk);
    }

    #[test]
    fn protruding_passenger_blocks_the_whole_convoy_and_can_back_out() {
        let mut v = ground();
        v.set_hull_half([0.5, 0.4, 0.6]).unwrap();
        v.add_seat("side", [0., 0.5, 1.]).unwrap();
        v.add_crew("b", [1., 0.5, 1.], [0.3, 0.9, 0.3]).unwrap();
        v.board("a", "pilot").unwrap();
        v.board("b", "side").unwrap();
        step_until_ride(&mut v, "a");
        let beam = Aabb {
            min: [1., 1., 0.9],
            max: [2., 2., 1.4],
        };
        let drive = Controls {
            throttle: 1.,
            lift: 0.,
        };
        v.step(0.5, drive, &[beam]).unwrap();
        assert!((v.position()[0] - 0.7).abs() < 1e-5);
        for id in ["a", "b"] {
            assert_eq!(v.crew_position(id).unwrap()[0], v.position()[0]);
        }
        v.step(
            0.1,
            Controls {
                throttle: -1.,
                lift: 0.,
            },
            &[beam],
        )
        .unwrap();
        assert!(v.position()[0] < 0.6);
        v.step(0.5, drive, &[wall_at_x(2.)]).unwrap();
        assert!((v.position()[0] - 1.5).abs() < 1e-5);
    }
}
