// Composition is an authoring step. Runtime scenes contain only normal SDK entities.
import { readFile } from "node:fs/promises";
import { posix as path } from "node:path";
import { projectPath } from "./files.mjs";
import { scenePath, validateLayout, validateScene } from "./scenes.mjs";

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const scoped = (scope, id) => (scope ? scope + "/" + id : id);

function sourcePath(owner, relative) {
  if (
    path.isAbsolute(relative) ||
    relative.includes("\\") ||
    /[:?#%]/.test(relative)
  )
    throw Error(owner + ": expected a project-relative file path: " + relative);
  const file = path.join(path.dirname(owner), relative);
  if (file === ".." || file.startsWith("../"))
    throw Error(owner + ": path leaves project: " + relative);
  return file;
}

function merge(original, patch) {
  if (!object(original) || !object(patch) || Object.hasOwn(patch, "$entity"))
    return patch;
  return Object.fromEntries([
    ...Object.entries(original),
    ...Object.entries(patch).map(([key, value]) => [
      key,
      merge(Object.hasOwn(original, key) ? original[key] : undefined, value),
    ]),
  ]);
}

// References remain marked until the complete owning scene has been assembled.
function references(value, visit) {
  if (Array.isArray(value)) return value.map((item) => references(item, visit));
  if (!object(value)) return value;
  if (Object.hasOwn(value, "$entity")) {
    if (
      Object.keys(value).length !== 1 ||
      typeof value.$entity !== "string" ||
      !value.$entity.trim()
    )
      throw Error("Entity reference must be a single nonempty {$entity: id}");
    return visit(value.$entity);
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, references(v, visit)]),
  );
}

function prepare(entity, scope, owner, entry) {
  const result = { ...entity };
  if (result.parent) result.parent = scoped(scope, result.parent);
  if (result.components)
    result.components = references(result.components, (id) => ({
      $entity: id.startsWith("/") ? id : scoped(scope, id),
    }));
  const rebase = (asset) =>
    path.relative(path.dirname(entry), sourcePath(owner, asset));
  if (result.asset) result.asset = rebase(result.asset);
  if (result.lod?.asset)
    result.lod = { ...result.lod, asset: rebase(result.lod.asset) };
  return result;
}

function multiply(a, b) {
  const [x, y, z, w] = a,
    [i, j, k, r] = b;
  return [
    w * i + x * r + y * k - z * j,
    w * j + y * r + z * i - x * k,
    w * k + z * r + x * j - y * i,
    w * r - x * i - y * j - z * k,
  ];
}

function place(entity, instance) {
  // Only root poses receive instance TRS. Children keep their local transform.
  if (entity.parent) return;
  const q = instance.rotation || [0, 0, 0, 1];
  const scale = instance.scale ?? 1;
  const rotate = (v) =>
    multiply(multiply(q, [...v, 0]), [-q[0], -q[1], -q[2], q[3]]).slice(0, 3);
  if (instance.position || instance.rotation || instance.scale !== undefined) {
    const rotated = rotate(entity.position || [0, 0, 0]);
    entity.position = rotated.map(
      (v, i) => v * scale + (instance.position?.[i] ?? 0),
    );
  }
  if (instance.rotation) {
    entity.rotation = multiply(q, entity.rotation || [0, 0, 0, 1]);
    if (entity.body?.velocity)
      entity.body = { ...entity.body, velocity: rotate(entity.body.velocity) };
  }
  if (scale !== 1) {
    const scaled = (vector) => vector.map((v) => v * scale);
    entity.scale = scaled(entity.scale || [1, 1, 1]);
    if (entity.body?.colliders) {
      entity.body = { ...entity.body, colliders: entity.body.colliders.map((part) => ({
        ...part,
        ...(part.position && { position: scaled(part.position) }),
        ...(part.size && { size: scaled(part.size) }),
        ...(part.radius !== undefined && { radius: part.radius * scale }),
        ...(part.height !== undefined && { height: part.height * scale }),
      })) };
    }
  }
}

export async function composeScene(root, entry = "scene.json", edited, overlay = new Map(), dependencies, {bake=true}={}) {
  if (!scenePath(entry) && !/^assets\/.+\.json$/.test(entry))
    throw Error("Invalid scene path: " + entry);
  const documents = new Map();
  async function load(file) {
    if (!documents.has(file)) {
      let data = file === entry && edited !== undefined ? edited : overlay.get(file);
      if (data === undefined) {
        const bytes = await readFile(await projectPath(root, file));
        dependencies?.set(file, bytes);
        data = JSON.parse(bytes.toString("utf8"));
      }
      validateLayout(data);
      documents.set(file, data);
    }
    return documents.get(file);
  }
  async function expand(file, scope, ancestors) {
    if (ancestors.includes(file))
      throw Error(
        "Cyclic scene inclusion: " + [...ancestors, file].join(" → "),
      );
    const scene = await load(file);
    if ((ancestors.length || scene.fragment || file.startsWith("prefabs/")) && Object.keys(scene.resources || {}).length)
      throw Error(file + ": declare shared data resources on the root level");
    if (ancestors.length && scene.navigation)
      throw Error(file + ": declare the navigation surface on the root level");
    const entities = new Map(),
      identifiers = new Set();
    function register(id) {
      if (identifiers.has(id)) throw Error(file + ": duplicate local ID " + id);
      identifiers.add(id);
    }
    function add(entity) {
      if (entities.has(entity.id))
        throw Error(file + ": duplicate expanded entity " + entity.id);
      entities.set(entity.id, entity);
    }
    for (const source of scene.entities || []) {
      register(source.id);
      add({
        ...prepare(source, scope, file, entry),
        id: scoped(scope, source.id),
      });
    }
    for (const instance of scene.instances || []) {
      register(instance.id);
      if (
        instance.rotation &&
        Math.abs(instance.rotation.reduce((n, v) => n + v * v, 0) - 1) > 0.002
      )
        throw Error(
          file +
            ": instance rotation must be a unit quaternion: " +
            instance.id,
        );
      const childFile = sourcePath(file, instance.source);
      if (!scenePath(childFile))
        throw Error(
          file + ": instance source must be a scene or prefab: " + childFile,
        );
      const childScope = scoped(scope, instance.id);
      const children = await expand(childFile, childScope, [
        ...ancestors,
        file,
      ]);
      for (const [local, patch] of Object.entries(instance.overrides || {})) {
        const id = scoped(childScope, local);
        if (!children.has(id))
          throw Error(file + ": unknown override target " + id);
        if (Object.hasOwn(patch, "id"))
          throw Error(file + ": cannot override entity ID " + id);
        children.set(
          id,
          merge(children.get(id), prepare(patch, childScope, file, entry)),
        );
      }
      for (const entity of children.values()) {
        place(entity, instance);
        add(entity);
      }
    }
    return entities;
  }
  function resolveReferences(entities, keepMarkers, isFragment = false) {
    return [...entities.values()].map((entity) => {
      if (!entity.components) return entity;
      return {
        ...entity,
        components: references(entity.components, (id) => {
          const external = id.startsWith("/");
          const target = external ? id.slice(1) : id;
          if (keepMarkers && external) throw Error("A spawnable needs local entity references: " + id);
          if (!target || (!entities.has(target) && !(isFragment && external)))
            throw Error(
              entry + ": " + entity.id + " references missing entity " + id,
            );
          return keepMarkers ? { $entity: target } : target;
        }),
      };
    });
  }
  const entities = await expand(entry, "", []);
  const { instances, spawnables, fragment, ...compiled } = await load(entry);
  compiled.entities = resolveReferences(entities, false, fragment === true || entry.startsWith("prefabs/"));
  if (spawnables) {
    const library = [];
    for (const [name, source] of Object.entries(spawnables)) {
      const child = sourcePath(entry, source);
      if (!name.trim() || !scenePath(child))
        throw Error("Invalid spawnable " + name + ": " + source);
      const template = await expand(child, "", [entry]);
      await validateScene(root, {
        version: 1,
        entities: resolveReferences(template, false),
      });
      library.push([name, resolveReferences(template, true)]);
    }
    compiled.prefab_library = Object.fromEntries(library);
  }
  await validateScene(root, compiled);
  if (bake && compiled.lighting?.environment) await (await import("./probe-bake.mjs")).bakeProbes(root,entry,compiled,dependencies);
  return compiled;
}
