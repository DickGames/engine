# engine-core

A headless, fixed-step Rust runtime. A project links its own game crate, assets and scene. The browser and native viewer can run that same logic. The examples contain standalone Cargo projects.

## Write a rule

Implement `GameLogic` on a `Default` type in your game. `start` initializes a new scene instance. `fixed_update` receives action axes, the interaction edge and contact events once per simulation tick (60 Hz). Use `World::spawn`, `remove`, `position`, `set_position`, `set_rotation`, `components_mut` and the HUD fields to implement rules. An `EntityKey` expires when that object is removed or its scene restarts.

```rust
use engine_core::{Contact, GameLogic, Input, World, DT};

#[derive(Default)]
pub struct MyGame;
impl GameLogic for MyGame {
    fn fixed_update(&mut self, world: &mut World, input: Input, _: &[Contact]) {
        if let Some([x, y, z]) = world.position("player") {
            world.set_position("player", [x + input.x * 4.0 * DT, y, z]);
        }
    }
}
engine_core::export_game!(MyGame);
```

The macro exposes the browser ABI on wasm32. Set a wasm32 target dependency on the version of `wasm-bindgen` pinned by the blank template. Native clients use `Runtime::<MyGame>::from_json`. Call `step(seconds, input)` for wall-clock driving and `step_fixed(input)` for tests/replays. `frame_json()` returns authoritative simulation state. `render_frame_json()` interpolates changed local poses through their parent transforms. It returns the exact current pose after a manual fixed step.

## Scene and ownership

Scene version 1 stores cameras, lighting, authored entities and HUD text. Entity IDs are unique within the scene. Box/sphere dimensions are full extents in metres, the sphere collision diameter uses its X scale, and rotations are XYZW unit quaternions. Parent transforms are local. A renderer may consume an entity's `asset` path for a mesh. User-defined components are JSON object fields and remain available to the game's typed Rust rules.

The optional `physics` feature supplies fixed, kinematic and dynamic Rapier bodies, sensors, primitive and compound colliders, restitution, velocity and raycasts. By default a mesh body uses a box of its declared dimensions. For explicit physical geometry set `body.colliders` to a nonempty array of local box, sphere and Y-capsule parts. Place physical bodies at scene roots and parent visual details beneath them. At each tick physics produces contacts and dynamic poses, then game code handles those events. `World::stats()` reports live engine entities, bodies and colliders. Those counts describe engine ownership, not allocator capacity or process memory.

`Runtime::replace_scene(source)` validates and initializes the new scene before replacing the active one. A failed replacement retains the previous state. `reset()` reconstructs the current stage. Game logic may emit `load_scene` with a project-relative asset path; the platform host loads the JSON and calls `replace_scene`. `examples/puzzle` uses this to move between two levels.

## Regression checks

From the SDK checkout:

```sh
cargo test -p engine-core -p engine-games
cargo check -p engine-core --no-default-features
```

The tests drive both puzzle stages and win/lose paths in the arcade, check interpolation against authoritative state, and exercise physics ownership through ten scene resets.

## Character movement and collision queries

With the physics feature, `world.move_character(id, displacement)` sweeps the kinematic entity's own collider through the scene, slides along solid obstacles and updates its pose by the unobstructed displacement. It returns the applied translation, grounded flag and number of collision hits. The displacement is in metres per call. A controller typically multiplies a desired velocity by `DT` in `fixed_update`. Gravity, jump, animation and gameplay-specific input are chosen by the game. The helper excludes its own body and sensors, uses Rapier's default slope/snap settings and does not apply pushing impulses to dynamic bodies. A sensor can separately raise ordinary contact events. `raycast(origin, direction, max_distance)` returns the nearest solid entity and distance; it refreshes the query index if bodies changed since the previous physics step. Character sweeps include every part of a compound. All parts share the root sensor and material settings. Contacts and ray hits identify the owning entity. [Compound geometry and dimensions](../../docs/api.md)

### Collision layers

Each body has 32 membership bits in `collision_layers` and 32 accepted bits in `collision_mask`. Set both on the root body to filter physical contacts, sensors and character sweeps across all collider parts. Two bodies interact when each body's membership overlaps the other body's mask. Omitting either field defaults it to all bits. A zero membership or mask excludes the body from these interactions.

For example, give a character membership `1` and mask `6`, walls membership `2` and mask `1`, and pickup sensors membership `4` and mask `1`. The character stops at walls and raises contact events at pickups. To aim only at pickups, use the same filtering rule for the query:

```rust
use engine_core::{RayFilter, World};

fn target_pickup(world: &mut World) -> Option<(&str, f32)> {
    let filter = RayFilter { layers: 1, mask: 4, include_sensors: true, exclude: Some("player") };
    world.raycast_filtered([0., 1., 0.], [0., 0., 1.], 8., filter)
}
```

### Cast or overlap a shape

Use a `ColliderPart` to describe a query box, sphere or Y-capsule. Its `position` and XYZW `rotation` are in world space. The same `RayFilter` applies to rays, sweeps and overlaps. All queries refresh the spatial index after a body moves.

- `world.cast_shape(&part, direction, max_distance, filter)` sweeps with constant orientation along a normalized direction. A hit reports the nearest entity, metres travelled, and the obstacle's contact point and outward normal in world coordinates. Initial penetration counts as a zero-distance hit. Use an overlap to enumerate every collider at the starting pose.
- `world.overlap_shape(&part, filter)` tests exact intersection, including gaps in compound targets. The result contains unique entity IDs sorted lexicographically. Invalid part poses or dimensions return an empty result; an invalid cast direction or range returns `None`.

[Shape query regression tests](../../crates/core/tests/shape_queries.rs)

## Headless load suite

```sh
BENCH_MACHINE="your model" cargo run --release -p engine-core --example headless_bench > headless.json
```

The suite alternates spread rows and three-layer stacks with 48 or 192 dynamic cube bodies against a static floor. Each run captures 121 fixed-step durations, the first-step spike, subsequent p50/p95/p99, contact starts and owned resources after teardown. Additional ten-cycle workloads exercise the public spawn and remove operations on 256 and 4,096 entities per cycle. The report includes raw microseconds and test parameters. Measurements describe the headless host and its build profile. For an example from the development Mac see [headless-m3-pro.json](../../qa/results/headless-m3-pro.json).

## Query authored components

A rule can pass a slice of `Component` selectors to `World::query`. Each item contains a scene-scoped `EntityKey` and a shared reference to the matching entity. The iterator scans live entities once, requires every selector to match, and allocates no result list. An empty slice selects all entities. Use `Body`, `Animator`, `Animation`, `Lod` and `Asset` for the corresponding scene fields, or `Custom("health")` for a key in the authored component map. A custom key with a null value still matches.

```rust
use engine_core::{Component, World};

fn update_enemy_count(world: &mut World) {
    let count = world.query(&[Component::Animator, Component::Custom("enemy")]).count();
    world.hud.message = format!("{count} animated enemies");
}
```

The shared borrow ends when iteration finishes. A rule can copy a matching handle and resolve it later with `world.entity(key)`. Removing the object, restarting or replacing the scene invalidates the old handle.

## Shared game data

A root level can declare immutable data for its game logic. For example, a patrol configuration can be authored in the scene as follows.

```json
{"version":1,"resources":{"patrol":{"version":2,"data":{"route":"tower","speed":1.5}}}}
```

Read the value with `world.read_resource::<Patrol>("patrol", 2)?`, where `Patrol` implements `serde::Deserialize`, or borrow the version and JSON value with `world.resource("patrol")`. Check the resource once when setting up a subsystem if it is used every tick. The scene and world share one resource table. Level replacement selects the next level's table. Keys are authored names independent of entity IDs, asset paths and prefab instance names. Prefabs and nested scenes can refer to the root's keys in their game-defined components. Define the table on the level that is run.

Optionally provide `resources.schema.json` at the project root. It maps a resource key to a draft-07 JSON Schema for its entire `{version,data}` record. Staging validates declared resources before emitting the compiled scene. For keys without a project schema the standard resource envelope is checked. The Rust accessor rejects missing keys, version mismatches and data incompatible with the requested type.
