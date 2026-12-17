import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWrite, projectPath } from "./files.mjs";

// Local-only extension registry for a project directory.
// registry2d(root, { op, packages? })
//   discover — scan extensions/<id>/plugin.json (JSON/files only; no entry execution)
//   inspect  — discover + lock status; reject tampered enabled packages
//   enable   — enable packages (+ requires closure); write lock + ESM
//   disable  — disable packages (+ dependents closure); write lock + ESM
// plugin.json: { id, api:1, requires:string[], entry:relative.mjs }  (entry under the package dir)
// Lock: .mauri2d/registry.lock.json  { version:1, enabled:string[], packages:{[id]:{api,requires,entry,sha256}} }
// Module: .mauri2d/registry.mjs — imports named setup exports; exports plugins[] for createExtensions().install

const ID_RE = /^[a-z][a-z0-9_-]*$/;
const LOCK_REL = ".mauri2d/registry.lock.json";
const MODULE_REL = ".mauri2d/registry.mjs";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function validateId(id, label) {
  if (typeof id !== "string" || !ID_RE.test(id))
    throw Error(`${label}: expected id matching /^[a-z][a-z0-9_-]*$/`);
}

function validateRelEntry(entry, label) {
  if (typeof entry !== "string" || !entry || !entry.endsWith(".mjs"))
    throw Error(`${label}: entry must be a relative .mjs path`);
  if (entry.includes("\\") || entry.includes("\0") || entry.includes(":"))
    throw Error(`${label}: entry must be a safe relative path`);
  if (entry.startsWith("/") || entry === "." || entry === "..")
    throw Error(`${label}: entry must be a safe relative path`);
  for (const part of entry.split("/")) {
    if (!part || part === "." || part === "..")
      throw Error(`${label}: entry must not contain ..`);
  }
}

function parseRequires(raw, label) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw Error(`${label}: requires must be an array`);
  const out = [];
  for (const d of raw) {
    validateId(d, label + " requires");
    if (!out.includes(d)) out.push(d);
  }
  return out;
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
  if (st.isSymbolicLink()) throw Error("Symlinks are unsupported: " + rel);
  if (!st.isFile()) throw Error("Expected a regular file: " + rel);
  return abs;
}

async function discover(root) {
  const packages = [];
  const extAbs = await projectPath(root, "extensions");
  let names;
  try {
    const st = await lstat(extAbs);
    if (st.isSymbolicLink()) throw Error("Symlinks are unsupported: extensions");
    if (!st.isDirectory()) throw Error("Expected extensions directory");
    names = await readdir(extAbs);
  } catch (e) {
    if (e.code === "ENOENT") return { packages };
    throw e;
  }

  for (const name of names.sort()) {
    const dirRel = "extensions/" + name;
    const dirAbs = join(extAbs, name);
    let st;
    try {
      st = await lstat(dirAbs);
    } catch (e) {
      if (e.code === "ENOENT") continue;
      throw e;
    }
    if (st.isSymbolicLink()) throw Error("Symlinks are unsupported: " + dirRel);
    if (!st.isDirectory()) continue;
    validateId(name, "extensions/" + name);

    const pluginRel = dirRel + "/plugin.json";
    const pluginAbs = await assertRegularFile(root, pluginRel);
    let doc;
    try {
      doc = JSON.parse(await readFile(pluginAbs, "utf8"));
    } catch (e) {
      if (e instanceof SyntaxError) throw Error(pluginRel + " is not valid JSON");
      throw e;
    }
    if (!doc || typeof doc !== "object" || Array.isArray(doc))
      throw Error(pluginRel + " must be an object");
    if (doc.id !== name)
      throw Error("Conflict: plugin id \"" + doc.id + "\" does not match folder " + name);
    validateId(doc.id, pluginRel + " id");
    if (doc.api !== 1) throw Error("Incompatible plugin api: " + doc.id);
    const requires = parseRequires(doc.requires, pluginRel);
    validateRelEntry(doc.entry, pluginRel);
    const entryRel = dirRel + "/" + doc.entry;
    const entryAbs = await assertRegularFile(root, entryRel);
    const sha256 = digest(await readFile(entryAbs));
    packages.push({
      id: doc.id,
      api: 1,
      requires,
      entry: doc.entry,
      path: pluginRel,
      sha256,
    });
  }
  return { packages };
}

function byId(packages) {
  const map = new Map();
  for (const p of packages) {
    if (map.has(p.id)) throw Error("Duplicate plugin id: " + p.id);
    map.set(p.id, p);
  }
  return map;
}

function enableClosure(ids, map) {
  const out = new Set();
  const visiting = new Set();
  const visit = (id) => {
    if (out.has(id)) return;
    if (visiting.has(id)) throw Error("Cycle in plugin dependencies");
    const pkg = map.get(id);
    if (!pkg) throw Error("Missing plugin: " + id);
    visiting.add(id);
    for (const dep of pkg.requires) visit(dep);
    visiting.delete(id);
    out.add(id);
  };
  for (const id of ids) visit(id);
  return [...out].sort();
}

function disableClosure(ids, enabled, map) {
  const drop = new Set(ids);
  for (const id of ids) {
    if (!enabled.includes(id)) throw Error("Missing plugin: " + id);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of enabled) {
      if (drop.has(id)) continue;
      const pkg = map.get(id);
      if (!pkg) throw Error("Missing plugin: " + id);
      if (pkg.requires.some((d) => drop.has(d))) {
        drop.add(id);
        grew = true;
      }
    }
  }
  return enabled.filter((id) => !drop.has(id)).sort();
}

async function readLock(root) {
  try {
    const abs = await projectPath(root, LOCK_REL);
    const raw = await readFile(abs, "utf8");
    const doc = JSON.parse(raw);
    if (!doc || typeof doc !== "object" || Array.isArray(doc) || doc.version !== 1)
      throw Error(LOCK_REL + " is invalid");
    if (!Array.isArray(doc.enabled)) throw Error(LOCK_REL + " enabled must be an array");
    if (!doc.packages || typeof doc.packages !== "object" || Array.isArray(doc.packages))
      throw Error(LOCK_REL + " packages must be an object");
    return doc;
  } catch (e) {
    if (e.code === "ENOENT") return null;
    if (e instanceof SyntaxError) throw Error(LOCK_REL + " is not valid JSON");
    throw e;
  }
}

function verifyLock(lock, map) {
  if (!lock) return { enabled: [] };
  const enabled = [];
  for (const id of lock.enabled) {
    validateId(id, "lock enabled");
    const pkg = map.get(id);
    if (!pkg) throw Error("Missing plugin: " + id);
    const locked = lock.packages[id];
    if (!locked || typeof locked !== "object")
      throw Error("Conflict: lock missing package " + id);
    if (locked.api !== pkg.api || locked.entry !== pkg.entry)
      throw Error("Conflict: lock metadata mismatch for " + id);
    const req = Array.isArray(locked.requires) ? locked.requires : null;
    if (!req || req.length !== pkg.requires.length || req.some((d, i) => d !== pkg.requires[i]))
      throw Error("Conflict: lock metadata mismatch for " + id);
    if (locked.sha256 !== pkg.sha256)
      throw Error("Tampered: " + id + " entry hash mismatch");
    enabled.push(id);
  }
  return { enabled: [...enabled].sort() };
}

function buildLock(enabled, map) {
  const packages = {};
  for (const id of enabled) {
    const p = map.get(id);
    packages[id] = {
      api: p.api,
      requires: p.requires.slice(),
      entry: p.entry,
      sha256: p.sha256,
    };
  }
  return { version: 1, enabled: enabled.slice().sort(), packages };
}

function renderModule(enabled, map) {
  const ids = enabled.slice().sort();
  const imports = [];
  const entries = [];
  for (let i = 0; i < ids.length; i++) {
    const p = map.get(ids[i]);
    const alias = "s" + i;
    const rel = "../extensions/" + p.id + "/" + p.entry;
    imports.push(`import {setup as ${alias}} from ${JSON.stringify(rel)};`);
    entries.push(
      `  {id:${JSON.stringify(p.id)},api:1,requires:${JSON.stringify(p.requires)},setup:${alias}}`,
    );
  }
  return (
    imports.join("\n") +
    (imports.length ? "\n" : "") +
    "export const plugins = [\n" +
    entries.join(",\n") +
    (entries.length ? ",\n" : "") +
    "];\n"
  );
}

async function writeState(root, enabled, map) {
  const lock = buildLock(enabled, map);
  const mod = renderModule(enabled, map);
  await atomicWrite(await projectPath(root, LOCK_REL), JSON.stringify(lock, null, 2) + "\n");
  await atomicWrite(await projectPath(root, MODULE_REL), mod);
  return { lock, module: MODULE_REL, enabled: lock.enabled };
}

function requirePackages(packages) {
  if (!Array.isArray(packages) || !packages.length)
    throw Error("Expected nonempty packages array");
  const ids = [];
  for (const id of packages) {
    validateId(id, "packages");
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * @param {string} root project directory
 * @param {{op: string, packages?: string[]}} args
 */
export async function registry2d(root, { op, packages } = {}) {
  if (!["discover", "inspect", "enable", "disable"].includes(op))
    throw Error("Unknown op: " + op);

  const found = await discover(root);
  if (op === "discover") return found;

  const map = byId(found.packages);
  const lock = await readLock(root);
  const verified = verifyLock(lock, map);

  if (op === "inspect") {
    return {
      packages: found.packages,
      enabled: verified.enabled,
      lock: lock ? { path: LOCK_REL, ...lock } : null,
      module: MODULE_REL,
    };
  }

  const ids = requirePackages(packages);
  let enabled;
  if (op === "enable") {
    const current = new Set(verified.enabled);
    for (const id of enableClosure(ids, map)) current.add(id);
    enabled = [...current].sort();
  } else {
    enabled = disableClosure(ids, verified.enabled, map);
  }

  const written = await writeState(root, enabled, map);
  return {
    packages: found.packages,
    enabled: written.enabled,
    lock: { path: LOCK_REL, ...written.lock },
    module: written.module,
  };
}
