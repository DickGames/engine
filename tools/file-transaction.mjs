import { createHash } from "node:crypto";
import { readFile, realpath, rm } from "node:fs/promises";
import { atomicWrite, exists, projectPath } from "./files.mjs";
import { acquireLock, releaseLock } from "./mauri-lock.mjs";

const VERSION = 1;
const LOCK_REL = ".engine-cache/mauri.lock";
const JOURNAL_REL = ".engine-cache/file-transaction.journal";

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @type {Map<string, Promise<unknown>>} */
const queues = new Map();

function serialized(rootReal, fn) {
  let tail = queues.get(rootReal) ?? Promise.resolve();
  const job = tail.then(fn, fn);
  queues.set(rootReal, job.catch(() => {}));
  return job;
}

function normalizeRel(path) {
  return path.replace(/\\/g, "/");
}

/** Collapse `.` / `..`; null if the path escapes the project root. */
function canonicalRel(path) {
  const parts = [];
  for (const seg of normalizeRel(path).split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join("/");
}

function assertUserPath(path) {
  const canon = canonicalRel(path);
  if (canon === null) return;
  if (
    canon === JOURNAL_REL ||
    canon === LOCK_REL ||
    canon.startsWith(".engine-cache/file-transaction.")
  )
    throw Error("Reserved path: " + path);
}

function validateChange(change) {
  if (!change || typeof change !== "object" || Array.isArray(change))
    throw Error("Expected change object");
  if (typeof change.path !== "string" || !change.path)
    throw Error("Expected change path");
  assertUserPath(change.path);
  if (
    change.before !== null &&
    !Buffer.isBuffer(change.before)
  )
    throw Error("Expected before as Buffer or null");
  if (
    change.after !== null &&
    !Buffer.isBuffer(change.after)
  )
    throw Error("Expected after as Buffer or null");
  if (change.before === null && change.after === null)
    throw Error("Empty change: " + change.path);
}

async function snapFile(abs) {
  if (!(await exists(abs))) return { absent: true };
  const bytes = await readFile(abs);
  return { absent: false, bytes, hash: digest(bytes) };
}

function journalEntryMeta(change) {
  const beforeAbsent = change.before === null;
  const afterAbsent = change.after === null;
  return {
    beforeAbsent,
    beforeB64: beforeAbsent ? null : change.before.toString("base64"),
    beforeHash: beforeAbsent ? null : digest(change.before),
    afterAbsent,
    afterHash: afterAbsent ? null : digest(change.after),
  };
}

function beforeBytes(entry) {
  if (entry.beforeAbsent) return null;
  if (typeof entry.beforeB64 !== "string")
    throw Error("Malformed journal");
  return Buffer.from(entry.beforeB64, "base64");
}

function parseJournal(raw) {
  let doc;
  try {
    doc = JSON.parse(raw);
  } catch {
    throw Error("Malformed journal");
  }
  if (
    !doc ||
    doc.version !== VERSION ||
    typeof doc.complete !== "boolean" ||
    !Array.isArray(doc.files) ||
    !Array.isArray(doc.written)
  )
    throw Error("Malformed journal");
  for (const f of doc.files) {
    if (typeof f.path !== "string" || !f.path) throw Error("Malformed journal");
    if (typeof f.beforeAbsent !== "boolean" || typeof f.afterAbsent !== "boolean")
      throw Error("Malformed journal");
    if (f.beforeAbsent) {
      if (f.beforeB64 !== null || f.beforeHash !== null)
        throw Error("Malformed journal");
    } else if (typeof f.beforeB64 !== "string" || typeof f.beforeHash !== "string")
      throw Error("Malformed journal");
    if (f.afterAbsent) {
      if (f.afterHash !== null) throw Error("Malformed journal");
    } else if (typeof f.afterHash !== "string") throw Error("Malformed journal");
  }
  for (const p of doc.written) {
    if (typeof p !== "string") throw Error("Malformed journal");
  }
  return doc;
}

async function readJournal(root) {
  const path = await projectPath(root, JOURNAL_REL);
  if (!(await exists(path))) return null;
  let raw;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    throw Error("Malformed journal");
  }
  return parseJournal(raw);
}

async function writeJournal(root, doc) {
  const text = JSON.stringify(doc);
  await atomicWrite(
    await projectPath(root, JOURNAL_REL),
    Buffer.from(text, "utf8"),
  );
}

async function clearJournal(root) {
  const path = await projectPath(root, JOURNAL_REL);
  if (await exists(path)) await rm(path);
}

async function classifyJournal(root, journal) {
  const states = [];
  for (const f of journal.files) {
    const abs = await projectPath(root, f.path);
    const snap = await snapFile(abs);
    const matchesBefore = f.beforeAbsent
      ? snap.absent
      : !snap.absent && snap.hash === f.beforeHash;
    const matchesAfter = f.afterAbsent
      ? snap.absent
      : !snap.absent && snap.hash === f.afterHash;
    if (!matchesBefore && !matchesAfter) throw Error("Divergence: " + f.path);
    states.push({ f, abs, matchesBefore, matchesAfter });
  }
  return states;
}

async function applyRecovery(root, journal) {
  const states = await classifyJournal(root, journal);
  const paths = journal.files.map((f) => f.path);
  const allBefore = states.every((s) => s.matchesBefore);
  const allAfter = states.every((s) => s.matchesAfter);

  if (allAfter) {
    await clearJournal(root);
    return { status: "completed", paths };
  }
  if (journal.complete) {
    const bad = states.find((s) => !s.matchesAfter);
    if (bad) throw Error("Divergence: " + bad.f.path);
  }
  if (allBefore) {
    await clearJournal(root);
    return { status: "aborted", paths: [] };
  }

  const rolledBack = [];
  for (const s of states) {
    if (!s.matchesAfter) continue;
    const prev = beforeBytes(s.f);
    if (prev === null) {
      if (await exists(s.abs)) await rm(s.abs);
    } else {
      await atomicWrite(s.abs, prev);
    }
    rolledBack.push(s.f.path);
  }
  await clearJournal(root);
  return { status: "rolledBack", paths: rolledBack };
}

/** Truthful commit-failure suffix from an applyRecovery result. */
function recoveryOutcomeMessage(status) {
  if (status === "rolledBack") return "rolled back";
  if (status === "aborted") return "no changes";
  if (status === "completed") return "completed";
  return "recovery required";
}

function commitFailureMessage(error, suffix) {
  const cause = error instanceof Error ? error.message : String(error);
  return cause + "; " + suffix;
}

async function assertNoPendingJournal(root) {
  const journal = await readJournal(root);
  if (!journal) return;
  if (!journal.complete) throw Error("Incomplete file transaction");
  await applyRecovery(root, journal);
}

/**
 * @param {string} root
 * @param {{ path: string, before: Buffer | null, after: Buffer | null }[]} changes
 */
export async function commitFiles(root, changes) {
  const rootReal = await realpath(root);
  return serialized(rootReal, async () => {
    const lock = await acquireLock(rootReal);
    try {
      await assertNoPendingJournal(rootReal);
      if (!Array.isArray(changes) || !changes.length)
        throw Error("Expected nonempty changes");

      const seen = new Set();
      /** @type {{ path: string, abs: string, before: Buffer | null, after: Buffer | null, meta: ReturnType<typeof journalEntryMeta> }[]} */
      const plan = [];
      for (const change of changes) {
        validateChange(change);
        const path = canonicalRel(change.path);
        if (path === null || path === "") {
          await projectPath(rootReal, change.path);
          throw Error("Expected change path");
        }
        if (seen.has(path))
          throw Error("Duplicate path: " + change.path);
        seen.add(path);
        const abs = await projectPath(rootReal, path);
        const snap = await snapFile(abs);
        if (change.before === null) {
          if (!snap.absent) throw Error("Conflict: " + path);
        } else if (snap.absent || !change.before.equals(snap.bytes)) {
          throw Error("Conflict: " + path);
        }
        plan.push({
          path,
          abs,
          before: change.before,
          after: change.after,
          meta: journalEntryMeta(change),
        });
      }

      const journal = {
        version: VERSION,
        complete: false,
        written: [],
        files: plan.map(({ path, meta }) => ({ path, ...meta })),
      };
      await writeJournal(rootReal, journal);

      try {
        for (const item of plan) {
          const unchanged =
            item.before !== null &&
            item.after !== null &&
            item.before.equals(item.after);
          if (!unchanged) {
            if (item.after === null) {
              if (await exists(item.abs)) await rm(item.abs);
            } else {
              await atomicWrite(item.abs, item.after);
            }
          }
          journal.written.push(item.path);
          await writeJournal(rootReal, journal);
        }
        journal.complete = true;
        await writeJournal(rootReal, journal);
        await clearJournal(rootReal);
        return { paths: plan.map((p) => p.path) };
      } catch (error) {
        const stuck = await readJournal(rootReal).catch(() => null);
        if (stuck && !stuck.complete) {
          let recovery;
          try {
            recovery = await applyRecovery(rootReal, stuck);
          } catch {
            throw Error(commitFailureMessage(error, "recovery required"));
          }
          throw Error(
            commitFailureMessage(error, recoveryOutcomeMessage(recovery.status)),
          );
        }
        throw error;
      }
    } finally {
      await releaseLock(lock);
    }
  });
}

export async function recoverFiles(root) {
  const rootReal = await realpath(root);
  return serialized(rootReal, async () => {
    const lock = await acquireLock(rootReal);
    try {
      const journal = await readJournal(rootReal);
      if (!journal) return { status: "none", paths: [] };
      return await applyRecovery(rootReal, journal);
    } finally {
      await releaseLock(lock);
    }
  });
}
