import test from "node:test";
import assert from "node:assert/strict";
import { inspectLifetime } from "./scene-diagnostics.mjs";

function snap({
  owners = ["persist", "zone"],
  resources = [],
  subscriptions = [],
} = {}) {
  return { owners, resources, subscriptions };
}

test("leak: unloaded owner leaves orphaned resource and subscription", () => {
  const before = snap({
    resources: [
      { id: "mesh", owner: "persist", bytes: 40 },
      { id: "tex", owner: "zone", bytes: 100 },
    ],
    subscriptions: [
      { id: "tick", owner: "persist", event: "frame" },
      { id: "zone-bus", owner: "zone", event: "unload" },
    ],
  });
  const after = snap({
    owners: ["persist"],
    resources: [
      { id: "mesh", owner: "persist", bytes: 40 },
      { id: "tex", owner: "zone", bytes: 100 },
    ],
    subscriptions: [
      { id: "tick", owner: "persist", event: "frame" },
      { id: "zone-bus", owner: "zone", event: "unload" },
    ],
  });
  const report = inspectLifetime(before, after);
  assert.deepEqual(report.released, { resources: [], subscriptions: [] });
  assert.deepEqual(report.created, { resources: [], subscriptions: [] });
  assert.deepEqual(report.retainedBytes, { persist: 40, zone: 100 });
  assert.deepEqual(report.orphaned, {
    resources: ["tex"],
    subscriptions: ["zone-bus"],
  });
  assert.deepEqual(report.transfers, { resources: [], subscriptions: [] });
});

test("clean transfer: ownership moves before zone leaves owners", () => {
  const before = snap({
    resources: [
      { id: "mesh", owner: "persist", bytes: 40 },
      { id: "tex", owner: "zone", bytes: 100 },
      { id: "atlas", owner: "zone", bytes: 20 },
    ],
    subscriptions: [
      { id: "tick", owner: "persist", event: "frame" },
      { id: "zone-bus", owner: "zone", event: "unload" },
    ],
  });
  const after = snap({
    owners: ["persist"],
    resources: [
      { id: "mesh", owner: "persist", bytes: 40 },
      { id: "tex", owner: "persist", bytes: 100 },
    ],
    subscriptions: [
      { id: "tick", owner: "persist", event: "frame" },
      { id: "zone-bus", owner: "persist", event: "unload" },
    ],
  });
  const report = inspectLifetime(before, after);
  assert.deepEqual(report.released, {
    resources: ["atlas"],
    subscriptions: [],
  });
  assert.deepEqual(report.created, { resources: [], subscriptions: [] });
  assert.deepEqual(report.retainedBytes, { persist: 140 });
  assert.deepEqual(report.orphaned, { resources: [], subscriptions: [] });
  assert.deepEqual(report.transfers, {
    resources: [{ id: "tex", from: "zone", to: "persist" }],
    subscriptions: [{ id: "zone-bus", from: "zone", to: "persist" }],
  });
});

test("lifecycle invalidation rejects malformed snapshots and duplicate ids", () => {
  const ok = snap({
    resources: [{ id: "mesh", owner: "persist", bytes: 1 }],
  });
  assert.throws(() => inspectLifetime(null, ok), /before object/);
  assert.throws(() => inspectLifetime(ok, []), /after object/);
  assert.throws(
    () => inspectLifetime({ ...ok, owners: "persist" }, ok),
    /before\.owners array/,
  );
  assert.throws(
    () =>
      inspectLifetime(
        snap({ owners: ["persist", "persist"] }),
        ok,
      ),
    /Duplicate owner id persist/,
  );
  assert.throws(
    () =>
      inspectLifetime(
        snap({
          resources: [
            { id: "mesh", owner: "persist", bytes: 1 },
            { id: "mesh", owner: "zone", bytes: 2 },
          ],
        }),
        ok,
      ),
    /Duplicate resource id mesh/,
  );
  assert.throws(
    () =>
      inspectLifetime(
        snap({
          subscriptions: [
            { id: "tick", owner: "persist", event: "frame" },
            { id: "tick", owner: "zone", event: "frame" },
          ],
        }),
        ok,
      ),
    /Duplicate subscription id tick/,
  );
  assert.throws(
    () =>
      inspectLifetime(
        snap({ resources: [{ id: "mesh", owner: "persist", bytes: 1.5 }] }),
        ok,
      ),
    /non-negative integer bytes for mesh/,
  );
  assert.throws(
    () =>
      inspectLifetime(
        snap({ resources: [{ id: "mesh", owner: "persist", bytes: -1 }] }),
        ok,
      ),
    /non-negative integer bytes for mesh/,
  );
  assert.throws(
    () =>
      inspectLifetime(
        snap({ resources: [{ id: "", owner: "persist", bytes: 1 }] }),
        ok,
      ),
    /non-empty string before\.resources\.id/,
  );
  assert.throws(
    () =>
      inspectLifetime(
        snap({
          subscriptions: [{ id: "tick", owner: "persist", event: "" }],
        }),
        ok,
      ),
    /non-empty string before\.subscriptions\.event/,
  );
  assert.throws(
    () =>
      inspectLifetime(
        snap({ resources: [{ id: "mesh", owner: "persist" }] }),
        ok,
      ),
    /non-negative integer bytes for mesh/,
  );
});
