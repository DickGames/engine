import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { exists } from "./files.mjs";
import { nativeBinary } from "./fixtures/mauri.mjs";

const toolsDir = dirname(fileURLToPath(import.meta.url));
const ftPath = join(toolsDir, "file-transaction.mjs");
const assetsPath = join(toolsDir, "assets.mjs");
const lockRel = ".engine-cache/mauri.lock";

function resolvedMauriOnDisk() {
  const bin = nativeBinary();
  return bin !== "mauri" && bin !== "mauri.exe" && existsSync(bin);
}

test("import does not load node:sqlite", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "tx-import-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "marker.txt"), "ok\n");

  const ft = await import(pathToFileURL(ftPath).href);
  await import(pathToFileURL(assetsPath).href);
  assert.equal(await exists(join(root, lockRel)), false);
  assert.equal(
    await exists(join(root, ".engine-cache/file-transaction.sqlite")),
    false,
  );

  const saved = process.env.MAURI_BIN;
  process.env.MAURI_BIN = join(root, "no-such-mauri-bin");
  t.after(() => {
    if (saved === undefined) delete process.env.MAURI_BIN;
    else process.env.MAURI_BIN = saved;
  });

  let commitMsg = "";
  try {
    await ft.commitFiles(root, [
      { path: "a.txt", before: null, after: Buffer.from("x\n") },
    ]);
    assert.fail("commitFiles should throw when mauri binary is missing");
  } catch (err) {
    commitMsg = String(err?.message ?? err);
  }

  let recoverMsg = "";
  try {
    await ft.recoverFiles(root);
    assert.fail("recoverFiles should throw when mauri binary is missing");
  } catch (err) {
    recoverMsg = String(err?.message ?? err);
  }

  assert.match(commitMsg, /MAURI_BIN|mauri CLI not found|missing/i);
  assert.match(recoverMsg, /MAURI_BIN|mauri CLI not found|missing/i);
  assert.doesNotMatch(commitMsg, /node:sqlite/);
  assert.doesNotMatch(recoverMsg, /node:sqlite/);
});

test("parent import of file-transaction and assets creates no lock file", async () => {
  const root = await mkdtemp(join(tmpdir(), "tx-import-parent-"));

  try {
    await import(pathToFileURL(ftPath).href);
    await import(pathToFileURL(assetsPath).href);
    assert.equal(await exists(join(root, lockRel)), false);
    assert.equal(
      await exists(join(root, ".engine-cache/file-transaction.sqlite")),
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("commitFiles and recoverFiles run when mauri binary is available", async (t) => {
  if (!resolvedMauriOnDisk()) {
    return t.skip("local mauri binary not built");
  }

  const root = await mkdtemp(join(tmpdir(), "tx-import-live-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const { commitFiles, recoverFiles } = await import(
    pathToFileURL(ftPath).href
  );

  const result = await commitFiles(root, [
    { path: "notes.txt", before: null, after: Buffer.from("hello\n") },
  ]);
  assert.deepEqual(result.paths, ["notes.txt"]);
  assert.equal(await readFile(join(root, "notes.txt"), "utf8"), "hello\n");
  assert.equal(await exists(join(root, lockRel)), true);

  const none = await recoverFiles(root);
  assert.equal(none.status, "none");
  assert.deepEqual(none.paths, []);
});