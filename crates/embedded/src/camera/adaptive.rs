use super::{
    building_selection, in_footprint, BuildingZone, CameraCollision, WallMode, WallSelection,
};
use crate::orbit::{Framing, Orbit};
use glam::Vec3;

/// Settings for an outdoor or interior orbit. Distances are in scene units,
/// angles are in radians. Set ceiling_probe to zero to leave overhead sections alone.
pub struct OrbitProfile {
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
}

pub struct OrbitFrame {
    pub orbit: Orbit,
    pub walls: WallSelection,
    pub distance: f32,
    pub pitch: f32,
    pub lens_clear: bool,
    pub visible_landmarks: usize,
}

/// State for one tracked subject. Reset after a teleport or a camera-mode change.
#[derive(Default)]
pub struct AdaptiveOrbit {
    range: Option<f32>,
    last: Option<(f32, f32)>,
}

impl AdaptiveOrbit {
    pub fn reset(&mut self) {
        *self = Self::default();
    }

    /// Reposition a third-person camera at the requested yaw. Evaluate whole
    /// authored cutaways, solid geometry and subject framing as one decision.
    pub fn resolve(
        &mut self,
        collision: &CameraCollision,
        request: OrbitRequest<'_>,
        profile: OrbitProfile,
    ) -> OrbitFrame {
        let dt = request.dt.clamp(0., 0.1);
        let range = self.range.get_or_insert(profile.max_distance);
        *range = approach(*range, profile.max_distance, 14., dt);
        let length = request.framing.distance.min(*range).max(0.001);
        let comfort = length.min(profile.comfort_distance);
        let pivot = request.feet + Vec3::Y * request.framing.height;
        // Enclose all four corners of the perspective near plane plus clearance.
        let radius = (request.near
            * (1.
                + (1. + request.aspect.powi(2))
                    * (request.framing.vertical_fov / 2.).tan().powi(2))
            .sqrt()
            + 0.04)
            .max(0.14);
        let query = Query {
            collision,
            request,
            length,
            comfort,
            pivot,
            radius,
        };
        let mut best = query.shot(0., length, profile.ceiling_probe);
        if !query.comfortable(&best.frame) {
            for lift in [profile.pitch_lift * 0.5, profile.pitch_lift] {
                let shot = query.shot(lift, length, profile.ceiling_probe);
                if shot.score > best.score {
                    best = shot;
                }
                if query.comfortable(&best.frame) {
                    break;
                }
            }
        }

        if let Some((lift, distance)) = self.last {
            let eased_lift = approach(lift, best.lift, 10., dt);
            let eased_distance =
                approach(distance, best.frame.distance, 12., dt).min(best.frame.distance);
            if (eased_lift - best.lift).abs() > 0.001
                || best.frame.distance - eased_distance > 0.005
            {
                let step = query.shot(eased_lift, eased_distance, profile.ceiling_probe);
                if step.frame.lens_clear
                    && step.score.0 >= best.score.0
                    && step.frame.distance + 0.25 >= eased_distance
                {
                    best = step;
                }
            }
        }
        self.last = Some((best.lift, best.frame.distance));
        best.frame
    }
}

fn approach(from: f32, to: f32, speed: f32, dt: f32) -> f32 {
    to + (from - to) * (-speed * dt).exp()
}

struct Query<'a> {
    collision: &'a CameraCollision,
    request: OrbitRequest<'a>,
    length: f32,
    comfort: f32,
    pivot: Vec3,
    radius: f32,
}

struct Shot {
    lift: f32,
    // Prioritize the major landmarks, then consider usable distance.
    score: (usize, u32),
    frame: OrbitFrame,
}

impl Query<'_> {
    fn comfortable(&self, frame: &OrbitFrame) -> bool {
        frame.visible_landmarks == self.request.landmarks.len()
            && frame.distance >= self.comfort - 0.005
    }

    fn shot(&self, lift: f32, distance: f32, ceiling_probe: f32) -> Shot {
        let r = &self.request;
        let mut framing = r.framing;
        framing.pitch = (framing.pitch + lift).min(80_f32.to_radians());
        framing.distance = self.length;
        let preferred = framing.orbit(r.feet, r.yaw, r.aspect, r.near, r.far);
        let cut = self.select_sections(&preferred, ceiling_probe);
        let geometry = || {
            self.collision
                .meshes
                .values()
                .chain(
                    self.collision
                        .interiors
                        .values()
                        .filter(|_| self.collision.indoor),
                )
                .chain(self.collision.sections.values().flat_map(|sections| {
                    sections
                        .iter()
                        .filter(|&(&id, _)| !cut.hides(id))
                        .map(|(_, page)| page)
                }))
        };
        let clear = geometry().fold(distance, |limit, page| {
            page.clearance(
                self.pivot.to_array(),
                preferred.backward.to_array(),
                limit,
                self.radius,
            )
        });
        framing.distance = if clear < distance {
            (clear - 0.035).max(0.)
        } else {
            distance
        };
        // A cast can start in contact with a wall and travel out of it. Check
        // the actual resting position, including those initial-overlap cases.
        let orbit = framing.orbit(r.feet, r.yaw, r.aspect, r.near, r.far);
        let clear_lens =
            !geometry().any(|page| page.overlaps_sphere(orbit.eye.to_array(), self.radius));
        let mut visible_landmarks = 0;
        let mut weight = 0;
        if clear_lens {
            for (index, &point) in r.landmarks.iter().enumerate() {
                let p = orbit.view.project_point3(point);
                if (0. ..1.).contains(&p.z)
                    && p.x.abs() < 0.97
                    && p.y.abs() < 0.97
                    && !geometry().any(|page| ray_hits(page, orbit.eye, point))
                {
                    visible_landmarks += 1;
                    weight += r.landmarks.len() - index;
                }
            }
        }
        Shot {
            lift,
            score: (
                weight,
                if clear_lens {
                    (100. * framing.distance.min(self.comfort)).round() as u32
                } else {
                    0
                },
            ),
            frame: OrbitFrame {
                orbit,
                walls: cut,
                distance: framing.distance,
                pitch: framing.pitch,
                lens_clear: clear_lens,
                visible_landmarks,
            },
        }
    }

    fn select_sections(&self, preferred: &Orbit, ceiling_probe: f32) -> WallSelection {
        let r = &self.request;
        if r.walls == WallMode::Full {
            return WallSelection::default();
        }
        let active = r
            .buildings
            .iter()
            .find_map(|&(bounds, ids)| in_footprint(r.feet, bounds, 0.).then_some(ids));
        let mut ids = [0; 12];
        let mut next = 0;
        for (&id, page) in self
            .collision
            .sections
            .values()
            .flat_map(|parts| parts.iter())
        {
            if active.is_some_and(|[_, _, body]| id == body) {
                continue;
            }
            let overhead = ceiling_probe > 0.
                && active.is_some_and(|[first, _, body]| (first..body).contains(&id))
                && page.blocks(self.pivot.to_array(), Vec3::Y.to_array(), ceiling_probe);
            if (overhead
                || r.landmarks
                    .iter()
                    .any(|&point| ray_hits(page, preferred.eye, point)))
                && !ids[..next].contains(&id)
            {
                ids[next] = id;
                next += 1;
                if next == ids.len() {
                    break;
                }
            }
        }
        // Exterior candidates are already confirmed by the subject sight rays.
        building_selection(r.walls, ids, r.buildings, r.feet, |_, _| true)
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
            },
            OrbitProfile {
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
        let empty = frame(&mut state, &scene, WallMode::Full, &[], 1.8);
        scene.insert(
            Some(0),
            Obstacles::build(wall(1.25, 9.).map(|t| (false, t))),
        );
        let blocked = frame(&mut state, &scene, WallMode::Full, &[], 1.8);
        assert!(blocked.distance < 2.8 && blocked.orbit.eye.z < 1.10);
        assert!(blocked.lens_clear && blocked.visible_landmarks == 4);
        scene.evict(0);
        let releasing = frame(&mut state, &scene, WallMode::Full, &[], 1.8);
        assert!(blocked.distance < releasing.distance && releasing.distance < empty.distance);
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
