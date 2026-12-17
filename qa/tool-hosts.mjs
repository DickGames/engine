/**
 * Rust mauri CLI and MCP: asset_links2d, project_2d batch, recover-project, OS lock.
 * Requires a built mauri binary (MAURI_BIN or tools/mauri/target/{release,debug}/mauri).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nativeBinary } from "../tools/fixtures/mauri.mjs";

const bin = nativeBinary();
const LOCK_REL = ".engine-cache/mauri.lock";
const JOURNAL_REL = ".engine-cache/file-transaction.journal";
const LOCK_BUSY = /File transaction in progress/;

/** @param {"cli" | "mcp"} channel */
function spawnTool(channel, root, tool, args, { timeout = 30000 } = {}) {
  if (channel === "cli") {
    if (tool === "recover") {
      return spawnSync(bin, ["recover-project", root], {
        cwd: root,
        encoding: "utf8",
        timeout,
      });
    }
    return spawnSync(bin, ["call", tool, root, JSON.stringify(args)], {
      cwd: root,
      encoding: "utf8",
      timeout,
    });
  }
  const name = tool === "recover" ? "project_recover" : tool;
  const params =
    tool === "recover"
      ? { name, arguments: {} }
      : { name, arguments: args };
  return spawnSync(bin, ["mcp", root], {
    cwd: root,
    input:
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params,
      }) + "\n",
    encoding: "utf8",
    timeout,
  });
}

function lastMcpLine(stdout) {
  return JSON.parse(stdout.trim().split("\n").at(-1));
}

/** @param {"cli" | "mcp"} channel */
function parseOk(channel, result, label) {
  if (channel === "cli") {
    assert.equal(
      result.status,
      0,
      `${label}: ${result.stderr || result.stdout || result.error || "failed"}`,
    );
    return JSON.parse(result.stdout.trim());
  }
  assert.equal(
    result.status,
    0,
    `${label}: ${result.stderr || result.stdout || "failed"}`,
  );
  const reply = lastMcpLine(result.stdout);
  assert.equal(reply.id, 1);
  assert.ok(
    !reply.result?.isError,
    `${label}: ${reply.result?.content?.[0]?.text || "MCP error"}`,
  );
  return JSON.parse(reply.result.content[0].text);
}

/** @param {"cli" | "mcp"} channel */
function assertToolFail(channel, result, label, pattern) {
  if (channel === "cli") {
    assert.notEqual(
      result.status,
      0,
      `${label}: expected failure: ${result.stderr || result.stdout}`,
    );
    assert.match(
      result.stderr || "",
      pattern,
      `${label}: ${result.stderr || result.stdout}`,
    );
    return;
  }
  assert.equal(result.status, 0, `${label}: MCP process: ${result.stderr}`);
  const reply = lastMcpLine(result.stdout);
  assert.equal(reply.result?.isError, true, `${label}: expected MCP error`);
  const text = reply.result.content[0].text;
  assert.match(text, pattern, `${label}: ${text}`);
}

/** Minimal 2d project: batch2d scenes + asset-links2d media refs. */
export async function toolHostFixture(t, prefix = "tool-hosts-") {
  const root = await mkdtemp(join(tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "scenes"), { recursive: true });
  await mkdir(join(root, "atlas"), { recursive: true });
  await writeFile(join(root, "assets/beacon.png"), "beacon-bytes");
  await writeFile(join(root, "main.mjs"), "export {};\n");
  await writeFile(
    join(root, "project.2d.json"),
    JSON.stringify({
      version: 1,
      id: "harbor",
      title: "Harbor",
      width: 320,
      height: 180,
      entry: "main.mjs",
      renderer: "canvas",
      start: "port",
      scenes: { port: "scenes/port.scene.json" },
      assets: {
        beacon: "assets/beacon.png",
        sheet: "atlas/sheet.json",
      },
    }) + "\n",
  );
  const scene = {
    version: 1,
    prefabs: {
      marker: { width: 16, height: 16, components: { sprite: {} } },
    },
    nodes: [
      {
        id: "beacon",
        prefab: "marker",
        x: 8,
        y: 8,
        components: { sprite: { src: "assets/beacon.png" } },
      },
    ],
  };
  await writeFile(
    join(root, "scenes/port.scene.json"),
    JSON.stringify(scene, null, 2) + "\n",
  );
  await writeFile(
    join(root, "atlas/sheet.json"),
    JSON.stringify({
      size: 16,
      padding: 1,
      extrude: 0,
      pages: [],
      frames: [
        {
          id: "beacon",
          path: "assets/beacon.png",
          page: 0,
          x: 0,
          y: 0,
          w: 8,
          h: 8,
          sourceW: 8,
          sourceH: 8,
          offsetX: 0,
          offsetY: 0,
          pivot: [0.5, 0.5],
          duration: null,
          uv: [0, 0, 0.5, 0.5],
        },
      ],
    }) + "\n",
  );
  return root;
}

async function readUtf(root, rel) {
  return readFile(join(root, rel), "utf8");
}

const PROJECT_SNAPSHOT_RELS = [
  "project.2d.json",
  "scenes/port.scene.json",
  "atlas/sheet.json",
  "assets/beacon.png",
  "main.mjs",
];

async function snapshotProjectFiles(root) {
  const files = {};
  for (const rel of PROJECT_SNAPSHOT_RELS) {
    files[rel] = await readUtf(root, rel);
  }
  return {
    files,
    journal: existsSync(join(root, JOURNAL_REL)),
  };
}

/** @param {"cli" | "mcp"} channel */
async function assertRecoveryNone(channel, root, label) {
  const recovered = parseOk(
    channel,
    spawnTool(channel, root, "recover", {}),
    `${label} recover-project`,
  );
  assert.deepEqual(recovered, { status: "none", paths: [] });
  assert.equal(existsSync(join(root, JOURNAL_REL)), false);
}

/** Hold production OS lock via `mauri lock`; stdout `locked\\n` then stdin open. */
function spawnMauriLockHolder(root) {
  return spawn(bin, ["lock", root], {
    stdio: ["pipe", "pipe", "pipe"],
    env: process.env,
  });
}

function waitForLockHolderReady(child, timeoutMs = 5000) {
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
          "lock holder exited before ready: code=" +
            code +
            " signal=" +
            signal,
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

function lockHolderAlive(child) {
  return child.exitCode === null && child.signalCode === null;
}

function killLockHolder(child, timeoutMs = 5000) {
  if (!lockHolderAlive(child) || child.pid == null) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("timed out waiting for lock holder exit"));
    }, timeoutMs);
    const onExit = () => {
      cleanup();
      resolve();
    };
    const cleanup = () => {
      clearTimeout(timer);
      child.off("exit", onExit);
    };
    child.once("exit", onExit);
    try {
      process.kill(child.pid, "SIGKILL");
    } catch {
      cleanup();
      resolve();
    }
  });
}

/**
 * One `mauri lock` process holds the lock; recover runs on CLI or MCP channel.
 */
async function assertLockBlocksRecover(t, recoverChannel) {
  const label = `lock-holds/${recoverChannel}-recover`;
  const root = await toolHostFixture(t, `tool-hosts-lock-${recoverChannel}-`);
  const before = await snapshotProjectFiles(root);
  const holder = spawnMauriLockHolder(root);
  t.after(() => killLockHolder(holder));
  await waitForLockHolderReady(holder);

  const blocked = spawnTool(recoverChannel, root, "recover", {}, {
    timeout: 10000,
  });
  assertToolFail(
    recoverChannel,
    blocked,
    label,
    LOCK_BUSY,
  );

  const during = await snapshotProjectFiles(root);
  assert.deepEqual(
    during.files,
    before.files,
    `${label}: project files must not mutate while lock is held`,
  );
  assert.equal(during.journal, false, `${label}: no journal while blocked`);
  assert.equal(
    lockHolderAlive(holder),
    true,
    `${label}: holder must still be alive after blocked recover`,
  );

  await killLockHolder(holder);
  assert.equal(
    lockHolderAlive(holder),
    false,
    `${label}: holder must have exited after kill`,
  );

  const freeStart = Date.now();
  let recovered = null;
  let lastErr = "";
  while (Date.now() - freeStart < 5000) {
    const attempt = spawnTool(recoverChannel, root, "recover", {}, {
      timeout: 10000,
    });
    try {
      recovered = parseOk(recoverChannel, attempt, `${label} recover after kill`);
      break;
    } catch (err) {
      lastErr = String(err?.message || err);
      if (!LOCK_BUSY.test(lastErr)) {
        throw err;
      }
      await new Promise((r) => setImmediate(r));
    }
  }
  assert.ok(
    recovered,
    `${label}: timed out waiting for lock release after SIGKILL: ${lastErr}`,
  );
  assert.deepEqual(recovered, { status: "none", paths: [] });
  assert.equal(existsSync(join(root, JOURNAL_REL)), false);

  const after = await snapshotProjectFiles(root);
  assert.deepEqual(
    after.files,
    before.files,
    `${label}: project files unchanged after recover none`,
  );
}

/**
 * asset_links2d inspect/move (expectedRevision) + recover none.
 */
export async function exerciseAssetLinks2d(channel, root) {
  const label = `${channel} asset_links2d`;

  const badRev = spawnTool(channel, root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: "not-a-sha256",
  });
  assertToolFail(
    channel,
    badRev,
    `${label} invalid expectedRevision`,
    /Expected sha256 expectedRevision/,
  );

  const inspect = parseOk(
    channel,
    spawnTool(channel, root, "asset_links2d", {
      op: "inspect",
      source: "assets/beacon.png",
    }),
    `${label} inspect`,
  );
  assert.equal(inspect.source, "assets/beacon.png");
  assert.match(inspect.revision, /^[a-f0-9]{64}$/);
  assert.deepEqual(inspect.affected, [
    "atlas/sheet.json",
    "project.2d.json",
    "scenes/port.scene.json",
  ]);

  const conflict = spawnTool(channel, root, "asset_links2d", {
    op: "move",
    source: "assets/beacon.png",
    to: "assets/sprites/beacon.png",
    expectedRevision: "0".repeat(64),
  });
  assertToolFail(
    channel,
    conflict,
    `${label} stale revision`,
    /Revision conflict/,
  );

  const moved = parseOk(
    channel,
    spawnTool(channel, root, "asset_links2d", {
      op: "move",
      source: "assets/beacon.png",
      to: "assets/sprites/beacon.png",
      expectedRevision: inspect.revision,
    }),
    `${label} move`,
  );
  assert.equal(moved.dryRun, false);
  assert.equal(moved.to, "assets/sprites/beacon.png");

  assert.equal(
    JSON.parse(await readUtf(root, "project.2d.json")).assets.beacon,
    "assets/sprites/beacon.png",
  );
  assert.equal(
    JSON.parse(await readUtf(root, "scenes/port.scene.json")).nodes[0]
      .components.sprite.src,
    "assets/sprites/beacon.png",
  );
  assert.equal(await readUtf(root, "assets/sprites/beacon.png"), "beacon-bytes");
  assert.equal(existsSync(join(root, "assets/beacon.png")), false);
  assert.equal(existsSync(join(root, JOURNAL_REL)), false);
  assert.equal(
    existsSync(join(root, LOCK_REL)),
    true,
    `${label}: mauri.lock should remain after file-transaction commit`,
  );

  await assertRecoveryNone(channel, root, label);

  return {
    inspectRevision: inspect.revision,
    project: await readUtf(root, "project.2d.json"),
    scene: await readUtf(root, "scenes/port.scene.json"),
    atlas: await readUtf(root, "atlas/sheet.json"),
    asset: await readUtf(root, "assets/sprites/beacon.png"),
    moved,
  };
}

/**
 * project_2d inspect + batch (file-transaction lock) + recover none.
 */
export async function exerciseBatch2d(channel, root) {
  const label = `${channel} project_2d batch`;
  const sceneRel = "scenes/port.scene.json";

  const inspected = parseOk(
    channel,
    spawnTool(channel, root, "project_2d", {
      op: "inspect",
      scene: "port",
      node: "beacon",
    }),
    `${label} inspect`,
  );
  assert.match(inspected.revision, /^[a-f0-9]{64}$/);
  assert.equal(inspected.nodes[0].x, 8);

  const stale = spawnTool(channel, root, "project_2d", {
    op: "batch",
    edits: [
      {
        scene: sceneRel,
        expectedRevision: "0".repeat(64),
        changes: [{ node: "beacon", set: { x: 1 } }],
      },
    ],
  });
  assertToolFail(channel, stale, `${label} stale batch`, /Revision conflict/);

  const batched = parseOk(
    channel,
    spawnTool(channel, root, "project_2d", {
      op: "batch",
      edits: [
        {
          scene: sceneRel,
          expectedRevision: inspected.revision,
          changes: [{ node: "beacon", set: { x: 42 } }],
        },
      ],
    }),
    `${label} batch`,
  );
  assert.equal(batched.undo?.op, "batch");
  assert.match(batched.revisions[sceneRel], /^[a-f0-9]{64}$/);

  const sceneText = await readUtf(root, sceneRel);
  assert.equal(JSON.parse(sceneText).nodes[0].x, 42);
  assert.equal(existsSync(join(root, JOURNAL_REL)), false);
  assert.equal(
    existsSync(join(root, LOCK_REL)),
    true,
    `${label}: mauri.lock should remain after batch commit`,
  );

  await assertRecoveryNone(channel, root, label);

  const after = parseOk(
    channel,
    spawnTool(channel, root, "project_2d", {
      op: "inspect",
      scene: "port",
      node: "beacon",
    }),
    `${label} inspect after batch`,
  );
  assert.equal(after.nodes[0].x, 42);

  return {
    beforeRevision: inspected.revision,
    afterRevision: after.revision,
    revisions: batched.revisions,
    scene: sceneText,
  };
}

test("Rust CLI asset_links2d inspect/move, native lock, recovery none", async (t) => {
  const root = await toolHostFixture(t, "tool-hosts-cli-links-");
  await exerciseAssetLinks2d("cli", root);
});

test("Rust CLI project_2d batch/inspect uses file-transaction lock, recovery none", async (t) => {
  const root = await toolHostFixture(t, "tool-hosts-cli-batch-");
  await exerciseBatch2d("cli", root);
});

test("MCP matches Rust CLI for asset_links2d and project_2d batch", async (t) => {
  const cliLinksRoot = await toolHostFixture(t, "tool-hosts-parity-cli-links-");
  const mcpLinksRoot = await toolHostFixture(t, "tool-hosts-parity-mcp-links-");
  const cliLinks = await exerciseAssetLinks2d("cli", cliLinksRoot);
  const mcpLinks = await exerciseAssetLinks2d("mcp", mcpLinksRoot);

  assert.equal(mcpLinks.project, cliLinks.project);
  assert.equal(mcpLinks.scene, cliLinks.scene);
  assert.equal(mcpLinks.atlas, cliLinks.atlas);
  assert.equal(mcpLinks.asset, cliLinks.asset);
  assert.equal(mcpLinks.moved.to, cliLinks.moved.to);
  assert.equal(mcpLinks.moved.dryRun, cliLinks.moved.dryRun);

  const cliBatchRoot = await toolHostFixture(t, "tool-hosts-parity-cli-batch-");
  const mcpBatchRoot = await toolHostFixture(t, "tool-hosts-parity-mcp-batch-");
  const cliBatch = await exerciseBatch2d("cli", cliBatchRoot);
  const mcpBatch = await exerciseBatch2d("mcp", mcpBatchRoot);

  assert.equal(mcpBatch.scene, cliBatch.scene);
  assert.equal(mcpBatch.beforeRevision, cliBatch.beforeRevision);
  assert.equal(mcpBatch.afterRevision, cliBatch.afterRevision);
  assert.deepEqual(mcpBatch.revisions, cliBatch.revisions);
});

test("mauri lock blocks recover-project on Rust CLI and MCP", async (t) => {
  await assertLockBlocksRecover(t, "cli");
  await assertLockBlocksRecover(t, "mcp");
});