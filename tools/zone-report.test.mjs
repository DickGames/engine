import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { call, mcpCall, runCli } from "./fixtures/cli-host.mjs";
import { frameReport, inspectFrames } from "./zone-report.mjs";

function mcpErrorText(reply) {
  assert.equal(reply.result?.isError, true);
  return reply.result.content[0].text;
}

function sampleCapture() {
  return {
    cycles: 20,
    guards: 1,
    cups: 1,
    bodies: 2,
    entities: 6,
    staleRejected: true,
    rollback: true,
    frames: [
      {
        camera: { eye: [0, 7, 16], target: [0, 0, 0], fov: 48 },
        entities: [
          {
            id: "dock/floor",
            position: [-10, -0.1, 0],
            visible: true,
          },
          {
            id: "dock/guard",
            position: [-9.2, 0.55, 0.4],
            visible: true,
            asset: "assets/guard.glb",
          },
          {
            id: "dock/cup",
            parent: "dock/guard",
            position: [-9, 1, 0.6],
            visible: true,
            asset: "assets/cup.glb",
          },
          {
            id: "dock/hidden",
            position: [0, 0, 0],
            visible: false,
          },
        ],
      },
      {
        camera: { eye: [10, 7, 16], target: [10, 0, 0], fov: 48 },
        entities: [
          {
            id: "cafe/floor",
            position: [10, -0.1, 0],
            visible: true,
          },
          {
            id: "dock/guard",
            position: [10.8, 0.55, -0.35],
            visible: true,
            asset: "assets/guard.glb",
          },
          {
            id: "dock/cup",
            parent: "dock/guard",
            position: [11, 1, -0.1],
            visible: true,
            asset: "assets/cup.glb",
            lod: { asset: "assets/cup-lod.glb", distance: 20 },
          },
        ],
      },
    ],
  };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "zone-report-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "captures"), { recursive: true });
  await writeFile(
    join(root, "captures/zone-trip.json"),
    JSON.stringify(sampleCapture()),
  );
  return root;
}

test("inspectFrames passes observed counters and derives frame facts", () => {
  const report = inspectFrames(sampleCapture());
  assert.deepEqual(report.observed, {
    cycles: 20,
    guards: 1,
    cups: 1,
    bodies: 2,
    entities: 6,
    staleRejected: true,
    rollback: true,
  });
  assert.equal(report.ok, true);
  assert.equal(report.frames.length, 2);

  const first = report.frames[0];
  assert.deepEqual(first.visible, ["dock/cup", "dock/floor", "dock/guard"]);
  assert.deepEqual(first.created, [
    "dock/cup",
    "dock/floor",
    "dock/guard",
    "dock/hidden",
  ]);
  assert.deepEqual(first.removed, []);
  assert.deepEqual(first.preserved, []);
  assert.deepEqual(first.parents, { "dock/cup": "dock/guard" });
  assert.deepEqual(first.assets, {
    "assets/cup.glb": { count: 1, owners: ["dock/cup"] },
    "assets/guard.glb": { count: 1, owners: ["dock/guard"] },
  });

  const second = report.frames[1];
  assert.deepEqual(second.created, ["cafe/floor"]);
  assert.deepEqual(second.removed, ["dock/floor", "dock/hidden"]);
  assert.deepEqual(second.preserved, ["dock/cup", "dock/guard"]);
  assert.deepEqual(second.assets["assets/cup-lod.glb"], {
    count: 1,
    owners: ["dock/cup"],
  });
});

test("inspectFrames filters by id", () => {
  const report = inspectFrames(sampleCapture(), { id: "dock/cup" });
  assert.deepEqual(report.frames[0].visible, ["dock/cup"]);
  assert.deepEqual(report.frames[0].created, ["dock/cup"]);
  assert.deepEqual(report.frames[0].preserved, []);
  assert.deepEqual(report.frames[1].preserved, ["dock/cup"]);
  assert.deepEqual(report.frames[1].created, []);
  assert.deepEqual(report.frames[1].removed, []);
  assert.deepEqual(report.frames[1].assets, {
    "assets/cup.glb": { count: 1, owners: ["dock/cup"] },
    "assets/cup-lod.glb": { count: 1, owners: ["dock/cup"] },
  });
});

test("inspectFrames reports non-finite, duplicates and missing parents", () => {
  const report = inspectFrames({
    score: 1,
    frames: [
      {
        camera: { eye: [0, NaN, 0], target: [1, 2, 3] },
        entities: [
          { id: "a", position: [0, 0, 0], parent: "missing" },
          { id: "a", position: [Infinity, 0, 0] },
        ],
      },
    ],
  });
  assert.equal(report.ok, false);
  assert.equal(report.observed.score, 1);
  const issues = report.frames[0].issues;
  assert.ok(issues.some((text) => text.includes("non-finite camera.eye")));
  assert.ok(issues.some((text) => text.includes("duplicate id:a")));
  assert.ok(issues.some((text) => text.includes("missing parent:a->missing")));
  assert.ok(issues.some((text) => text.includes("non-finite position:a")));
});

test("inspectFrames rejects malformed captures", () => {
  assert.throws(() => inspectFrames(null), /Expected capture object/);
  assert.throws(() => inspectFrames({}), /Expected frames array/);
  assert.throws(
    () => inspectFrames({ frames: [{}] }),
    /Expected frames\[0\]\.camera object/,
  );
  assert.throws(
    () => inspectFrames({ frames: [{ camera: {}, entities: null }] }),
    /Expected frames\[0\]\.entities array/,
  );
  assert.throws(() => inspectFrames({ frames: [] }, { id: 3 }), /string id/);
});

function physicsBody({
  id,
  owner = "zone",
  position = [0, 0, 0],
  velocity = [0, 0, 0],
  sleeping,
} = {}) {
  const row = { id, owner, position, velocity };
  if (sleeping !== undefined) row.sleeping = sleeping;
  return row;
}

test("inspectFrames omits physics when capture has no physics block", () => {
  const report = inspectFrames(sampleCapture());
  assert.equal(report.ok, true);
  assert.equal("physics" in report, false);
});

test("inspectFrames embeds body transfer and leaves ok true", () => {
  const report = inspectFrames({
    ...sampleCapture(),
    physics: {
      before: {
        owners: ["persist", "zone"],
        bodies: [
          physicsBody({ id: "crate", owner: "persist" }),
          physicsBody({
            id: "ball",
            owner: "zone",
            velocity: [2, 0, 0],
          }),
        ],
      },
      after: {
        owners: ["persist"],
        bodies: [
          physicsBody({ id: "crate", owner: "persist" }),
          physicsBody({
            id: "ball",
            owner: "persist",
            velocity: [0.5, 0, 0],
          }),
        ],
      },
    },
  });
  assert.equal(report.ok, true);
  assert.deepEqual(report.physics.added, []);
  assert.deepEqual(report.physics.removed, []);
  assert.deepEqual(report.physics.transferred, [
    { id: "ball", from: "zone", to: "persist" },
  ]);
  assert.deepEqual(report.physics.orphaned, []);
  assert.deepEqual(report.physics.issues, []);
  assert.equal(report.physics.maxSpeedId, "ball");
});

test("inspectFrames marks ok false for orphaned or nonfinite bodies", () => {
  const orphaned = inspectFrames({
    frames: sampleCapture().frames,
    physics: {
      before: {
        owners: ["persist", "zone"],
        bodies: [physicsBody({ id: "ball", owner: "zone", velocity: [1, 0, 0] })],
      },
      after: {
        owners: ["persist"],
        bodies: [physicsBody({ id: "ball", owner: "zone", velocity: [2, 0, 0] })],
      },
    },
  });
  assert.equal(orphaned.ok, false);
  assert.deepEqual(orphaned.physics.orphaned, ["ball"]);

  const issues = inspectFrames({
    frames: sampleCapture().frames,
    physics: {
      before: {
        owners: ["persist"],
        bodies: [
          physicsBody({
            id: "a",
            owner: "persist",
            velocity: [0, NaN, 0],
          }),
        ],
      },
      after: {
        owners: ["persist"],
        bodies: [physicsBody({ id: "a", owner: "persist" })],
      },
    },
  });
  assert.equal(issues.ok, false);
  assert.ok(
    issues.physics.issues.some((text) =>
      text.includes("non-finite before.bodies[0].velocity[1]"),
    ),
  );
});

test("inspectFrames rejects malformed physics snapshots", () => {
  assert.throws(
    () =>
      inspectFrames({
        frames: sampleCapture().frames,
        physics: {
          before: null,
          after: { owners: ["persist"], bodies: [] },
        },
      }),
    /before object/,
  );
  assert.throws(
    () =>
      inspectFrames({
        frames: sampleCapture().frames,
        physics: {
          before: {
            owners: ["persist"],
            bodies: [
              {
                id: "crate",
                owner: "persist",
                position: [0, 0, 0],
                velocity: [0, 0, 0],
                sleeping: 0,
              },
            ],
          },
          after: { owners: ["persist"], bodies: [] },
        },
      }),
    /Expected boolean before\.bodies\[0\]\.sleeping/,
  );
});

test("inspectFrames throws on partial or wrong-type physics", () => {
  const frames = sampleCapture().frames;
  assert.throws(
    () => inspectFrames({ frames, physics: null }),
    /Expected physics object/,
  );
  assert.throws(
    () => inspectFrames({ frames, physics: [] }),
    /Expected physics object/,
  );
  assert.throws(
    () => inspectFrames({ frames, physics: "before" }),
    /Expected physics object/,
  );
  assert.throws(
    () => inspectFrames({ frames, physics: {} }),
    /Expected physics\.before/,
  );
  assert.throws(
    () =>
      inspectFrames({
        frames,
        physics: { before: { owners: [], bodies: [] } },
      }),
    /Expected physics\.after/,
  );
  assert.throws(
    () =>
      inspectFrames({
        frames,
        physics: { after: { owners: [], bodies: [] } },
      }),
    /Expected physics\.before/,
  );
});

test("frameReport reads via projectPath and rejects escapes", async (t) => {
  const root = await fixture(t);
  const ok = await frameReport(root, { path: "captures/zone-trip.json" });
  assert.equal(ok.path, "captures/zone-trip.json");
  assert.equal(ok.observed.cycles, 20);
  assert.equal(ok.ok, true);

  await assert.rejects(
    frameReport(root, { path: "../outside.json" }),
    /outside project|Expected a project/,
  );
  await assert.rejects(
    frameReport(root, { path: "captures/missing.json" }),
    /Missing capture/,
  );
  await writeFile(join(root, "captures/bad.json"), "{not-json");
  await assert.rejects(
    frameReport(root, { path: "captures/bad.json" }),
    /Invalid capture JSON/,
  );
  await assert.rejects(frameReport(root, {}), /Expected path/);
  await assert.rejects(
    frameReport(root, { path: "captures/zone-trip.txt" }),
    /\.json path/,
  );

  try {
    await symlink(tmpdir(), join(root, "captures/link-out"));
    await writeFile(join(root, "captures/link-out/escape.json"), "{}");
    await assert.rejects(
      frameReport(root, { path: "captures/link-out/escape.json" }),
      /Symlinks|outside project/,
    );
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EACCES") throw error;
  }
});

test("CLI frame_report and malformed JSON", async (t) => {
  const root = await fixture(t);
  const bad = runCli(root, ["call", "frame_report", root, "{not-json"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /call expects JSON/);

  const missing = call(root, "frame_report", {});
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Missing argument path for frame_report/);

  const run = call(root, "frame_report", {
    path: "captures/zone-trip.json",
    id: "dock/guard",
  });
  assert.equal(run.status, 0, run.stderr);
  const report = JSON.parse(run.stdout.trim());
  assert.equal(report.observed.staleRejected, true);
  assert.deepEqual(report.frames[0].visible, ["dock/guard"]);
  assert.deepEqual(report.frames[0].assets, {
    "assets/guard.glb": { count: 1, owners: ["dock/guard"] },
  });
});

test("MCP frame_report inspects capture and rejects bad args", async (t) => {
  const root = await fixture(t);
  const reply = mcpCall(root, "frame_report", {
    path: "captures/zone-trip.json",
  });
  assert.equal(reply.result?.isError, undefined);
  const report = JSON.parse(reply.result.content[0].text);
  assert.equal(report.ok, true);
  assert.equal(report.observed.bodies, 2);
  assert.equal(report.frames[1].created[0], "cafe/floor");

  const err = mcpCall(root, "frame_report", { path: "../x.json" });
  assert.match(
    mcpErrorText(err),
    /reserved project path|unsafe project path|outside project|Expected a project|path traversal/i,
  );

  const missing = mcpCall(root, "frame_report", {});
  assert.match(mcpErrorText(missing), /Missing argument path for frame_report/);
});

test("asset_links and project_recover still registered", async (t) => {
  const root = await fixture(t);
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(root, "assets/lamp.glb"), "lamp");
  await writeFile(
    join(root, "scene.json"),
    JSON.stringify({
      version: 1,
      entities: [{ id: "mesh", shape: "mesh", asset: "assets/lamp.glb" }],
    }),
  );
  const links = call(root, "asset_links", {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  assert.equal(links.status, 0, links.stderr);
  assert.match(JSON.parse(links.stdout.trim()).revision, /^[a-f0-9]{64}$/);

  const recover = call(root, "project_recover");
  assert.equal(recover.status, 0, recover.stderr);
  assert.equal(JSON.parse(recover.stdout.trim()).status, "none");

  const mcpLinks = mcpCall(root, "asset_links", {
    op: "inspect",
    source: "assets/lamp.glb",
  });
  assert.equal(mcpLinks.result?.isError, undefined);
  const mcpRecover = mcpCall(root, "project_recover", {});
  assert.equal(mcpRecover.result?.isError, undefined);
  assert.equal(JSON.parse(mcpRecover.result.content[0].text).status, "none");
});
