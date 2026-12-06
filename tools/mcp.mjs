import { randomUUID } from "node:crypto";
import { builtRevision, revisionStatus } from "./revisions.mjs";
import { validateUILayout } from "../web/ui-layout.mjs";
import { mkdir, readFile, readdir, realpath } from "node:fs/promises";
import { createInterface } from "node:readline";
import { relative, join } from "node:path";
import { atomicWrite, projectPath, run } from "./files.mjs";
import { buildProject, newProject } from "./project.mjs";
import { importAsset } from "./assets.mjs";
import { preview } from "./preview.mjs";
import {
  applyScene, queryScene, undoScene,
  loadSchemas,
  scenePath,
  writeScene,
} from "./scenes.mjs";
import { jobManager } from "./jobs.mjs";

const str = { type: "string" },
  num = { type: "integer" },
  obj = { type: "object" };
const definitions = [
  ["ui_snapshot","Render validated ui.json panels with the shared Rust GPU renderer. Supply a state snapshot. Returns PNG without running project code. Requires Cargo and a GPU adapter.",{state:obj,width:num,height:num},["state"]],
  ["game_revision", "Compare tracked project inputs with export and active session. Does not check SDK or external dependencies.", {}],
  ["building_layout","Plan stacked floors and return XYZ routes. floors use room_layout fields plus id and y. start and link endpoints use floor/point. links have id, from, to, width, clearance, kind ramp or stairs and steps for stairs. Dimensions in metres, maxGrade is rise/run. Connector clearance is supplied by author.",{floors:{type:"array"},links:{type:"array"},start:{type:"string"},radius:{type:"number"},height:{type:"number"},maxRise:{type:"number"},maxGrade:{type:"number"},minTread:{type:"number"}},["floors","links","start","radius","height","maxRise","maxGrade","minTread"]],
  ["room_layout","Plan flat XZ furniture. bounds=[minX,minZ,maxX,maxZ] for actor center, radius in metres, points=[{id,at:[x,z]}] from first to all, fixed=[{id,center,half}], items use candidates or rule {type:free,near?,access?} or {type:along,near,fraction,gap,side,access,seatHeight}. Returns placements, paths or conflicts. No writes.",{bounds:{type:"array"},radius:{type:"number"},points:{type:"array"},fixed:{type:"array"},items:{type:"array"},actors:{type:"array"},grid:{type:"number"},limit:num},["bounds","radius","points"]],
  ["scene_batch", "Validate linked scenes together. Each edit needs path, expectedRevision and operations. One checkpoint restores all files.", {edits:{type:"array",items:obj},dryRun:{type:"boolean"}}, ["edits"]],
  ["scene_undo", "Restore a scene_apply checkpoint only if the file still matches. Returns an inverse checkpoint.", {checkpoint:str}, ["checkpoint"]],
  ["scene_schema", "Get scene and registered user-component JSON schemas", {}],
  ["scene_inspect", "atlas {receiver,resolution?} checks UV islands, shared texels and filtering bleed without baking. Read by id, area {min,max} XYZ bounds, near entity ID, or full scene with revision. expanded includes prefab entities. route {actor,targets,margin} sweeps actor bounds through XYZ centre targets. placement {ids,floor,route,reserved,step,radius,gap,edit,clearRoute} proposes a free world offset around reserved XYZ boxes. With expanded:true and placement.edit:true, pass the returned non-null edit directly to scene_apply. Select entire moving hierarchies. clearRoute also rejects stationary route blockers. Area uses conservative world bounds and optional limit 1..500.", { path: str, id: str, area:obj, atlas:obj, route:obj, placement:obj, near:str, limit:num, expanded: {type:"boolean"} }],
  [
    "scene_apply",
    "Preview with dryRun=true or commit and receive a checkpoint. Preserve requirePlacement from scene_inspect to check the resulting location against current geometry. Operations: add {entity}, patch {id,values}, remove {id}, scene {values}, relative or onTop {id,anchor,offset}, repeat {id,ids,step}, override {id,entity,values}, revert {id,entity}.",
    {
      path: str,
      dryRun: {type:"boolean"}, expectedRevision: str, requirePlacement:obj,
      operations: { type: "array", items: obj },
    },
    ["expectedRevision", "operations"],
  ],
  [
    "job_start",
    "Launch build, test or import; poll with job_status",
    { operation: { enum: ["build", "test", "import"] }, path: str, name: str },
    ["operation"],
  ],
  [
    "job_status",
    "Read job state and a page of log since cursor",
    { job: str, cursor: num },
    ["job"],
  ],
  [
    "job_cancel",
    "Cancel an active job and its compiler/converter subprocesses",
    { job: str },
    ["job"],
  ],
  ["project_info", "Inspect project sources and available exports", {}],
  ["project_new", "Scaffold a Rust game in this empty project directory", {}],
  ["read_file", "Read a project-relative source file", { path: str }, ["path"]],
  [
    "write_file",
    "Create or replace a game source, scene or asset manifest",
    { path: str, content: str },
    ["path", "content"],
  ],
  ["asset_pack_skinned","Combine matching animated skins with optional linear RGB tints into a new GLB.",{parts:{type:"array",minItems:2,items:{type:"object",properties:{path:str,tint:{type:"array",items:{type:"number",minimum:0,maximum:1},minItems:3,maxItems:3}},required:["path"],additionalProperties:false}},output:str},["parts","output"]],
  ["asset_pack_rigid","Pack rigid animated GLB nodes into a skin. Writes a new file only.",{path:str,output:str},["path","output"]],
  [
    "asset_import",
    "Import GLB, glTF, Blender or a self-contained .forma recipe. For Forma set preview=true for a studio PNG.",
    {
      path: str,
      name: str,
      preview: { type: "boolean" },
      lod: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1 },
    },
    ["path"],
  ],
  ["game_build", "Build static WebAssembly export for this project", {}],
  ["game_test", "Run the Rust project tests", {}],
  [
    "game_run",
    "Start a paused local Chromium session on the last successful build",
    {
      renderer: { type: "string", enum: ["auto", "webgl2","webgpu"] },
      width: num,
      height: num,
    },
  ],
  [
    "game_input",
    "Set movement x/z, pulse interact/restart or queue named UI commands for the next tick",
    { actions: obj },
    ["actions"],
  ],
  [
    "game_step",
    "Advance the simulation by an exact number of 60 Hz ticks",
    { ticks: num },
  ],
  [
    "game_scene",
    "Change to an exported project scene",
    { path: str },
    ["path"],
  ],
  ["game_inspect", "Inspect renderer, entities, HUD and simulation tick", {}],
  [
    "game_capture",
    "Capture the rendered game including its HUD as PNG",
    { path: str },
  ],
  ["game_camera","Override the preview viewpoint with eye, target and optional fov. Omit camera to restore the game camera.",{camera:obj}],
  ["game_district","Enter a compiled district with inline physics in the current preview.",{id:str},["id"]],
  ["game_native_capture", "Build the native host and capture the first fixed tick without opening a window. Returns a fresh PNG under captures/, its image and the graphics backend.", {}],
  ["game_route", "Replay a fresh exported game or use renderer native to compile a single scene for offscreen capture without UI or browser traces. Steps have district, camera, ticks, input, capture, includeUI and checks [{entity?, path: string[], equals or min/max}]. Browser steps may check distances [{from,to,min?,max?}] in metres between rendered points {entity,node?,offset?} at step end. node is a glTF node index. For physical traversal replace input with walk {actor,pivotY,radius,vertical,path} using building_layout XYZ feet, pivot height above feet and horizontal/vertical tolerances in metres. ticks caps travel. walk.requireFloor checks walkable support at spawn and after every tick. Optional walk.physics records controller sweeps on failure. Requires world X/Z controls. Returns first failure and PNG paths.", {steps:{type:"array",items:obj},renderer:str,width:num,height:num,trace:{type:"boolean"}}, ["steps"]],
  ["game_compare","Create a standalone local HTML comparison of two game_route report paths. Include changes from scene_apply if available.",{before:str,after:str,changes:{type:"array",items:obj}},["before","after"]],
  ["game_stop", "Close the browser session", {}],
];
function sourcePath(path) {
  return (
    path === "Cargo.toml" ||
    path === "scene.json" ||
    path === "game.json" ||
    path === "districts.json" ||
    path === "ui.json" ||
    path === "components.schema.json" || path === "resources.schema.json" ||
    /^(src|tests|sources|assets|scenes|prefabs)\/.+\.(rs|json|wgsl|gltf|forma|txt|md)$/i.test(
      path,
    )
  );
}
export async function startMcp(project) {
  const root = await realpath(project);
  let session, running;
  const jobs = jobManager(root);
  const list = definitions.map(
    ([name, description, properties, required = []]) => ({
      name,
      description,
      inputSchema: {
        type: "object",
        properties,
        required,
        additionalProperties: false,
      },
    }),
  );
  async function stop() {
    const active = session;
    session = undefined;
    await active?.stop();
  }
  async function call(name, args) {
    switch (name) {
      case "building_layout": return (await import("./layout.mjs")).buildingLayout(args);
      case "room_layout": return (await import("./layout.mjs")).arrange(args);
      case "scene_schema":
        return loadSchemas(root);
      case "scene_inspect": return queryScene(root,args);
      case "scene_batch": return (await import("./scene-batch.mjs")).applyBatch(root,args);
      case "scene_undo": return undoScene(root,args);
      case "scene_apply":
        return applyScene(root, args);
      case "job_start":
        return jobs.start(args);
      case "job_status":
        return jobs.status(args.job, args.cursor);
      case "job_cancel":
        return jobs.cancel(args.job);
      case "project_info": {
        const dirs = ["src", "tests", "sources", "assets", "scenes", "prefabs"];
        const entries = (await readdir(root)).filter(
          (name) =>
            !name.startsWith(".") &&
            !["target", "dist", "node_modules"].includes(name),
        );
        const files = [];
        for (const dir of dirs) {
          const path = await projectPath(root, dir);
          try {
            for (const ent of await readdir(path, {
              recursive: true,
              withFileTypes: true,
            })) {
              if (ent.isFile())
                files.push(relative(root, join(ent.parentPath, ent.name)));
            }
          } catch (e) {
            if (e.code !== "ENOENT") throw e;
          }
        }
        return {
          root,
          entries,
          files: files.sort(),
          preview: Boolean(session),
        };
      }
      case "ui_snapshot": {
        const {snapshot}=await import("./ui-snapshot.mjs");
        const png=await snapshot(root,args.state,args.width,args.height);
        return {content:[{type:"image",mimeType:"image/png",data:png.toString("base64")}]};
      }
      case "project_new":
        return newProject(root);
      case "read_file": {
        if (!sourcePath(args.path)) throw Error("Unsupported source path");
        return await readFile(await projectPath(root, args.path), "utf8");
      }
      case "write_file": {
        if (!sourcePath(args.path) || typeof args.content !== "string")
          throw Error("Expected supported source path and text");
        if (scenePath(args.path))
          return writeScene(root, args.path, () => JSON.parse(args.content));
        if (args.path === "ui.json") validateUILayout(JSON.parse(args.content));
        else if (args.path.endsWith(".json") || args.path.endsWith(".gltf"))
          JSON.parse(args.content);
        await atomicWrite(await projectPath(root, args.path), args.content);
        return { saved: args.path };
      }
      case "asset_pack_skinned": return (await import("./skinned-outfit.mjs")).packFile(args.parts,args.output,p=>projectPath(root,p));
      case "asset_pack_rigid": return (await import("./rigid-outfit.mjs")).packFile(await projectPath(root,args.path),await projectPath(root,args.output));
      case "asset_import": {
        const { previewPng, ...result } = await importAsset(
          root,
          await projectPath(root, args.path),
          args.name,
          { lod: args.lod, preview: args.preview },
        );
        if (!previewPng) return result;
        return { content: [
          { type: "text", text: JSON.stringify(result) },
          { type: "image", mimeType: "image/png", data: previewPng.toString("base64") },
        ] };
      }
      case "game_build":
        return buildProject(root);
      case "game_test":
        await run(
          process.env.CARGO || "cargo",
          ["test", "--manifest-path", join(root, "Cargo.toml")],
          { cwd: root },
        );
        return { passed: true };
      case "game_native_capture": {
        const path="captures/native-"+randomUUID()+".png";
        await mkdir(await projectPath(root,"captures"),{recursive:true});
        const output=await projectPath(root,path);
        const result=await (await import("./native.mjs")).runNative(root,output);
        return {content:[
          {type:"text",text:JSON.stringify({...result,path})},
          {type:"image",mimeType:"image/png",data:(await readFile(output)).toString("base64")}
        ]};
      }
      case "game_compare": return (await import("./route-compare.mjs")).compareRoutes(root,args);
      case "game_route": return (await import("./route.mjs")).runRoute(root,args.steps,args);
      case "game_revision": return revisionStatus(root, session ? running : undefined);
      case "game_run":
        await stop();
        running = await builtRevision(root);
        session = await preview(root, args);
        return session.state();
      case "game_stop":
        await stop();
        return { closed: true };
    }
    if (!session) throw Error("Start game_run first");
    switch (name) {
      case "game_camera": await session.inspectCamera(args.camera ?? null); return {camera:args.camera ?? null};
      case "game_district": return session.changeDistrict(args.id);
      case "game_scene":
        return session.changeScene(args.path);
      case "game_input":
        return session.input(args.actions);
      case "game_step":
        return session.step(args.ticks);
      case "game_inspect":
        return session.state();
      case "game_capture": {
        const png = await session.capture();
        if (args.path) {
          if (!args.path.startsWith("captures/") || !args.path.endsWith(".png"))
            throw Error("Use captures/<name>.png");
          await atomicWrite(await projectPath(root, args.path), png);
        }
        return {
          content: [
            {
              type: "image",
              mimeType: "image/png",
              data: png.toString("base64"),
            },
            {type:"text", text:JSON.stringify(await revisionStatus(root,running))},
          ],
        };
      }
      default:
        throw Error("Unknown tool");
    }
  }
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  process.once("SIGTERM", () => input.close());
  process.once("SIGINT", () => input.close());
  try {
    for await (const line of input) {
      let req;
      try {
        req = JSON.parse(line);
      } catch {
        process.stdout.write(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" },
          }) + "\n",
        );
        continue;
      }
      if (req.id === undefined) continue;
      const reply = { jsonrpc: "2.0", id: req.id };
      const method = req.method;
      if (method === "initialize") {
        const versions = [
          "2025-11-25",
          "2025-06-18",
          "2025-03-26",
          "2024-11-05",
        ];
        reply.result = {
          protocolVersion: versions.includes(req.params?.protocolVersion)
            ? req.params.protocolVersion
            : versions[0],
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "engine-project-tools", version: "0.1.0" },
        };
      } else if (method === "ping") reply.result = {};
      else if (method === "resources/templates/list")
        reply.result = { resourceTemplates: [] };
      else if (method === "resources/list") {
        const info = await call("project_info", {});
        const paths = [
          ...new Set([...info.entries, ...info.files].filter(sourcePath)),
        ];
        reply.result = {
          resources: [
            {
              uri: "engine://schema/scene",
              name: "Scene and component schemas",
              mimeType: "application/json",
            },
            ...paths.map((name) => ({
              uri:
                "engine://project/" +
                name.split("/").map(encodeURIComponent).join("/"),
              name,
              mimeType: name.endsWith(".json")
                ? "application/json"
                : "text/plain",
            })),
          ],
        };
      } else if (method === "resources/read") {
        try {
          const uri = req.params?.uri;
          let text;
          if (uri === "engine://schema/scene")
            text = JSON.stringify(await loadSchemas(root));
          else if (
            typeof uri === "string" &&
            uri.startsWith("engine://project/")
          )
            text = await call("read_file", {
              path: decodeURIComponent(uri.slice("engine://project/".length)),
            });
          else throw Error("Unknown resource URI");
          reply.result = {
            contents: [
              {
                uri,
                text,
                mimeType:
                  uri.includes("schema/") || uri.endsWith(".json")
                    ? "application/json"
                    : "text/plain",
              },
            ],
          };
        } catch (e) {
          reply.error = { code: -32002, message: e.message || String(e) };
        }
      } else if (method === "tools/list") reply.result = { tools: list };
      else if (method === "tools/call") {
        try {
          const name = req.params?.name;
          if (!list.some((t) => t.name === name))
            throw Error("Unknown tool " + name);
          const out = await call(name, req.params.arguments || {});
          reply.result = out?.content
            ? out
            : {
                content: [
                  {
                    type: "text",
                    text: typeof out === "string" ? out : JSON.stringify(out),
                  },
                ],
              };
        } catch (e) {
          reply.result = {
            isError: true,
            content: [{ type: "text", text: e.message || String(e) }],
          };
        }
      } else reply.error = { code: -32601, message: "Unknown method" };
      process.stdout.write(JSON.stringify(reply) + "\n");
    }
  } finally {
    await jobs.close();
    await stop();
  }
}
