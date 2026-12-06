import test from "node:test";
import assert from "node:assert/strict";
import { profitableGroups } from "./district-groups.mjs";
const sources = new Map(
  ["a", "b", "c", "d", "e"].map((k) => [
    k,
    { info: { primitives: 1, geometryUploadEstimateBytes: 10 } },
  ]),
);
const group = (id, ...unique) => ({
  unique,
  members: [{ id }],
  after: 1,
  size: 12,
});
const a = group(1, "a", "b"),
  b = group(2, "a", "b"),
  c = group(3, "c", "d");
test("shared draws count once, independent savings survive", () => {
  assert.deepEqual(profitableGroups([a, c, b], [], sources), [c]);
});
test("shared sources can still save draws within the combined byte budget", () => {
  const d = group(4, "b", "e");
  assert.deepEqual(profitableGroups([a, d], [], sources), [a, d]);
  assert.deepEqual(profitableGroups([a, { ...d, size: 19 }], [], sources), []);
});
test("a visible ungrouped far instance retains its original batch", () => {
  const e = { id: 9, asset: "x", lod: { asset: "a" } };
  assert.deepEqual(profitableGroups([a], [e], sources), []);
  assert.deepEqual(profitableGroups([a], [{ ...e, visible: false }], sources), [
    a,
  ]);
});
