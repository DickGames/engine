// A draw-count crossover is specific to the repeated model, camera and passes.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
const files = process.argv.slice(2);
assert.equal(
  files.length,
  2,
  "Pass the WebGL2 and WebGPU comparison JSON files",
);
const pair = files.map((f) => JSON.parse(readFileSync(f)));
assert.deepEqual(
  pair.map((r) => r.backend),
  ["webgl2", "webgpu"],
);
assert.deepEqual(pair[0].sha256, pair[1].sha256);
assert.ok(
  pair[0].viewerSha256 && pair[0].viewerSha256 === pair[1].viewerSha256,
);
const summary = pair.map((r) => {
  assert.ok(r.comparisons.length);
  const pixels = [false, true].map((shadows) => {
    const frames = r.comparisons.filter((f) => f.shadows === shadows);
    assert.ok(frames.length);
    return {
      shadows,
      frames: frames.length,
      maxChanged: Math.max(...frames.map((f) => f.changed)),
      peakChannelDelta: Math.max(...frames.map((f) => f.peak)),
    };
  });
  const draws = [1, 10, 30, 60, 100].map((count) => {
    const [a, b] = ["original", "packed"].map((asset) =>
      r.groups.find((g) => g.count === count && g.asset === asset),
    );
    assert.ok(a.draws > 0 && b.draws > 0 && a.triangles === b.triangles);
    return { count, original: a.draws, packed: b.draws };
  });
  return { backend: r.backend, pixels, draws };
});
console.log(JSON.stringify(summary, null, 2));
