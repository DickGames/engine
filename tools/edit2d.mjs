import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { expandScene } from "../web/2d/scene-doc.mjs";
import { atomicWrite, projectPath } from "./files.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const FORBIDDEN = new Set(["id", "children", "proto", "__proto__", "prototype", "constructor"]);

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

async function load(root, path) {
  requireScenePath(path);
  const file = await projectPath(root, path);
  const bytes = await readFile(file);
  const text = bytes.toString("utf8");
  const doc = JSON.parse(text);
  const nodes = expandScene(doc);
  return { file, bytes, text, revision: digest(bytes), doc, nodes };
}

function findExplicit(nodes, path) {
  if (typeof path !== "string" || !path)
    throw Error("Expected node path");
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

function applyChanges(doc, changes) {
  if (!Array.isArray(changes) || !changes.length)
    throw Error("Expected nonempty changes");
  for (const change of changes) {
    if (!change || typeof change !== "object" || Array.isArray(change))
      throw Error("Expected change object");
    const { node: nodePath, set } = change;
    if (!set || typeof set !== "object" || Array.isArray(set))
      throw Error("Expected change.set object");
    const keys = Object.keys(set);
    for (const key of keys) {
      if (FORBIDDEN.has(key)) throw Error("Cannot set " + key);
    }
    const target = findExplicit(doc.nodes, nodePath);
    for (const key of keys) target[key] = set[key];
  }
}

async function writeChecked(file, expectedRevision, text) {
  const current = await readFile(file);
  if (digest(current) !== expectedRevision)
    throw Error("Revision conflict; current revision: " + digest(current));
  await atomicWrite(file, text);
  return digest(text);
}

export async function editScene2d(root, path, args = {}) {
  const { op } = args;
  if (!["inspect", "apply", "undo"].includes(op)) throw Error("Unknown op: " + op);
  requireScenePath(path);

  if (op === "inspect") {
    const doc = await load(root, path);
    let nodes = doc.nodes;
    if (args.node !== undefined) {
      if (typeof args.node !== "string" || !args.node)
        throw Error("Expected node path");
      nodes = nodes.filter((n) => n.path === args.node);
      if (!nodes.length) throw Error("Unknown node: " + args.node);
    }
    return { revision: doc.revision, nodes };
  }

  if (op === "undo") {
    const expectedRevision = requireRevision(args.expectedRevision);
    if (typeof args.source !== "string") throw Error("Expected source string");
    expandScene(JSON.parse(args.source));
    const doc = await load(root, path);
    if (doc.revision !== expectedRevision)
      throw Error("Revision conflict; current revision: " + doc.revision);
    const revision = await writeChecked(doc.file, expectedRevision, args.source);
    return {
      revision,
      undo: { op: "undo", expectedRevision: revision, source: doc.text },
    };
  }

  const expectedRevision = requireRevision(args.expectedRevision);
  if (args.dryRun !== undefined && typeof args.dryRun !== "boolean")
    throw Error("Expected boolean dryRun");
  const doc = await load(root, path);
  if (doc.revision !== expectedRevision)
    throw Error("Revision conflict; current revision: " + doc.revision);
  const next = structuredClone(doc.doc);
  applyChanges(next, args.changes);
  expandScene(next);
  const text = JSON.stringify(next, null, 2) + "\n";
  const revision = digest(text);
  const undo = { op: "undo", expectedRevision: revision, source: doc.text };
  if (args.dryRun) return { revision, undo, dryRun: true };
  await writeChecked(doc.file, expectedRevision, text);
  return { revision, undo };
}
