// Read-only lifetime inspection of a capture JSON. No game code execution.
import { readCaptureJson } from "./capture-file.mjs";
import { inspectLifetime } from "./scene-diagnostics.mjs";

const object = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Derive lifetime facts from a capture document `{ lifetime: { before, after } }`.
 * Does not invent snapshots; absent or malformed data throws.
 */
export function inspectLifetimeCapture(doc) {
  if (!object(doc)) throw Error("Expected capture object");
  if (!object(doc.lifetime)) throw Error("Expected lifetime object");
  if (!("before" in doc.lifetime)) throw Error("Expected lifetime.before");
  if (!("after" in doc.lifetime)) throw Error("Expected lifetime.after");
  return inspectLifetime(doc.lifetime.before, doc.lifetime.after);
}

/**
 * Read a project-relative capture JSON and compare lifetime.before/after.
 * Confined via projectPath; read-only, no execution.
 */
export async function lifetimeReport(root, options = {}) {
  if (!object(options) || Array.isArray(options))
    throw Error("Expected options object");
  const { path } = options;
  const doc = await readCaptureJson(root, path);
  const report = inspectLifetimeCapture(doc);
  return { path, ...report };
}
