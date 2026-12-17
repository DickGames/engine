import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { atomicWrite, exists, projectPath } from "./files.mjs";
import { commitFiles, recoverFiles } from "./file-transaction.mjs";
import { acquireLock, releaseLock } from "./mauri-lock.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");
const LOCK_REL = ".engine-cache/mauri.lock";
const mauriLockHref = pathToFileURL(
  fileURLToPath(new URL("./mauri-lock.mjs", import.meta.url)),
).href;

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), "file-tx-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "scenes"), { recursive: true });
  return root;
}

/** Hold the production lock in a child via acquireLock; stdout locked\\n when ready. */
function spawnLockHolder(root) {
  return spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { acquireLock } from ${JSON.stringify(mauriLockHref)};
await acquireLock(${JSON.stringify(root)});
process.stdout.write("locked\\n");
setInterval(() => {}, 1 << 30);`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
}

function waitForLocked(child, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("timed out waiting for lock holder ready"));
    }, timeoutMs);
    const onData = (chunk) => {
      buf += chunk;
      if (buf.includes("locked\n")) {
        cleanup();
        resolve();
      }
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(
        new Error(
          "lock holder exited before ready: code=" + code + " signal=" + signal,
        ),
      );
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
    };
    child.stdout.on("data", onData);
    child.once("exit", onExit);
  });
}

function childAlive(child) {
  return child.exitCode === null && child.signalCode === null;
}

async function killChild(child) {
  if (!childAlive(child) || child.pid == null) return;
  await new Promise((resolve) => {
    child.once("exit", resolve);
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {
      /* already gone — do not signal a recycled pid */
      resolve();
    }
  });
}

/** After SIGKILL, native child may briefly retain the lock until stdin EOF. */
async function waitForCommit(root, changes, timeoutMs = 5000) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeoutMs) {
    try {
      return await commitFiles(root, changes);
    } catch (err) {
      lastErr = err;
      if (!/^File transaction in progress$/.test(String(err?.message ?? err))) {
        throw err;
      }
      await new Promise((r) => setImmediate(r));
    }
  }
  throw lastErr ?? new Error("timed out waiting for lock release");
}

test("commitFiles writes multiple files and clears journal", async (t) => {
  const root = await project(t);
  const a = join(root, "a.txt");
  const b = join(root, "scenes", "b.txt");
  await writeFile(a, "one\n");
  await writeFile(b, "two\n");
  const out = await commitFiles(root, [
    { path: "a.txt", before: Buffer.from("one\n"), after: Buffer.from("ONE\n") },
    { path: "scenes/b.txt", before: Buffer.from("two\n"), after: Buffer.from("TWO\n") },
  ]);
  assert.deepEqual(out.paths, ["a.txt", "scenes/b.txt"]);
  assert.equal(await readFile(a, "utf8"), "ONE\n");
  assert.equal(await readFile(b, "utf8"), "TWO\n");
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    false,
  );
});

test("conflict refuses when disk does not match before", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "stale\n");
  await assert.rejects(
    commitFiles(root, [
      { path: "a.txt", before: Buffer.from("one\n"), after: Buffer.from("new\n") },
    ]),
    (err) => {
      assert.match(err.message, /^Conflict: a\.txt$/);
      assert.doesNotMatch(err.message, /rolled back|recovery required|no changes/);
      return true;
    },
  );
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "stale\n");
});

test("recoverFiles rolls back interrupted commit when state is mixed", async (t) => {
  const root = await project(t);
  const a = join(root, "a.txt");
  const b = join(root, "b.txt");
  await writeFile(a, "alpha\n");
  await writeFile(b, "beta\n");
  const beforeA = Buffer.from("alpha\n");
  const beforeB = Buffer.from("beta\n");
  const afterA = Buffer.from("ALPHA\n");

  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from(
      JSON.stringify({
        version: 1,
        complete: false,
        written: ["a.txt"],
        files: [
          {
            path: "a.txt",
            beforeAbsent: false,
            beforeB64: beforeA.toString("base64"),
            beforeHash: hash(beforeA),
            afterAbsent: false,
            afterHash: hash(afterA),
          },
          {
            path: "b.txt",
            beforeAbsent: false,
            beforeB64: beforeB.toString("base64"),
            beforeHash: hash(beforeB),
            afterAbsent: false,
            afterHash: hash(Buffer.from("BETA\n")),
          },
        ],
      }),
      "utf8",
    ),
  );
  await writeFile(a, afterA);
  assert.equal(await readFile(b, "utf8"), "beta\n");

  const result = await recoverFiles(root);
  assert.equal(result.status, "rolledBack");
  assert.deepEqual(result.paths, ["a.txt"]);
  assert.equal(await readFile(a, "utf8"), "alpha\n");
  assert.equal(await readFile(b, "utf8"), "beta\n");
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    false,
  );
});

test("recoverFiles clears completed transaction left on disk", async (t) => {
  const root = await project(t);
  const bytes = Buffer.from("done\n");
  await writeFile(join(root, "x.txt"), bytes);
  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from(
      JSON.stringify({
        version: 1,
        complete: true,
        written: ["x.txt"],
        files: [
          {
            path: "x.txt",
            beforeAbsent: false,
            beforeB64: Buffer.from("old\n").toString("base64"),
            beforeHash: hash("old\n"),
            afterAbsent: false,
            afterHash: hash(bytes),
          },
        ],
      }),
      "utf8",
    ),
  );
  const result = await recoverFiles(root);
  assert.equal(result.status, "completed");
  assert.equal(await readFile(join(root, "x.txt"), "utf8"), "done\n");
});

test("recoverFiles refuses divergence", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "unexpected\n");
  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from(
      JSON.stringify({
        version: 1,
        complete: false,
        written: [],
        files: [
          {
            path: "a.txt",
            beforeAbsent: false,
            beforeB64: Buffer.from("one\n").toString("base64"),
            beforeHash: hash("one\n"),
            afterAbsent: false,
            afterHash: hash("two\n"),
          },
        ],
      }),
      "utf8",
    ),
  );
  await assert.rejects(recoverFiles(root), /Divergence: a\.txt/);
});

test("commitFiles refuses traversal symlinks and malformed journal", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "x\n");
  await assert.rejects(
    commitFiles(root, [
      { path: "../escape.txt", before: null, after: Buffer.from("n\n") },
    ]),
    /outside project/,
  );
  await mkdir(join(root, "link-dir"));
  await writeFile(join(root, "link-dir", "secret"), "s\n");
  await symlink(join(root, "link-dir"), join(root, "linked"));
  await assert.rejects(
    commitFiles(root, [
      {
        path: "linked/secret",
        before: Buffer.from("s\n"),
        after: Buffer.from("t\n"),
      },
    ]),
    /Symlinks are unsupported/,
  );
  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from("{", "utf8"),
  );
  await assert.rejects(
    commitFiles(root, [
      { path: "a.txt", before: Buffer.from("x\n"), after: Buffer.from("y\n") },
    ]),
    /Malformed journal/,
  );
});

test("retry after recovery succeeds", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "old\n");
  await recoverFiles(root);
  await commitFiles(root, [
    { path: "a.txt", before: Buffer.from("old\n"), after: Buffer.from("new\n") },
  ]);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "new\n");
});

test("commitFiles serializes concurrent writers on one root", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "0\n");
  const first = commitFiles(root, [
    { path: "a.txt", before: Buffer.from("0\n"), after: Buffer.from("1\n") },
  ]);
  const second = commitFiles(root, [
    { path: "a.txt", before: Buffer.from("0\n"), after: Buffer.from("2\n") },
  ]);
  const outcomes = await Promise.allSettled([first, second]);
  assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1);
  const rejected = outcomes.find((o) => o.status === "rejected");
  assert.ok(rejected);
  assert.match(String(rejected.reason), /Conflict/);
  // Canonicalizing the project path is asynchronous. Either caller may take the lock first.
  const winner = outcomes.findIndex((result) => result.status === "fulfilled");
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), `${winner + 1}\n`);
});

test("commitFiles refuses incomplete journal until recoverFiles", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "x\n");
  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from(
      JSON.stringify({
        version: 1,
        complete: false,
        written: [],
        files: [
          {
            path: "a.txt",
            beforeAbsent: false,
            beforeB64: Buffer.from("x\n").toString("base64"),
            beforeHash: hash("x\n"),
            afterAbsent: false,
            afterHash: hash("y\n"),
          },
        ],
      }),
      "utf8",
    ),
  );
  await assert.rejects(
    commitFiles(root, [
      { path: "a.txt", before: Buffer.from("x\n"), after: Buffer.from("z\n") },
    ]),
    /Incomplete file transaction/,
  );
  await recoverFiles(root);
  await commitFiles(root, [
    { path: "a.txt", before: Buffer.from("x\n"), after: Buffer.from("z\n") },
  ]);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "z\n");
});

test("create and delete via null before and after", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "gone.txt"), "bye\n");
  await commitFiles(root, [
    { path: "new.txt", before: null, after: Buffer.from("hi\n") },
    { path: "gone.txt", before: Buffer.from("bye\n"), after: null },
  ]);
  assert.equal(await readFile(join(root, "new.txt"), "utf8"), "hi\n");
  assert.equal(await exists(join(root, "gone.txt")), false);
});

test("recoverFiles refuses tampered complete flag when bytes diverge", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "still-before\n");
  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from(
      JSON.stringify({
        version: 1,
        complete: true,
        written: ["a.txt"],
        files: [
          {
            path: "a.txt",
            beforeAbsent: false,
            beforeB64: Buffer.from("still-before\n").toString("base64"),
            beforeHash: hash("still-before\n"),
            afterAbsent: false,
            afterHash: hash("after\n"),
          },
        ],
      }),
      "utf8",
    ),
  );
  await assert.rejects(recoverFiles(root), /Divergence: a\.txt/);
});

test("commitFiles refuses reserved internal paths and duplicates", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "x\n");
  await assert.rejects(
    commitFiles(root, [
      {
        path: ".engine-cache/file-transaction.journal",
        before: null,
        after: Buffer.from("bad\n"),
      },
    ]),
    /Reserved path/,
  );
  await assert.rejects(
    commitFiles(root, [
      {
        path: LOCK_REL,
        before: null,
        after: Buffer.from("bad\n"),
      },
    ]),
    /Reserved path/,
  );
  await assert.rejects(
    commitFiles(root, [
      {
        path: ".engine-cache/./mauri.lock",
        before: null,
        after: Buffer.from("bad\n"),
      },
    ]),
    /Reserved path/,
  );
  await assert.rejects(
    commitFiles(root, [
      { path: "a.txt", before: Buffer.from("x\n"), after: Buffer.from("y\n") },
      { path: "a.txt", before: Buffer.from("x\n"), after: Buffer.from("z\n") },
    ]),
    /Duplicate path: a\.txt/,
  );
  await assert.rejects(
    commitFiles(root, [
      { path: "a.txt", before: Buffer.from("x\n"), after: Buffer.from("y\n") },
      { path: "./a.txt", before: Buffer.from("x\n"), after: Buffer.from("z\n") },
    ]),
    /Duplicate path/,
  );
});

test("cross-process native lock blocks commitFiles until holder exits", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "0\n");
  const handle = await acquireLock(root);
  t.after(() => releaseLock(handle));
  await assert.rejects(
    commitFiles(root, [
      { path: "a.txt", before: Buffer.from("0\n"), after: Buffer.from("1\n") },
    ]),
    (err) => {
      assert.match(err.message, /^File transaction in progress$/);
      assert.doesNotMatch(err.message, /rolled back|recovery required|no changes/);
      return true;
    },
  );
  await releaseLock(handle);
  await commitFiles(root, [
    { path: "a.txt", before: Buffer.from("0\n"), after: Buffer.from("1\n") },
  ]);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "1\n");
});

test("recoverFiles after killed lock holder and mixed journal rolls back", async (t) => {
  const root = await project(t);
  const a = join(root, "a.txt");
  const b = join(root, "b.txt");
  await writeFile(a, "alpha\n");
  await writeFile(b, "beta\n");
  const beforeA = Buffer.from("alpha\n");
  const beforeB = Buffer.from("beta\n");
  const afterA = Buffer.from("ALPHA\n");
  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from(
      JSON.stringify({
        version: 1,
        complete: false,
        written: ["a.txt"],
        files: [
          {
            path: "a.txt",
            beforeAbsent: false,
            beforeB64: beforeA.toString("base64"),
            beforeHash: hash(beforeA),
            afterAbsent: false,
            afterHash: hash(afterA),
          },
          {
            path: "b.txt",
            beforeAbsent: false,
            beforeB64: beforeB.toString("base64"),
            beforeHash: hash(beforeB),
            afterAbsent: false,
            afterHash: hash(Buffer.from("BETA\n")),
          },
        ],
      }),
      "utf8",
    ),
  );
  await writeFile(a, afterA);

  const child = spawnLockHolder(root);
  t.after(() => killChild(child));
  await waitForLocked(child);
  await assert.rejects(recoverFiles(root), /File transaction in progress/);
  await killChild(child);

  const start = Date.now();
  let result;
  let lastErr;
  while (Date.now() - start < 5000) {
    try {
      result = await recoverFiles(root);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (!/File transaction in progress/.test(String(err?.message ?? err))) {
        throw err;
      }
      await new Promise((r) => setImmediate(r));
    }
  }
  if (lastErr) throw lastErr;
  assert.equal(result.status, "rolledBack");
  assert.deepEqual(result.paths, ["a.txt"]);
  assert.equal(await readFile(a, "utf8"), "alpha\n");
  assert.equal(await readFile(b, "utf8"), "beta\n");
});

test("live contention: second process fails while first holds native lock", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "0\n");
  const handle = await acquireLock(root);
  t.after(() => releaseLock(handle));

  const mod = fileURLToPath(new URL("./file-transaction.mjs", import.meta.url));
  const contender = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { commitFiles } from ${JSON.stringify(mod)};
try {
  await commitFiles(${JSON.stringify(root)}, [
    { path: "a.txt", before: Buffer.from("0\\n"), after: Buffer.from("9\\n") },
  ]);
  process.exit(0);
} catch (err) {
  process.stderr.write(String(err) + "\\n");
  process.exit(2);
}`,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  t.after(() => killChild(contender));
  const stderr = await new Promise((resolve) => {
    let buf = "";
    contender.stderr.on("data", (d) => {
      buf += d;
    });
    contender.once("exit", () => resolve(buf));
  });
  assert.match(stderr, /File transaction in progress/);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "0\n");
  await releaseLock(handle);
});

test("SIGKILL on JS lock holder releases native child via EOF", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "0\n");
  const child = spawnLockHolder(root);
  t.after(() => killChild(child));
  await waitForLocked(child);
  await assert.rejects(
    commitFiles(root, [
      { path: "a.txt", before: Buffer.from("0\n"), after: Buffer.from("1\n") },
    ]),
    { message: "File transaction in progress" },
  );
  await killChild(child);
  await waitForCommit(root, [
    { path: "a.txt", before: Buffer.from("0\n"), after: Buffer.from("1\n") },
  ]);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "1\n");
});

test("SIGKILL mid commit leaves recoverable journal rollback", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "alpha\n");
  const mod = fileURLToPath(new URL("./file-transaction.mjs", import.meta.url));
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
const realRename = fs.rename.bind(fs);
fs.rename = async (src, dest, ...rest) => {
  const out = await realRename(src, dest, ...rest);
  if (basename(String(dest)) === "a.txt") process.kill(process.pid, "SIGKILL");
  return out;
};
syncBuiltinESMExports();
const { commitFiles } = await import(${JSON.stringify(mod)});
await commitFiles(${JSON.stringify(root)}, [
  { path: "a.txt", before: Buffer.from("alpha\\n"), after: Buffer.from("ALPHA\\n") },
  { path: "slow/b.txt", before: null, after: Buffer.from("beta\\n") },
]);`,
    ],
    { stdio: "ignore" },
  );
  t.after(() => killChild(child));

  const signal = await new Promise((resolve, reject) => {
    child.once("exit", (code, sig) => resolve(sig ?? code));
    child.once("error", reject);
  });
  assert.equal(signal, "SIGKILL");

  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "ALPHA\n");
  assert.equal(await exists(join(root, "slow/b.txt")), false);
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    true,
  );

  const result = await recoverFiles(root);
  assert.equal(result.status, "rolledBack");
  assert.deepEqual(result.paths, ["a.txt"]);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "alpha\n");
  assert.equal(await exists(join(root, "slow/b.txt")), false);
});

test("commitFiles write failure before any change reports no changes", async (t) => {
  const root = await project(t);
  await mkdir(join(root, "locked"), { recursive: true });
  await chmod(join(root, "locked"), 0o555);
  t.after(async () => {
    try {
      await chmod(join(root, "locked"), 0o755);
    } catch {
      /* ignored */
    }
  });
  await assert.rejects(
    commitFiles(root, [
      { path: "locked/new.txt", before: null, after: Buffer.from("x\n") },
    ]),
    (err) => {
      assert.match(String(err.message), /EACCES|EPERM|EROFS|readonly|permission/i);
      assert.match(err.message, /; no changes$/);
      assert.doesNotMatch(err.message, /rolled back/);
      return true;
    },
  );
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    false,
  );
  assert.equal(await exists(join(root, "locked/new.txt")), false);
});

test("commitFiles partial write failure reports rolled back", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "alpha\n");
  await mkdir(join(root, "locked"), { recursive: true });
  await chmod(join(root, "locked"), 0o555);
  t.after(async () => {
    try {
      await chmod(join(root, "locked"), 0o755);
    } catch {
      /* ignored */
    }
  });
  await assert.rejects(
    commitFiles(root, [
      {
        path: "a.txt",
        before: Buffer.from("alpha\n"),
        after: Buffer.from("ALPHA\n"),
      },
      { path: "locked/new.txt", before: null, after: Buffer.from("x\n") },
    ]),
    (err) => {
      assert.match(String(err.message), /EACCES|EPERM|EROFS|readonly|permission/i);
      assert.match(err.message, /; rolled back$/);
      return true;
    },
  );
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "alpha\n");
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    false,
  );
});

test("commitFiles write failure with external divergence keeps journal", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "alpha\n");
  await writeFile(join(root, "b.txt"), "beta\n");
  const mod = fileURLToPath(new URL("./file-transaction.mjs", import.meta.url));
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
const realRename = fs.rename.bind(fs);
fs.rename = async (src, dest, ...rest) => {
  if (basename(String(dest)) === "b.txt") {
    throw Error("simulated write failure");
  }
  const out = await realRename(src, dest, ...rest);
  if (basename(String(dest)) === "a.txt") {
    await fs.writeFile(dest, "corrupted\\n");
  }
  return out;
};
syncBuiltinESMExports();
const { commitFiles } = await import(${JSON.stringify(mod)});
try {
  await commitFiles(${JSON.stringify(root)}, [
    { path: "a.txt", before: Buffer.from("alpha\\n"), after: Buffer.from("ALPHA\\n") },
    { path: "b.txt", before: Buffer.from("beta\\n"), after: Buffer.from("BETA\\n") },
  ]);
  process.exit(0);
} catch (err) {
  process.stderr.write(String(err.message || err) + "\\n");
  process.exit(2);
}`,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  t.after(() => killChild(child));
  const stderr = await new Promise((resolve, reject) => {
    let buf = "";
    child.stderr.on("data", (d) => {
      buf += d;
    });
    child.once("exit", (code) => {
      if (code === 2) resolve(buf);
      else reject(new Error("unexpected exit: " + code + " stderr=" + buf));
    });
    child.once("error", reject);
  });
  assert.match(stderr, /simulated write failure; recovery required/);
  assert.doesNotMatch(stderr, /rolled back/);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "corrupted\n");
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "beta\n");
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    true,
  );
});

test("pending journal preflight keeps Incomplete without rollback claim", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "x\n");
  await atomicWrite(
    await projectPath(root, ".engine-cache/file-transaction.journal"),
    Buffer.from(
      JSON.stringify({
        version: 1,
        complete: false,
        written: [],
        files: [
          {
            path: "a.txt",
            beforeAbsent: false,
            beforeB64: Buffer.from("x\n").toString("base64"),
            beforeHash: hash("x\n"),
            afterAbsent: false,
            afterHash: hash("y\n"),
          },
        ],
      }),
      "utf8",
    ),
  );
  await assert.rejects(
    commitFiles(root, [
      { path: "a.txt", before: Buffer.from("x\n"), after: Buffer.from("z\n") },
    ]),
    (err) => {
      assert.match(err.message, /^Incomplete file transaction$/);
      assert.doesNotMatch(err.message, /rolled back|no changes|recovery required/);
      return true;
    },
  );
});

test("commitFiles finalize failure after writes reports completed", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "a.txt"), "alpha\n");
  await writeFile(join(root, "b.txt"), "beta\n");
  const mod = fileURLToPath(new URL("./file-transaction.mjs", import.meta.url));
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
const realRename = fs.rename.bind(fs);
let journalWrites = 0;
fs.rename = async (src, dest, ...rest) => {
  if (basename(String(dest)) === "file-transaction.journal") {
    journalWrites++;
    if (journalWrites >= 4) throw Error("journal finalize failed");
  }
  return realRename(src, dest, ...rest);
};
syncBuiltinESMExports();
const { commitFiles } = await import(${JSON.stringify(mod)});
try {
  await commitFiles(${JSON.stringify(root)}, [
    { path: "a.txt", before: Buffer.from("alpha\\n"), after: Buffer.from("ALPHA\\n") },
    { path: "b.txt", before: Buffer.from("beta\\n"), after: Buffer.from("BETA\\n") },
  ]);
  process.exit(0);
} catch (err) {
  process.stderr.write(String(err.message || err) + "\\n");
  process.exit(2);
}`,
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  t.after(() => killChild(child));
  const stderr = await new Promise((resolve, reject) => {
    let buf = "";
    child.stderr.on("data", (d) => {
      buf += d;
    });
    child.once("exit", (code) => {
      if (code === 2) resolve(buf);
      else reject(new Error("unexpected exit: " + code + " stderr=" + buf));
    });
    child.once("error", reject);
  });
  assert.match(stderr, /journal finalize failed; completed/);
  assert.doesNotMatch(stderr, /rolled back/);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "ALPHA\n");
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "BETA\n");
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    false,
  );
});
