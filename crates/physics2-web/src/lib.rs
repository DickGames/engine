//! Safe C/WASM ABI wrapper over `mauri_2d::physics::Physics`.
//!
//! Worlds and bodies are stored in `thread_local!` indexed tables with monotonic
//! non-zero `u32` IDs so disposed worlds and removed bodies are never aliased.
//! Structured results are written into reusable scratch buffers read via
//! `physics_f32_ptr`/`physics_f32_len` and `physics_u32_ptr`/`physics_u32_len`.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};

use mauri_2d::physics::prelude::{ColliderBuilder, RigidBodyBuilder, RigidBodyHandle, Vector};
use mauri_2d::physics::Physics;

pub const OK: i32 = 0;
pub const ERR_INVALID_WORLD: i32 = -1;
pub const ERR_INVALID_BODY: i32 = -2;
pub const ERR_INVALID_ARG: i32 = -3;
pub const ERR_OVERFLOW: i32 = -4;

pub const KIND_FIXED: u32 = 0;
pub const KIND_DYNAMIC: u32 = 1;

pub const DEBUG_STRIDE_F32: usize = 7;

#[derive(Clone, Copy, Debug)]
enum BodyShape {
    Box { width: f32, height: f32 },
    Ball { radius: f32 },
}

#[derive(Clone, Copy, Debug)]
struct BodyEntry {
    handle: RigidBodyHandle,
    shape: BodyShape,
    sensor: bool,
}

struct WorldEntry {
    physics: Physics,
    next_body_id: u32,
    bodies: BTreeMap<u32, BodyEntry>,
    handle_to_id: HashMap<RigidBodyHandle, u32>,
}

impl WorldEntry {
    fn new(gravity_y: f32) -> Self {
        Self {
            physics: Physics::new(gravity_y),
            next_body_id: 1,
            bodies: BTreeMap::new(),
            handle_to_id: HashMap::new(),
        }
    }
}

struct WorldStore {
    next_world_id: u32,
    worlds: BTreeMap<u32, WorldEntry>,
    out_f32: Vec<f32>,
    out_u32: Vec<u32>,
    last_error: i32,
}

impl Default for WorldStore {
    fn default() -> Self {
        Self {
            next_world_id: 1,
            worlds: BTreeMap::new(),
            out_f32: Vec::new(),
            out_u32: Vec::new(),
            last_error: OK,
        }
    }
}

thread_local! {
    static WORLDS: RefCell<WorldStore> = RefCell::new(WorldStore::default());
}

fn write_pairs(
    world: &WorldEntry,
    pairs: Vec<(RigidBodyHandle, RigidBodyHandle)>,
    out: &mut Vec<u32>,
) -> i32 {
    out.clear();
    let mut mapped: Vec<(u32, u32)> = pairs
        .into_iter()
        .filter_map(|(h1, h2)| {
            let a = *world.handle_to_id.get(&h1)?;
            let b = *world.handle_to_id.get(&h2)?;
            Some(if a <= b { (a, b) } else { (b, a) })
        })
        .collect();
    mapped.sort_unstable();
    mapped.dedup();
    out.reserve(mapped.len() * 2);
    for (a, b) in &mapped {
        out.push(*a);
        out.push(*b);
    }
    mapped.len() as i32
}

/// Last error code produced by a failed ABI call (`0` on success).
#[no_mangle]
pub extern "C" fn physics_last_error() -> i32 {
    WORLDS.with(|cell| cell.borrow().last_error)
}

/// Pointer to the `f32` scratch output buffer.
#[no_mangle]
pub extern "C" fn physics_f32_ptr() -> *const f32 {
    WORLDS.with(|cell| cell.borrow().out_f32.as_ptr())
}

/// Element count of the `f32` scratch output buffer.
#[no_mangle]
pub extern "C" fn physics_f32_len() -> u32 {
    WORLDS.with(|cell| cell.borrow().out_f32.len() as u32)
}

/// Pointer to the `u32` scratch output buffer.
#[no_mangle]
pub extern "C" fn physics_u32_ptr() -> *const u32 {
    WORLDS.with(|cell| cell.borrow().out_u32.as_ptr())
}

/// Element count of the `u32` scratch output buffer.
#[no_mangle]
pub extern "C" fn physics_u32_len() -> u32 {
    WORLDS.with(|cell| cell.borrow().out_u32.len() as u32)
}

/// Create a new 2D physics world with vertical gravity `gravity_y`.
/// Returns a non-zero world ID, or `0` on error.
#[no_mangle]
pub extern "C" fn physics_world_new(gravity_y: f32) -> u32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        if !gravity_y.is_finite() {
            store.last_error = ERR_INVALID_ARG;
            return 0;
        }
        let id = store.next_world_id;
        let Some(next) = id.checked_add(1) else {
            store.last_error = ERR_OVERFLOW;
            return 0;
        };
        store.next_world_id = next;
        store.worlds.insert(id, WorldEntry::new(gravity_y));
        store.last_error = OK;
        id
    })
}

/// Dispose an existing world and release all its bodies, colliders, and joints.
#[no_mangle]
pub extern "C" fn physics_world_dispose(world_id: u32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        if store.worlds.remove(&world_id).is_some() {
            store.last_error = OK;
            OK
        } else {
            store.last_error = ERR_INVALID_WORLD;
            ERR_INVALID_WORLD
        }
    })
}

/// Add a body (`kind`: `0` = fixed, `1` = dynamic).
/// Uses a ball collider when `radius > 0`, otherwise a cuboid of full size `width x height`.
/// Returns a non-zero body ID, or `0` on error.
#[no_mangle]
pub extern "C" fn physics_add_body(
    world_id: u32,
    kind: u32,
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    radius: f32,
    sensor: u32,
    ccd: u32,
) -> u32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        if !x.is_finite() || !y.is_finite() || !radius.is_finite() || radius < 0.0 {
            store.last_error = ERR_INVALID_ARG;
            return 0;
        }
        let (shape, mut collider) = if radius > 0.0 {
            (BodyShape::Ball { radius }, ColliderBuilder::ball(radius))
        } else if width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0 {
            (
                BodyShape::Box { width, height },
                ColliderBuilder::cuboid(width * 0.5, height * 0.5),
            )
        } else {
            store.last_error = ERR_INVALID_ARG;
            return 0;
        };

        let mut body = match kind {
            KIND_FIXED => RigidBodyBuilder::fixed(),
            KIND_DYNAMIC => RigidBodyBuilder::dynamic(),
            _ => {
                store.last_error = ERR_INVALID_ARG;
                return 0;
            }
        };
        body = body.translation(Vector::new(x, y));
        if ccd != 0 {
            body = body.ccd_enabled(true);
        }
        let is_sensor = sensor != 0;
        if is_sensor {
            collider = collider.sensor(true);
        }

        let Some(world) = store.worlds.get_mut(&world_id) else {
            store.last_error = ERR_INVALID_WORLD;
            return 0;
        };
        let id = world.next_body_id;
        let Some(next) = id.checked_add(1) else {
            store.last_error = ERR_OVERFLOW;
            return 0;
        };
        world.next_body_id = next;

        let handle = world.physics.add(body, collider);
        world.bodies.insert(
            id,
            BodyEntry {
                handle,
                shape,
                sensor: is_sensor,
            },
        );
        world.handle_to_id.insert(handle, id);
        store.last_error = OK;
        id
    })
}

/// Remove a body and its attached colliders and joints.
#[no_mangle]
pub extern "C" fn physics_remove_body(world_id: u32, body_id: u32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        let Some(world) = store.worlds.get_mut(&world_id) else {
            store.last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        let Some(entry) = world.bodies.remove(&body_id) else {
            store.last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        world.handle_to_id.remove(&entry.handle);
        world.physics.remove(entry.handle);
        store.last_error = OK;
        OK
    })
}

/// Advance the world by `dt` seconds (`dt == 0` is a no-op; negative or non-finite fails).
#[no_mangle]
pub extern "C" fn physics_step(world_id: u32, dt: f32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        if !dt.is_finite() || dt < 0.0 {
            store.last_error = ERR_INVALID_ARG;
            return ERR_INVALID_ARG;
        }
        let Some(world) = store.worlds.get_mut(&world_id) else {
            store.last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        if dt > 0.0 {
            world.physics.step(dt);
        }
        store.last_error = OK;
        OK
    })
}

/// Write `[x, y]` of `body_id` into the `f32` scratch buffer.
#[no_mangle]
pub extern "C" fn physics_position(world_id: u32, body_id: u32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        let WorldStore {
            worlds,
            out_f32,
            last_error,
            ..
        } = &mut *store;
        let Some(world) = worlds.get(&world_id) else {
            *last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        let Some(entry) = world.bodies.get(&body_id) else {
            *last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        let Some(pos) = world.physics.position(entry.handle) else {
            *last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        out_f32.clear();
        out_f32.extend_from_slice(&pos);
        *last_error = OK;
        OK
    })
}

/// Write `[vx, vy]` of `body_id` into the `f32` scratch buffer.
#[no_mangle]
pub extern "C" fn physics_velocity(world_id: u32, body_id: u32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        let WorldStore {
            worlds,
            out_f32,
            last_error,
            ..
        } = &mut *store;
        let Some(world) = worlds.get(&world_id) else {
            *last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        let Some(entry) = world.bodies.get(&body_id) else {
            *last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        let Some(vel) = world.physics.velocity(entry.handle) else {
            *last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        out_f32.clear();
        out_f32.extend_from_slice(&vel);
        *last_error = OK;
        OK
    })
}

/// Apply linear impulse `[ix, iy]` to `body_id`, waking it up.
#[no_mangle]
pub extern "C" fn physics_impulse(world_id: u32, body_id: u32, ix: f32, iy: f32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        if !ix.is_finite() || !iy.is_finite() {
            store.last_error = ERR_INVALID_ARG;
            return ERR_INVALID_ARG;
        }
        let Some(world) = store.worlds.get_mut(&world_id) else {
            store.last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        let Some(entry) = world.bodies.get(&body_id).copied() else {
            store.last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        if world.physics.apply_impulse(entry.handle, [ix, iy]) {
            store.last_error = OK;
            OK
        } else {
            store.last_error = ERR_INVALID_BODY;
            ERR_INVALID_BODY
        }
    })
}

/// Return `1` if `body_id` is sleeping, `0` if awake, or a negative error code.
#[no_mangle]
pub extern "C" fn physics_is_sleeping(world_id: u32, body_id: u32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        let Some(world) = store.worlds.get(&world_id) else {
            store.last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        let Some(entry) = world.bodies.get(&body_id) else {
            store.last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        let Some(body) = world.physics.bodies.get(entry.handle) else {
            store.last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        let sleeping = i32::from(body.is_sleeping());
        store.last_error = OK;
        sleeping
    })
}

/// Write active solid contact body ID pairs into the `u32` scratch buffer (`2 * count` items).
/// Returns the pair count, or a negative error code.
#[no_mangle]
pub extern "C" fn physics_contacts(world_id: u32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        let WorldStore {
            worlds,
            out_u32,
            last_error,
            ..
        } = &mut *store;
        let Some(world) = worlds.get(&world_id) else {
            *last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        let pairs = world.physics.contacts();
        let count = write_pairs(world, pairs, out_u32);
        *last_error = OK;
        count
    })
}

/// Write active sensor intersection body ID pairs into the `u32` scratch buffer (`2 * count` items).
/// Returns the pair count, or a negative error code.
#[no_mangle]
pub extern "C" fn physics_sensors(world_id: u32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        let WorldStore {
            worlds,
            out_u32,
            last_error,
            ..
        } = &mut *store;
        let Some(world) = worlds.get(&world_id) else {
            *last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        let pairs = world.physics.sensors();
        let count = write_pairs(world, pairs, out_u32);
        *last_error = OK;
        count
    })
}

/// Connect two distinct bodies with a revolute joint at local anchors `[ax, ay]` and `[bx, by]`.
#[no_mangle]
pub extern "C" fn physics_joint(
    world_id: u32,
    body_a: u32,
    body_b: u32,
    ax: f32,
    ay: f32,
    bx: f32,
    by: f32,
) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        if body_a == body_b
            || !ax.is_finite()
            || !ay.is_finite()
            || !bx.is_finite()
            || !by.is_finite()
        {
            store.last_error = ERR_INVALID_ARG;
            return ERR_INVALID_ARG;
        }
        let Some(world) = store.worlds.get_mut(&world_id) else {
            store.last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        let (Some(a), Some(b)) = (
            world.bodies.get(&body_a).copied(),
            world.bodies.get(&body_b).copied(),
        ) else {
            store.last_error = ERR_INVALID_BODY;
            return ERR_INVALID_BODY;
        };
        world
            .physics
            .revolute_joint(a.handle, b.handle, [ax, ay], [bx, by]);
        store.last_error = OK;
        OK
    })
}

/// Populate `out_u32` with body IDs and `out_f32` with `7` floats per body:
/// `[x, y, width, height, radius, angle, sensor]`.
/// Returns the body count, or a negative error code.
#[no_mangle]
pub extern "C" fn physics_debug(world_id: u32) -> i32 {
    WORLDS.with(|cell| {
        let mut store = cell.borrow_mut();
        let WorldStore {
            worlds,
            out_u32,
            out_f32,
            last_error,
            ..
        } = &mut *store;
        let Some(world) = worlds.get(&world_id) else {
            *last_error = ERR_INVALID_WORLD;
            return ERR_INVALID_WORLD;
        };
        out_u32.clear();
        out_f32.clear();
        out_u32.reserve(world.bodies.len());
        out_f32.reserve(world.bodies.len() * DEBUG_STRIDE_F32);
        for (&id, entry) in &world.bodies {
            let Some(body) = world.physics.bodies.get(entry.handle) else {
                continue;
            };
            let t = body.translation();
            let angle = body.rotation().angle();
            let (width, height, radius) = match entry.shape {
                BodyShape::Box { width, height } => (width, height, 0.0),
                BodyShape::Ball { radius } => (radius * 2.0, radius * 2.0, radius),
            };
            out_u32.push(id);
            out_f32.extend_from_slice(&[
                t.x,
                t.y,
                width,
                height,
                radius,
                angle,
                if entry.sensor { 1.0 } else { 0.0 },
            ]);
        }
        *last_error = OK;
        out_u32.len() as i32
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use mauri_2d::DT;

    fn read_f32() -> Vec<f32> {
        WORLDS.with(|cell| cell.borrow().out_f32.clone())
    }

    fn read_u32() -> Vec<u32> {
        WORLDS.with(|cell| cell.borrow().out_u32.clone())
    }

    fn has_pair(flat: &[u32], a: u32, b: u32) -> bool {
        flat.chunks_exact(2)
            .any(|p| (p[0] == a && p[1] == b) || (p[0] == b && p[1] == a))
    }

    #[test]
    fn lifecycle_and_error_handling() {
        assert_eq!(physics_world_new(f32::NAN), 0);
        assert_eq!(physics_last_error(), ERR_INVALID_ARG);

        let w = physics_world_new(9.81);
        assert!(w > 0);

        assert_eq!(physics_add_body(w, 99, 0.0, 0.0, 1.0, 1.0, 0.0, 0, 0), 0);
        assert_eq!(physics_last_error(), ERR_INVALID_ARG);
        assert_eq!(
            physics_add_body(w, KIND_DYNAMIC, 0.0, 0.0, 0.0, 1.0, 0.0, 0, 0),
            0
        );
        assert_eq!(
            physics_add_body(w, KIND_DYNAMIC, 0.0, 0.0, 1.0, 1.0, -1.0, 0, 0),
            0
        );
        assert_eq!(physics_step(w, -0.1), ERR_INVALID_ARG);
        assert_eq!(physics_step(w, f32::NAN), ERR_INVALID_ARG);
        assert_eq!(physics_step(w, 0.0), OK);

        assert_eq!(physics_position(w, 999), ERR_INVALID_BODY);
        assert_eq!(physics_velocity(w, 999), ERR_INVALID_BODY);
        assert_eq!(physics_impulse(w, 999, 1.0, 0.0), ERR_INVALID_BODY);
        assert_eq!(physics_remove_body(w, 999), ERR_INVALID_BODY);

        assert_eq!(physics_world_dispose(w), OK);
        assert_eq!(physics_world_dispose(w), ERR_INVALID_WORLD);
        assert_eq!(physics_step(w, DT), ERR_INVALID_WORLD);
        assert_eq!(physics_contacts(w), ERR_INVALID_WORLD);
        assert_eq!(physics_debug(w), ERR_INVALID_WORLD);
    }

    #[test]
    fn shapes_contact_and_debug_snapshot() {
        let w = physics_world_new(9.81);
        let floor = physics_add_body(w, KIND_FIXED, 0.0, 10.0, 20.0, 1.0, 0.0, 0, 0);
        let ball = physics_add_body(w, KIND_DYNAMIC, 0.0, 5.0, 0.0, 0.0, 0.5, 0, 0);
        assert!(floor > 0 && ball > 0);

        for _ in 0..180 {
            assert_eq!(physics_step(w, DT), OK);
        }

        assert_eq!(physics_position(w, ball), OK);
        let pos = read_f32();
        assert!(
            (pos[1] - 9.0).abs() < 0.05,
            "expected rest near y=9, got {pos:?}"
        );

        let n_contacts = physics_contacts(w);
        assert!(n_contacts >= 1);
        assert!(has_pair(&read_u32(), floor, ball));

        let n_debug = physics_debug(w);
        assert_eq!(n_debug, 2);
        let ids = read_u32();
        let data = read_f32();
        assert_eq!(ids, vec![floor, ball]);
        assert_eq!(data.len(), 2 * DEBUG_STRIDE_F32);
        // floor box
        assert_eq!(data[2], 20.0);
        assert_eq!(data[3], 1.0);
        assert_eq!(data[4], 0.0);
        assert_eq!(data[6], 0.0);
        // ball circle
        assert_eq!(data[DEBUG_STRIDE_F32 + 2], 1.0);
        assert_eq!(data[DEBUG_STRIDE_F32 + 3], 1.0);
        assert_eq!(data[DEBUG_STRIDE_F32 + 4], 0.5);
        assert_eq!(data[DEBUG_STRIDE_F32 + 6], 0.0);

        assert_eq!(physics_world_dispose(w), OK);
    }

    #[test]
    fn sensor_overlap_without_blocking() {
        let w = physics_world_new(0.0);
        let gate = physics_add_body(w, KIND_FIXED, 2.0, 0.0, 1.0, 1.0, 0.0, 1, 0);
        let mover = physics_add_body(w, KIND_DYNAMIC, 0.0, 0.0, 0.0, 0.0, 0.25, 0, 0);
        assert_eq!(physics_impulse(w, mover, 4.0, 0.0), OK);

        let mut saw_sensor = false;
        for _ in 0..60 {
            assert_eq!(physics_step(w, DT), OK);
            assert_eq!(physics_contacts(w), 0);
            if physics_sensors(w) > 0 && has_pair(&read_u32(), gate, mover) {
                saw_sensor = true;
            }
        }
        assert!(saw_sensor);
        assert_eq!(physics_position(w, mover), OK);
        assert!(read_f32()[0] > 3.0);
        assert_eq!(physics_sensors(w), 0);

        assert_eq!(physics_world_dispose(w), OK);
    }

    #[test]
    fn ccd_prevents_tunneling() {
        let w = physics_world_new(0.0);
        let _wall = physics_add_body(w, KIND_FIXED, 2.0, 0.0, 0.1, 10.0, 0.0, 0, 0);
        let bullet = physics_add_body(w, KIND_DYNAMIC, 0.0, 0.0, 0.0, 0.0, 0.1, 0, 1);
        assert_eq!(physics_impulse(w, bullet, 100.0, 0.0), OK);

        for _ in 0..10 {
            assert_eq!(physics_step(w, DT), OK);
        }
        assert_eq!(physics_position(w, bullet), OK);
        let pos = read_f32();
        assert!(
            pos[0] < 2.0,
            "CCD bullet should not tunnel past wall, got {pos:?}"
        );

        assert_eq!(physics_world_dispose(w), OK);
    }

    #[test]
    fn resting_body_sleeps_and_wakes_on_impulse() {
        let w = physics_world_new(9.81);
        let _floor = physics_add_body(w, KIND_FIXED, 0.0, 2.0, 20.0, 1.0, 0.0, 0, 0);
        let box_id = physics_add_body(w, KIND_DYNAMIC, 0.0, 0.5, 1.0, 1.0, 0.0, 0, 0);

        for _ in 0..300 {
            assert_eq!(physics_step(w, DT), OK);
        }
        assert_eq!(physics_is_sleeping(w, box_id), 1);

        assert_eq!(physics_impulse(w, box_id, 5.0, 0.0), OK);
        assert_eq!(physics_is_sleeping(w, box_id), 0);
        assert_eq!(physics_step(w, DT), OK);
        assert_eq!(physics_velocity(w, box_id), OK);
        assert!(read_f32()[0] > 0.0);

        assert_eq!(physics_world_dispose(w), OK);
    }

    #[test]
    fn joint_and_remove() {
        let w = physics_world_new(9.81);
        let pivot = physics_add_body(w, KIND_FIXED, 0.0, 0.0, 0.0, 0.0, 0.1, 1, 0);
        let bob = physics_add_body(w, KIND_DYNAMIC, 2.0, 0.0, 0.0, 0.0, 0.25, 0, 0);
        assert_eq!(
            physics_joint(w, pivot, pivot, 0.0, 0.0, 0.0, 0.0),
            ERR_INVALID_ARG
        );
        assert_eq!(physics_joint(w, pivot, bob, 0.0, 0.0, -2.0, 0.0), OK);

        for _ in 0..60 {
            assert_eq!(physics_step(w, DT), OK);
        }
        assert_eq!(physics_position(w, bob), OK);
        let pos = read_f32();
        let dist = (pos[0].powi(2) + pos[1].powi(2)).sqrt();
        assert!(pos[1] > 0.5, "bob should swing downward (+y), got {pos:?}");
        assert!((dist - 2.0).abs() < 0.1, "expected radius ~2, got {dist}");

        assert_eq!(physics_remove_body(w, bob), OK);
        assert_eq!(physics_remove_body(w, bob), ERR_INVALID_BODY);
        assert_eq!(physics_position(w, bob), ERR_INVALID_BODY);
        assert_eq!(physics_step(w, DT), OK);

        assert_eq!(physics_world_dispose(w), OK);
    }
}
