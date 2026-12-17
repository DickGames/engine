import test from 'node:test'
import assert from 'node:assert/strict'
import createWorldgen, {createWorldgen as named} from './worldgen.mjs'

test('named and default exports match', () => {
  assert.equal(createWorldgen, named)
})

test('deterministic height from seed and integer world coords', () => {
  const a = createWorldgen({seed: 42, size: 8})
  const b = createWorldgen({seed: 42, size: 8})
  const c = createWorldgen({seed: 7, size: 8})
  for (const [x, y] of [
    [0, 0],
    [3, 5],
    [-4, 2],
    [-1, -7],
  ]) {
    assert.equal(a.height(x, y), b.height(x, y))
    assert.notEqual(a.height(x, y), c.height(x, y))
  }
  const ca = a.chunk(0, 0)
  const cb = b.chunk(0, 0)
  assert.deepEqual([...ca.heights], [...cb.heights])
  assert.deepEqual([...ca.costs], [...cb.costs])
  assert.deepEqual([...ca.tiles], [...cb.tiles])
})

test('chunk seams match including negative borders', () => {
  const g = createWorldgen({seed: 99, size: 4})
  // Shared vertical edge between (-1,0) and (0,0): world x = 0
  const west = g.chunk(-1, 0)
  const east = g.chunk(0, 0)
  for (let ly = 0; ly < 4; ly++) {
    const w = west.heights[ly * 4 + 3] // lx=3 → world x=-1
    const eLeft = east.heights[ly * 4 + 0] // lx=0 → world x=0
    assert.equal(Math.fround(g.height(-1, ly)), w)
    assert.equal(Math.fround(g.height(0, ly)), eLeft)
  }
  // Shared horizontal edge between (0,-1) and (0,0): world y = 0
  const south = g.chunk(0, -1)
  const north = g.chunk(0, 0)
  for (let lx = 0; lx < 4; lx++) {
    assert.equal(south.heights[3 * 4 + lx], Math.fround(g.height(lx, -1)))
    assert.equal(north.heights[lx], Math.fround(g.height(lx, 0)))
  }
  // Corner of four chunks around origin
  const nw = g.chunk(-1, -1)
  assert.equal(nw.heights[3 * 4 + 3], Math.fround(g.height(-1, -1)))
  assert.equal(east.heights[0], Math.fround(g.height(0, 0)))
  assert.equal(west.costs[3], g.cost(-1, 0))
  assert.equal(east.costs[0], g.cost(0, 0))
})

test('multiscale noise varies with octave count', () => {
  const lo = createWorldgen({seed: 1, size: 8, octaves: 1, frequency: 0.08})
  const hi = createWorldgen({seed: 1, size: 8, octaves: 5, frequency: 0.08})
  let diff = 0
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) diff += Math.abs(lo.height(x, y) - hi.height(x, y))
  }
  assert.ok(diff > 0.05)
  for (const g of [lo, hi]) {
    for (let i = 0; i < 16; i++) {
      const h = g.height(i - 4, (i % 5) - 2)
      assert.ok(h >= 0 && h <= 1)
    }
  }
})

test('slope cost grid is 0..255 and rises with steepness', () => {
  const g = createWorldgen({seed: 3, size: 8, maxSlope: 0.2})
  const ch = g.chunk(1, -1)
  assert.equal(ch.costs.length, 64)
  let sawOpen = false
  for (let i = 0; i < ch.costs.length; i++) {
    assert.ok(ch.costs[i] >= 0 && ch.costs[i] <= 255)
    if (ch.costs[i] > 0) sawOpen = true
    const lx = i % 8
    const ly = (i / 8) | 0
    assert.equal(ch.costs[i], g.cost(1 * 8 + lx, -1 * 8 + ly))
  }
  assert.ok(sawOpen)
  // Flat synthetic: tiny frequency → low slopes → low costs
  const flat = createWorldgen({seed: 0, size: 4, frequency: 1e-6, maxSlope: 0.5})
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) assert.equal(flat.cost(x, y), 1)
  }
})

test('sparse tile overrides roundtrip via edits/restore', () => {
  const g = createWorldgen({
    seed: 5,
    size: 4,
    tile: h => (h < 0.5 ? 10 : 20),
  })
  const before = g.chunk(0, 0).tiles.slice()
  g.setTile(1, 2, 99)
  g.setTile(-3, -1, 77)
  g.setTile(1, 2, 88)
  assert.equal(g.tile(1, 2), 88)
  assert.equal(g.tile(-3, -1), 77)
  const mid = g.chunk(0, 0)
  assert.equal(mid.tiles[2 * 4 + 1], 88)
  const snap = g.edits()
  assert.deepEqual(snap, [
    [-3, -1, 77],
    [1, 2, 88],
  ])

  const other = createWorldgen({seed: 5, size: 4, tile: h => (h < 0.5 ? 10 : 20)})
  assert.deepEqual(other.restore(snap), snap)
  assert.equal(other.tile(1, 2), 88)
  assert.equal(other.tile(-3, -1), 77)
  assert.deepEqual([...other.chunk(0, 0).tiles], [...mid.tiles])

  g.setTile(1, 2, undefined)
  assert.equal(g.tile(1, 2), before[2 * 4 + 1])
  g.restore([])
  assert.deepEqual(g.edits(), [])
  assert.deepEqual([...g.chunk(0, 0).tiles], [...before])

  assert.throws(() => g.restore('nope'), TypeError)
  assert.throws(() => g.restore([[0, 0]]), TypeError)
  assert.throws(() => g.setTile(0.5, 0, 1), TypeError)
})

test('rejects bad options and coords', () => {
  assert.throws(() => createWorldgen({size: 0}), RangeError)
  assert.throws(() => createWorldgen({octaves: -1}), RangeError)
  assert.throws(() => createWorldgen({frequency: 0}), RangeError)
  assert.throws(() => createWorldgen({tile: 1}), TypeError)
  const g = createWorldgen({seed: 1, size: 2})
  assert.throws(() => g.chunk(1.5, 0), TypeError)
  assert.throws(() => g.height(0, NaN), TypeError)
})
