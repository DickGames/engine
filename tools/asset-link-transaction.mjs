import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { posix, sep } from "node:path";
import { exists, projectPath } from "./files.mjs";
import { commitFiles } from "./file-transaction.mjs";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function normalizeRel(name) {
  if (typeof name !== "string" || !name || name.includes("\0"))
    throw Error("Expected a project-relative path");
  return name.split(sep).join("/");
}

export function resolveFromDoc(owner, asset) {
  if (
    typeof asset !== "string" ||
    !asset ||
    posix.isAbsolute(asset) ||
    asset.includes("\\") ||
    /[:?#%]/.test(asset)
  )
    return null;
  const file = posix.join(posix.dirname(owner), asset);
  if (file === ".." || file.startsWith("../")) return null;
  return file;
}

export function relativeFromDoc(owner, target) {
  const rel = posix.relative(posix.dirname(owner), target);
  if (!rel || posix.isAbsolute(rel))
    throw Error(owner + ": cannot express asset path for " + target);
  const resolved = posix.join(posix.dirname(owner), rel);
  if (resolved === ".." || resolved.startsWith("../"))
    throw Error(owner + ": cannot express asset path for " + target);
  return rel;
}

export function revisionFor(files) {
  const hash = createHash("sha256");
  for (const { path, bytes } of [...files].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )) {
    hash.update(JSON.stringify([path, digest(bytes)]));
  }
  return hash.digest("hex");
}

/**
 * @param {string} root project root (realpath)
 * @param {string} source raw source path
 * @param {{
 *   requirePath: (name: string, label: string) => string,
 *   missingMessage: (sourcePath: string) => string,
 *   listDocuments: (root: string) => Promise<string[]>,
 *   referencesInDocument: (path: string, doc: unknown, sourcePath: string) => string[],
 * }} domain
 */
export async function loadLinkState(root, source, domain) {
  const sourcePath = domain.requirePath(source, "source");
  const absSource = await projectPath(root, sourcePath);
  if (!(await exists(absSource))) throw Error(domain.missingMessage(sourcePath));

  const docs = [];
  const affected = [];
  for (const path of await domain.listDocuments(root)) {
    const abs = await projectPath(root, path);
    const bytes = await readFile(abs);
    let doc;
    try {
      doc = JSON.parse(bytes.toString("utf8"));
    } catch {
      continue;
    }
    const hits = domain.referencesInDocument(path, doc, sourcePath);
    if (!hits.length) continue;
    affected.push(path);
    docs.push({
      path,
      abs,
      text: bytes.toString("utf8"),
      bytes,
      doc,
    });
  }

  const sourceBytes = await readFile(absSource);
  const revision = revisionFor([
    { path: sourcePath, bytes: sourceBytes },
    ...docs.map((d) => ({ path: d.path, bytes: d.bytes })),
  ]);
  return {
    source: sourcePath,
    absSource,
    sourceBytes,
    revision,
    affected,
    docs,
  };
}

/**
 * @param {string} root project root (realpath)
 * @param {{ source: string, to?: string, expectedRevision?: string, dryRun?: boolean }} opts
 * @param {{
 *   requirePath: (name: string, label: string) => string,
 *   missingMessage: (sourcePath: string) => string,
 *   listDocuments: (root: string) => Promise<string[]>,
 *   referencesInDocument: (path: string, doc: unknown, sourcePath: string) => string[],
 *   rewriteDocument: (path: string, doc: unknown, sourcePath: string, targetPath: string) => boolean,
 * }} domain
 */
export async function moveLinkedAsset(root, opts, domain) {
  const { source, to, expectedRevision, dryRun = false } = opts;
  if (typeof dryRun !== "boolean") throw Error("Expected boolean dryRun");
  if (typeof to !== "string") throw Error("Expected destination path");
  const target = domain.requirePath(to, "to");
  const state = await loadLinkState(root, source, domain);
  if (target === state.source) throw Error("Source and destination are the same");
  if (
    expectedRevision !== undefined &&
    (typeof expectedRevision !== "string" ||
      !/^[a-f0-9]{64}$/.test(expectedRevision))
  )
    throw Error("Expected sha256 expectedRevision");
  if (expectedRevision !== undefined && expectedRevision !== state.revision) {
    throw Error("Revision conflict; current revision: " + state.revision);
  }

  const absTarget = await projectPath(root, target);
  if (await exists(absTarget)) throw Error("Destination exists: " + target);

  const planned = [];
  for (const doc of state.docs) {
    const next = structuredClone(doc.doc);
    const changed = domain.rewriteDocument(
      doc.path,
      next,
      state.source,
      target,
    );
    if (!changed) throw Error("Failed to rewrite references in " + doc.path);
    const text = JSON.stringify(next, null, 2) + "\n";
    planned.push({
      path: doc.path,
      abs: doc.abs,
      original: doc.text,
      text,
      bytes: Buffer.from(text),
    });
  }

  const proposedRevision = revisionFor([
    { path: target, bytes: state.sourceBytes },
    ...planned.map((p) => ({ path: p.path, bytes: p.bytes })),
  ]);

  const result = {
    source: state.source,
    to: target,
    revision: state.revision,
    proposedRevision,
    affected: state.affected,
    dryRun,
  };
  if (dryRun) return result;

  /** @type {{ path: string, before: Buffer | null, after: Buffer | null }[]} */
  const changes = [];
  for (const file of planned) {
    const current = await readFile(file.abs);
    if (!current.equals(file.bytes)) {
      if (!current.equals(Buffer.from(file.original, "utf8")))
        throw Error("Revision conflict: " + file.path);
      changes.push({ path: file.path, before: current, after: file.bytes });
    }
  }
  if (!state.sourceBytes.equals(await readFile(state.absSource)))
    throw Error("Revision conflict: " + state.source);
  changes.push({ path: target, before: null, after: state.sourceBytes });
  changes.push({
    path: state.source,
    before: state.sourceBytes,
    after: null,
  });
  await commitFiles(root, changes);

  return { ...result, revision: proposedRevision, dryRun: false };
}

/**
 * @param {string} root
 * @param {Record<string, unknown>} args
 * @param {Parameters<typeof moveLinkedAsset>[2]} domain
 */
export async function assetLinkTransaction(root, args, domain) {
  if (!args || typeof args !== "object" || Array.isArray(args))
    throw Error("Expected options object");
  const { op, source, to, expectedRevision, dryRun } = args;
  if (op !== "inspect" && op !== "move")
    throw Error("Expected op inspect or move");
  if (typeof source !== "string") throw Error("Expected source path");
  const base = await realpath(root);
  if (op === "inspect") {
    if (to !== undefined) throw Error("inspect does not take to");
    if (dryRun !== undefined) throw Error("inspect does not take dryRun");
    if (expectedRevision !== undefined)
      throw Error("inspect does not take expectedRevision");
    const state = await loadLinkState(base, source, domain);
    return {
      source: state.source,
      revision: state.revision,
      affected: state.affected,
    };
  }
  return moveLinkedAsset(base, { source, to, expectedRevision, dryRun }, domain);
}