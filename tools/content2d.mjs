import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { atomicWrite, exists, projectPath } from "./files.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const INDEX_REL = ".mauri2d/index.json";

function walkAssetIds(node, found) {
  if (Array.isArray(node)) {
    for (const item of node) walkAssetIds(item, found);
    return;
  }
  if (!node || typeof node !== "object") return;
  if (typeof node.asset === "string") found.add(node.asset);
  for (const value of Object.values(node)) walkAssetIds(value, found);
}

async function readProjectFile(root, rel, label) {
  try {
    return await readFile(await projectPath(root, rel));
  } catch (e) {
    if (e.code === "ENOENT") throw Error(`Missing file: ${rel} (${label})`);
    throw e;
  }
}

async function loadPrevious(root) {
  try {
    const raw = await readFile(await projectPath(root, INDEX_REL), "utf8");
    const doc = JSON.parse(raw);
    if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { assets: {}, scenes: {} };
    const assets =
      doc.assets && typeof doc.assets === "object" && !Array.isArray(doc.assets)
        ? doc.assets
        : {};
    const scenes =
      doc.scenes && typeof doc.scenes === "object" && !Array.isArray(doc.scenes)
        ? doc.scenes
        : {};
    return { assets, scenes };
  } catch (e) {
    if (e.code === "ENOENT") return { assets: {}, scenes: {} };
    if (e instanceof SyntaxError) throw Error(".mauri2d/index.json is not valid JSON");
    throw e;
  }
}

function entryChanged(prev, sha256) {
  return !prev || typeof prev.sha256 !== "string" || prev.sha256 !== sha256;
}

/**
 * Index project assets and scene dependency graph.
 * Identity is by id (rename keeps id). write=false has no side effects.
 */
export async function indexContent(root, project, { write = false } = {}) {
  if (!project || typeof project !== "object" || Array.isArray(project))
    throw Error("Expected project object");
  const { scenes, assets } = project;
  if (!scenes || typeof scenes !== "object" || Array.isArray(scenes))
    throw Error("project.scenes must be an object");
  if (!assets || typeof assets !== "object" || Array.isArray(assets))
    throw Error("project.assets must be an object");

  const previous = await loadPrevious(root);
  const usedBy = new Map();
  for (const id of Object.keys(assets)) usedBy.set(id, new Set());

  const sceneMeta = {};
  const sceneBytes = new Map();
  const changed = new Set();
  const affected = new Set();

  for (const [sceneId, rel] of Object.entries(scenes)) {
    if (typeof rel !== "string" || !rel)
      throw Error(`project.scenes.${sceneId}: expected a relative path`);
    const bytes = await readProjectFile(root, rel, `scene "${sceneId}"`);
    const sha256 = digest(bytes);
    sceneMeta[sceneId] = { path: rel, sha256, bytes: bytes.length };
    sceneBytes.set(sha256, bytes);
    if (entryChanged(previous.scenes[sceneId], sha256)) {
      changed.add(sceneId);
      affected.add(sceneId);
    }

    let doc;
    try {
      doc = JSON.parse(bytes.toString("utf8"));
    } catch (e) {
      if (e instanceof SyntaxError)
        throw Error(`Scene "${sceneId}" (${rel}) is not valid JSON`);
      throw e;
    }

    const refs = new Set();
    walkAssetIds(doc, refs);
    for (const assetId of refs) {
      if (!Object.hasOwn(assets, assetId))
        throw Error(
          `Missing asset "${assetId}" referenced from scene "${sceneId}" (${rel})`,
        );
      usedBy.get(assetId).add(sceneId);
    }
  }

  const assetMeta = {};
  const assetBytes = new Map();
  for (const id of Object.keys(assets).sort()) {
    const rel = assets[id];
    if (typeof rel !== "string" || !rel)
      throw Error(`project.assets.${id}: expected a relative path`);
    const bytes = await readProjectFile(root, rel, `asset "${id}"`);
    const sha256 = digest(bytes);
    const users = [...usedBy.get(id)].sort();
    assetMeta[id] = { path: rel, sha256, bytes: bytes.length, usedBy: users };
    assetBytes.set(sha256, bytes);
    if (entryChanged(previous.assets[id], sha256)) {
      changed.add(id);
      for (const sceneId of users) affected.add(sceneId);
    }
  }

  const unused = Object.keys(assetMeta)
    .filter((id) => assetMeta[id].usedBy.length === 0)
    .sort();

  const removed = [
    ...Object.keys(previous.assets).filter((id) => !Object.hasOwn(assets, id)),
    ...Object.keys(previous.scenes).filter((id) => !Object.hasOwn(scenes, id)),
  ].sort();

  if (write) {
    const written = new Set();
    async function cacheBlob(sha256, bytes) {
      if (written.has(sha256)) return;
      written.add(sha256);
      const abs = await projectPath(root, `.mauri2d/cache/${sha256}`);
      if (!(await exists(abs))) await atomicWrite(abs, bytes);
    }
    for (const [sha256, bytes] of assetBytes) await cacheBlob(sha256, bytes);
    for (const [sha256, bytes] of sceneBytes) await cacheBlob(sha256, bytes);

    const index = { assets: {}, scenes: {} };
    for (const id of Object.keys(assetMeta).sort()) {
      const { path, sha256, bytes } = assetMeta[id];
      index.assets[id] = { path, sha256, bytes };
    }
    for (const id of Object.keys(sceneMeta).sort()) {
      const { path, sha256, bytes } = sceneMeta[id];
      index.scenes[id] = { path, sha256, bytes };
    }
    await atomicWrite(
      await projectPath(root, INDEX_REL),
      JSON.stringify(index, null, 2) + "\n",
    );
  }

  return {
    assets: assetMeta,
    unused,
    changed: [...changed].sort(),
    removed,
    affected: [...affected].sort(),
  };
}
