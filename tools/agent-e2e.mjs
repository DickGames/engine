// Exercise a real agent client against a fresh external project, including an authored Rust rule.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeBinary } from "./fixtures/mauri.mjs";
import { districtRelease } from "../web/districts.mjs";
import { cookGLB } from "./cook.mjs";
import { gridModel } from "./test-model.mjs";
const root = await mkdtemp(join(tmpdir(), "engine-agent-project-"));
const bin = nativeBinary();
const child = spawn(bin, ["mcp", root], {
  stdio: ["pipe", "pipe", "inherit"],
});
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let id = 0;
async function rpc(method, params) {
  child.stdin.write(
    JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n",
  );
  const line = await lines.next();
  assert.equal(line.done, false);
  const res = JSON.parse(line.value);
  assert.equal(res.id, id);
  assert.ok(!res.error, JSON.stringify(res.error));
  return res.result;
}
async function call(name, args = {}) {
  const result = await rpc("tools/call", { name, arguments: args });
  assert.ok(!result.isError, JSON.stringify(result));
  const c = result.content[0];
  if (c.type === "image") return c;
  try {
    return JSON.parse(c.text);
  } catch {
    return c.text;
  }
}
try {
  await rpc("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "standalone author test", version: "1" },
  });
  const names = (await rpc("tools/list", {})).tools.map((t) => t.name);
  assert.ok(names.includes("game_capture"));
  assert.ok(names.includes("building_layout"));
  const floors=JSON.parse(await readFile(new URL("../qa/fixtures/two-floors.json",import.meta.url)));
  const plan=await call("building_layout",floors);
  assert.equal(plan.ok,true);
  assert.deepEqual(plan.paths.at(-1).links,["flight"]);
  await call("project_new");
  assert.ok((await call("project_info")).files.includes("src/logic.rs"));
  const code = await call("read_file", { path: "src/logic.rs" });
  const cargo = await call("read_file", { path: "Cargo.toml" });
  await call("write_file", {
    path: "Cargo.toml",
    content: cargo.replace(
      "default-features = false",
      'features = ["physics"]',
    ),
  });
  const edit = code.replace("_: &[Contact]", "events: &[Contact]").replace(
    'w.set_position("player", p);',
    `w.set_position("player", p);
            if input.x > 0. { w.hud.score += 3; }
            if events.iter().any(|e| e.started && e.other("player") == Some("plate")) {
                w.set_visible("door",false);
                w.hud.message="Door open".into();
            }
            if input.interact && w.get("door").is_some_and(|door| !door.visible) {
                w.emit("load_scene","scenes/finish.json");
            }`,
  );
  assert.notEqual(code, edit);
  await call("write_file", { path: "src/logic.rs", content: edit });
  const resources = await rpc("resources/list", {});
  assert.ok(
    resources.resources.some((r) => r.uri === "engine://project/src/logic.rs"),
  );
  const schema = await rpc("resources/read", { uri: "engine://schema/scene" });
  assert.equal(
    JSON.parse(schema.contents[0].text).scene.properties.version.const,
    1,
  );
  await call("write_file", {
    path: "components.schema.json",
    content: JSON.stringify({ speed: { type: "number", minimum: 0 } }),
  });
  await call("write_file", {
    path: "sources/token.gltf",
    content: JSON.stringify(gridModel(5)),
  });
  const cooked = await call("asset_import", {
    path: "sources/token.gltf",
    name: "token",
  });
  assert.equal(
    cooked.metrics.before.vertices,
    cooked.metrics.after.vertices,
    "Rust import preserves geometry unless lod is set",
  );
  const packedGlb = await readFile(join(root, cooked.asset));
  const { metrics: cookedPipeline } = await cookGLB(packedGlb);
  assert.ok(
    cookedPipeline.before.vertices > cookedPipeline.after.vertices,
    "cook weld reduces duplicate vertices on the same GLB",
  );
  assert.equal(
    cookedPipeline.before.vertices,
    cooked.metrics.after.vertices,
  );
  await call("write_file", {
    path: "scenes/finish.json",
    content: JSON.stringify({
      version: 1,
      hud: { title: "Second level" },
      entities: [{ id: "finish", shape: "sphere" }],
    }),
  });
  const inspected = await call("scene_inspect");
  const applied = await call("scene_apply", {
    expectedRevision: inspected.revision,
    operations: [
      {
        op: "scene",
        values: { hud: { ...inspected.scene.hud, title: "Authored game" } },
      },
      {
        op: "patch",
        id: "player",
        values: {
          components: { speed: 3 },
          shape: "mesh",
          asset: "assets/token.glb",
          scale: [0.24, 0.24, 0.24],
          body: { kind: "kinematic" },
        },
      },
      {
        op: "add",
        entity: {
          id: "plate",
          position: [0.5, 0, 0],
          scale: [0.28, 0.12, 0.28],
          body: { kind: "fixed", sensor: true },
        },
      },
      {
        op: "add",
        entity: { id: "door", position: [1, 0, 0], scale: [0.15, 0.8, 0.7] },
      },
    ],
  });
  const stale = await rpc("tools/call", {
    name: "scene_apply",
    arguments: {
      expectedRevision: inspected.revision,
      operations: [{ op: "remove", id: "player" }],
    },
  });
  assert.ok(stale.isError && /revision conflict/i.test(stale.content[0].text));
  const invalid = await rpc("tools/call", {
    name: "scene_apply",
    arguments: {
      expectedRevision: applied.revision,
      operations: [
        {
          op: "patch",
          id: "player",
          values: { components: { speed: "invalid" } },
        },
      ],
    },
  });
  assert.equal(invalid.isError, true);
  assert.equal((await call("scene_inspect")).revision, applied.revision);
  const area=await call("scene_inspect",{area:{min:[.9,-1,-1],max:[1.1,1,1]}});
  assert.ok(area.matches.some(e=>e.id==="door"));
  const snap=await call("scene_apply",{dryRun:true,expectedRevision:applied.revision,
    operations:[{op:"onTop",id:"player",anchor:"plate"}]});
  assert.ok(snap.changes[0].after.position[1]>0);
  await call("write_file",{path:"districts.json",content:JSON.stringify({
    version:1,id:"sample",revision:1,start:"first",districts:[
      {id:"first",scene:"scene.json",bounds:[-5,-5,5,5],entry:[0,0,0]},
      {id:"second",scene:"scenes/finish.json",bounds:[5,-5,15,5],entry:[10,0,0]},
    ],
  })});
  await call("game_test");
  const job = await call("job_start", { operation: "build" });
  let output = "",
    cursor = 0;
  for (;;) {
    const item = await call("job_status", { job: job.job, cursor });
    output += item.log;
    cursor = item.cursor;
    if (item.state !== "running" && !item.more) {
      assert.equal(item.state, "succeeded", output);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const districts = join(root, "dist", "districts");
  const manifest = JSON.parse(await readFile(join(districts, "manifest.json"), "utf8"));
  const release = await districtRelease(manifest);
  const archived = await readFile(join(districts, "objects", release.manifest));
  assert.equal(archived.length, release.bytes);
  assert.deepEqual(JSON.parse(archived), manifest);
  const route=await call("game_route",{
    renderer:"webgl2",width:640,height:360,
    steps:Array.from({length:10},()=>[
      {district:"first",ticks:1,checks:[{entity:"player",path:["visible"],equals:true}]},
      {district:"second",ticks:1,checks:[{path:["hud","title"],equals:"Second level"}]},
    ]).flat(),
  });
  assert.equal(route.passed,true,JSON.stringify(route.failure));
  assert.equal(route.revision.buildStatus,"matching");
  assert.ok(route.timing.longestMainSpan);
  const memory = JSON.parse(
    await readFile(join(root, route.memory.path), "utf8"),
  );
  assert.ok(memory.before?.assets && memory.after?.assets);
  assert.ok(
    memory.before.assets.some(
      (a) => !a.builtin && a.owners.includes("player"),
    ),
    "route starts with the player mesh resident",
  );
  assert.equal(
    memory.after.assets.filter((a) => !a.builtin).length,
    0,
    "custom assets drop after alternating district transitions",
  );
  assert.deepEqual(
    memory.after.assets.find((a) => a.builtin === "sphere")?.owners,
    ["finish"],
  );
  assert.equal(
    memory.after.instanceCacheCpuCapacityBytes,
    memory.before.instanceCacheCpuCapacityBytes,
  );
  const comparison = route.memory.comparison;
  assert.equal(typeof comparison.modelBytes, "number");
  assert.equal(typeof comparison.unownedCount, "number");
  const failedRoute=await call("game_route",{steps:[
    {ticks:1,checks:[{entity:"missing",path:["visible"],equals:true}]},
  ]});
  assert.equal(failedRoute.failure.missing,true);
  assert.equal((await readFile(join(root,failedRoute.frames[0].path))).subarray(1,4).toString(),"PNG");
  const initial = await call("game_run", {
    renderer: "webgl2",
    width: 640,
    height: 360,
  });
  assert.equal(initial.frame.hud.title, "Authored game");
  await call("game_input", { actions: { x: 1 } });
  const final = await call("game_step", { ticks: 10 });
  assert.equal(final.tick, initial.frame.tick + 10);
  assert.equal(final.hud.score - initial.frame.hud.score, 30);
  assert.deepEqual(final, (await call("game_inspect")).frame);
  const png = await call("game_capture", { path: "captures/game.png" });
  const bytes = await readFile(join(root, "captures/game.png"));
  assert.equal(bytes.subarray(1, 4).toString(), "PNG");
  assert.equal(bytes.length, Buffer.from(png.data, "base64").length);
  assert.equal(final.hud.message, "Door open");
  assert.equal(
    final.entities.some((e) => e.id === "door" && e.visible),
    false,
  );
  await call("game_input", { actions: { interact: true } });
  await call("game_step", { ticks: 1 });
  let transitioned;
  for (let i = 0; i < 100; i++) {
    transitioned = await call("game_inspect");
    if (transitioned.frame.hud.title === "Second level") break;
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.equal(transitioned.frame.hud.title, "Second level");
  assert.equal(transitioned.stats.loadedAssets, 0);
  await call("game_stop");
  console.log(
    JSON.stringify({
      tools: names.length,
      backend: initial.backend,
      ticks: final.tick,
      score: final.hud.score,
      pngBytes: bytes.length,
      cooked: cooked.metrics,
      openedDoor: final.hud.message,
      finalScene: transitioned.frame.hud.title,
      remainingAssets: transitioned.stats.loadedAssets,
    }),
  );
} finally {
  child.stdin.end();
  if (child.exitCode === null) await new Promise((r) => child.once("close", r));
  await rm(root, { recursive: true, force: true });
}
