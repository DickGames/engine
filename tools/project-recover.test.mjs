import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atomicWrite, exists, projectPath } from "./files.mjs";
import { call, mcpCall } from "./fixtures/cli-host.mjs";

const hash = (b) => createHash("sha256").update(b).digest("hex");

async function tempProject(t) {
  const root = await mkdtemp(join(tmpdir(), "project-recover-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function writeMixedJournal(root) {
  const a = join(root, "a.txt");
  const b = join(root, "b.txt");
  const beforeA = Buffer.from("alpha\n");
  const beforeB = Buffer.from("beta\n");
  const afterA = Buffer.from("ALPHA\n");
  await writeFile(a, beforeA);
  await writeFile(b, beforeB);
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
  return { a, b };
}

async function writeDivergentJournal(root) {
  await writeFile(join(root, "a.txt"), "unexpected\n");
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
            beforeB64: Buffer.from("alpha\n").toString("base64"),
            beforeHash: hash("alpha\n"),
            afterAbsent: false,
            afterHash: hash("ALPHA\n"),
          },
        ],
      }),
      "utf8",
    ),
  );
}

test("CLI project_recover rolls back mixed journal, refuses conflict, then no-ops", async (t) => {
  const root = await tempProject(t);
  const { a, b } = await writeMixedJournal(root);

  const recovered = call(root, "project_recover");
  assert.equal(recovered.status, 0, recovered.stderr);
  assert.deepEqual(JSON.parse(recovered.stdout), {
    status: "rolledBack",
    paths: ["a.txt"],
  });
  assert.equal(await readFile(a, "utf8"), "alpha\n");
  assert.equal(await readFile(b, "utf8"), "beta\n");
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    false,
  );

  await writeDivergentJournal(root);
  const conflict = call(root, "project_recover");
  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Divergence: a\.txt/);
  assert.equal(
    await exists(await projectPath(root, ".engine-cache/file-transaction.journal")),
    true,
  );

  await writeFile(join(root, "a.txt"), "alpha\n");
  const retry = call(root, "project_recover");
  assert.equal(retry.status, 0, retry.stderr);
  assert.deepEqual(JSON.parse(retry.stdout), { status: "aborted", paths: [] });

  const noop = call(root, "project_recover");
  assert.equal(noop.status, 0, noop.stderr);
  assert.deepEqual(JSON.parse(noop.stdout), { status: "none", paths: [] });
});

test("MCP project_recover matches CLI recovery and rejects path args", async (t) => {
  const root = await tempProject(t);
  const { a, b } = await writeMixedJournal(root);

  const recovered = mcpCall(root, "project_recover");
  assert.ok(!recovered.result?.isError, recovered.result?.content?.[0]?.text);
  assert.deepEqual(JSON.parse(recovered.result.content[0].text), {
    status: "rolledBack",
    paths: ["a.txt"],
  });
  assert.equal(await readFile(a, "utf8"), "alpha\n");
  assert.equal(await readFile(b, "utf8"), "beta\n");

  await writeDivergentJournal(root);
  const conflict = mcpCall(root, "project_recover");
  assert.equal(conflict.result.isError, true);
  assert.match(conflict.result.content[0].text, /Divergence: a\.txt/);

  await writeFile(join(root, "a.txt"), "alpha\n");
  const retry = mcpCall(root, "project_recover");
  assert.ok(!retry.result?.isError, retry.result?.content?.[0]?.text);
  assert.deepEqual(JSON.parse(retry.result.content[0].text), {
    status: "aborted",
    paths: [],
  });

  const noop = mcpCall(root, "project_recover");
  assert.ok(!noop.result?.isError, noop.result?.content?.[0]?.text);
  assert.deepEqual(JSON.parse(noop.result.content[0].text), {
    status: "none",
    paths: [],
  });

  const withPath = mcpCall(root, "project_recover", { path: "a.txt" });
  assert.equal(withPath.result.isError, true);
  assert.match(withPath.result.content[0].text, /takes no arguments/);
});
