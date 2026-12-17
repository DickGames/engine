import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expandScene } from "../web/2d/scene-doc.mjs";
import { projectPath } from "./files.mjs";
import { commitFiles } from "./file-transaction.mjs";
import { readProject } from "./project2d.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const FORBIDDEN_SET = new Set([
  "id",
  "children",
  "proto",
  "__proto__",
  "prototype",
  "constructor",
]);
const ID_RE = /^[a-z][a-z0-9_-]*$/;

/**
 * batchEdit2d(root, { edits, dryRun })
 *
 * edits: nonempty array of Edit
 * dryRun: optional boolean — validate and plan writes without touching disk
 *
 * Edit:
 *   scene — project-relative path from project.2d.json scenes (must end with .scene.json)
 *   expectedRevision — sha256 hex digest of the file bytes before this edit
 *   changes — nonempty Change[] (apply mode)
 *   source — exact prior file text (restore mode for undo/redo); exclusive with changes
 *
 * Change (exactly one operation shape):
 *   { node, set } — merge scalar fields onto an explicit stored node (not id/children/proto)
 *   { node, remove: true } — remove an explicit node from its parent or root list
 *   { insert, parent? } — insert a new node; omit parent or use "" for doc.nodes root
 *   { node, components: { merge?, remove? } } — merge JSON objects per component name;
 *     remove lists component names to delete
 *
 * Returns { revisions: { [scene]: revision }, undo: { edits: Edit[] } }.
 * Pass undo back to batchEdit2d to reverse; repeat for redo.
 */
export async function batchEdit2d(root, { edits, dryRun = false } = {}) {
  if (typeof dryRun !== "boolean") throw Error("Expected boolean dryRun");
  if (!Array.isArray(edits) || !edits.length) throw Error("Expected nonempty edits");

  const project = await readProject(root);
  const allowedScenes = new Set(Object.values(project.scenes));
  const byScene = new Map();
  for (const edit of edits) {
    if (!edit || typeof edit !== "object" || Array.isArray(edit))
      throw Error("Expected edit object");
    const scene = requireScenePath(edit.scene);
    if (!allowedScenes.has(scene))
      throw Error("Scene is not registered in project.2d.json: " + scene);
    if (byScene.has(scene)) throw Error("Duplicate scene in edits: " + scene);
    byScene.set(scene, edit);
  }

  const planned = [];
  for (const [scene, edit] of byScene) {
    planned.push(await planEdit(root, scene, edit));
  }

  const revisions = {};
  for (const p of planned) revisions[p.scene] = p.proposedRevision;

  const undo = {
    edits: planned.map((p) => ({
      scene: p.scene,
      expectedRevision: p.proposedRevision,
      source: p.originalText,
    })),
  };

  if (dryRun) return { revisions, undo, dryRun: true };

  await commitFiles(
    root,
    planned.map((p) => ({
      path: p.scene,
      before: Buffer.from(p.originalText, "utf8"),
      after: Buffer.from(p.text, "utf8"),
    })),
  );

  return { revisions, undo };
}

function requireScenePath(path) {
  if (typeof path !== "string" || !path.endsWith(".scene.json") || path.includes("\0"))
    throw Error("Expected a .scene.json path");
  return path;
}

function requireRevision(value) {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    throw Error("Expected sha256 expectedRevision");
  return value;
}

function requireNodePath(path, label = "node") {
  if (typeof path !== "string" || path.includes("\0") || path.includes(".."))
    throw Error("Expected safe " + label + " path");
  if (path !== "" && !path.split("/").every((s) => s && ID_RE.test(s)))
    throw Error("Expected safe " + label + " path");
  return path;
}

async function planEdit(root, scene, edit) {
  const expectedRevision = requireRevision(edit.expectedRevision);
  const file = await projectPath(root, scene);
  const originalText = (await readFile(file)).toString("utf8");
  const revision = digest(originalText);
  if (revision !== expectedRevision)
    throw Error("Revision conflict: " + scene + "; current revision: " + revision);

  let text;
  if (Object.hasOwn(edit, "source")) {
    if (typeof edit.source !== "string") throw Error("Expected source string");
    if (Object.hasOwn(edit, "changes") && edit.changes !== undefined)
      throw Error("Expected changes or source, not both");
    expandScene(JSON.parse(edit.source));
    text = edit.source;
  } else {
    if (!Array.isArray(edit.changes) || !edit.changes.length)
      throw Error("Expected nonempty changes");
    const doc = structuredClone(JSON.parse(originalText));
    for (const change of edit.changes) applyChange(doc, change);
    expandScene(doc);
    text = JSON.stringify(doc, null, 2) + "\n";
  }

  return {
    scene,
    file,
    expectedRevision,
    originalText,
    text,
    proposedRevision: digest(text),
  };
}

function findExplicit(nodes, path) {
  requireNodePath(path);
  const parts = path.split("/");
  let list = nodes;
  let node = null;
  for (const id of parts) {
    if (!Array.isArray(list)) throw Error("Unknown node: " + path);
    node = list.find((n) => n && n.id === id);
    if (!node) throw Error("Unknown node: " + path);
    list = node.children;
  }
  return node;
}

function locate(nodes, path) {
  if (!path) return { list: nodes, index: -1, node: null };
  requireNodePath(path);
  const parts = path.split("/");
  if (parts.length === 1) {
    const index = nodes.findIndex((n) => n && n.id === parts[0]);
    if (index < 0) throw Error("Unknown node: " + path);
    return { list: nodes, index, node: nodes[index] };
  }
  const parentPath = parts.slice(0, -1).join("/");
  const id = parts[parts.length - 1];
  const parent = findExplicit(nodes, parentPath);
  if (!Array.isArray(parent.children)) parent.children = [];
  const index = parent.children.findIndex((n) => n && n.id === id);
  if (index < 0) throw Error("Unknown node: " + path);
  return { list: parent.children, index, node: parent.children[index] };
}

function assertInsertNode(raw, ctx) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw Error(ctx + " must be a node object");
  if (typeof raw.id !== "string" || !ID_RE.test(raw.id))
    throw Error(ctx + ".id must match " + ID_RE);
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_SET.has(key) && key !== "children") continue;
    if (key === "proto") throw Error("Cannot set proto");
  }
  return structuredClone(raw);
}

function mergeComponents(target, merge) {
  if (!merge || typeof merge !== "object" || Array.isArray(merge))
    throw Error("Expected components.merge object");
  if (!target.components || typeof target.components !== "object")
    target.components = {};
  for (const [name, value] of Object.entries(merge)) {
    if (typeof name !== "string" || !name || FORBIDDEN_SET.has(name))
      throw Error("Unsafe component name: " + name);
    const prev = target.components[name];
    if (isPlain(prev) && isPlain(value)) {
      target.components[name] = deepMerge(prev, value);
    } else {
      target.components[name] = structuredClone(value);
    }
  }
}

function isPlain(v) {
  return v && typeof v === "object" && !Array.isArray(v);
}

function deepMerge(base, override) {
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (FORBIDDEN_SET.has(k)) throw Error("Unsafe component key: " + k);
    out[k] = isPlain(out[k]) && isPlain(v) ? deepMerge(out[k], v) : structuredClone(v);
  }
  return out;
}

function applyChange(doc, change) {
  if (!change || typeof change !== "object" || Array.isArray(change))
    throw Error("Expected change object");
  const hasSet = Object.hasOwn(change, "set");
  const hasRemove = change.remove === true;
  const hasInsert = Object.hasOwn(change, "insert");
  const hasComponents = Object.hasOwn(change, "components");

  const opCount =
    (hasSet ? 1 : 0) + (hasRemove ? 1 : 0) + (hasInsert ? 1 : 0) + (hasComponents ? 1 : 0);
  if (opCount !== 1) throw Error("Expected exactly one change operation");

  if (hasRemove) {
    const path = requireNodePath(change.node);
    const { list, index } = locate(doc.nodes, path);
    list.splice(index, 1);
    return;
  }

  if (hasInsert) {
    const node = assertInsertNode(change.insert, "insert");
    const parent = change.parent === undefined ? "" : requireNodePath(change.parent, "parent");
    const list = parent ? (findExplicit(doc.nodes, parent).children ??= []) : doc.nodes;
    if (list.some((n) => n && n.id === node.id))
      throw Error("Duplicate sibling id: " + node.id);
    list.push(node);
    return;
  }

  if (hasComponents) {
    const path = requireNodePath(change.node);
    const target = findExplicit(doc.nodes, path);
    const { merge, remove } = change.components || {};
    if (merge !== undefined) mergeComponents(target, merge);
    if (remove !== undefined) {
      if (!Array.isArray(remove))
        throw Error("Expected components.remove array");
      for (const name of remove) {
        if (typeof name !== "string" || !name || FORBIDDEN_SET.has(name))
          throw Error("Unsafe component name: " + name);
        if (target.components) delete target.components[name];
      }
    }
    if (merge === undefined && remove === undefined)
      throw Error("Expected components.merge and/or components.remove");
    return;
  }

  const path = requireNodePath(change.node);
  const { set } = change;
  if (!set || typeof set !== "object" || Array.isArray(set))
    throw Error("Expected change.set object");
  for (const key of Object.keys(set)) {
    if (FORBIDDEN_SET.has(key)) throw Error("Cannot set " + key);
  }
  const target = findExplicit(doc.nodes, path);
  for (const key of Object.keys(set)) target[key] = set[key];
}