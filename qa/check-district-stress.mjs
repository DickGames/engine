import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
const dir = process.argv[2] ?? "qa/results/engine-2026-12-06/district-stress";
const load = async (name) =>
  JSON.parse(await readFile(join(dir, name + ".json"), "utf8"));
let reference;
for (const backend of ["webgl2", "webgpu"]) {
  const t = await load("turn-" + backend),
    d = await load("dense-groups-" + backend);
  assert.equal(t.backend, backend);
  assert.equal(d.backend, backend);
  assert.equal(t.reversals, 1000);
  assert.equal(t.blocked, 0);
  assert.equal(t.partial, 0);
  assert.equal(t.network.bytesPerSecond, 524288);
  assert.equal(t.network.delayMs, 80);
  for (const key of ["gameWasm", "viewerWasm"]) {
    assert.equal(new Set(t.snapshots.slice(-10).map(s => s[key])).size, 1, key);
  }
  assert.ok(t.crossings >= 900 && new Set(t.visited).size >= 7);
  assert.equal(t.network.failed, 1);
  assert.ok(
    t.network.aborted > 0 &&
      t.peakReserved <= t.budget &&
      t.peakTransfer <= t.transferBudget,
  );
  assert.equal(t.installed, t.removed);
  for (const key of ["supports", "meshes", "modelBytes"])
    assert.equal(t.released[key], 0, key);
  assert.equal(t.snapshots.length, 20);
  for (const [i, s] of t.snapshots.entries()) {
    assert.equal(s.reversals, 50 * (i + 1));
    assert.ok(s.cache.bytes <= s.cache.budget);
  }
  assert.equal(d.samples.length, 132);
  assert.equal(
    new Set(
      d.samples.map(({ height, x, z, width }) =>
        JSON.stringify([height, x, z, width]),
      ),
    ).size,
    132,
  );
  assert.ok(
    d.samples.every((s) => s.changed === 0 && s.draws > 0 && s.triangles > 0),
  );
  const comparable = {
    inputs: t.inputs,
    fixture: d.fixture,
    viewer: d.viewer,
    samples: d.samples,
  };
  if (reference) assert.deepEqual(comparable, reference);
  reference = comparable;
  console.log(
    backend,
    t.crossings,
    t.blocked,
    t.partial,
    t.network.aborted,
    t.snapshots.map((s) => s.viewerWasm),
  );
}
