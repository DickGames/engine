# Runtime packages

Pin every crate consumed from this repository to the same Git revision. The
workspace resolves its internal dependencies through relative paths.

| Package | Entry point and consumer |
|---|---|
| engine-foundation | V3 and environment data shared by lower layers |
| engine-time | DT and FixedClock. Simulation uses seconds and 60 fixed steps per second. The presentation clock caps catch-up at eight steps. |
| engine-physics | BodyInput, Physics, collision::StaticCollision. No world, networking or GPU required. Disable default features for schema types alone. |
| engine-character | MotorInput → Motor::tick → Motion. SurfaceMotor uses a support callback. PhysicsMotor uses a Kinematics implementation. |
| engine-navigation | Navigation and height surfaces. Core owns live agents and sends obstacle bounds. |
| engine-animation | Skeletal animation, transitions, reach and crowd data. GPU support is optional. |
| engine-camera | Orbit, visibility and scene queries. Enable queries for static geometry. |
| engine-interaction | Animated selection and interaction queries |
| engine-streaming | Resource residency and streaming policy |
| engine-persistence | SaveDocument and district state. The host decides when and where to persist. |
| engine-core | Scene, World and HostedScene. Maps entity identifiers to subsystem inputs. |
| engine-embedded | Feature-gated facade for hosts that own the frame loop |
| engine-render, engine-viewer | Presentation and standalone execution |

## Integration

[Create bodies and checkpoint a scene](../crates/physics/tests/scene.rs).
Supply a unique ID, world coordinates in metres and unit XYZW rotations.
Each call to Physics::step advances one tick and appends contact transitions.
A checkpoint captures a complete scene in memory, including constraints and
sleep state. Consume it with restore at a step boundary. Discard handles from
the discarded timeline. DynamicBodyState is a per-body pose and velocity
record. It does not encode scene topology or ownership.

For the surface controller, return None for a blocked axis. Test dynamic
geometry with cast_shape and acquire the support height before accepting the
step. For a moving platform use tick_on_support with displacement of the
rider's contact point and a clearance test. The returned translation already
includes the supported movement. Keep the controller and jump edge across
ticks. See the [tests](../crates/character/src/lib.rs).

Match clients import multiplayer_client::Session from the external
[Multiplayer SDK](arena.md). Core has no transport feature.

## Verification

```sh
cargo test --locked -p engine-physics -p engine-character -p engine-time
cargo check --locked -p engine-core --no-default-features
cargo tree --locked -p engine-physics
cargo test --workspace --all-features --locked
cargo check --locked -p engine-physics --target aarch64-apple-ios-sim
```

The last check requires the simulator target. It only compiles the library.

Use `engine_physics::carry` to compute a mass-aware velocity or impulse. The caller checks reach, permissions and barriers before applying it. `engine_embedded` with feature `walk` exposes `water`, `traversal` and `seating` without graphics. Hosts provide the water level, bed, clearance and obstacle samples. A traversal plan describes desired samples. Sweep each segment against the current scene before moving a body.
