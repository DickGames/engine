// Project-relative capture JSON read. Read-only; no game code execution.
import { readFile } from "node:fs/promises";
import { projectPath } from "./files.mjs";

/**
 * Read a project-relative capture JSON.
 * Confined via projectPath; keeps the caller-facing path in error text.
 */
export async function readCaptureJson(root, path) {
  if (typeof path !== "string" || !path) throw Error("Expected path");
  if (!path.endsWith(".json")) throw Error("Expected a .json path");
  const abs = await projectPath(root, path);
  let text;
  try {
    text = await readFile(abs, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") throw Error("Missing capture: " + path);
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw Error("Invalid capture JSON");
  }
}
