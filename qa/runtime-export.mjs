/**
 * Reproducible local staging/verification for independent Rust scene games.
 * Stages developer source-kit build inputs only (not Game SDK platform packs).
 */
import { createHash } from "node:crypto";
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
} from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { atomicWrite, exists, projectPath } from "../tools/files.mjs";

export const MANIFEST = "source-kit.manifest.json";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

const OPTIONAL_ROOT = [
  "Cargo.lock",
  "game.json",
  "ui.json",
  "web-budget.json",
  "districts.json",
  "components.schema.json",
  "resources.schema.json",
];

const EXCLUDED_DIRS = new Set([
  ".engine-cache",
  ".engine-imports",
  ".git",
  "build",
  "captures",
  "credentials",
  "dist",
  "node_modules",
  "private",
  "sources",
  "target",
]);

function normalizeRel(name) {
  if (typeof name !== "string" || !name || name.includes("\0"))
    throw Error("Expected a project-relative path");
  return name.split(sep).join("/");
}

function isSceneDoc(doc) {
  return (
    doc !== null &&
    typeof doc === "object" &&
    !Array.isArray(doc) &&
    doc.version === 1 &&
    (Array.isArray(doc.entities) || Array.isArray(doc.instances))
  );
}

function isSecretName(name) {
  const lower = name.toLowerCase();
  return (
    lower === ".env" ||
    lower.startsWith(".env.") ||
    lower === "credentials" ||
    lower === "credentials.json" ||
    lower === "private" ||
    lower.endsWith(".pem") ||
    lower.endsWith(".key")
  );
}

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function visitModelFields(node, visit) {
  if (!object(node)) return;
  if (typeof node.asset === "string") visit(node.asset);
  if (object(node.lod) && typeof node.lod.asset === "string")
    visit(node.lod.asset);
}

function resolveAssetRef(owner, asset) {
  if (
    typeof asset !== "string" ||
    !asset ||
    asset.includes("\0") ||
    asset.includes("\\") ||
    /[:?#%]/.test(asset)
  )
    return null;
  const parts = normalizeRel(owner).split("/");
  parts.pop();
  for (const segment of asset.replaceAll("\\", "/").split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (!parts.length) return null;
      parts.pop();
      continue;
    }
    parts.push(segment);
  }
  const file = parts.join("/");
  if (!file || file.startsWith("..")) return null;
  return file;
}

function collectAssetRefs(doc, owner, into) {
  if (!object(doc)) return;
  const take = (asset) => {
    const resolved = resolveAssetRef(owner, asset);
    if (resolved) into.add(resolved);
  };
  for (const entity of doc.entities || []) visitModelFields(entity, take);
  for (const instance of doc.instances || []) {
    if (!object(instance?.overrides)) continue;
    for (const patch of Object.values(instance.overrides))
      visitModelFields(patch, take);
  }
}

function isAuthoredScenePath(path, rootScenes) {
  return (
    path === "scene.json" ||
    path.startsWith("scenes/") ||
    path.startsWith("prefabs/") ||
    rootScenes.includes(path)
  );
}

async function requireDirectory(path, label) {
  if (typeof path !== "string" || !path) throw Error("Expected " + label);
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (error.code === "ENOENT") throw Error("Expected " + label);
    throw error;
  }
  if (info.isSymbolicLink())
    throw Error("Symlinks are unsupported: " + label);
  if (!info.isDirectory()) throw Error("Expected " + label + " directory");
  return path;
}

async function walkDir(root, dirRel, files) {
  const abs = await projectPath(root, dirRel);
  if (!(await exists(abs))) return;
  for (const ent of await readdir(abs, { withFileTypes: true })) {
    if (!ent.name || ent.name.startsWith(".")) continue;
    if (EXCLUDED_DIRS.has(ent.name) || isSecretName(ent.name)) continue;
    const child = normalizeRel(join(dirRel, ent.name));
    if (ent.isSymbolicLink())
      throw Error("Symlinks are unsupported: " + child);
    if (ent.isDirectory()) await walkDir(root, child, files);
    else if (ent.isFile()) {
      const underScenes =
        dirRel === "scenes" ||
        dirRel.startsWith("scenes/") ||
        dirRel === "prefabs" ||
        dirRel.startsWith("prefabs/");
      if (underScenes && !ent.name.endsWith(".json")) continue;
      files.add(child);
    }
  }
}

async function listRootSceneFiles(root) {
  const found = [];
  const abs = await realpath(root);
  for (const ent of await readdir(abs, { withFileTypes: true })) {
    if (ent.isSymbolicLink() && ent.name.endsWith(".json"))
      throw Error("Symlinks are unsupported: " + ent.name);
    if (!ent.isFile() || !ent.name.endsWith(".json")) continue;
    if (ent.name === "scene.json" || ent.name === MANIFEST) continue;
    if (OPTIONAL_ROOT.includes(ent.name)) continue;
    if (ent.name.startsWith(".") || isSecretName(ent.name)) continue;
    let doc;
    try {
      doc = JSON.parse(await readFile(join(abs, ent.name), "utf8"));
    } catch {
      continue;
    }
    if (isSceneDoc(doc)) found.push(ent.name);
  }
  return found.sort();
}

/**
 * Sorted project-relative paths for a developer source kit.
 * Cargo.toml/lock, authored scenes, src, and referenced assets only.
 */
export async function listRuntimeSourceFiles(root) {
  root = await realpath(await requireDirectory(root, "project"));
  if (!(await exists(await projectPath(root, "Cargo.toml"))))
    throw Error("Project missing Cargo.toml");

  const files = new Set(["Cargo.toml"]);
  for (const name of OPTIONAL_ROOT) {
    if (await exists(await projectPath(root, name))) files.add(name);
  }
  if (await exists(await projectPath(root, "scene.json")))
    files.add("scene.json");

  await walkDir(root, "src", files);
  await walkDir(root, "scenes", files);
  await walkDir(root, "prefabs", files);

  const rootScenes = await listRootSceneFiles(root);
  for (const name of rootScenes) files.add(name);

  const assets = new Set();
  for (const path of [...files].sort()) {
    if (!path.endsWith(".json") || !isAuthoredScenePath(path, rootScenes))
      continue;
    let doc;
    try {
      doc = JSON.parse(await readFile(await projectPath(root, path), "utf8"));
    } catch (error) {
      throw Error(path + ": " + error.message);
    }
    collectAssetRefs(doc, path, assets);
  }

  for (const asset of [...assets].sort()) {
    const abs = await projectPath(root, asset);
    if (!(await exists(abs)))
      throw Error("Missing referenced asset: " + asset);
    const info = await lstat(abs);
    if (info.isSymbolicLink())
      throw Error("Symlinks are unsupported: " + asset);
    if (!info.isFile()) throw Error("Referenced asset is not a file: " + asset);
    files.add(asset);
  }

  return [...files].sort();
}

function revisionFor(entries) {
  const hash = createHash("sha256");
  for (const { path, sha256 } of entries) {
    hash.update(JSON.stringify([path, sha256]));
  }
  return hash.digest("hex");
}

/** Deterministic SHA256 sorted manifest for the source kit. */
export async function runtimeSourceManifest(root) {
  const paths = await listRuntimeSourceFiles(root);
  root = await realpath(root);
  const files = [];
  for (const path of paths) {
    const bytes = await readFile(await projectPath(root, path));
    files.push({ path, sha256: digest(bytes) });
  }
  return {
    version: 1,
    revision: revisionFor(files),
    files,
  };
}

async function listKitFiles(dest) {
  const out = [];
  async function walk(dir, rel) {
    for (const ent of await readdir(dir, { withFileTypes: true })) {
      const name = rel ? rel + "/" + ent.name : ent.name;
      if (ent.isSymbolicLink())
        throw Error("Symlinks are unsupported: " + name);
      if (ent.isDirectory()) await walk(join(dir, ent.name), name);
      else if (ent.isFile()) out.push(name.replaceAll("\\", "/"));
    }
  }
  await walk(dest, "");
  return out.sort();
}

/**
 * Copy allowlisted build inputs into dest. Preserves Cargo path deps bytes so
 * the kit stays usable at the same relative directory depth.
 */
export async function stageRuntimeSource(root, dest) {
  root = await realpath(await requireDirectory(root, "project"));
  if (typeof dest !== "string" || !dest)
    throw Error("Expected destination directory");
  dest = resolve(dest);
  if (await exists(dest)) {
    const info = await lstat(dest);
    if (info.isSymbolicLink())
      throw Error("Symlinks are unsupported: destination");
    if (!info.isDirectory()) throw Error("Expected destination directory");
    if ((await readdir(dest)).length) throw Error("Destination must be empty");
  } else {
    await mkdir(dest, { recursive: true });
  }

  const manifest = await runtimeSourceManifest(root);
  for (const { path } of manifest.files) {
    const from = await projectPath(root, path);
    const to = join(dest, path);
    if (relative(dest, to).startsWith("..") || resolve(to) === dest)
      throw Error("Path is outside destination: " + path);
    await mkdir(dirname(to), { recursive: true });
    await copyFile(from, to);
  }
  await atomicWrite(
    join(dest, MANIFEST),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  return {
    project: root,
    dest,
    revision: manifest.revision,
    files: manifest.files.map((entry) => entry.path),
    manifest,
  };
}

/**
 * Detect missing, changed, or injected files against the staged manifest.
 */
export async function checkRuntimeSource(dest) {
  dest = await realpath(await requireDirectory(dest, "source kit"));
  const manifestPath = join(dest, MANIFEST);
  if (!(await exists(manifestPath)))
    throw Error("Source kit missing " + MANIFEST);
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    throw Error("Malformed " + MANIFEST + ": " + error.message);
  }
  if (
    !manifest ||
    manifest.version !== 1 ||
    !Array.isArray(manifest.files) ||
    typeof manifest.revision !== "string"
  )
    throw Error("Malformed " + MANIFEST);

  const expected = new Map();
  for (const entry of manifest.files) {
    if (
      !entry ||
      typeof entry.path !== "string" ||
      !entry.path ||
      typeof entry.sha256 !== "string"
    )
      throw Error("Malformed " + MANIFEST + " entry");
    const abs = resolve(dest, entry.path);
    if (
      relative(dest, abs).startsWith("..") ||
      abs === dest ||
      entry.path.includes("\0") ||
      entry.path.startsWith("/") ||
      entry.path.split("/").some((part) => part === ".." || part === "")
    )
      throw Error("Malformed " + MANIFEST + " entry");
    expected.set(entry.path, entry.sha256);
  }

  const onDisk = await listKitFiles(dest);
  const missing = [];
  const changed = [];
  const injected = [];

  for (const [path, sha256] of expected) {
    const abs = join(dest, path);
    if (!(await exists(abs))) {
      missing.push(path);
      continue;
    }
    const info = await lstat(abs);
    if (info.isSymbolicLink())
      throw Error("Symlinks are unsupported: " + path);
    if (digest(await readFile(abs)) !== sha256) changed.push(path);
  }

  for (const path of onDisk) {
    if (path === MANIFEST) continue;
    if (!expected.has(path)) injected.push(path);
  }

  return {
    ok:
      missing.length === 0 && changed.length === 0 && injected.length === 0,
    revision: manifest.revision,
    missing: missing.sort(),
    changed: changed.sort(),
    injected: injected.sort(),
  };
}
