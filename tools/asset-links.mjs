import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { exists, projectPath } from "./files.mjs";
import {
  assetLinkTransaction,
  normalizeRel,
  relativeFromDoc,
  resolveFromDoc,
} from "./asset-link-transaction.mjs";

export { normalizeRel, resolveFromDoc } from "./asset-link-transaction.mjs";
import { scenePath } from "./scenes.mjs";

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function requireGlb(name, label) {
  const path = normalizeRel(name);
  if (!path.endsWith(".glb") || path.includes("\\") || /[:?#%]/.test(path))
    throw Error("Expected a project .glb path for " + label);
  return path;
}

function isImportReceipt(path) {
  return /^\.engine-imports\/[^/]+\.json$/.test(path);
}

function visitModelFields(node, visit) {
  if (!object(node)) return;
  if (typeof node.asset === "string") visit(node, "asset", node.asset);
  if (object(node.lod) && typeof node.lod.asset === "string")
    visit(node.lod, "asset", node.lod.asset);
}

function sceneReferences(doc, owner, source) {
  const hits = [];
  for (const entity of doc.entities || []) {
    visitModelFields(entity, (_node, _key, asset) => {
      if (resolveFromDoc(owner, asset) === source) hits.push("entity");
    });
  }
  for (const instance of doc.instances || []) {
    if (!object(instance?.overrides)) continue;
    for (const patch of Object.values(instance.overrides)) {
      visitModelFields(patch, (_node, _key, asset) => {
        if (resolveFromDoc(owner, asset) === source) hits.push("override");
      });
    }
  }
  return hits;
}

function rewriteScene(doc, owner, source, target) {
  let changed = false;
  const rewrite = (node) => {
    visitModelFields(node, (holder, key, asset) => {
      if (resolveFromDoc(owner, asset) !== source) return;
      holder[key] = relativeFromDoc(owner, target);
      changed = true;
    });
  };
  for (const entity of doc.entities || []) rewrite(entity);
  for (const instance of doc.instances || []) {
    if (!object(instance?.overrides)) continue;
    for (const patch of Object.values(instance.overrides)) rewrite(patch);
  }
  return changed;
}

function importReferences(doc, source) {
  const hits = [];
  if (typeof doc.asset === "string" && normalizeRel(doc.asset) === source)
    hits.push("asset");
  if (typeof doc.lodAsset === "string" && normalizeRel(doc.lodAsset) === source)
    hits.push("lodAsset");
  return hits;
}

function rewriteImport(doc, source, target) {
  let changed = false;
  if (typeof doc.asset === "string" && normalizeRel(doc.asset) === source) {
    doc.asset = target;
    changed = true;
  }
  if (typeof doc.lodAsset === "string" && normalizeRel(doc.lodAsset) === source) {
    doc.lodAsset = target;
    changed = true;
  }
  return changed;
}

async function listLinkDocuments(root) {
  const paths = new Set();
  if (await exists(await projectPath(root, "scene.json"))) paths.add("scene.json");
  for (const dir of ["scenes", "prefabs"]) {
    const base = await projectPath(root, dir);
    if (!(await exists(base))) continue;
    for (const entry of await readdir(base, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = normalizeRel(
        join(dir, relative(base, entry.parentPath), entry.name),
      );
      if (scenePath(path)) paths.add(path);
    }
  }
  const imports = await projectPath(root, ".engine-imports");
  if (await exists(imports)) {
    for (const file of (await readdir(imports)).sort()) {
      if (!file.endsWith(".json") || file.startsWith(".")) continue;
      paths.add(".engine-imports/" + file);
    }
  }
  return [...paths].sort();
}

export async function listSceneDocuments(root) {
  const paths = await listLinkDocuments(root);
  return paths.filter((path) => !isImportReceipt(path));
}

const glbLinkDomain = {
  requirePath: requireGlb,
  missingMessage: (sourcePath) => "Missing model: " + sourcePath,
  listDocuments: listLinkDocuments,
  referencesInDocument(path, doc, sourcePath) {
    if (isImportReceipt(path)) return importReferences(doc, sourcePath);
    return object(doc) ? sceneReferences(doc, path, sourcePath) : [];
  },
  rewriteDocument(path, doc, sourcePath, targetPath) {
    return isImportReceipt(path)
      ? rewriteImport(doc, sourcePath, targetPath)
      : rewriteScene(doc, path, sourcePath, targetPath);
  },
};

/**
 * Inspect or relocate a cooked project .glb and documents that reference it.
 *
 * assetLinks(root, { op: "inspect"|"move", source, to?, expectedRevision?, dryRun? })
 *
 * Locate real model references in scene/prefab documents and .engine-imports
 * receipts. Returns stable project-relative affected paths and a digest revision.
 * Move updates only entity/override asset and lod.asset (and receipt asset/lodAsset),
 * preserves source/settings/id fields, checks bounds/symlinks/collisions, supports
 * revision CAS and dry-run, and rolls back on failure.
 */
export async function assetLinks(root, args = {}) {
  return assetLinkTransaction(root, args, glbLinkDomain);
}