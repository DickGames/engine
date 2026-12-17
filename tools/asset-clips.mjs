import { readFile } from "node:fs/promises";
import { exists, projectPath } from "./files.mjs";
import {
  listSceneDocuments,
  resolveFromDoc,
} from "./asset-links.mjs";
import { scenePath } from "./scenes.mjs";
import { modelInfo } from "./cook.mjs";
import { normalizeRel } from "./asset-link-transaction.mjs";

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const scoped = (scope, id) => (scope ? scope + "/" + id : id);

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

export function clipNamesFromEntity(entity) {
  const names = new Set();
  if (typeof entity?.animation === "string" && entity.animation.trim())
    names.add(entity.animation);
  if (object(entity?.animator?.states)) {
    for (const state of Object.values(entity.animator.states)) {
      if (typeof state?.clip === "string" && state.clip.trim())
        names.add(state.clip);
    }
  }
  return names;
}

function sceneLoader(root, cache) {
  return async function load(file) {
    if (!cache.has(file)) {
      const abs = await projectPath(root, file);
      if (!(await exists(abs))) return null;
      cache.set(
        file,
        JSON.parse(await readFile(abs, "utf8")),
      );
    }
    return cache.get(file);
  };
}

async function gatherAuthoredEntities(root, file, scope, ancestors, cache) {
  const load = sceneLoader(root, cache);
  if (ancestors.includes(file)) return new Map();
  const doc = await load(file);
  if (!doc) return new Map();
  const entities = new Map();
  for (const entity of doc.entities || []) {
    entities.set(scoped(scope, entity.id), { entity, owner: file });
  }
  for (const instance of doc.instances || []) {
    const childFile = resolveFromDoc(file, instance.source);
    if (!childFile || !scenePath(childFile)) continue;
    const childScope = scoped(scope, instance.id);
    const children = await gatherAuthoredEntities(
      root,
      childFile,
      childScope,
      [...ancestors, file],
      cache,
    );
    for (const [local, patch] of Object.entries(instance.overrides || {})) {
      const id = scoped(childScope, local);
      if (!children.has(id)) continue;
      const { entity, owner } = children.get(id);
      children.set(id, { entity: merge(entity, patch), owner });
    }
    for (const [id, item] of children) entities.set(id, item);
  }
  return entities;
}

/**
 * Clip names required by authored scenes/prefabs for a cooked .glb path.
 * Returns clip -> { file, entityId } for each distinct requirement.
 */
export async function requiredClipsForModel(root, assetRel) {
  const target = normalizeRel(assetRel);
  const requirements = new Map();
  const cache = new Map();
  for (const file of await listSceneDocuments(root)) {
    const expanded = await gatherAuthoredEntities(root, file, "", [], cache);
    for (const { entity, owner } of expanded.values()) {
      for (const asset of [entity.asset, entity.lod?.asset].filter(Boolean)) {
        const resolved = resolveFromDoc(owner, asset);
        if (resolved !== target) continue;
        for (const clip of clipNamesFromEntity(entity)) {
          if (!requirements.has(clip))
            requirements.set(clip, { file: owner, entityId: entity.id });
        }
      }
    }
  }
  return requirements;
}

/**
 * Reject a replacement GLB that drops clips still referenced in the project.
 */
export async function preflightModelReimport(root, assetRel, newBytes) {
  const modelPath = normalizeRel(assetRel);
  const available = new Set(modelInfo(newBytes).clipNames);
  const required = await requiredClipsForModel(root, modelPath);
  for (const [clip, { file, entityId }] of required) {
    if (available.has(clip)) continue;
    throw Error(
      file +
        " " +
        entityId +
        ": missing clip " +
        clip +
        " in " +
        modelPath,
    );
  }
}