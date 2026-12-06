# Create a game

The project tools use Node.js 22+, Rust stable, the `wasm32-unknown-unknown` target and wasm-bindgen CLI 0.2.108. Chromium is needed for automated previews. A running game only needs the files in its web export.

```sh
rustup target add wasm32-unknown-unknown --toolchain stable
cargo +stable install wasm-bindgen-cli --version 0.2.108 --locked
npm ci --prefix tools
node tools/cli.mjs new ../my-game
node tools/cli.mjs run ../my-game
```

Open the loopback URL printed by `run`. Edit the objects and camera in `scene.json` and the rules in `src/logic.rs`. Run `node tools/cli.mjs test ../my-game` for project Rust tests. Rebuild after an edit, then reload the browser. Use `build` for export and `serve` to serve an existing export on a free port. A port can be passed after the project directory. The exported `dist/` works on a static HTTP server. Serve WASM as `application/wasm`. WebGPU requires localhost or HTTPS.

The generated project's Cargo manifest references this SDK's core crate by relative path. Keep the checkout alongside the project or update that dependency when moving it. Set `WASM_BINDGEN` if the pinned executable is outside PATH. Set `CARGO_TARGET_DIR` to share compilation artifacts across projects.

For a desktop window running your own game logic, run `node tools/cli.mjs native ../my-game`. For a 960×540 offscreen PNG after one fixed tick, use `node tools/cli.mjs native ../my-game --capture first.png` with a new output filename. MCP `game_native_capture` returns the PNG, backend and a fresh path under captures/. This checks the native scene renderer without opening a window. The generated Cargo host lives under the project build cache. Desktop platform coverage is listed in [platforms](../docs/platforms.md).

## Import art

For procedural models, import a self-contained `.forma` recipe using the same CLI or MCP `asset_import`. Install the external Forma executable on the authoring machine and set `FORMA` if it is outside PATH. MCP can return a studio PNG with `preview: true`. The game uses the cooked GLB. See the [setup, example and measurements](../docs/forma.md).

Keep original files and their dependencies under the project's `sources/` directory to make the authoring project portable.

```sh
node tools/cli.mjs import ../my-game ../my-game/sources/robot.gltf robot
node tools/cli.mjs import ../my-game ../my-game/sources/vehicle.blend vehicle
```

Use `"shape":"mesh","asset":"assets/robot.glb"` on a scene entity. GLB and glTF 2.0 imports bake buffers and referenced images into a portable GLB. glTF sidecar paths are relative to the model's directory. Blender import runs background Blender with script auto-execution disabled, exports GLB, and records linked dependencies. Set `BLENDER` to an executable for a non-standard installation. The renderer supports ordinary embedded PNG/JPEG textures. Meshopt-compressed streams require prior decompression.

Commit `.engine-imports/` with project sources. Each record stores dependency and output SHA-256 digests. Building checks for changes and refreshes affected assets. The previous successful export stays available if game validation, Rust compilation, Blender, or asset installation fails. Browser deployment only needs `dist/`.

## Author through MCP

Point a local MCP stdio client at Node with an absolute CLI and project directory. The folder must exist and can be empty.

```json
{
  "mcpServers": {
    "game": {
      "command": "node",
      "args": ["/absolute/path/to/engine-sdk/tools/cli.mjs", "mcp", "/absolute/path/to/my-game"]
    }
  }
}
```

1. Use `project_new` on an empty folder, then `project_info` to list the source files.
2. Use `read_file` and `write_file` to edit scene objects and Rust behavior. Use `asset_import` to cook a model. Source edits and captures are relative to the project.
3. Run `game_test` and `game_build`. Rebuild after source edits. Rust game initialization validates the exported scene, and referenced scene assets must exist.
4. Start a browser with `game_run` (optional `renderer: "webgl2"`, width and height). It loads the latest export paused. `game_input` accepts an action object, e.g. `{"actions":{"x":1,"interact":true}}`. Movement persists, interact and restart pulse. Advance with `game_step`, e.g. `{"ticks":10}`. Inspect the HUD, transforms, backend and tick with `game_inspect`.
5. `game_capture` returns a PNG with the HUD and can save it to `captures/name.png`. `game_stop` closes the browser. EOF also cleans up the session.

The development tools execute the project's Rust build scripts and tests with the current user's permissions. Configure the project root to a trusted checkout. Set `CHROME_PATH` for a non-standard Chrome installation.

## Repeat a playthrough

```sh
node tools/cli.mjs build examples/puzzle
node tools/cli.mjs play examples/puzzle tools/puzzle-replay.json /tmp/puzzle-result.png
```

Each replay entry specifies `ticks` and `input`. The process emits JSON containing final state, renderer backend and browser errors. Compare the game tick, entities and HUD in automated tests. Use screenshots to inspect labels and placement.

```sh
npm test --prefix tools
node tools/agent-e2e.mjs
```

The first command includes a real Blender source and external texture reimport test when `BLENDER` is set. The second creates an independent external project and a custom glTF over MCP, adds a typed component, edits its Rust rule, verifies a stale revision is rejected and builds through the job API. It launches WebGL 2, moves the custom mesh onto a sensor, checks that the door opened, captures a PNG and triggers a transition into a second scene that unloads the first asset.

## Review and undo an agent edit

The CLI accepts the same JSON arguments as MCP. From the SDK root, use
`node tools/cli.mjs scene DIR inspect '{"id":"player"}'` to get one entity and its document revision.
Use `expanded:true` to look up a compiled ID. Edit the source document that owns the property.

1. Pass the batch below to `scene_apply` (CLI `scene DIR apply JSON`) with `dryRun:true`. Review changes and proposedRevision. Validation includes scene composition. Build and gameplay checks remain separate.
2. Repeat without dryRun using the same expectedRevision. Save the returned checkpoint. On conflict inspect again.
3. Use `game_revision` (CLI `scene DIR status` for disk only). Rebuild if buildStatus is stale. Restart game_run if sessionStatus is stale. game_capture returns PNG first and revision metadata second. Unknown means no recorded revision.
4. Call `scene_undo` (CLI `scene DIR undo JSON`) with `{"checkpoint":"..."}`. It restores the original bytes only if the current file matches the committed revision. Its returned checkpoint can redo the edit. Local checkpoints live under .engine-cache/undo until removed. They cover one scene document and exclude asset files.

Matching compares tracked project inputs (scene, project JSON and schemas, Cargo.toml, src, sources, assets, scenes, prefabs). SDK changes, external dependencies, tool versions, manual dist edits and runtime state are outside this check. Session metadata refers to the export at launch. Hashing reads project files on demand. Avoid simultaneous external file writes during edits and builds.

Run `python3 qa/agent-forma.py` with Forma, Chrome and the Web toolchain to reproduce the full MCP exercise.

## Scene transactions, resources and jobs

Use `scene_schema` to discover built-in fields and project components. Optionally declare project components in `components.schema.json`, a map from component name to JSON Schema (draft-07). Undeclared components can carry arbitrary JSON. `scene_inspect` returns scene JSON and a SHA-256 revision. `scene_apply` validates the entire batch, checks the expected revision and saves atomically. Inside one batch you can add, patch and remove entities or replace a top-level section such as camera, lighting, HUD, gravity or navigation. A root navigation link can refer to a platform inside an instance using its expanded entity ID (for example, `elevator/deck`).

```json
{
  "path": "scene.json",
  "expectedRevision": "<sha256 from scene_inspect>",
  "operations": [
    {"op":"add","entity":{"id":"goal","position":[0,0,-3],"shape":"sphere"}},
    {"op":"patch","id":"player","values":{"color":[1,0.5,0.2,1]}}
  ]
}
```

On revision conflict, inspect the latest scene and reapply the intended edit. `game_scene` switches to another exported scene under `scenes/`; asset paths in each scene resolve relative to that scene. `game_inspect` returns the engine frame and available renderer counters. Standard MCP `resources/list` and `resources/read` expose source text and `engine://schema/scene`.

Long operations can use `job_start` with `operation` set to `build`, `test` or `import`. Poll `job_status` with the returned job ID and cursor for incremental logs. `job_cancel` terminates a running job. Terminal states are succeeded, failed and cancelled. Each server retains the last 16 jobs and 64 Ki characters of output per job. Closing the server stops outstanding work.


## Mesh cooking and LOD

The offline importer welds vertices with identical attributes and reorders indices for the GPU vertex cache and fetch order. UV splits, hard normals, colors, skin weights and joint indices participate in welding. It preserves triangle ordering for models with alpha-blended materials. The stages use glTF Transform and meshoptimizer. [glTF Transform weld](https://gltf-transform.dev/modules/functions/functions/weld) · [meshoptimizer encoder and simplifier](https://github.com/zeux/meshoptimizer/tree/master/js)

```sh
node tools/cli.mjs import ../my-game ../my-game/sources/cliff.gltf cliff --lod 0.5
```

This produces `assets/cliff.glb` and `assets/cliff.lod1.glb`. Set the distance in world units for an automatic per-instance switch on web and native.

```json
{"id":"cliff","shape":"mesh","asset":"assets/cliff.glb","lod":{"asset":"assets/cliff.lod1.glb","distance":25,"hysteresis":0.1}}
```

The player starts with the selected visible tier. In this example, a receding object switches beyond 27.5 units and an approaching object switches below 22.5. Distance uses the entity's world origin and camera eye. During a web fetch, the previous mesh stays visible. The host releases it after the last visible instance stops using it. Crossing a threshold can briefly allocate both models, including their textures. Different instances at different distances may need both models at the same time. Loading is serial in the browser and synchronous in the native player. The geometry switch is discrete. For very large objects choose an origin and threshold that fit their silhouettes.

`node tools/lod-e2e.mjs` checks the startup request, both hysteresis directions, visible fallback during an artificially delayed request, shared assets, triangle counts, released GPU buffers and centre/background pixels on WebGPU and WebGL 2.

The ratio requests a triangle count subject to an error limit of 0.5% and locked borders. Small or seam-heavy geometry can retain most triangles. The optional LOD path currently supports rigid opaque geometry. The full-detail path handles skins and clips.

Each import receipt records counts before and after cooking. `dist/asset-report.json` lists exported mesh, triangle, texture and animation counts plus geometry byte estimates for the current renderer's 72-byte vertex and 16/32-bit index buffers. Texture allocation, mipmaps and driver overhead require device-level measurement. The build rejects non-triangle meshes, morph targets, excessive skin joints, unsupported texture coordinates, unavailable image formats and unsupported required extensions. Unused material features are listed as warnings. Source art remains available for future importers.

The optional project-root `ui.json` describes custom HUD panels, progress meters, buttons and bindings. Edit it through CLI project files or MCP `write_file`. Reading and writing UI does not require a separate editor. [UI format and runtime actions](../docs/ui.md)

## Prefabs and nested scenes

Use `instances` to place reusable documents from `prefabs/` or `scenes/`. `node tools/cli.mjs compose DIR [scene.json]` prints the exact entities the runtime will receive. Both web build and native launch compile scene composition. MCP `scene_inspect` accepts `expanded:true`. See [Authoring, overrides and runtime spawning](../docs/prefabs.md).

## Procedural trees

Use the dependency-free generator during asset preparation.

```js
import {generateTree} from './vegetation.mjs'
const tree = generateTree({species:'broadleaf', height:7, seed:42})
```

Choose `palm` or `broadleaf`, a nominal height of 1–100 metres and an unsigned
32-bit seed. Coordinates are local, with Y up and the root at the origin.
Turn each stem into a tapered cylinder between `from` and `to` with radii
`base` and `tip`. Palm blades supply XYZ positions and triangle indices.
Broadleaf clusters give a centre (`center`), radius, rotation in radians and
an `outer` flag for distinguishing outer foliage from core leaves. The game
chooses materials, placement, collisions and LOD. Cache the resulting meshes
or export them with the scene. No per-frame generation is required.

## Flat room layout

Run `node tools/cli.mjs layout plan.json` or pass the same object to MCP
`room_layout`. Use metres on XZ. Bounds constrain the actor centre. Fixed
obstacles may extend through the wall. Each item tries its ordered candidates.
The solver backtracks when a placement overlaps another footprint or breaks
connectivity from the first point. For validation supply one candidate per item.

```json
{"bounds":[0,0,5,4],"radius":0.21,"points":[{"id":"entry","at":[0,2]},{"id":"exit","at":[5,2]}],"fixed":[],"items":[{"id":"desk","half":[0.6,0.4],"candidates":[[2,2],[3,1]]}]}
```

Check ok before using placed or paths. Rejections include up to 24 examples.
The default limit is 500 placement attempts. A limit failure is inconclusive.
Paths use axis-aligned segments and conservative rectangular clearance around
obstacles. Existing fixed objects are trusted. This does not test stairs,
moving doors, headroom, furniture interiors or interactions. Replay the paths
in the consuming game. For plain single-scene GLBs use furnish(basePath,spec,
floorY) from furnish.mjs with file instead of half per item. It measures each
model and returns report and GLB bytes without modifying the input files.

For automatic positions give every item a rule instead of candidates.
`{"type":"free"}` searches a grid nearest the room centre. Add near with a
fixed or earlier object ID to prefer its neighbourhood. For example,
`{"type":"along","near":"desk","side":"south","fraction":0.25,"gap":0.17,"access":"chair-entry","seatHeight":0.5}`
places a seat along the positive Z edge facing the desk. North reverses Z.
Fraction runs along X. Access adds a required approach outside the footprint.
Optional actors such as `[{"start":"entry","seat":"chair"}]` trigger simultaneous
route rehearsal and rejection on conflicts, including during transfer to the
seat. This is a deterministic offline check of discs, not network arbitration
or skeletal collision detection. It searches placements, without scheduling
waits or testing arbitrary rotations.

### Run the same route in a native host

Pass `{"renderer":"native"}` to CLI route or set renderer to native in MCP
game_route. This compiles the project as a native game, cooks its current
scene and advances one persistent Rust runtime at 60 Hz. No browser build
or desktop window is required. State checks, movement, support probes,
controller hits, input commands and camera overrides use the same route
format. Captures render the requested scene checkpoints offscreen.
The report includes backend, dimensions and project source revision.

This path supports one scene. It rejects district switches, UI captures
and browser tracing. It does not exercise window events, audio, browser
storage or actual frame pacing. Rendering a checkpoint initializes its
own renderer, so capture duration is unsuitable for performance comparisons.

```sh
node tools/cli.mjs route GAME steps.json '{"renderer":"native"}'
node tools/cli.mjs build GAME
python3 qa/native-route-parity.py GAME steps.json OUTPUT
```

The comparison needs Pillow and Chrome. It checks that the browser export
matches the native project sources, compares arrival ticks, support counts
and positions, and saves paired PNGs. The default checks allow 1 mm at
waypoints and a mean absolute difference of 1 per RGB channel on a 0–255
scale. Peak pixel differences are reported separately. A failing route
returns nonzero even if both hosts detect the same obstacle. Inspect
comparison.json for the first mismatched waypoint and both failure reports.

### Check a route in a fresh browser

Build the project first. Run `node tools/cli.mjs route DIR steps.json` or pass
the same array as `steps` to MCP `game_route`. The existing interactive session
stays open. Each step sets fresh input and advances the specified number of
60 Hz ticks. Checks read the resulting game state by exact property path,
including array indices written as strings. Adapt paths to `game_inspect`.

```json
[
  {"ticks":30,"input":{"x":1},"capture":true},
  {"ticks":1,"checks":[{"path":["tick"],"min":31}]}
]
```

Use inclusive numeric bounds or JSON `equals`. A missing property fails even
when expecting null. Checks run at step boundaries. The first failed checkpoint,
browser errors, requested screenshots and final frame are reported under
`captures/route-*/` with the replay and revision status. CLI exits nonzero on
failure. Check revision status separately before accepting evidence from an
older export. Replay requires the same export and initial game conditions.

### Edit linked scenes together

Use MCP `scene_batch` or `scene DIR batch JSON`. Supply an `edits` array of
existing scene or prefab paths, each with its own `expectedRevision` and
`operations` as in scene_apply. Set top-level `dryRun:true` for the grouped
diff. All project scenes and prefabs are composed against the proposed files
under cooperative edit locks. Use the returned checkpoint with scene_undo
for the group, including restoration of original formatting.

Writes replace individual files. Readers outside the locks can see intermediate
versions. Ordinary write failures trigger rollback. After a process crash,
check for abandoned .edit-lock directories and the saved group record under
.engine-cache/undo before recovery. Undo refuses to overwrite unrelated edits.

### Inspect route timing

Rebuild the export to enable timeline.json in route reports. Interactive hosts
can pass trace:true or open ?trace=1 and call engine.traceReport(). Times are
milliseconds. The ring keeps the last 4096 completed spans plus the longest
observed main-thread span. Network waits overlap main work. Render submission
measures CPU time. WebGL2 timer queries report asynchronous GPU durations when supported. WebGPU requests timestamp-query only during tracing. When available,
gpuTiming.samples includes shadowMs and forwardMs. The total ms spans both
passes, which may overlap. A missing shadow pass has null duration. Each
sample retains its original frame, tick and district when known. Eight
readback slots and a 1024-sample history bound storage. Check skipped,
pending, invalid and dropped before interpreting a short route. A missing
timer gives null. GPU timestamps exclude presentation and browser UI. The final model list gives tracked
buffer and texture bytes once per model, current entity references and explicit
pins. Resource numbers are session-local. This covers only instrumented stages.

### Scene compilation cache

Build results include a compilation entry for each exported scene with its
transitive scene dependencies and a reuse flag. The local .engine-cache/scenes
cache skips flattening unchanged scene graphs. Changes to shared schemas or
compiler sources invalidate all entries. Model cooking, copying export files
and validating the Rust constructor remain separate steps.

### District routes and memory

See [districts](../docs/districts.md). A route step may enter a district before
advancing and may select an entity by ID before resolving a check path.
Pass an optional JSON options object after the route file (or top-level MCP
arguments) for renderer, width, height and trace. Use trace=false for a control
run. The report records browser, canvas size and backend. memory.json records
tracked model bytes and references before movement and at step boundaries.
Unowned models are investigation candidates. Cache retention can be intentional.
Worker hosts may pass a timeline as the fifth pageWorker argument and frame,
tick and resource metadata as the third prepare argument.

Route screenshots hide overlays by default. Set includeUI:true on a step to inspect the HUD or pause menu. Standalone game_capture keeps the interface visible.

## Stacked floors

Run `node tools/cli.mjs layout qa/fixtures/two-floors.json` or send
[the same input](../qa/fixtures/two-floors.json) to MCP `building_layout`.
Each floor has a unique ID, elevation y and flat room inputs. Use floor/point
for start and landing references. The planner places furniture separately on
each floor, then connects reachable waypoints through explicit bidirectional
stairs or ramps. Overlapping XZ positions alone never join two floors.

Lengths are in metres. maxGrade is vertical rise divided by horizontal run.
Each straight flight has equal steps. Use an intermediate landing floor to
turn. Width and overhead clearance come from the author. Reserve the flight
footprint and any floor openings as obstacles where needed. This planner
checks the supplied dimensions and landing access. Verify actual mesh
clearance, collision and moving actors in the runtime.

Paths contain XYZ samples, length and ordered connector IDs. Stair samples
follow a continuous support ramp. The solver chooses the shortest sum among
the generated floor paths and connectors. Each floor must connect its own
waypoints. For an unreachable flat layout, opensRoute lists individual
obstacles whose removal restores access. An empty list can mean multiple
obstructions. No objects are removed by the planner.

### Walk a planned path in the game

Copy a building_layout result's `paths[i].path` into a game_route step.
The same JSON array works with `node tools/cli.mjs route GAME steps.json`.

```json
[{"ticks":400,"walk":{"actor":"player","pivotY":0.7,"radius":0.055,
  "vertical":0.32,"physics":true,"path":[[-1,0,-0.5],[0,0,-0.5],[6.4,3,-0.5],[7.4,3,-0.5]]}}]
```

Start at the first point. The game must map X/Z input to world axes and
expose the actor position. The runner steers through ordinary controls at
each fixed tick and stops on arrival. Do not combine walk and input in one
step. ticks limits the duration. Checks run on arrival. Reverse a copy of
the path for a return trip.

Subtract pivotY from the entity origin to locate its feet. radius is the
horizontal tracking tolerance in metres, independent of the collision
radius. Allow for one tick of travel. vertical bounds the difference from
the interpolated support height. Account for tread height and the leading
edge of the collider lifting the actor before its centre crosses a step.
A path within tolerance can still pass over a short gap. Set
`walk.requireFloor` to true to probe walkable support at the starting pose
and after each fixed tick, including arrival. The report counts successful
probes in floorChecks. no_floor means the downward character shape cast
found no walkable support within the controller separation margin.
floor_unavailable means the export lacks the API, physics or a supported
root kinematic actor. Rebuild older exports before enabling this check.

Rust games can call `World::character_on_floor(id)`. In the browser use
`engine.characterOnFloor(id)`. Both use the current collider pose, collision
groups and slope limit, ignore sensors and distinguish unavailable from
false. Only fixed tick boundaries are sampled. Leave this option off for
intentional airborne movement.

The report records reached waypoints, local ticks, feet and maximum errors.
The first deviation, missing actor, timeout or 60 ticks without measurable
progress stops the route with a screenshot. Optional physics records
controller sweeps and returns up to 16 hits from the failing tick. Floor
contacts may also appear. Recording costs time, so leave it off for timing
comparisons. The overlay is removed before capture.

Reproduce the [flight results](../qa/results/engine-2026-12-06/flight/)
with a fresh GAME directory.

```sh
node tools/stairwell-e2e.mjs --flight GAME
node tools/walk-acceptance.mjs GAME OUTPUT
node tools/support-acceptance.mjs ANOTHER_EMPTY_GAME OUTPUT
```

### Spatial scene edits

Use `scene_inspect` with `{"expanded":true,"near":"east/cup","limit":10}` to
rank nearby authored bounds. Optionally restrict hits with
`"area":{"min":[9,0,-2],"max":[12,2,2]}` in world XYZ. A possible support or
overlap is a geometric hint. Check movement in the running game.

Operations for scene_apply and scene_batch include the following examples.

```json
[
  {"op":"repeat","id":"west","ids":["east"],"step":[10,0,0]},
  {"op":"override","id":"east","entity":"table","values":{"color":[1,0,0,1]}},
  {"op":"revert","id":"east","entity":"table"}
]
```

Inside the prefab document use
`{"op":"onTop","id":"cup","anchor":"table","offset":[1,0,0]}`
for an upright box support, or `relative` for a world-axis offset between
root origins. Revert clears all overrides for that local entity.

For a read-only placement proposal pass this to scene_inspect or CLI scene inspect.

```json
{"expanded":true,"placement":{"ids":["west/seat","west/back"],"floor":"floor","reserved":[{"min":[-0.4,0,-2],"max":[0.4,2,3]}],"step":0.1,"radius":3,"gap":0.05}}
```

The nearest valid grid translation moves all listed parts together in world
XZ. Include every moving part. The floor must be an axis-aligned root box.
Reserved boxes keep paths clear. Other authored bounds count as obstacles.
A failed search means no fit on this grid within the radius.

Set `placement.edit` to true and use `expanded:true` to request a ready
edit. Include every descendant of each moving root. The proposal translates
each root once and converts world positions into local overrides for nested,
rotated and scaled instances. Shared prefab files stay unchanged. A null edit
means either no fit or no movement needed. Check `found` to distinguish them.

Preview the returned `edit` with `scene_apply` and `dryRun:true`, then submit
the same edit without dryRun. Keep the returned `requirePlacement` field.
The revision covers the target file. Both preview and commit also check the
proposed location against current composed geometry, including other edits
in a scene_batch. An unrelated prefab change can pass if the location still
fits. External writers can still race this check. Replay the route in
the game to verify physics. See [the CLI and MCP example](cafe-acceptance.mjs).

To locate obstacles along a planned walk, pass the following to scene_inspect.

```json
{"expanded":true,"route":{"actor":"player","targets":[[2,0.5,2],[2,0.5,5]],"margin":0.05}}
```

The sweep starts at the centre of the actor's authored world bounds. Each
target is another centre in metres. Results give the first intersected
segment (zero based), distance travelled and centre at contact for each
object. Horizontal margin widens the sweep. Touching the floor is allowed.
Pass the same route inside placement to keep all segments free when moving
furniture. Set `placement.clearRoute:true` to reject stationary blockers
anywhere along the route. Their IDs appear in `blockers`. Without this option
the route constrains only the moved group. Bounds include decorative geometry and omit animation and custom
physics shapes. Verify actual movement with game_route.

For cross-target physics replays, opt in with `features = ["deterministic-physics"]`
on the game's engine-core dependency and rebuild both targets. This enables
Rapier enhanced determinism and physics even with default features disabled.
It can change trajectories and computational cost. Keep the same settings
for replay producers and consumers. Check your own scenes against the
[paired route examples](../qa/results/engine-2026-12-06/native-route/README.md).

### Check rendered distances

CLI route and MCP game_route accept `distances` on browser steps. For example,
this Switchpost step checks the right hand against the other actor's origin.

```json
[{"ticks":3,"distances":[{"from":{"entity":"ada","node":9,"offset":[0,-0.2,0]},"to":{"entity":"lev"},"min":7,"max":8}]}]
```

Each endpoint uses a glTF node index or the entity transform when omitted.
Offsets are local XYZ before scaling. At the end of the step, the report records
both world positions and their Euclidean distance in metres. Supply at least
one inclusive bound. Missing points fail the check and trigger a capture.
Split the route into steps to check several moments. Native routes currently
reject this check. For browser previews and routes select `webgpu` to require
that backend, `webgl2` to request WebGL2 or `auto` for automatic selection.

### Compare two route runs

Pass the relative `report` paths from two game_route calls to MCP
`game_compare` as `before` and `after`. Optionally include the `changes`
array from scene_apply. The equivalent CLI command is

```sh
node tools/cli.mjs compare PROJECT captures/route-A/report.json captures/route-B/report.json
```

Open the returned HTML under the project's captures directory. It embeds
the frames and supplied change list. Check the replay warning and revisions.
Frames pair only when both step index and simulation tick match. Missing
frames stay visible as gaps. The supplied changes are caller annotations.
The report can contain private scene data and stays outside the web export.
Run `node tools/cli.mjs serve PROJECT` to play the latest export locally.

### Packing animated rigid parts

Use `node tools/cli.mjs pack-rigid source.glb packed.glb` or the MCP tool
`asset_pack_rigid` with project-relative `path` and `output`. The destination
must be new. Compare both files before choosing which one to import.

The converter makes each mesh node a joint, retains its animation channels,
and combines compatible triangle primitives. Equivalent materials may share
one name. Keep the original for editing, material overrides and attachment
metadata. This is an opt-in runtime derivative for a fixed outfit.

Use a self-contained GLB with one scene, at most 64 rigid mesh nodes, normals,
positive uniform scales and opaque or masked triangles. Existing skins, morphs,
extensions, blended surfaces and cubic scale curves are unsupported. The
output marks the mesh for per-joint shadow bounds in compatible renderers.

For upright human-scale characters run these commands from the engine root.
The comparison uses a fixed camera, both shadow settings, two views, three
times per named clip and five populations of identical actors.

```sh
node qa/rigid-outfit.mjs "$DIST" source.glb packed.glb gl.json webgl2
node qa/rigid-outfit.mjs "$DIST" source.glb packed.glb gpu.json webgpu
node qa/rigid-summary.mjs gl.json gpu.json
```

Inspect pixel differences and the intended population. Repeated rigid actors
can share draws across instances. A packed skin can cost more at high counts.
The reported submission time includes JavaScript serialization and statistics
readback. It is not a GPU timer. The summary checks inputs and triangle counts
and reports differences without silently accepting a visual tolerance.
