import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  realpath,
  rm,
  symlink,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { importAsset, refreshAssets } from "./assets.mjs";
import { newProject, serve } from "./project.mjs";
import { normalizeInput } from "./preview.mjs";
import { projectPath, run } from "./files.mjs";
import { nativeBinary } from "./fixtures/mauri.mjs";

async function temporary(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "engine-tool-test-")),
  );
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

test("build the bundled template into a separate author project", async (t) => {
  const dir = await temporary(t),
    project = join(dir, "external");
  await newProject(project);
  const manifest = await readFile(join(project, "Cargo.toml"), "utf8");
  assert.match(manifest, /engine-core/);
  assert.ok(
    JSON.parse(await readFile(join(project, "scene.json"), "utf8")).entities,
  );
  await assert.rejects(newProject(project), /empty/);
});

test("import glTF with sidecars and rebuild only when input bytes change", async (t) => {
  const dir = await temporary(t),
    root = join(dir, "project"),
    src = join(root, "sources");
  await mkdir(src, { recursive: true });
  const doc = {
    asset: { version: "2.0" },
    buffers: [{ uri: "p.bin", byteLength: 3 }],
    bufferViews: [{ buffer: 0, byteLength: 3 }],
    images: [{ uri: "texture.png" }],
  };
  await writeFile(join(src, "model.gltf"), JSON.stringify(doc));
  await writeFile(join(src, "p.bin"), Buffer.from([1, 2, 3]));
  await writeFile(join(src, "texture.png"), Buffer.from([137, 80, 78, 71]));
  const imported = await importAsset(root, join(src, "model.gltf"));
  const packed = await readFile(join(root, imported.asset));
  const header = JSON.parse(packed.subarray(20, 20 + packed.readUInt32LE(12)));
  assert.equal(header.images[0].bufferView, 1);
  assert.equal(header.images[0].mimeType, "image/png");
  assert.deepEqual(header.buffers, [{ byteLength: 8 }]);
  assert.equal((await refreshAssets(root)).length, 0);
  await writeFile(join(src, "p.bin"), Buffer.from([9, 2, 3]));
  const [again] = await refreshAssets(root);
  assert.notEqual(again.sha256, imported.sha256);
  await writeFile(join(src, "model.gltf"), "{invalid");
  await assert.rejects(refreshAssets(root));
  assert.ok((await stat(join(root, imported.asset))).size > 0);
});

test("serve static MIME over loopback; reject directory traversal and symlinks", async (t) => {
  const dir = await temporary(t),
    root = join(dir, "www");
  await mkdir(root);
  await writeFile(join(root, "index.html"), "ok");
  await writeFile(join(root, "game.wasm"), "a");
  await writeFile(join(dir, "private.txt"), "secret");
  await symlink(join(dir, "private.txt"), join(root, "leak"));
  await assert.rejects(projectPath(root, "../private.txt"));
  await assert.rejects(projectPath(root, "leak"));
  const host = await serve(root);
  t.after(() => host.stop());
  assert.equal(await (await fetch(host.url)).text(), "ok");
  assert.equal(
    (await fetch(host.url + "/game.wasm")).headers.get("content-type"),
    "application/wasm",
  );
  assert.equal((await fetch(host.url + "/leak")).status, 404);
});

test("bound author input", () => {
  assert.deepEqual(normalizeInput({ interact: true, z: -1 }), {
    x: 0,
    z: -1,
    interact: true,
    restart: false,
  });
  assert.throws(() => normalizeInput({ x: 2 }));
  assert.throws(() => normalizeInput({ x: "1" }));
});

test(
  "Blender source and external texture are tracked and reimported",
  { skip: !process.env.BLENDER },
  async (t) => {
    const dir = await temporary(t),
      src = join(dir, "sources");
    await mkdir(src);
    const script = join(src, "make-fixture.py");
    await writeFile(
      script,
      `
import bpy, sys
from pathlib import Path
root=Path(sys.argv[-1])
image=bpy.data.images.new("Tex", 2, 2)
image.pixels[:]=[1,0,0,1]*4
image.filepath_raw=str(root/"texture.png")
image.file_format="PNG"
image.save()
mat=bpy.data.materials.new("Textured")
mat.use_nodes=True
tex=mat.node_tree.nodes.new("ShaderNodeTexImage")
tex.image=bpy.data.images.load(str(root/"texture.png"), check_existing=False)
mat.node_tree.links.new(tex.outputs["Color"], mat.node_tree.nodes.get("Principled BSDF").inputs["Base Color"])
bpy.data.objects["Cube"].data.materials.clear()
bpy.data.objects["Cube"].data.materials.append(mat)
bpy.ops.wm.save_as_mainfile(filepath=str(root/"cube.blend"))
`,
    );
    await run(
      process.env.BLENDER,
      [
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code",
        "1",
        "--python",
        script,
        "--",
        src,
      ],
      { quiet: true },
    );
    const first = await importAsset(dir, join(src, "cube.blend"));
    const r = JSON.parse(
      await readFile(join(dir, ".engine-imports/cube.json")),
    );
    assert.ok(
      r.dependencies.some((d) => d.path === "sources/texture.png"),
      JSON.stringify(r),
    );
    await writeFile(
      script,
      `
import bpy, sys
from pathlib import Path
root=Path(sys.argv[-1])
image=bpy.data.images.new("Tex",2,2)
image.pixels[:]=[0,1,0,1]*4
image.filepath_raw=str(root/"texture.png")
image.file_format="PNG"
image.save()
`,
    );
    await run(
      process.env.BLENDER,
      [
        "--background",
        "--factory-startup",
        "--disable-autoexec",
        "--python-exit-code",
        "1",
        "--python",
        script,
        "--",
        src,
      ],
      { quiet: true },
    );
    const [second] = await refreshAssets(dir);
    assert.notEqual(second.sha256, first.sha256);
  },
);

test("scene batches validate components, conflict on stale revision and leave files intact", async (t) => {
  const { writeScene, inspectScene, applyScene } = await import("./scenes.mjs");
  const root = await temporary(t);
  await writeFile(
    join(root, "components.schema.json"),
    JSON.stringify({ hitpoints: { type: "integer", minimum: 1 } }),
  );
  const source = {
    version: 1,
    entities: [{ id: "ball", components: { hitpoints: 3 } }],
  };
  const { revision } = await writeScene(root, "scene.json", () => source);
  const patch = (n, expected) =>
    applyScene(root, {
      expectedRevision: expected,
      operations: [
        { op: "patch", id: "ball", values: { components: { hitpoints: n } } },
      ],
    });
  const results = await Promise.allSettled([
    patch(4, revision),
    patch(5, revision),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const current = await inspectScene(root);
  await assert.rejects(patch(6, revision), /Revision conflict/);
  await assert.rejects(patch(0, current.revision), /hitpoints/);
  assert.equal((await inspectScene(root)).revision, current.revision);
});

test("cancel a background job; retain terminal state and log cursor", async (t) => {
  const root = await temporary(t);
  const bin = nativeBinary();
  const created = spawnSync(bin, ["new-rust", root], {
    encoding: "utf8",
    timeout: 60000,
  });
  assert.equal(created.status, 0, created.stderr);
  const child = spawn(bin, ["mcp", root], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  async function call(name, args = {}) {
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: ++id,
        method: "tools/call",
        params: { name, arguments: args },
      }) + "\n",
    );
    const line = await lines.next();
    assert.equal(line.done, false);
    const reply = JSON.parse(line.value);
    assert.equal(reply.id, id);
    assert.ok(!reply.error, JSON.stringify(reply.error));
    assert.ok(!reply.result?.isError, reply.result?.content?.[0]?.text);
    return JSON.parse(reply.result.content[0].text);
  }
  // build stays active long enough to cancel; empty-dir test races completion
  const first = await call("job_start", { operation: "build" });
  await call("job_cancel", { job: first.job });
  let status;
  for (let i = 0; i < 100; i++) {
    status = await call("job_status", { job: first.job });
    if (status.state === "cancelled") break;
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(status.state, "cancelled");
  assert.equal(
    (await call("job_status", { job: first.job, cursor: status.cursor })).log,
    "",
  );
});

test("lossless cook preserves oriented triangles, UV and joint seams, skeleton and clip; rejects unsupported content", async (t) => {
  const { gridModel } = await import("./test-model.mjs"),
    { NodeIO } = await import("@gltf-transform/core");
  const { packModel } = await import("./assets.mjs"),
    { cookGLB, modelInfo } = await import("./cook.mjs");
  const dir = await temporary(t),
    file = join(dir, "rig.gltf");
  const fixture = gridModel(6, { skin: true, seam: true });
  await writeFile(file, JSON.stringify(fixture));
  const src = (await packModel(file)).out;
  const cooked = await cookGLB(src);
  assert.ok(cooked.metrics.after.vertices < cooked.metrics.before.vertices);
  const io = new NodeIO();
  async function content(bytes) {
    const root = (await io.readBinary(bytes)).getRoot();
    const prim = root.listMeshes()[0].listPrimitives()[0];
    const semantics = prim.listSemantics().sort();
    const indices = Array.from(
      prim.getIndices()?.getArray() ||
        Array.from(
          { length: prim.getAttribute("POSITION").getCount() },
          (_, i) => i,
        ),
    );
    const key = (index) =>
      semantics
        .map((s) => prim.getAttribute(s).getElement(index, []).join(","))
        .join("|");
    const triangles = [];
    for (let i = 0; i < indices.length; i += 3) {
      const tri = indices.slice(i, i + 3).map(key);
      triangles.push(
        [0, 1, 2]
          .map((n) => tri.slice(n).concat(tri.slice(0, n)).join(";"))
          .sort()[0],
      );
    }
    const anim = root.listAnimations()[0];
    return {
      triangles: triangles.sort(),
      joints: root
        .listSkins()[0]
        .listJoints()
        .map((n) => n.getName()),
      animation: {
        name: anim.getName(),
        target: anim.listChannels()[0].getTargetNode().getName(),
        path: anim.listChannels()[0].getTargetPath(),
        keys: Array.from(anim.listSamplers()[0].getOutput().getArray()),
      },
    };
  }
  assert.deepEqual(await content(src), await content(cooked.out));
  await assert.rejects(cookGLB(src, { lod: 0.5 }), /rigid opaque/);
  fixture.meshes[0].primitives[0].targets = [{ POSITION: 0 }];
  await writeFile(file, JSON.stringify(fixture));
  assert.throws(() => modelInfo(Buffer.from("bad")), /Invalid GLB/);
  await assert.rejects(
    async () => cookGLB((await packModel(file)).out),
    /Morph/,
  );
});
test("rigid LOD yields fewer triangles, remains separately loadable and is rebuilt if missing", async (t) => {
  const { gridModel } = await import("./test-model.mjs"),
    { modelInfo } = await import("./cook.mjs");
  const dir = await temporary(t),
    file = join(dir, "grid.gltf");
  await writeFile(file, JSON.stringify(gridModel(10)));
  const result = await importAsset(dir, file, "grid", { lod: 0.5 });
  assert.ok(result.metrics.lod.triangles < result.metrics.after.triangles);
  assert.equal(
    modelInfo(await readFile(join(dir, result.lodAsset))).triangles,
    result.metrics.lod.triangles,
  );
  await rm(join(dir, result.lodAsset));
  const [rebuilt] = await refreshAssets(dir);
  assert.equal(rebuilt.lodSha256, result.lodSha256);
  await importAsset(dir, file, "grid");
  await assert.rejects(readFile(join(dir, result.lodAsset)), { code: "ENOENT" });
});

test("nested prefab overrides, body poses, scoped references, assets and rebuild propagation",async t=>{
  const {composeScene}=await import("./compose.mjs");
  const {prepareSceneContent}=await import("./project.mjs");
  const root=await temporary(t);
  const put=async(name,data)=>{await mkdir(dirname(join(root,name)),{recursive:true});await writeFile(join(root,name),JSON.stringify(data));};
  const portal={version:1, entities:[
    {id:"base",position:[1,0,0],scale:[2,1,1],body:{kind:"kinematic",velocity:[1,0,0]},components:{label:"blue",links:[{$entity:"leaf"}]}},
    {id:"leaf",parent:"base",position:[0,1,0],shape:"mesh",asset:"../assets/door.glb",lod:{asset:"../assets/low.glb",distance:12}}
  ]};
  const room={version:1,fragment:true,hud:{title:"Do not shadow owning level"}, instances:[{id:"portal",source:"../prefabs/door.json",position:[2,0,0]}]};
  await put("prefabs/door.json",portal);
  await put("scenes/room.json",room);
  await put("scene.json",{version:1,hud:{title:"L1"},instances:[
    {id:"left",source:"scenes/room.json",position:[4,0,0],rotation:[0,1,0,0],scale:2,overrides:{"portal/base":{components:{label:"red"}}}},
    {id:"right",source:"scenes/room.json"}
  ],spawnables:{door:"prefabs/door.json"}});
  await put("components.schema.json",{links:{type:"array",items:{type:"string"}}});
  const scene=await composeScene(root),[a,leaf,b]=scene.entities;
  assert.equal(scene.hud.title,"L1");
  assert.deepEqual(a.position,[-2,0,0]);
  assert.deepEqual(a.scale,[4,2,2]);
  assert.deepEqual(a.body.velocity,[-1,0,0]);
  assert.deepEqual(a.components,{label:"red",links:["left/portal/leaf"]});
  assert.deepEqual(leaf.position,[0,1,0]);
  assert.equal(leaf.parent,"left/portal/base");
  assert.equal(leaf.asset,"assets/door.glb");
  assert.equal(leaf.lod.asset,"assets/low.glb");
  assert.deepEqual(b.components,{label:"blue",links:["right/portal/leaf"]});
  assert.deepEqual(scene.prefab_library.door[0].components.links,[{$entity:"leaf"}]);
  assert.equal(scene.prefab_library.door[1].asset,"assets/door.glb");
  const roomCompiled=await composeScene(root,"scenes/room.json");
  assert.equal(roomCompiled.entities[1].asset,"../assets/door.glb");
  portal.entities[0].components.label="new default";
  await put("prefabs/door.json",portal);
  const stage=join(root,"cooked");
  assert.deepEqual(await prepareSceneContent(root,stage),["scene.json"]);
  await assert.rejects(stat(join(stage,"scenes/room.json")), {code:"ENOENT"});
  const rebuilt=JSON.parse(await readFile(join(stage,"scene.json"),"utf8"));
  assert.deepEqual(rebuilt.entities.map(e=>e.id),scene.entities.map(e=>e.id));
  assert.equal(rebuilt.entities[0].components.label,"red");
  assert.equal(rebuilt.entities[2].components.label,"new default");
  assert.equal(rebuilt.instances,undefined);
  assert.equal(JSON.parse(await readFile(join(root,"scene.json"),"utf8")).instances.length,2);
});

test("prefab diagnostics catch inclusion cycles, unknown targets and project escapes before editing",async t=>{
  const {composeScene}=await import("./compose.mjs");
  const {writeScene,inspectScene,applyScene}=await import("./scenes.mjs");
  const root=await temporary(t);
  await mkdir(join(root,"prefabs"));
  const plain={version:1,entities:[{id:"leaf"}]};
  const path=join(root,"prefabs/p.json");
  await writeFile(path,JSON.stringify(plain));
  const instance={id:"one",source:"prefabs/p.json"};
  await writeScene(root,"scene.json",()=>({version:1,instances:[instance]}));
  const {revision}=await inspectScene(root);
  async function bad(part,reason){
    await assert.rejects(applyScene(root,{expectedRevision:revision,operations:[{op:"scene",values:{instances:[{...instance,...part}]}}]}),reason);
    assert.equal((await inspectScene(root)).revision,revision);
  }
  await bad({overrides:{unknown:{color:[1,1,1,1]}}},/unknown override/);
  await bad({source:"../external.json"},/leaves project/);
  await bad({overrides:{leaf:{components:{link:{$entity:"nonexistent"}}}}},/missing entity/);
  await bad({overrides:{leaf:{id:"renamed"}}},/override entity ID/);
  await bad({rotation:[0,0,0,0]},/unit quaternion/);
  await assert.rejects(composeScene(root,"scene.json",{version:1,entities:[{id:"one/leaf"}],instances:[instance]}),/duplicate expanded/);
  await writeScene(root,"prefabs/p.json",()=>({version:1,entities:[{id:"leaf",components:{player:{$entity:"/player"}}}]}));
  await assert.rejects(composeScene(root),/missing entity/);
  const linked = await composeScene(root,"scene.json",{version:1,entities:[{id:"player"}],instances:[instance]});
  assert.equal(linked.entities[1].components.player,"player");
  await writeFile(path,JSON.stringify({version:1,instances:[{id:"loop",source:"../scene.json"}]}));
  await assert.rejects(composeScene(root),/Cyclic scene inclusion.*scene\.json.*p\.json.*scene\.json/);
});

test("project save identity persists across builds, copies and native staging", async t => {
  const {nativeGameId,configuredGameId}=await import("./game-id.mjs");
  const {exportPlayerUI}=await import("./export-ui.mjs");
  const {sdk}=await import("./project.mjs");
  const {cp,rename}=await import("node:fs/promises");
  const dir=await temporary(t), a=join(dir,"gameA"), b=join(dir,"gameB"), moved=join(dir,"moved");
  await newProject(a); await newProject(b);
  const first=await configuredGameId(a), second=await configuredGameId(b);
  assert.ok(first);assert.notEqual(first,second);
  assert.equal(await readFile(join(a,"Cargo.toml"),"utf8"),await readFile(join(b,"Cargo.toml"),"utf8"));
  assert.equal(await nativeGameId(a),first);
  await rename(a,moved);
  assert.equal(await nativeGameId(moved),first);
  const checkout=join(dir,"copy");await cp(moved,checkout,{recursive:true});
  assert.equal(await nativeGameId(checkout),first);
  const stage=join(dir,"export");await mkdir(stage);
  await exportPlayerUI(moved,stage,sdk);
  assert.ok((await readFile(join(stage,"index.html"),"utf8")).includes('name="engine-game-id" content="'+first+'"'));
  for(const p of [moved,b])await rm(join(p,"game.json"));
  assert.equal(await configuredGameId(moved),undefined);
  await exportPlayerUI(moved,stage,sdk);
  assert.ok(!(await readFile(join(stage,"index.html"),"utf8")).includes('<meta name="engine-game-id"'));
  assert.notEqual(await nativeGameId(moved),await nativeGameId(b));
  const alias=join(dir,"alias");await symlink(moved,alias);
  assert.equal(await nativeGameId(moved),await nativeGameId(alias));
  await writeFile(join(b,"game.json"),JSON.stringify({id:"<script>"}));
  await assert.rejects(nativeGameId(b),/game.json id/);
});

test("compound authoring validates poses and scales parts in nested placements", async (t) => {
  const { composeScene } = await import("./compose.mjs");
  const { validateScene } = await import("./scenes.mjs");
  const root = await temporary(t);
  const parts = [
    { shape: "box", size: [1, 2, 1], position: [-2, 0, 0] },
    { shape: "capsule", radius: 0.5, height: 2, rotation: [0, 1, 0, 0] },
    { shape: "sphere", radius: 1 },
  ];
  const level = (colliders) => ({
    version: 1, entities: [{ id: "bars", body: { kind: "fixed", colliders } }],
  });
  await mkdir(join(root, "prefabs"));
  await writeFile(join(root, "prefabs/bars.json"), JSON.stringify(level(parts)));
  await writeFile(join(root, "prefabs/gate.json"), JSON.stringify({
    version: 1, instances: [{ id: "child", source: "bars.json", scale: 2 }],
  }));
  const compiled = await composeScene(root, "scene.json", {
    version: 1, instances: [
      { id: "large", source: "prefabs/gate.json", scale: 3 },
      { id: "regular", source: "prefabs/bars.json" },
    ], spawnables: { gate: "prefabs/bars.json" },
  });
  assert.deepEqual(compiled.entities[0].body.colliders, [
    { shape: "box", size: [6, 12, 6], position: [-12, 0, 0] },
    { shape: "capsule", radius: 3, height: 12, rotation: [0, 1, 0, 0] },
    { shape: "sphere", radius: 6 },
  ]);
  assert.deepEqual(compiled.entities[1].body.colliders, parts);
  assert.deepEqual(compiled.prefab_library.gate[0].body.colliders, parts);
  for (const invalid of [
    [], [{ shape: "sphere", radius: -1 }], [{ shape: "cone", radius: 1 }],
    [{ shape: "box", size: [1, 1] }], [{ shape: "sphere", radius: 1, size: [1, 1, 1] }],
    [{ shape: "capsule", radius: 0.5, height: 0.9 }],
    [{ shape: "sphere", radius: 1, rotation: [0, 0, 0, 0] }],
  ]) {
    await assert.rejects(validateScene(root, level(invalid)), /colliders/);
  }
});

test("desktop and web staging check every named clip, including unused prefab and LOD states", async t => {
  const {prepareSceneContent} = await import("./project.mjs");
  const root = await temporary(t), stage=join(root,"stage");
  for (const dir of ["assets","prefabs","stage"]) await mkdir(join(root,dir));
  const bytes = await readFile(new URL("../examples/switchpost/assets/surveyor.glb",import.meta.url));
  await writeFile(join(root,"assets/near.glb"),bytes);
  await writeFile(join(root,"assets/far.glb"),bytes);
  const actor = {id:"body",shape:"mesh",asset:"../assets/near.glb",lod:{asset:"../assets/far.glb",distance:20},
    animator:{initial:"rest",states:{rest:{clip:"Idle"},walk:{clip:"Walk"}}}};
  const prefab = join(root,"prefabs/actor.json");
  const put = () => writeFile(prefab,JSON.stringify({version:1,entities:[actor]}));
  await put();
  await writeFile(join(root,"scene.json"),JSON.stringify({version:1,spawnables:{actor:"prefabs/actor.json"}}));
  assert.deepEqual(await prepareSceneContent(root,stage),["scene.json"]);
  actor.animator.states.walk.clip="Wolk";
  await put();
  await assert.rejects(prepareSceneContent(root,stage),/expected one clip named Wolk/);
  actor.animator.states.walk.clip="Walk";
  await put();
  const duplicate=Buffer.from(bytes);
  const index=duplicate.indexOf('"Wave"');
  assert(index>=0);
  duplicate.write('"Walk"',index);
  await writeFile(join(root,"assets/far.glb"),duplicate);
  await assert.rejects(prepareSceneContent(root,stage),/expected one clip named Walk in .*far.glb/);
});

test("scene composition retains level navigation and rejects invalid or nested surfaces", async t => {
  const { composeScene } = await import("./compose.mjs");
  const root = await temporary(t);
  const surface = {
    origin: [-2, 3, -1], cell_size: 0.5, rows: [[0, 0], [null, 0.1]],
    obstacles: [{id:"door",min:[0,0,0],max:[1,2,1]}],
  };
  const scene = navigation => ({ version: 1, navigation });
  assert.deepEqual((await composeScene(root, "scene.json", scene(surface))).navigation, surface);
  for (const invalid of [
    {...surface, rows:[[0],[0,1]]}, {...surface, rows:[[false]]}, {...surface, cell_size:0},
    {...surface, obstacles:[...surface.obstacles,...surface.obstacles]},
    {...surface, obstacles:[{id:"wall", min:[0,0,1], max:[1,2,1]}]},
  ]) await assert.rejects(composeScene(root, "scene.json", scene(invalid)), /[Nn]avigation/);
  await mkdir(join(root,"scenes"));
  await writeFile(join(root,"scenes","room.json"), JSON.stringify(scene(surface)));
  await assert.rejects(composeScene(root, "scene.json", {
    version: 1, instances: [{id:"room",source:"scenes/room.json"}],
  }), /navigation surface on the root/);
});

test("navigation validates stacked floors, directed links and platform references after composition", async t => {
  const { composeScene } = await import("./compose.mjs");
  const root = await temporary(t);
  await mkdir(join(root, "prefabs"));
  await writeFile(join(root, "prefabs/lift.json"), JSON.stringify({
    version: 1, entities: [{id:"deck", body:{kind:"kinematic"}}],
  }));
  const up = {from:[0, 1, 0], to:[1, 1, 0], platform:"lift/deck"};
  const walk = {from:[0, 0, 0], to:[1, 1, 0], bidirectional:false};
  const navigation = {
    origin:[0, 0, 0], cell_size:1, rows:[[0, 0, null]], layers:[{rows:[[3, 3, 3]]}],
    links:[up, walk, {from:walk.to, to:walk.from, bidirectional:false}],
  };
  const build = surface => composeScene(root, "scene.json", {
    version:1, instances:[{id:"lift", source:"prefabs/lift.json"}], navigation:surface,
  });
  assert.deepEqual((await build(navigation)).navigation, navigation);
  const { inspectScene, applyScene } = await import("./scenes.mjs");
  await writeFile(join(root, "scene.json"), JSON.stringify({
    version:1, instances:[{id:"lift", source:"prefabs/lift.json"}],
  }));
  const original = await inspectScene(root);
  await applyScene(root, {
    expectedRevision:original.revision, operations:[{op:"scene", values:{navigation}}],
  });
  assert.deepEqual((await inspectScene(root)).scene.navigation, navigation);
  for (const invalid of [
    {layers:[{rows:[[3, 3]]}]}, {layers:[{rows:[[0, 0, 0]]}]},
    {origin:[0, 1e9, 0]}, {origin:[1e303, 0, 0]}, {cell_size:1e-200},
    {links:[up, up]}, {links:[up, {...up, from:up.to, to:up.from}]},
    {links:[{...up, platform:"ghost"}]}, {links:[{...up, platform:" "}]},
    {links:[{...up, to:[1, 0, 0]}]}, {links:[{...up, to:[2, 1, 0]}]},
    {links:[{...walk, from:[0, 2, 0]}]}, {links:[{...walk, from:[0, -1, 0]}]},
    {links:[{...walk, to:[0, 1, 0]}]}, {links:[{...walk, to:[1, 2, 0]}]},
    {links:[{...walk, to:[1, 0, 0]}]},
  ]) await assert.rejects(build({...navigation, ...invalid}), /navigation/i);
  for (const body of [{kind:"fixed"}, {kind:"kinematic", sensor:true}]) {
    await writeFile(join(root, "prefabs/lift.json"), JSON.stringify({
      version:1, entities:[{id:"deck", body}],
    }));
    await assert.rejects(build(navigation), /solid kinematic body/);
  }
});

test("stage shared root resources and validate project resource schemas", async t => {
  const { prepareSceneContent } = await import("./project.mjs");
  const { composeScene } = await import("./compose.mjs");
  const root = await temporary(t);
  const stage = join(root, "out");
  const resources = { "patrol-speed": { version: 2, data: 1.5 } };
  const compiled = { version: 1, resources };
  await writeFile(join(root, "resources.schema.json"), JSON.stringify({
    "patrol-speed": { type: "object", properties: { version: {const: 2}, data: {type: "number", minimum: 0} } },
  }));
  await writeFile(join(root, "scene.json"), JSON.stringify(compiled));
  await prepareSceneContent(root, stage);
  assert.deepEqual(JSON.parse(await readFile(join(stage,"scene.json"), "utf8")).resources, resources);
  for (const invalid of [
    {"patrol-speed":{version:1,data:1.5}}, {"patrol-speed":{version:2,data:-1}},
    {"other":{version:0,data:1}}, {"other":{version:1}}, {" ":{version:1,data:null}},
  ]) {
    await assert.rejects(composeScene(root, "scene.json", {version:1, resources:invalid}), /resource/i);
  }
  await mkdir(join(root,"prefabs"));
  await writeFile(join(root,"prefabs/patrol.json"), JSON.stringify(compiled));
  await assert.rejects(composeScene(root, "scene.json", {
    version:1, spawnables: {guard:"prefabs/patrol.json"},
  }), /declare shared data resources on the root/);
});

test("collision layers and masks accept the whole unsigned 32-bit range", async () => {
  const {validateLayout} = await import("./scenes.mjs");
  for (const field of ["collision_layers", "collision_mask"]) {
    const scene = bits => ({version: 1, entities: [{id: "test", body: {kind: "fixed", [field]: bits}}]});
    for (const bits of [0, 1, 2147483648, 4294967295]) validateLayout(scene(bits));
    for (const bits of [-1, .5, 4294967296]) assert.throws(() => validateLayout(scene(bits)));
  }
});

test("diagnostics overlay samples custom metrics and releases its frame", async t => {
  const { createDiagnostics } = await import("../web/diagnostics.js");
  let frame, removed = false, cancelled;
  const panel = {dataset:{},style:{},setAttribute(){},remove(){removed=true;}};
  for (const [name, value] of Object.entries({
    document:{createElement:()=>panel,body:{append(){}}},
    requestAnimationFrame:fn=>{frame=fn;return 17;},
    cancelAnimationFrame:id=>{cancelled=id;},
  })) {
    const old = globalThis[name];
    globalThis[name]=value;
    t.after(()=>{if(old===undefined) delete globalThis[name];else globalThis[name]=old;});
  }
  const stop=createDiagnostics(()=>({ticks:60}));
  frame(performance.now()+600);
  assert.match(panel.textContent,/FPS\nticks 60/);
  stop();
  assert.equal(cancelled,17);
  assert.ok(removed);
});

test("preview, conflict, exact undo and redo of one scene", async (t) => {
  const root = await temporary(t);
  const {queryScene, applyScene, undoScene} = await import("./scenes.mjs");
  const path = join(root, "scene.json");
  await writeFile(path, '{"version":1,"entities":[{"id":"seat"}]}');
  const original = await readFile(path);
  const {revision} = await queryScene(root, {id:"seat"});
  const args = {expectedRevision:revision, operations:[
    {op:"patch",id:"seat",values:{position:[1,0,0]}}
  ]};
  const plan = await applyScene(root,{...args,dryRun:true});
  assert.deepEqual(await readFile(path),original);
  const result = await applyScene(root,args);
  assert.equal(result.revision,plan.proposedRevision);
  assert.deepEqual(result.changes,plan.changes);
  await assert.rejects(applyScene(root,args),/conflict/);
  const undo = await undoScene(root,result);
  assert.deepEqual(await readFile(path),original);
  await assert.rejects(undoScene(root,result),/conflict/);
  assert.equal((await undoScene(root,undo)).revision,result.revision);
});

test("room placement rejects overlap and a thin barrier, then finds a detour", async()=>{
  const {layout}=await import("./layout.mjs");
  const spec={bounds:[0,0,4,4],radius:.21,points:[{id:"start",at:[0,2]},{id:"end",at:[4,2]}],
    fixed:[{id:"post",center:[2,.25],half:[.1,.2]}],
    items:[{id:"screen",half:[.01,1.6],candidates:[[2,1.6],[2,2.2],[3,1.6]]}]};
  const result=layout(spec);
  assert.equal(result.ok,true);
  assert.deepEqual(result.rejected.map(r=>r.error),["overlap","unreachable"]);
  assert.deepEqual(result.rejected[1].opensRoute,["screen"]);
  const blocked=layout({...spec,items:[],fixed:[...spec.fixed,{id:"chair",center:[2,2.2],half:[.01,1.6]}]});
  assert.ok(blocked.opensRoute.includes("chair"));
  assert.ok(result.paths[1].path.length>2);
  assert.equal(layout({...spec,limit:1}).error,"limit");
});

test("relative seats follow translated rooms and reject double booking and crossing",async()=>{
  const {arrange,rehearsal}=await import("./layout.mjs");
  function room(x){return {bounds:[x-4,-3,x+4,3],radius:.2,fixed:[],
    points:[{id:"a",at:[x-1,2]},{id:"b",at:[x+1,2]}],
    items:[{id:"table",half:[1,.4],rule:{type:"free"}},
      ...["left","right"].map((id,i)=>({id,half:[.2,.2],rule:{type:"along",near:"table",fraction:i?.8:.2,gap:.2,access:id+"-access",seatHeight:.5}}))],
    actors:[{start:"a",seat:"left"},{start:"b",seat:"right"}]};}
  const spec=room(0),p=arrange(spec),q=arrange(room(10));
  assert.ok(p.ok&&q.ok&&p.demo.minimum>=.4);
  assert.ok(Math.abs(q.seats[0].position[0]-p.seats[0].position[0]-10)<1e-6);
  assert.throws(()=>rehearsal(spec,p,[spec.actors[0],{start:"b",seat:"left"}]),/Occupied/);
  const swapped={...p,points:[{id:"a",at:p.seats[1].approach},{id:"b",at:p.seats[0].approach}]};
  assert.throws(()=>rehearsal(spec,swapped,spec.actors),/collide/);
});

test("stacked rooms route through explicit stairs and diagnose unsafe connections",async()=>{
  const {arrange}=await import("./layout.mjs");
  const {readFile}=await import("node:fs/promises");
  const spec=JSON.parse(await readFile(new URL("../qa/fixtures/two-floors.json",import.meta.url)));
  const result=arrange(spec);
  assert.ok(result.ok);
  assert.deepEqual(result.floors[1].placed[0].center,[2,2]);
  const route=result.paths.find(p=>p.id==="gallery/window");
  assert.deepEqual(route.links,["flight"]);
  assert.deepEqual(route.path[0],[0,0,2]);
  assert.deepEqual(route.path.at(-1),[0,2.4,2]);
  assert.ok(route.path.some(([x,y,z])=>y===2.4&&Math.abs(z-2)>1.21));
  const reverse=arrange({...spec,start:"gallery/window"});
  assert.deepEqual(reverse.paths[0].path,[...route.path].reverse());
  assert.equal(arrange({...spec,links:[]}).error,"disconnected");
  for(const [patch,error] of [[{steps:8},"rise"],[{steps:16},"tread"],[{width:.3},"width"],
    [{clearance:1.7},"clearance"],[{kind:"ramp"},"ramp_run"]]){
    const failed=arrange({...spec,links:[{...spec.links[0],...patch}]});
    assert.equal(failed.error,error);
    assert.equal(failed.link,"flight");
  }
  assert.ok(arrange({...spec,maxGrade:1,links:[{...spec.links[0],kind:"ramp"}]}).ok);
});
