import { lstat, readFile } from "node:fs/promises";
import { isAbsolute, sep } from "node:path";
import { projectPath } from "./files.mjs";

const PROJECT_REL = "project.2d.json";
const ROOT_KEYS = new Set([
  "version",
  "id",
  "title",
  "width",
  "height",
  "entry",
  "renderer",
  "scenes",
  "start",
  "assets",
]);
const ID_RE = /^[a-z][a-z0-9_-]*$/;
const RENDERERS = new Set(["canvas", "webgl2", "webgpu"]);
const ENTRY_RE = /\.(mjs|ts)$/;

function rejectUnknown(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw Error(`${label}: unknown key "${key}"`);
  }
}

function validateId(id, label) {
  if (typeof id !== "string" || !ID_RE.test(id))
    throw Error(
      `${label}: expected lowercase id matching /^[a-z][a-z0-9_-]*$/`,
    );
}

function validateRelPath(path, label) {
  if (typeof path !== "string" || !path)
    throw Error(`${label}: expected a project-relative path`);
  if (isAbsolute(path) || path.includes("\\") || path.includes(":") || path.includes("\0"))
    throw Error(`${label}: path must be a safe relative path`);
  const norm = sep === "\\" ? path.replace(/\\/g, "/") : path;
  if (norm === "." || norm === ".." || norm.startsWith("/"))
    throw Error(`${label}: path must be a safe relative path`);
  for (const segment of norm.split("/")) {
    if (segment === "..") throw Error(`${label}: path must not contain ..`);
    if (segment === "" || segment === ".")
      throw Error(`${label}: path must be a safe relative path`);
  }
}

function validateDim(n, label) {
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > 16384)
    throw Error(`${label}: expected integer from 1 to 16384`);
}

export function validateProject(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc))
    throw Error("project.2d.json must be an object");
  rejectUnknown(doc, ROOT_KEYS, "project.2d.json");
  if (doc.version !== 1) throw Error("project.2d.json version must be 1");
  validateId(doc.id, "project.2d.json id");
  if (typeof doc.title !== "string" || !doc.title)
    throw Error("project.2d.json title must be a non-empty string");
  validateDim(doc.width, "project.2d.json width");
  validateDim(doc.height, "project.2d.json height");
  validateRelPath(doc.entry, "project.2d.json entry");
  if (!ENTRY_RE.test(doc.entry))
    throw Error("project.2d.json entry must end with .mjs or .ts");
  if (!RENDERERS.has(doc.renderer))
    throw Error("project.2d.json renderer must be canvas, webgl2, or webgpu");
  if (!doc.scenes || typeof doc.scenes !== "object" || Array.isArray(doc.scenes))
    throw Error("project.2d.json scenes must be an object");
  if (!doc.assets || typeof doc.assets !== "object" || Array.isArray(doc.assets))
    throw Error("project.2d.json assets must be an object");

  const paths = [doc.entry];
  for (const [key, value] of Object.entries(doc.scenes)) {
    validateId(key, "project.2d.json scenes key");
    validateRelPath(value, `project.2d.json scenes.${key}`);
    paths.push(value);
  }
  for (const [key, value] of Object.entries(doc.assets)) {
    validateId(key, "project.2d.json assets key");
    validateRelPath(value, `project.2d.json assets.${key}`);
    paths.push(value);
  }

  validateId(doc.start, "project.2d.json start");
  if (!Object.hasOwn(doc.scenes, doc.start))
    throw Error("project.2d.json start must name a scene");

  const seen = new Set();
  for (const rel of paths) {
    if (seen.has(rel)) throw Error("project.2d.json duplicate path: " + rel);
    seen.add(rel);
  }

  return doc;
}

async function assertRegularFile(root, rel) {
  const abs = await projectPath(root, rel);
  let st;
  try {
    st = await lstat(abs);
  } catch (e) {
    if (e.code === "ENOENT") throw Error("Missing file: " + rel);
    throw e;
  }
  if (st.isSymbolicLink())
    throw Error("Symlinks are unsupported: " + rel);
  if (!st.isFile()) throw Error("Expected a regular file: " + rel);
}

export async function readProject(root) {
  const file = await projectPath(root, PROJECT_REL);
  let doc;
  try {
    doc = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") throw Error("Missing project.2d.json");
    if (e instanceof SyntaxError) throw Error("project.2d.json is not valid JSON");
    throw e;
  }
  validateProject(doc);
  await assertRegularFile(root, doc.entry);
  for (const rel of Object.values(doc.scenes)) await assertRegularFile(root, rel);
  for (const rel of Object.values(doc.assets)) await assertRegularFile(root, rel);
  return doc;
}