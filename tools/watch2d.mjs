import { lstat, readFile } from "node:fs/promises";
import { expandScene } from "../web/2d/scene-doc.mjs";
import { readProject } from "./project2d.mjs";
import { indexContent } from "./content2d.mjs";
import { projectPath } from "./files.mjs";

const PROJECT_REL = "project.2d.json";
const INDEX_REL = ".mauri2d/index.json";
const COALESCE_MS = 50;

async function fileSig(root, rel) {
  const abs = await projectPath(root, rel);
  try {
    const st = await lstat(abs);
    if (!st.isFile()) return `other:${st.mtimeMs}:${st.size}`;
    return `file:${st.mtimeMs}:${st.size}`;
  } catch (e) {
    if (e.code === "ENOENT") return "missing";
    throw e;
  }
}

function watchRels(project) {
  const rels = new Set([PROJECT_REL]);
  if (project) {
    rels.add(project.entry);
    for (const rel of Object.values(project.scenes)) rels.add(rel);
    for (const rel of Object.values(project.assets)) rels.add(rel);
  }
  return [...rels].sort();
}

async function fingerprint(root, project) {
  const parts = [];
  for (const rel of watchRels(project)) {
    parts.push(`${rel}=${await fileSig(root, rel)}`);
  }
  return parts.join("|");
}

async function loadRevisions(root) {
  const raw = await readFile(await projectPath(root, INDEX_REL), "utf8");
  const doc = JSON.parse(raw);
  const revisions = { assets: {}, scenes: {} };
  for (const [id, entry] of Object.entries(doc.assets ?? {})) {
    if (entry && typeof entry.sha256 === "string") revisions.assets[id] = entry.sha256;
  }
  for (const [id, entry] of Object.entries(doc.scenes ?? {})) {
    if (entry && typeof entry.sha256 === "string") revisions.scenes[id] = entry.sha256;
  }
  return revisions;
}

function pack(project, report, revisions) {
  return {
    project,
    changed: report.changed,
    affected: report.affected,
    removed: report.removed,
    unused: report.unused,
    revisions,
  };
}

async function validateScenes(root, project) {
  for (const [id, rel] of Object.entries(project.scenes ?? {})) {
    if (typeof rel !== "string" || !rel) {
      throw Error(`project.scenes.${id}: expected a relative path`);
    }
    let raw;
    try {
      raw = await readFile(await projectPath(root, rel), "utf8");
    } catch (e) {
      if (e.code === "ENOENT") throw Error(`Missing file: ${rel} (scene "${id}")`);
      throw e;
    }
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch (e) {
      if (e instanceof SyntaxError) {
        throw Error(`Scene "${id}" (${rel}) is not valid JSON`);
      }
      throw e;
    }
    try {
      expandScene(doc);
    } catch (e) {
      throw Error(`Scene "${id}" (${rel}): ${e.message}`);
    }
  }
}

export async function watchProject2d(root, { onChange, onError, intervalMs = 500 } = {}) {
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
    throw Error("Invalid interval");
  }

  let closed = false;
  let lastGood = null;
  let lastFp = await fingerprint(root, null);
  let lastScheduled = null;
  let debounce = null;
  let scanning = false;
  let pending = false;

  function emitError(err) {
    if (!closed) onError?.(err);
  }

  function emitChange(snapshot) {
    if (!closed) onChange?.(snapshot);
  }

  async function runScan({ force = false } = {}) {
    if (closed) return null;
    const fp = await fingerprint(root, lastGood?.project ?? null);
    if (!force && lastGood && fp === lastFp) return lastGood.snapshot;

    if (scanning) {
      pending = true;
      return lastGood?.snapshot ?? null;
    }
    scanning = true;
    try {
      for (;;) {
        if (closed) return lastGood?.snapshot ?? null;
        pending = false;
        try {
          const project = await readProject(root);
          await validateScenes(root, project);
          const report = await indexContent(root, project, { write: true });
          const revisions = await loadRevisions(root);
          const snapshot = pack(project, report, revisions);
          lastGood = { project, snapshot };
          lastFp = await fingerprint(root, project);
          lastScheduled = null;
          emitChange(snapshot);
          if (pending) continue;
          return snapshot;
        } catch (err) {
          emitError(err);
          lastFp = await fingerprint(root, lastGood?.project ?? null);
          lastScheduled = null;
          if (pending && !closed) continue;
          return lastGood?.snapshot ?? null;
        }
      }
    } finally {
      scanning = false;
    }
  }

  function scheduleScan(fp) {
    if (closed) return;
    if (debounce && lastScheduled === fp) return;
    lastScheduled = fp;
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      debounce = null;
      void runScan().catch(emitError);
    }, COALESCE_MS);
  }

  const pollTimer = setInterval(() => {
    void (async () => {
      if (closed) return;
      try {
        const fp = await fingerprint(root, lastGood?.project ?? null);
        if (closed) return;
        if (fp !== lastFp) scheduleScan(fp);
      } catch (err) {
        emitError(err);
      }
    })().catch(emitError);
  }, intervalMs);

  return {
    scan: (opts) => runScan(opts),
    close() {
      closed = true;
      clearInterval(pollTimer);
      if (debounce) clearTimeout(debounce);
      debounce = null;
      lastScheduled = null;
    },
  };
}
