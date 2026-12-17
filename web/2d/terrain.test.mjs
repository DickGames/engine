import test from 'node:test'
import assert from 'node:assert/strict'
import {createTerrain, hexCenter, hexCell} from './terrain.mjs'

function grid(w, h, fill = 0) {
  return new Array(w * h).fill(fill)
}

test('get/set revision, masks, and no-op set', () => {
  const cells = grid(3, 3, 1)
  cells[4] = 2
  const t = createTerrain(3, 3, cells)
  assert.equal(t.get(1, 1), 2)
  assert.equal(t.revision, 0)
  assert.equal(t.mask(1, 1), 0)
  // (0,0) id1: E+S match, W/N out → bits 0+1
  assert.equal(t.mask(0, 0), 0b0011)
  assert.equal(t.mask(2, 0), 0b0110) // E out, S=1, W=1, N out
  assert.deepEqual(t.set(1, 1, 2), [])
  assert.equal(t.revision, 0)
  const hit = t.set(1, 1, 1)
  assert.equal(t.revision, 1)
  assert.equal(t.get(1, 1), 1)
  assert.deepEqual(hit, [1, 3, 4, 5, 7])
  assert.equal(t.mask(1, 1), 0b1111)
  assert.equal(t.mask(0, 0), 0b0011)
})

test('takeDirty returns sorted unique chunk indexes and clears', () => {
  const t = createTerrain(4, 4, grid(4, 4), {chunkSize: 2})
  assert.equal(t.chunksX, 2)
  assert.equal(t.chunksY, 2)
  assert.deepEqual(t.takeDirty(), [])
  t.set(0, 0, 9)
  t.set(3, 3, 9)
  t.set(1, 0, 9)
  // Changing (1,0) also changes the east neighbor mask in chunk 1.
  assert.deepEqual(t.takeDirty(), [0, 1, 3])
  assert.deepEqual(t.takeDirty(), [])
})

test('changes and restore are minimal, sorted, and atomic', () => {
  const t = createTerrain(2, 2, [0, 0, 0, 0])
  t.set(0, 0, 3)
  t.set(1, 1, 4)
  assert.deepEqual(t.changes(), [
    [0, 3],
    [3, 4],
  ])
  const snap = t.changes()
  t.set(1, 0, 5)
  assert.deepEqual(t.changes(), [
    [0, 3],
    [1, 5],
    [3, 4],
  ])
  t.restore(snap)
  assert.equal(t.get(0, 0), 3)
  assert.equal(t.get(1, 0), 0)
  assert.equal(t.get(1, 1), 4)
  assert.deepEqual(t.changes(), snap)
  t.restore([])
  assert.deepEqual(t.changes(), [])
  assert.equal(t.get(0, 0), 0)
  assert.throws(() => t.restore([[99, 1]]), RangeError)
  assert.equal(t.get(0, 0), 0)
  assert.throws(() => t.restore('nope'), TypeError)
  assert.throws(() => t.restore([1]), TypeError)
})

test('hex odd-row masks clockwise from east', () => {
  const cells = grid(3, 3, 7)
  const t = createTerrain(3, 3, cells, {hex: true})
  // center (1,1) odd row: all 6 neighbors equal
  assert.equal(t.mask(1, 1), 0b111111)
  t.set(2, 1, 0) // clear east of center
  assert.equal(t.mask(1, 1) & 1, 0)
  assert.equal(t.mask(1, 1), 0b111110)
  // even row (1,0): SE is (1,1)
  const u = createTerrain(3, 3, grid(3, 3, 1), {hex: true})
  u.set(1, 1, 9)
  assert.equal(u.mask(1, 0) & (1 << 1), 0) // SE bit cleared
})

test('hexCenter / hexCell round-trip including negatives', () => {
  const size = 16
  for (const col of [-3, -1, 0, 1, 4]) {
    for (const row of [-4, -1, 0, 1, 5]) {
      const {x, y} = hexCenter(col, row, size)
      const cell = hexCell(x, y, size)
      assert.equal(cell.col, col)
      assert.equal(cell.row, row)
    }
  }
  const c = hexCenter(1, 1, 10)
  assert.ok(Math.abs(c.x - 10 * Math.sqrt(3) * 1.5) < 1e-9)
  assert.ok(Math.abs(c.y - 10 * 1.5) < 1e-9)
  assert.throws(() => hexCenter(0, 0, 0), RangeError)
  assert.throws(() => hexCell(0, 0, -1), RangeError)
})

test('rejects bad create / coordinates', () => {
  assert.throws(() => createTerrain(0, 2, []), RangeError)
  assert.throws(() => createTerrain(2, 2, [0, 0, 0]), RangeError)
  assert.throws(() => createTerrain(2, 2, [0, 0, 0, 0], {chunkSize: 0}), RangeError)
  assert.throws(() => createTerrain(2, 2, [0, 0, 0, 0], {hex: 1}), TypeError)
  const t = createTerrain(2, 2, [1, 2, 3, 4])
  assert.throws(() => t.get(-1, 0), RangeError)
  assert.throws(() => t.mask(0, 2), RangeError)
  assert.throws(() => t.set(1.5, 0, 9), TypeError)
})
