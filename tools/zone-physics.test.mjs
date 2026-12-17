import test from "node:test";
import assert from "node:assert/strict";
import { idDiff, orphanedIds, sortedIds, transfers } from "./snapshot-diff.mjs";
import { inspectBodyChanges } from "./zone-physics.mjs";

function body({
  id,
  owner = "zone",
  position = [0, 0, 0],
  velocity = [0, 0, 0],
  sleeping,
} = {}) {
  const row = { id, owner, position, velocity };
  // Omit sleeping unless the caller supplies it — runtime often has no sleep flag.
  if (sleeping !== undefined) row.sleeping = sleeping;
  return row;
}

function snap({ owners = ["persist", "zone"], bodies = [] } = {}) {
  return { owners, bodies };
}

/** Steady crate plus a moving zone ball — known zeros kept explicit. */
function beforeTrace() {
  return snap({
    bodies: [
      body({
        id: "crate",
        owner: "persist",
        position: [0, 0, 0],
        velocity: [0, 0, 0],
        sleeping: true,
      }),
      body({
        id: "ball",
        owner: "zone",
        position: [1, 0, 0],
        velocity: [2, 0, 0],
        sleeping: false,
      }),
    ],
  });
}

test("snapshot-diff: sorted ids, idDiff, transfers, orphans", () => {
  assert.deepEqual(sortedIds(["b10", "b2", "a"]), ["a", "b2", "b10"]);
  const before = new Map([
    ["crate", { id: "crate", owner: "persist" }],
    ["ball", { id: "ball", owner: "zone" }],
  ]);
  const after = new Map([
    ["crate", { id: "crate", owner: "persist" }],
    ["ball", { id: "ball", owner: "persist" }],
    ["spark", { id: "spark", owner: "zone" }],
  ]);
  assert.deepEqual(idDiff(before, after), {
    removed: [],
    added: ["spark"],
  });
  assert.deepEqual(transfers(before, after), [
    { id: "ball", from: "zone", to: "persist" },
  ]);
  assert.deepEqual(orphanedIds(after, new Set(["persist"])), ["spark"]);
});

test("trace: unload leaves orphaned body; transfer and max speed reported", () => {
  const before = beforeTrace();
  const after = snap({
    owners: ["persist"],
    bodies: [
      body({
        id: "crate",
        owner: "persist",
        position: [0, 0, 0],
        velocity: [0, 0, 0],
        sleeping: true,
      }),
      body({
        id: "ball",
        owner: "zone",
        position: [3, 0, 0],
        velocity: [4, 3, 0],
        sleeping: false,
      }),
      body({
        id: "spark",
        owner: "persist",
        position: [0, 1, 0],
        velocity: [0, 0, 1],
        sleeping: false,
      }),
    ],
  });
  const report = inspectBodyChanges(before, after);
  assert.deepEqual(report.added, ["spark"]);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(report.transferred, []);
  assert.equal(report.maxSpeedId, "ball");
  assert.deepEqual(report.orphaned, ["ball"]);
  assert.deepEqual(report.issues, []);
});

test("trace: ownership transfer before zone leaves owners", () => {
  const before = beforeTrace();
  const after = snap({
    owners: ["persist"],
    bodies: [
      body({
        id: "crate",
        owner: "persist",
        position: [0, 0, 0],
        velocity: [0, 0, 0],
        sleeping: true,
      }),
      body({
        id: "ball",
        owner: "persist",
        position: [1.5, 0, 0],
        velocity: [0.5, 0, 0],
        sleeping: false,
      }),
    ],
  });
  const report = inspectBodyChanges(before, after);
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(report.transferred, [
    { id: "ball", from: "zone", to: "persist" },
  ]);
  assert.equal(report.maxSpeedId, "ball");
  assert.deepEqual(report.orphaned, []);
  assert.deepEqual(report.issues, []);
});

test("trace: removed body and known-zero rest pick maxSpeedId", () => {
  const before = beforeTrace();
  const after = snap({
    owners: ["persist"],
    bodies: [
      body({
        id: "crate",
        owner: "persist",
        position: [0, 0, 0],
        velocity: [0, 0, 0],
        sleeping: true,
      }),
    ],
  });
  const report = inspectBodyChanges(before, after);
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.removed, ["ball"]);
  assert.deepEqual(report.transferred, []);
  assert.equal(report.maxSpeedId, "crate");
  assert.deepEqual(report.orphaned, []);
  assert.deepEqual(report.issues, []);
});

test("trace: sleeping omitted is accepted; supplied non-boolean rejects", () => {
  const before = snap({
    bodies: [
      body({
        id: "a",
        owner: "persist",
        position: [0, 0, 0],
        velocity: [1, 0, 0],
      }),
    ],
  });
  const after = snap({
    owners: ["persist"],
    bodies: [
      body({
        id: "a",
        owner: "persist",
        position: [1, 0, 0],
        velocity: [0, 0, 0],
      }),
    ],
  });
  const report = inspectBodyChanges(before, after);
  assert.deepEqual(report.added, []);
  assert.deepEqual(report.removed, []);
  assert.deepEqual(report.issues, []);
  assert.equal(report.maxSpeedId, "a");

  assert.throws(
    () =>
      inspectBodyChanges(
        snap({
          bodies: [
            {
              id: "crate",
              owner: "persist",
              position: [0, 0, 0],
              velocity: [0, 0, 0],
              sleeping: 0,
            },
          ],
        }),
        after,
      ),
    /Expected boolean before\.bodies\[0\]\.sleeping/,
  );
});

test("trace: nonfinite indexed issues keep known zeros distinct", () => {
  const before = snap({
    bodies: [
      body({
        id: "a",
        owner: "persist",
        position: [0, 0, 0],
        velocity: [0, NaN, 0],
      }),
    ],
  });
  const after = snap({
    owners: ["persist"],
    bodies: [
      body({
        id: "a",
        owner: "persist",
        position: [0, Infinity, 0],
        velocity: [0, 0, 0],
        sleeping: true,
      }),
      body({
        id: "b",
        owner: "persist",
        position: [1, 0, 0],
        velocity: [3, 0, 0],
      }),
    ],
  });
  const report = inspectBodyChanges(before, after);
  assert.deepEqual(report.issues, [
    "non-finite before.bodies[0].velocity[1]",
    "non-finite after.bodies[0].position[1]",
  ]);
  assert.equal(report.maxSpeedId, "b");
  assert.deepEqual(report.orphaned, []);
});

test("rejects missing fields, duplicates, and malformed snapshots", () => {
  const ok = snap({
    bodies: [body({ id: "crate", owner: "persist" })],
  });

  assert.throws(() => inspectBodyChanges(null, ok), /before object/);
  assert.throws(() => inspectBodyChanges(ok, []), /after object/);
  assert.throws(
    () => inspectBodyChanges({ ...ok, owners: "persist" }, ok),
    /before\.owners array/,
  );
  assert.throws(
    () => inspectBodyChanges({ ...ok, bodies: "x" }, ok),
    /before\.bodies array/,
  );
  assert.throws(
    () => inspectBodyChanges(snap({ owners: ["persist", "persist"] }), ok),
    /Duplicate owner id persist/,
  );
  assert.throws(
    () =>
      inspectBodyChanges(
        snap({
          bodies: [
            body({ id: "crate", owner: "persist" }),
            body({ id: "crate", owner: "zone" }),
          ],
        }),
        ok,
      ),
    /Duplicate body id crate/,
  );

  assert.throws(
    () =>
      inspectBodyChanges(
        snap({
          bodies: [
            {
              owner: "persist",
              position: [0, 0, 0],
              velocity: [0, 0, 0],
            },
          ],
        }),
        ok,
      ),
    /Expected before\.bodies\[0\]\.id/,
  );
  assert.throws(
    () =>
      inspectBodyChanges(
        snap({
          bodies: [
            {
              id: "crate",
              position: [0, 0, 0],
              velocity: [0, 0, 0],
            },
          ],
        }),
        ok,
      ),
    /Expected before\.bodies\[0\]\.owner/,
  );
  assert.throws(
    () =>
      inspectBodyChanges(
        snap({
          bodies: [
            {
              id: "crate",
              owner: "persist",
              velocity: [0, 0, 0],
            },
          ],
        }),
        ok,
      ),
    /Expected before\.bodies\[0\]\.position/,
  );
  assert.throws(
    () =>
      inspectBodyChanges(
        snap({
          bodies: [
            {
              id: "crate",
              owner: "persist",
              position: [0, 0, 0],
            },
          ],
        }),
        ok,
      ),
    /Expected before\.bodies\[0\]\.velocity/,
  );
  assert.throws(
    () =>
      inspectBodyChanges(
        snap({
          bodies: [
            {
              id: "crate",
              owner: "persist",
              position: [0, 0],
              velocity: [0, 0, 0],
            },
          ],
        }),
        ok,
      ),
    /Expected vec3 before\.bodies\[0\]\.position/,
  );
  assert.throws(
    () =>
      inspectBodyChanges(
        snap({
          bodies: [
            {
              id: "",
              owner: "persist",
              position: [0, 0, 0],
              velocity: [0, 0, 0],
            },
          ],
        }),
        ok,
      ),
    /non-empty string before\.bodies\[0\]\.id/,
  );
});

test("empty after bodies: no maxSpeedId", () => {
  const before = beforeTrace();
  const after = snap({ owners: ["persist"], bodies: [] });
  const report = inspectBodyChanges(before, after);
  assert.deepEqual(report.removed, ["ball", "crate"]);
  assert.equal(report.maxSpeedId, null);
  assert.deepEqual(report.issues, []);
});
