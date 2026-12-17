import test from 'node:test'
import assert from 'node:assert/strict'
import createSeasons, {createSeasons as named, seasonOf} from './seasons.mjs'

function findHarvestable(chunk, minVeg = 2) {
  for (const c of chunk.cells) {
    if (c.vegetation >= minVeg && (c.mark === null || c.mark === 'road')) return c
  }
  return null
}

function roadCells(chunk) {
  return chunk.cells.filter((c) => c.mark === 'road' || c.mark === 'bridge')
}

test('named and default exports match; seasonOf cycles', () => {
  assert.equal(createSeasons, named)
  assert.equal(seasonOf(0, 30), 'spring')
  assert.equal(seasonOf(30, 30), 'summer')
  assert.equal(seasonOf(60, 30), 'autumn')
  assert.equal(seasonOf(90, 30), 'winter')
  assert.equal(seasonOf(120, 30), 'spring')
  assert.throws(() => seasonOf(-1), RangeError)
  assert.throws(() => seasonOf(0, 0), RangeError)
})

test('rejects invalid create, load, edit, harvest, and restore', () => {
  assert.throws(() => createSeasons(null), TypeError)
  assert.throws(() => createSeasons({seed: 1.5}), RangeError)
  assert.throws(() => createSeasons({chunkSize: 0}), RangeError)
  assert.throws(() => createSeasons({chunkSize: 65}), RangeError)
  assert.throws(() => createSeasons({day: -1}), RangeError)
  assert.throws(() => createSeasons({seasonLength: -2}), RangeError)
  const w = createSeasons({seed: 3, chunkSize: 8})
  assert.throws(() => w.load(0.5, 0), RangeError)
  assert.throws(() => w.unload(0, 0), /not loaded/)
  assert.throws(() => w.cell(0, 0), /not loaded/)
  w.load(0, 0)
  assert.throws(() => w.edit(0, 0, null), TypeError)
  assert.throws(() => w.edit(0, 0, {}), TypeError)
  assert.throws(() => w.edit(0, 0, {height: 9}), RangeError)
  assert.throws(() => w.edit(0, 0, {terrain: 'lava'}), TypeError)
  assert.throws(() => w.harvest(0, 0, 0), RangeError)
  assert.throws(() => w.advanceDay(0), RangeError)
  assert.throws(() => w.restore(null), TypeError)
  assert.throws(
    () =>
      w.restore({
        version: 2,
        seed: 3,
        chunkSize: 8,
        seasonLength: 30,
        day: 0,
        edits: [],
        harvests: [],
        loaded: [],
      }),
    RangeError,
  )
  const other = createSeasons({seed: 9, chunkSize: 8})
  assert.throws(() => other.restore(w.snapshot()), /seed mismatch/)
})

test('does not mutate caller data; results are JSON-safe', () => {
  const opts = {seed: 1, chunkSize: 8, day: 0}
  const w = createSeasons(opts)
  opts.seed = 99
  const patch = {height: 4, terrain: 'field'}
  w.load(0, 0)
  const edited = w.edit(1, 1, patch)
  patch.height = 0
  assert.equal(edited.height, 4)
  assert.equal(w.cell(1, 1).height, 4)
  const snap = w.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  snap.day = 999
  assert.equal(w.day(), 0)
  const chunk = w.get(0, 0)
  chunk.cells[0].vegetation = 99
  assert.notEqual(w.cell(chunk.cells[0].x, chunk.cells[0].y).vegetation, 99)
})

test('seeded generation is deterministic with stable cell ordering', () => {
  const a = createSeasons({seed: 42, chunkSize: 8})
  const b = createSeasons({seed: 42, chunkSize: 8})
  const ca = a.load(0, 0)
  const cb = b.load(0, 0)
  assert.deepEqual(ca, cb)
  assert.equal(ca.cells.length, 64)
  for (let i = 1; i < ca.cells.length; i++) {
    const p = ca.cells[i - 1]
    const c = ca.cells[i]
    assert.ok(p.y < c.y || (p.y === c.y && p.x < c.x))
  }
  const c2 = createSeasons({seed: 7, chunkSize: 8}).load(0, 0)
  assert.notDeepEqual(ca.cells.map((c) => c.height), c2.cells.map((c) => c.height))
})

test('adjacent chunks link roads between settlements; river has bridges', () => {
  let foundLink = false
  let foundRiver = false
  let foundBridge = false
  for (let seed = 0; seed < 80 && !(foundLink && foundRiver && foundBridge); seed++) {
    const w = createSeasons({seed, chunkSize: 8})
    const left = w.load(0, 0)
    const right = w.load(1, 0)
    if (left.cells.some((c) => c.mark === 'river') || right.cells.some((c) => c.mark === 'river')) {
      foundRiver = true
    }
    if (left.cells.some((c) => c.mark === 'bridge') || right.cells.some((c) => c.mark === 'bridge')) {
      foundBridge = true
    }
    if (left.settlements.length && right.settlements.length) {
      const roadsL = roadCells(left)
      const roadsR = roadCells(right)
      if (roadsL.length && roadsR.length) {
        const borderL = roadsL.filter((c) => c.x === 7)
        const borderR = roadsR.filter((c) => c.x === 8)
        if (borderL.length && borderR.length) {
          const ys = new Set(borderR.map((c) => c.y))
          if (borderL.some((c) => ys.has(c.y))) foundLink = true
        }
      }
    }
  }
  assert.equal(foundRiver, true)
  assert.equal(foundBridge, true)
  assert.equal(foundLink, true)

  const w = createSeasons({seed: 0, chunkSize: 8})
  const c = w.load(0, 0)
  const rivers = c.cells.filter((x) => x.mark === 'river' || x.mark === 'bridge')
  for (const r of rivers) {
    assert.equal(r.terrain, 'water')
    assert.equal(r.height, 0)
  }
})

test('seasons change biome and vegetation; advanceDay updates loaded chunks', () => {
  const w = createSeasons({seed: 11, chunkSize: 8, seasonLength: 10})
  const spring = w.load(0, 0)
  assert.equal(spring.season, 'spring')
  const sample = spring.cells.find((c) => c.terrain === 'field' || c.terrain === 'wood')
  assert.ok(sample)
  const beforeBiome = sample.biome
  const beforeVeg = sample.vegetation
  const mid = w.advanceDay(10)
  assert.equal(mid.season, 'summer')
  assert.equal(w.season(), 'summer')
  const summerCell = w.cell(sample.x, sample.y)
  assert.notEqual(summerCell.biome, beforeBiome)
  assert.ok(summerCell.vegetation >= beforeVeg)
  w.advanceDay(20)
  assert.equal(w.season(), 'winter')
  const winterCell = w.cell(sample.x, sample.y)
  assert.ok(winterCell.vegetation <= summerCell.vegetation)
  assert.notEqual(winterCell.biome, summerCell.biome)
})

test('terrain edits and harvest regrowth persist across unload, day advance, reload', () => {
  const w = createSeasons({seed: 5, chunkSize: 8, seasonLength: 30})
  const chunk = w.load(0, 0)
  const target = findHarvestable(chunk)
  assert.ok(target)
  const edited = w.edit(target.x, target.y, {height: 3, terrain: 'field'})
  assert.equal(edited.terrain, 'field')
  assert.equal(edited.height, 3)
  const cut = w.harvest(target.x, target.y, 2)
  assert.equal(cut.yield, 2)
  assert.equal(cut.cell.vegetation, edited.vegetation - 2)
  const depleted = cut.cell.vegetation
  w.unload(0, 0)
  assert.equal(w.get(0, 0), null)
  w.advanceDay(1)
  const again = w.load(0, 0)
  const cell = again.cells.find((c) => c.x === target.x && c.y === target.y)
  assert.equal(cell.height, 3)
  assert.equal(cell.terrain, 'field')
  assert.equal(cell.vegetation, depleted + 1)
  w.advanceDay(20)
  const grown = w.cell(target.x, target.y)
  assert.ok(grown.vegetation >= cell.vegetation)
})

test('snapshot JSON roundtrip restore is atomic and preserves edges', () => {
  const w = createSeasons({seed: 2, chunkSize: 8, day: 4, seasonLength: 15})
  w.load(0, 0)
  w.load(-1, 1)
  const h = findHarvestable(w.get(0, 0))
  assert.ok(h)
  w.edit(h.x, h.y, {height: 2})
  w.harvest(h.x, h.y, 1)
  const snap = w.snapshot()
  const json = JSON.parse(JSON.stringify(snap))
  assert.deepEqual(
    snap.loaded.map((c) => c.cx + ':' + c.cy),
    [...snap.loaded.map((c) => c.cx + ':' + c.cy)].sort(),
  )
  assert.deepEqual(
    snap.edits.map((e) => e.x + ',' + e.y),
    [...snap.edits.map((e) => e.x + ',' + e.y)].sort(),
  )

  w.advanceDay(50)
  w.unload(0, 0)
  w.load(2, 2)
  assert.notDeepEqual(w.snapshot().day, snap.day)

  const restored = w.restore(json)
  assert.deepEqual(restored, snap)
  assert.equal(w.day(), 4)
  assert.deepEqual(w.loaded(), snap.loaded)
  assert.equal(w.cell(h.x, h.y).height, 2)

  const before = w.snapshot()
  assert.throws(
    () =>
      w.restore({
        ...snap,
        edits: [...snap.edits, snap.edits[0]],
      }),
    /duplicate/,
  )
  assert.deepEqual(w.snapshot(), before)
  assert.throws(() => w.restore({...snap, harvests: [{x: 0, y: 0, amount: -1}]}), RangeError)
  assert.deepEqual(w.snapshot(), before)
})

test('cannot harvest empty or protected marks; loaded list is stable', () => {
  const w = createSeasons({seed: 13, chunkSize: 8})
  const c = w.load(0, 0)
  const river = c.cells.find((x) => x.mark === 'river')
  if (river) {
    assert.throws(() => w.harvest(river.x, river.y), /Cannot harvest/)
  }
  const settlement = c.cells.find((x) => x.mark === 'settlement')
  if (settlement) {
    assert.throws(() => w.harvest(settlement.x, settlement.y), /Cannot harvest/)
  }
  const bare = c.cells.find((x) => x.vegetation === 0 && x.mark === null)
  if (bare) {
    assert.throws(() => w.harvest(bare.x, bare.y), /Nothing to harvest/)
  }
  w.load(1, 0)
  w.load(-1, 0)
  assert.deepEqual(
    w.loaded().map((x) => x.cx + ':' + x.cy),
    ['-1:0', '0:0', '1:0'],
  )
})
