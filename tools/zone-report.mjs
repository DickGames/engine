// Read-only inspection of captured simulation frames. No game code execution.
import { readCaptureJson } from "./capture-file.mjs";
import { inspectBodyChanges } from "./zone-physics.mjs";

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function sorted(ids) {
  return [...ids].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}

function finiteVec(value, label, issues) {
  if (!Array.isArray(value) || value.length !== 3) {
    issues.push("invalid " + label);
    return;
  }
  for (let i = 0; i < 3; i++) {
    const n = value[i];
    if (typeof n !== "number" || !Number.isFinite(n)) {
      issues.push("non-finite " + label);
      return;
    }
  }
}

function collectAssets(entity, id, ownership) {
  const paths = [];
  if (typeof entity.asset === "string" && entity.asset)
    paths.push(entity.asset);
  if (object(entity.lod) && typeof entity.lod.asset === "string" && entity.lod.asset)
    paths.push(entity.lod.asset);
  for (const asset of paths) {
    let entry = ownership.get(asset);
    if (!entry) {
      entry = { count: 0, owners: [] };
      ownership.set(asset, entry);
    }
    entry.count += 1;
    entry.owners.push(id);
  }
}

function assetsObject(ownership) {
  const out = {};
  for (const asset of sorted(ownership.keys())) {
    const entry = ownership.get(asset);
    out[asset] = { count: entry.count, owners: sorted(entry.owners) };
  }
  return out;
}

function observedCounters(doc) {
  const observed = {};
  for (const [key, value] of Object.entries(doc)) {
    if (typeof value === "boolean") observed[key] = value;
    else if (typeof value === "number" && Number.isFinite(value))
      observed[key] = value;
  }
  return observed;
}

function analyzeFrame(frame, index, previousIds, filterId) {
  if (!object(frame)) throw Error("Expected frames[" + index + "] object");
  if (!object(frame.camera))
    throw Error("Expected frames[" + index + "].camera object");
  if (!Array.isArray(frame.entities))
    throw Error("Expected frames[" + index + "].entities array");

  const issues = [];
  finiteVec(frame.camera.eye, "camera.eye", issues);
  finiteVec(frame.camera.target, "camera.target", issues);

  const seen = new Set();
  const duplicates = new Set();
  const visible = new Set();
  const ownership = new Map();
  const parents = {};

  for (const entity of frame.entities) {
    if (!object(entity)) {
      issues.push("invalid entity");
      continue;
    }
    const id = entity.id;
    if (typeof id !== "string" || !id) {
      issues.push("missing id");
      continue;
    }
    if (seen.has(id)) {
      duplicates.add(id);
      finiteVec(entity.position, "position:" + id, issues);
      collectAssets(entity, id, ownership);
      continue;
    }
    seen.add(id);

    finiteVec(entity.position, "position:" + id, issues);

    if (entity.parent !== undefined && entity.parent !== null) {
      if (typeof entity.parent !== "string" || !entity.parent)
        issues.push("invalid parent:" + id);
      else parents[id] = entity.parent;
    }

    if (entity.visible !== false) visible.add(id);
    collectAssets(entity, id, ownership);
  }

  for (const id of sorted(duplicates)) issues.push("duplicate id:" + id);

  for (const [id, parent] of Object.entries(parents)) {
    if (!seen.has(parent)) issues.push("missing parent:" + id + "->" + parent);
  }

  const current = seen;
  const created = [];
  const removed = [];
  const preserved = [];
  if (previousIds) {
    for (const id of current) {
      if (previousIds.has(id)) preserved.push(id);
      else created.push(id);
    }
    for (const id of previousIds) {
      if (!current.has(id)) removed.push(id);
    }
  } else {
    created.push(...current);
  }

  const match = (list) => {
    const ids = [...list];
    return filterId === undefined
      ? sorted(ids)
      : sorted(ids.filter((id) => id === filterId));
  };

  let assets = assetsObject(ownership);
  if (filterId !== undefined) {
    const filtered = {};
    for (const [asset, entry] of Object.entries(assets)) {
      if (!entry.owners.includes(filterId)) continue;
      filtered[asset] = {
        count: entry.owners.filter((id) => id === filterId).length,
        owners: [filterId],
      };
    }
    assets = filtered;
  }

  return {
    index,
    visible: match(visible),
    created: match(created),
    removed: match(removed),
    preserved: match(preserved),
    assets,
    parents: filterId === undefined
      ? Object.fromEntries(
          sorted(Object.keys(parents)).map((id) => [id, parents[id]]),
        )
      : parents[filterId]
        ? { [filterId]: parents[filterId] }
        : {},
    issues,
    ok: issues.length === 0,
    ids: current,
  };
}

/**
 * Derive author-facing facts from a capture document `{ frames, ...counters }`.
 * Passes through top-level finite numbers and booleans as `observed`.
 */
export function inspectFrames(doc, options = {}) {
  if (!object(doc)) throw Error("Expected capture object");
  if (!object(options) || Array.isArray(options))
    throw Error("Expected options object");
  const filterId = options.id;
  if (filterId !== undefined && (typeof filterId !== "string" || !filterId))
    throw Error("Expected string id filter");
  if (!Array.isArray(doc.frames)) throw Error("Expected frames array");

  const frames = [];
  let previousIds = null;
  for (let i = 0; i < doc.frames.length; i++) {
    const summary = analyzeFrame(doc.frames[i], i, previousIds, filterId);
    previousIds = summary.ids;
    const { ids: _ids, ...rest } = summary;
    frames.push(rest);
  }

  const report = {
    observed: observedCounters(doc),
    frames,
    ok: frames.every((frame) => frame.ok),
  };

  // Optional physics: omit when absent; require object with before/after when present.
  // Old captures without physics stay frame-only; no extra reads.
  if ("physics" in doc) {
    if (!object(doc.physics)) throw Error("Expected physics object");
    if (!("before" in doc.physics)) throw Error("Expected physics.before");
    if (!("after" in doc.physics)) throw Error("Expected physics.after");
    const physics = inspectBodyChanges(doc.physics.before, doc.physics.after);
    report.physics = physics;
    if (physics.issues.length > 0 || physics.orphaned.length > 0)
      report.ok = false;
  }

  return report;
}

/**
 * Read a project-relative capture JSON and summarize frames.
 * Confined via projectPath; read-only, no execution.
 */
export async function frameReport(root, options = {}) {
  if (!object(options) || Array.isArray(options))
    throw Error("Expected options object");
  const { path, id } = options;
  const doc = await readCaptureJson(root, path);
  const report = inspectFrames(doc, id === undefined ? {} : { id });
  return { path, ...report };
}
