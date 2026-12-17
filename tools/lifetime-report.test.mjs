import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, mcpCall, runCli } from "./fixtures/cli-host.mjs";
import {
  inspectLifetimeCapture,
  lifetimeReport,
} from "./lifetime-report.mjs";

function mcpErrorText(reply) {
  assert.equal(reply.result?.isError, true);
  return reply.result.content[0].text;
}

function snap({
  owners = ["persist", "zone"],
  resources = [],
  subscriptions = [],
} = {}) {
  return { owners, resources, subscriptions };
}

/** Capture with a clear leak after zone unload. */
function leakCapture() {
  return {
    lifetime: {
      before: snap({
        resources: [
          { id: "mesh", owner: "persist", bytes: 40 },
          { id: "tex", owner: "zone", bytes: 100 },
        ],
        subscriptions: [
          { id: "tick", owner: "persist", event: "frame" },
          { id: "zone-bus", owner: "zone", event: "unload" },
        ],
      }),
      after: snap({
        owners: ["persist"],
        resources: [
          { id: "mesh", owner: "persist", bytes: 40 },
          { id: "tex", owner: "zone", bytes: 100 },
        ],
        subscriptions: [
          { id: "tick", owner: "persist", event: "frame" },
          { id: "zone-bus", owner: "zone", event: "unload" },
        ],
      }),
    },
  };
}

async function fixture(t, doc = leakCapture()) {
  const root = await mkdtemp(join(tmpdir(), "lifetime-report-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "captures"), { recursive: true });
  await writeFile(
    join(root, "captures/lifetime.json"),
    JSON.stringify(doc),
  );
  return root;
}

test("inspectLifetimeCapture reports leak without fabricating fields", () => {
  const report = inspectLifetimeCapture(leakCapture());
  assert.deepEqual(report.orphaned, {
    resources: ["tex"],
    subscriptions: ["zone-bus"],
  });
  assert.deepEqual(report.retainedBytes, { persist: 40, zone: 100 });
  assert.equal(Object.hasOwn(report, "ok"), false);
});

test("inspectLifetimeCapture rejects absent lifetime data", () => {
  assert.throws(() => inspectLifetimeCapture(null), /Expected capture object/);
  assert.throws(() => inspectLifetimeCapture({}), /Expected lifetime object/);
  assert.throws(
    () => inspectLifetimeCapture({ lifetime: { after: snap() } }),
    /Expected lifetime\.before/,
  );
  assert.throws(
    () => inspectLifetimeCapture({ lifetime: { before: snap() } }),
    /Expected lifetime\.after/,
  );
  assert.throws(
    () =>
      inspectLifetimeCapture({
        lifetime: { before: null, after: snap() },
      }),
    /before object/,
  );
});

test("lifetimeReport reads via projectPath and rejects escapes", async (t) => {
  const root = await fixture(t);
  const ok = await lifetimeReport(root, { path: "captures/lifetime.json" });
  assert.equal(ok.path, "captures/lifetime.json");
  assert.deepEqual(ok.orphaned.resources, ["tex"]);

  await assert.rejects(
    lifetimeReport(root, { path: "../outside.json" }),
    /outside project|Expected a project/,
  );
  await assert.rejects(
    lifetimeReport(root, { path: "captures/missing.json" }),
    /Missing capture/,
  );
  await writeFile(join(root, "captures/bad.json"), "{not-json");
  await assert.rejects(
    lifetimeReport(root, { path: "captures/bad.json" }),
    /Invalid capture JSON/,
  );
  await assert.rejects(lifetimeReport(root, {}), /Expected path/);
  await assert.rejects(
    lifetimeReport(root, { path: "captures/lifetime.txt" }),
    /\.json path/,
  );

  try {
    await symlink(tmpdir(), join(root, "captures/link-out"));
    await writeFile(join(root, "captures/link-out/escape.json"), "{}");
    await assert.rejects(
      lifetimeReport(root, { path: "captures/link-out/escape.json" }),
      /Symlinks|outside project/,
    );
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EACCES") throw error;
  }
});

test("CLI lifetime_report: valid leak, malformed JSON, missing path", async (t) => {
  const root = await fixture(t);
  const bad = runCli(root, ["call", "lifetime_report", root, "{not-json"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /call expects JSON/);

  const missing = call(root, "lifetime_report", {});
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Missing argument path for lifetime_report/);

  const run = call(root, "lifetime_report", {
    path: "captures/lifetime.json",
  });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout.trim());
  assert.deepEqual(report.orphaned, {
    resources: ["tex"],
    subscriptions: ["zone-bus"],
  });
  assert.deepEqual(report.retainedBytes, { persist: 40, zone: 100 });
});

test("MCP lifetime_report inspects leak and rejects traversal / missing path", async (t) => {
  const root = await fixture(t);
  const reply = mcpCall(root, "lifetime_report", {
    path: "captures/lifetime.json",
  });
  assert.equal(reply.result?.isError, undefined);
  const report = JSON.parse(reply.result.content[0].text);
  assert.deepEqual(report.orphaned.resources, ["tex"]);
  assert.deepEqual(report.orphaned.subscriptions, ["zone-bus"]);

  const err = mcpCall(root, "lifetime_report", { path: "../x.json" });
  assert.match(
    mcpErrorText(err),
    /reserved project path|unsafe project path|outside project|Expected a project|path traversal/i,
  );

  const missing = mcpCall(root, "lifetime_report", {});
  assert.match(mcpErrorText(missing), /Missing argument path for lifetime_report/);
});
