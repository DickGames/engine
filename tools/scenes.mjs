import {inspectArea,inspectPath,placement,placementEdit,verifyPlacement,spatialEdit} from "./spatial.mjs";
import { createHash } from "node:crypto";
import { readFile, mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import Ajv from "ajv";
import { atomicWrite, exists, projectPath } from "./files.mjs";

const str = { type: "string" },
  num = { type: "number" },
  bool = { type: "boolean" },
  int = { type: "integer" };
const fields = (properties, required = []) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});
const vector = (size, items = num) => ({
  type: "array",
  items,
  minItems: size,
  maxItems: size,
});
const vec3 = vector(3),
  quat = vector(4),
  strength = { type: "number", minimum: 0 };
const incidentLight = fields({
  sides:vector(4,vector(3,strength)),
  sky:vector(3,strength),ground:vector(3,strength),sun:strength,
  exposure_ev:{type:"number",minimum:-12,maximum:12},
},["sky","ground"]);
const length = { type: "number", exclusiveMinimum: 0 };
const panorama=fields({source:{type:"string",pattern:"^sources/.+[.]hdr$"},
            yawDegrees:{type:"number",minimum:-360,maximum:360},
            exposureEV:{type:"number",minimum:-12,maximum:12}},["source"]);
const reflectionProbe=fields({
          position:vec3,min:vec3,max:vec3,fade:length,resolution:{enum:[4,8,16,32]},
          bake:fields({panorama:panorama,
            occluders:{type:"array",uniqueItems:true,items:str},samples:{type:"integer",minimum:16,maximum:256}},["occluders"]),
          scale:length,rgb:{type:"string",pattern:"^[0-9a-f]+$"}
        },["position","min","max","fade","resolution"]);
const planarMap=fields({
          origin:vec3,axis:{enum:["x","y","z","-x","-y","-z"]},
          size:vector(2,length),thickness:length,resolution:{type:"integer",minimum:2,maximum:16},
          bake:fields({occluders:{type:"array",uniqueItems:true,items:str},
            samples:{type:"integer",minimum:16,maximum:1024}},["occluders"]),
          pixels:{type:"array",maxItems:256,items:vector(3,strength)}
        },["origin","axis","size","thickness","resolution"]);
const surfaceMap={oneOf:[planarMap,fields({
  receiver:{type:"string",minLength:1},resolution:planarMap.properties.resolution,
  bake:planarMap.properties.bake,pixels:planarMap.properties.pixels
},["receiver","resolution"])]};
const navigationRows = {
  type: "array", minItems: 1,
  items: { type: "array", minItems: 1, items: { type: ["number", "null"] } },
};
const navigationCell = vector(3, { type: "integer", minimum: 0 });
const colliderShape = (shape, dimensions) =>
  fields({ shape: { const: shape }, position: vec3, rotation: quat, ...dimensions },
    ["shape", ...Object.keys(dimensions)]);
const colliders = {
  type: ["array", "null"], minItems: 1, items: { oneOf: [
    colliderShape("box", { size: vector(3, length) }),
    colliderShape("sphere", { radius: length }),
    colliderShape("capsule", { radius: length, height: length }),
  ] },
};
export const sceneSchema = fields(
  {
    version: { const: 1 },
    resources: {
      type: "object",
      propertyNames: { type: "string", pattern: "\\S" },
      additionalProperties: fields({
        version: { type: "integer", minimum: 1, maximum: 4294967295 },
        data: {},
      }, ["version", "data"]),
    },
    navigation: fields({
      origin: vec3,
      cell_size: length,
      rows: navigationRows,
      layers: { type: "array", items: fields({ rows: navigationRows }, ["rows"]) },
      links: {
        type: "array", items: fields({
          from: navigationCell, to: navigationCell, bidirectional: bool, platform: str,
        }, ["from", "to"]),
      },
      obstacles: {
        type: "array",
        items: fields({ id: str, min: vec3, max: vec3, enabled: bool }, ["id", "min", "max"]),
      },
    }, ["origin", "cell_size", "rows"]),
    gravity: vec3,
    camera: fields({
      eye: vec3,
      target: vec3,
      fov: { type: "number", minimum: 1, exclusiveMaximum: 179 },
      ortho_min_width: { type: ["number", "null"], exclusiveMinimum: 0 },
      ortho_height: { type: ["number", "null"], exclusiveMinimum: 0 },
    }),
    lighting: fields({
      environment:{...fields({
        panorama,directional:bool,
        outside:{...incidentLight,required:[]},
        reflection:reflectionProbe,
        reflections:{type:"array",maxItems:2,items:reflectionProbe},
        lightmap:surfaceMap,
        lightmaps:{type:"array",maxItems:8,items:surfaceMap},
        adaptation_seconds:strength,
        contacts:{type:"array",maxItems:8,items:fields({
          entity:{type:"string",minLength:1},offset:vec3,
          radius:{type:"number",exclusiveMinimum:0},height:{type:"number",exclusiveMinimum:0},
          strength:{type:"number",minimum:0,maximum:1},
        },["entity","radius","height","strength"])},
        zones:{type:"array",maxItems:8,items:fields({
          min:vec3,max:vec3,fade:{type:"number",exclusiveMinimum:0},
          light:incidentLight,
          bake:fields({position:vec3,occluders:{type:"array",uniqueItems:true,items:str},
            samples:{type:"integer",minimum:16,maximum:4096}},["position","occluders"]),
        },["min","max","fade","light"])},
      }),anyOf:[{required:["panorama"]},{required:["outside"],properties:{
        outside:{type:"object",required:["sky","ground"]}
      }}]},
      direction: vec3,
      ambient: strength,
      intensity: strength,
      shadows: bool,
      points: {
        type: "array",
        maxItems: 4,
        items: fields(
          {
            position: vec3,
            color: vec3,
            intensity: strength,
            range: { type: "number", exclusiveMinimum: 0 },
          },
          ["position", "color", "intensity", "range"],
        ),
      },
    }),
    hud: fields({
      values: { type: "object" },
      action_label: str,
      title: str,
      message: str,
      objective: str,
      status: str,
      lives: int,
      score: int,
    }),
    fragment: bool,
    spawnables: { type: "object", additionalProperties: { type: "string", minLength: 1 } },
    instances: {
      type: "array",
      items: fields({
        id: { type: "string", minLength: 1, pattern: "^[^/\\\\\\s]+$" },
        source: { type: "string", minLength: 1 },
        position: vec3,
        rotation: quat,
        scale: { type: "number", exclusiveMinimum: 0 },
        overrides: { type: "object", additionalProperties: {type: "object"} },
      }, ["id","source"]),
    },
    entities: {
      type: "array",
      items: fields(
        {
          id: { type: "string", pattern: "\\S" },
          parent: { type: ["string", "null"] },
          position: vec3,
          scale: vector(3, { type: "number", exclusiveMinimum: 0 }),
          rotation: quat,
          color: quat,
          shape: { enum: ["box", "mesh", "sphere"] },
          asset: { type: ["string", "null"] },
          lod: {
            anyOf: [
              { type: "null" },
              fields(
                {
                  asset: { type: "string", minLength: 1 },
                  screen: fields({
                    diameter: { type: "number", exclusiveMinimum: 0 },
                    pixels: { type: "number", exclusiveMinimum: 0 },
                  }, ["diameter", "pixels"]),
                  distance: { type: "number", exclusiveMinimum: 0 },
                  hysteresis: {
                    type: "number",
                    minimum: 0,
                    exclusiveMaximum: 1,
                  },
                },
                ["asset", "distance"],
              ),
            ],
          },
          animator: { anyOf: [{ type: "null" }, fields({
            initial: { type: "string", pattern: "\\S" },
            fade: strength,
            states: { type: "object", minProperties: 1, propertyNames: {pattern: "\\S"},
              additionalProperties: fields({
                clip: {type: "string", pattern: "\\S"}, speed: strength, looping: bool,
              }, ["clip"]) },
            transitions: { type: "array", items: fields({from: str, to: str, fade: strength}, ["from", "to", "fade"]) },
          }, ["initial", "states"])] },
          animation: { type: ["string", "null"] },
          visible: bool,
          components: { type: "object" },
          body: {
            anyOf: [
              { type: "null" },
              fields(
                {
                  kind: { enum: ["kinematic", "dynamic", "fixed"] },
                  character: fields({
                    step_height: strength,
                    step_width: length,
                    max_slope_degrees: { type: "number", minimum: 0, exclusiveMaximum: 90 },
                    snap_distance: { type: ["number", "null"], minimum: 0 },
                    move_with_platform: bool,
                  }),
                  collision_layers: { type: "integer", minimum: 0, maximum: 4294967295 },
                  collision_mask: { type: "integer", minimum: 0, maximum: 4294967295 },
                  colliders,
                  velocity: vec3,
                  sensor: bool,
                  restitution: { type: "number", minimum: 0, maximum: 1 },
                  friction: strength,
                  lock_rotation: bool,
                  ccd: bool,
                },
                ["kind"],
              ),
            ],
          },
        },
        ["id"],
      ),
    },
  },
  ["version"],
);

const validator = new Ajv({ allErrors: true });
const validateDocument = validator.compile(sceneSchema);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const scenePath = (name) =>
  name === "scene.json" || (
    typeof name === "string" &&
    /^(?:prefabs|scenes)\/.+\.json$/.test(name) &&
    !/[\\:?#%]/.test(name) &&
    name.split("/").every(part => part && !part.startsWith("."))
  );

export async function loadSchemas(root) {
  async function projectSchemas(name) {
    const file = await projectPath(root, name);
    return await exists(file) ? JSON.parse(await readFile(file, "utf8")) : {};
  }
  return {
    scene: sceneSchema,
    components: await projectSchemas("components.schema.json"),
    resources: await projectSchemas("resources.schema.json"),
  };
}

export function validateLayout(scene) {
  if (!validateDocument(scene))
    throw Error(
      validator.errorsText(validateDocument.errors, { separator: "; " }),
    );
}

function validateNavigation(navigation, entities) {
  const { origin, cell_size, rows, layers = [], links = [], obstacles = [] } = navigation;
  const grids = [rows, ...layers.map(layer => layer.rows)];
  const width = rows[0].length, depth = rows.length;
  if (grids.length * depth * width > 1_048_576 ||
      grids.some(grid => grid.length !== depth || grid.some(row => row.length !== width)))
    throw Error("Navigation layers must share rectangular dimensions and fit within 1048576 total cells");

  const unit = Math.fround(cell_size);
  const [originX, originY, originZ] = origin.map(Math.fround);
  const xLimit = Math.fround(originX + Math.fround(unit * width));
  const zLimit = Math.fround(originZ + Math.fround(unit * depth));
  if (unit <= 0 || ![xLimit, zLimit, originY].every(Number.isFinite))
    throw Error("Navigation geometry must fit finite 32-bit coordinates");
  const elevations = new Set();
  for (let z = 0; z < depth; z++) {
    for (let x = 0; x < width; x++) {
      elevations.clear();
      for (const grid of grids) {
        const value = grid[z][x];
        if (value === null) continue;
        const worldY = Math.fround(originY + Math.fround(value));
        if (!Number.isFinite(worldY)) throw Error("Navigation elevation exceeds finite 32-bit coordinates");
        if (elevations.has(worldY)) throw Error("Navigation floors coincide at cell " + [x, z]);
        if (layers.length) elevations.add(worldY);
      }
    }
  }
  const edges = new Set();
  function addEdge(from, to) {
    const key = from.join(",") + ">" + to.join(",");
    if (edges.has(key)) throw Error("Duplicate navigation link: " + key);
    edges.add(key);
  }
  const elevation = ([layer, x, z]) => grids[layer]?.[z]?.[x];
  for (const {from, to, bidirectional = true, platform} of links) {
    if (from[0] === to[0] || elevation(from) == null || elevation(to) == null)
      throw Error("Navigation links must connect walkable cells on distinct layers");
    const distance = Math.max(Math.abs(from[1] - to[1]), Math.abs(from[2] - to[2]));
    if (platform === undefined) {
      if (distance !== 1) throw Error("Navigation walk links require adjacent cells");
    } else {
      if (distance !== 0 || elevation(from) === elevation(to))
        throw Error("Navigation platform stops must share X/Z and have different heights");
      const body = entities.get(platform)?.body;
      if (!platform.trim() || body?.kind !== "kinematic" || body.sensor)
        throw Error("Navigation platform must reference a solid kinematic body: " + platform);
    }
    addEdge(from, to);
    if (bidirectional) addEdge(to, from);
  }
  const ids = new Set();
  for (const obstacle of obstacles) {
    if (!obstacle.id.trim() || ids.has(obstacle.id) || obstacle.min.some((v, i) => v >= obstacle.max[i]))
      throw Error("Invalid navigation obstacle: " + obstacle.id);
    ids.add(obstacle.id);
  }
}

export async function validateScene(root, scene) {
  const { prefab_library, ...level } = scene;
  validateLayout(level);
  const env=level.lighting?.environment;
  if(env?.lightmap && env.lightmaps?.length)throw Error("Choose lightmap or lightmaps");
  if(env?.lightmaps?.reduce((n,m)=>n+m.resolution**2,0)>768)throw Error("Lightmaps exceed 768 texels");
  for (const [index,zone] of (level.lighting?.environment?.zones ?? []).entries()) {
    if (zone.min.some((v,i)=>v>=zone.max[i])) throw Error("Invalid light zone bounds: "+index);
  }
  const { components: schemas, resources: resourceSchemas } = await loadSchemas(root);
  if (!schemas || typeof schemas !== "object" || Array.isArray(schemas))
    throw Error("Expected a component schema map");
  const custom = new Ajv({ allErrors: true });
  const checks = new Map(
    Object.entries(schemas).map(([key, def]) => [key, custom.compile(def)]),
  );
  if (!resourceSchemas || typeof resourceSchemas !== "object" || Array.isArray(resourceSchemas))
    throw Error("Expected a resource schema map");
  for (const [key, resource] of Object.entries(scene.resources || {})) {
    if (Object.hasOwn(resourceSchemas, key)) {
      const check = custom.compile(resourceSchemas[key]);
      if (!check(resource))
        throw Error("Resource " + key + " " + custom.errorsText(check.errors));
    }
  }
  const nodes = new Map();
  for (const e of scene.entities || []) {
    if (nodes.has(e.id)) throw Error("Duplicate entity " + e.id);
    nodes.set(e.id, e);
    if (e.shape === "mesh" && !e.asset)
      throw Error(e.id + " requires a mesh asset");
    if (e.animator) {
      const {initial, states, transitions = []} = e.animator;
      if (e.shape !== "mesh" || e.animation != null || !Object.hasOwn(states, initial))
        throw Error("Invalid animator or initial state on " + e.id);
      const pairs = new Set();
      for (const edge of transitions) {
        const pair = JSON.stringify([edge.from, edge.to]);
        if (!Object.hasOwn(states, edge.from) || !Object.hasOwn(states, edge.to) || pairs.has(pair))
          throw Error("Invalid animation transition on " + e.id + ": " + pair);
        pairs.add(pair);
      }
    }
    if (e.lod && (!e.asset || e.asset === e.lod.asset))
      throw Error(e.id + " requires distinct base and alternate mesh assets");
    if (e.body && e.parent)
      throw Error("Physical bodies must be root entities");
    if (
      e.rotation &&
      Math.abs(e.rotation.reduce((n, v) => n + v * v, 0) - 1) > 0.002
    )
      throw Error("Quaternion must be normalized: " + e.id);
    if (e.body?.character && (e.body.kind !== "kinematic" || e.body.sensor))
      throw Error(e.id + " character settings require a solid kinematic body");
    for (const [index, part] of (e.body?.colliders || []).entries()) {
      if (part.rotation && Math.abs(part.rotation.reduce((n, v) => n + v * v, 0) - 1) > 0.002)
        throw Error(e.id + ".colliders[" + index + "] requires a normalized rotation");
      if (part.shape === "capsule" && part.height < 2 * part.radius)
        throw Error(e.id + ".colliders[" + index + "] capsule height must be at least its diameter");
    }
    for (const [name, value] of Object.entries(e.components || {})) {
      const check = checks.get(name);
      if (check && !check(value))
        throw Error(e.id + "." + name + " " + custom.errorsText(check.errors));
    }
  }
  if (scene.navigation) validateNavigation(scene.navigation, nodes);
  const done = new Set();
  for (const id of nodes.keys()) {
    const chain = new Set();
    let at = id;
    while (at && !done.has(at)) {
      if (chain.has(at)) throw Error("Hierarchy cycle at " + at);
      if (!nodes.has(at)) throw Error("Missing parent " + at);
      chain.add(at);
      at = nodes.get(at).parent;
    }
    for (const visited of chain) done.add(visited);
  }
}
export async function inspectScene(root, path = "scene.json") {
  if (!scenePath(path))
    throw Error("Expected scene.json, scenes/<name>.json or prefabs/<name>.json");
  const data = await readFile(await projectPath(root, path));
  return { path, revision: digest(data), scene: JSON.parse(data) };
}
export async function writeScene(root, path, edit, options = {}) {
  if (!scenePath(path)) throw Error("Invalid scene path");
  const target = await projectPath(root, path);
  await mkdir(dirname(target), { recursive: true });
  const lock = target + ".edit-lock";
  await mkdir(lock).catch((e) => {
    if (e.code === "EEXIST")
      throw Error("Scene is being edited; read its revision again");
    throw e;
  });
  try {
    const before = (await exists(target))
      ? await inspectScene(root, path)
      : null;
    const updated = await edit(structuredClone(before));
    const { composeScene } = await import("./compose.mjs");
    const compiled=await composeScene(root, path, updated);
    await verifyPlacement(root,path,compiled,options.requirePlacement);
    const text = options.original ?? (JSON.stringify(updated, null, 2) + "\n");
    if (options.transaction) {
      const revision = digest(text);
      const changes = sceneChanges(before.scene, updated);
      const original = await readFile(target, "utf8");
      if (digest(original) !== before.revision) throw Error("Revision conflict");
      if (options.dryRun) return {path, revision:before.revision, proposedRevision:revision, changes, dryRun:true};
      const checkpoint = digest(JSON.stringify({path, revision, original}));
      await atomicWrite(await projectPath(root, ".engine-cache/undo/"+checkpoint+".json"),
        JSON.stringify({path, revision, original}));
      await atomicWrite(target, text);
      return {path, revision, changes, checkpoint};
    }
    await atomicWrite(target, text);
    return { path, revision: digest(text) };
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
export async function applyScene(
  root,
  { path = "scene.json", expectedRevision, operations, dryRun = false, requirePlacement },
) {
  if (typeof dryRun !== "boolean") throw Error("Expected boolean dryRun");
  if (
    typeof expectedRevision !== "string" ||
    !Array.isArray(operations) ||
    !operations.length
  )
    throw Error("Expected revision and a nonempty operations array");
  return writeScene(root, path, (current) => {
    if (current?.revision !== expectedRevision)
      throw Error(
        "Revision conflict; current revision: " +
          (current?.revision || "missing"),
      );
    return editEntities(current.scene, operations,root,path);
  }, {transaction:true, dryRun, requirePlacement});
}

export async function undoScene(root, {checkpoint}) {
  if (!/^[a-f0-9]{64}$/.test(checkpoint)) throw Error("Invalid checkpoint");
  const raw = await readFile(await projectPath(root, ".engine-cache/undo/"+checkpoint+".json"), "utf8");
  if (digest(raw) !== checkpoint) throw Error("Damaged checkpoint");
  const record = JSON.parse(raw);
  if (record.files) return (await import("./scene-batch.mjs")).restoreBatch(root, record.files);
  const {path, revision, original} = record;
  return writeScene(root, path, current => {
    if (current?.revision !== revision) throw Error("Revision conflict: scene changed after checkpoint");
    return JSON.parse(original);
  }, {transaction:true, original});
}

export async function queryScene(root, args = {}) {
  const doc = await inspectScene(root, args.path);
  if(args.atlas!==undefined){
    if([args.id,args.area,args.near,args.route,args.placement].some(v=>v!==undefined))
      throw Error("Choose atlas or another query");
    const {composeScene}=await import("./compose.mjs");
    const scene=await composeScene(root,doc.path,doc.scene,new Map(),undefined,{bake:false});
    const {inspectAtlas}=await import("./probe-bake.mjs");
    return {path:doc.path,revision:doc.revision,atlas:await inspectAtlas(root,doc.path,scene,args.atlas)};
  }
  if (args.expanded) doc.compiled = await (await import("./compose.mjs")).composeScene(root, doc.path, doc.scene);
  if(args.route!==undefined){
    if([args.id,args.area,args.near,args.placement].some(v=>v!==undefined))throw Error("Choose route or another query");
    return {path:doc.path,revision:doc.revision,...await inspectPath(root,doc.path,doc.compiled??doc.scene,args.route)};
  }
  if(args.placement!==undefined){
    if(args.id!==undefined||args.area!==undefined||args.near!==undefined)throw Error("Choose placement or inspection");
    const scene=doc.compiled??doc.scene;
    const result=await placement(root,doc.path,scene,args.placement);
    if(args.placement.edit){
      if(!args.expanded&&doc.scene.instances?.length)throw Error("Use expanded:true to include prefab obstacles");
      result.edit=result.found&&result.distance>0?{
        path:doc.path,expectedRevision:doc.revision,requirePlacement:args.placement,
        operations:placementEdit(doc.scene,scene,args.placement.ids,result.offset)
      }:null;
    }
    return {path:doc.path,revision:doc.revision,...result};
  }
  if(args.area!==undefined||args.near!==undefined){
    if(args.id!==undefined)throw Error("Choose id or spatial query");
    return {path:doc.path,revision:doc.revision,...await inspectArea(root,doc.path,doc.compiled??doc.scene,args.area,args.limit,args.near)};
  }
  if (args.id === undefined) return doc;
  const entity = (doc.compiled ?? doc.scene).entities?.find(e => e.id === args.id);
  if (!entity) throw Error("Unknown entity " + args.id);
  return {path:doc.path, revision:doc.revision, entity};
}

export async function editEntities(scene, operations,root,path) {
    const cache=new Map();
    scene.entities ??= [];
    for (const op of operations) {
      if (await spatialEdit(scene,op,root,path,cache))continue;
      if (op.op === "add") {
        scene.entities.push(op.entity);
        continue;
      }
      if (op.op === "scene") {
        for (const [key, value] of Object.entries(op.values || {})) {
          if (!["camera", "hud", "lighting", "gravity", "fragment", "instances", "spawnables", "resources", "navigation"].includes(key))
            throw Error("Unsupported scene property " + key);
          scene[key] = value;
        }
        continue;
      }
      const index = scene.entities.findIndex((e) => e.id === op.id);
      if (index < 0) throw Error("Unknown entity " + op.id);
      if (op.op === "remove") {
        scene.entities.splice(index, 1);
        continue;
      }
      if (op.op !== "patch" || !op.values || Object.hasOwn(op.values, "id"))
        throw Error("Expected patch values preserving entity id");
      scene.entities[index] = { ...scene.entities[index], ...op.values };
    }
    return scene;
}

export function sceneChanges(before, updated) {
      const changes = [];
      for (const key of new Set([...Object.keys(before), ...Object.keys(updated)])) {
        if (key === "entities") {
          const a = new Map((before.entities || []).map(e => [e.id, e]));
          const b = new Map((updated.entities || []).map(e => [e.id, e]));
          for (const id of new Set([...a.keys(), ...b.keys()])) {
            if (JSON.stringify(a.get(id)) !== JSON.stringify(b.get(id)))
              changes.push({id, before:a.get(id), after:b.get(id)});
          }
        } else if (JSON.stringify(before[key]) !== JSON.stringify(updated[key])) {
          changes.push({section:key, before:before[key], after:updated[key]});
        }
      }
  return changes;
}
