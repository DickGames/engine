import test from "node:test";
import assert from "node:assert/strict";
import { place, demolish, upgrade } from "./building.mjs";

/** Construction fixtures use height ≥ 2 so open cells keep a bypass path. */
const base = () => ({ width: 3, height: 2, blocked: [], exits: [[0, 2]] });

test("place adds cells without mutating input", () => {
  const grid = base();
  const proposal = { cells: [1] };
  const { grid: out, receipt } = place(grid, proposal);
  assert.deepEqual(grid.blocked, []);
  assert.deepEqual(proposal.cells, [1]);
  assert.deepEqual(out.blocked, [1]);
  assert.equal(receipt.id, "1");
  assert.deepEqual(out.structures[0].cells, [1]);
  assert.notStrictEqual(out, grid);
  assert.deepEqual(demolish(JSON.parse(JSON.stringify(out)), receipt).blocked, []);
});

test("place rejects overlap and duplicates", () => {
  const grid = base();
  const { grid: occupied } = place(grid, { cells: [1] });
  assert.throws(() => place(occupied, { cells: [1] }), /occupied/);
  assert.throws(() => place(grid, { cells: [1, 1] }), /duplicate/);
});

test("place rejects disconnection and blocked exits", () => {
  // Single-row: blocking the middle severs the only path between exits.
  assert.throws(() => place({ width: 3, height: 1, blocked: [], exits: [[0, 2]] }, { cells: [1] }), /disconnect/);
  const grid = { width: 2, height: 1, blocked: [], exits: [[0, 1]] };
  assert.throws(() => place(grid, { cells: [1] }), /exit/);
});

test("place validates input", () => {
  assert.throws(() => place(null, { cells: [0] }), /grid/);
  assert.throws(() => place(base(), { cells: [] }), /cells/);
  assert.throws(() => place(base(), { cells: [9] }), /bounds/);
});

test("supports and prerequisites must exist", () => {
  assert.throws(() => place(base(), { cells: [1], supports: [0] }), /support/);
  // width 4: blocked 1+3 leaves cell 0 a downward bypass (3-wide would isolate 0).
  const grid = { width: 4, height: 2, blocked: [1], exits: [[0, 2]] };
  assert.deepEqual(place(grid, { cells: [3], supports: [1] }).grid.blocked, [1, 3]);
  assert.throws(() => place(base(), { cells: [1], prerequisites: [2] }), /prerequisite/);
});

test("demolish enforces receipt ownership", () => {
  const grid = {...base(),height:3};
  const { grid: out, receipt } = place(grid, { cells: [1] });
  const restored = demolish(out, receipt);
  assert.deepEqual(restored.blocked, []);
  assert.notStrictEqual(restored, out);
  assert.throws(() => demolish(grid, receipt), /owned/);
  assert.throws(() => demolish(out, null), /receipt/);
  assert.throws(() => demolish(out, { cells: [1] }), /receipt|grid/);
  assert.throws(() => demolish(out, { cells: [0], grid: out }), /owned/);
  const later = place(out, { cells: [4] });
  assert.deepEqual(demolish(later.grid, receipt).blocked, [4]);
});

test("upgrade adds owned cells and preserves caller data", () => {
  const grid = { width: 4, height: 2, blocked: [], exits: [[0, 3]] };
  const { grid: out, receipt } = place(grid, { cells: [1] });
  const add = [2];
  const upgraded = upgrade(out, receipt, { add });
  assert.deepEqual(out.blocked, [1]);
  assert.deepEqual(add, [2]);
  assert.deepEqual(upgraded.blocked, [1, 2]);
  assert.throws(() => upgrade(out, receipt, { add: [1] }), /occupied/);
  assert.throws(() => upgrade(grid, receipt, { add: [2] }), /owned/);
});

test('rebuilding invalidates old receipt, upgraded cells belong to structure',()=>{
 const first=place({...base(),height:3},{cells:[1]})
 const extra=upgrade(first.grid,first.receipt,{add:[4]})
 const free=demolish(extra,first.receipt)
 assert.deepEqual(free.blocked,[])
 const second=place(free,{cells:[1]})
 assert.throws(()=>demolish(second.grid,first.receipt),/owned/)
})
