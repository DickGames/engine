import test from 'node:test'
import assert from 'node:assert/strict'
import advanceTerrain, {
  advanceTerrain as named,
  travelCost,
  visibility,
} from './weather.mjs'

const calm = {rain: 0, heat: 0, windX: 0, windY: 0}

function cell(partial = {}) {
  return {
    height: 0,
    water: 0,
    moisture: 0,
    fire: 0,
    vegetation: 0,
    ...partial,
  }
}

test('named and default exports match', () => {
  assert.equal(advanceTerrain, named)
})

test('rejects invalid cells, width, weather, and cell fields', () => {
  assert.throws(() => advanceTerrain(null, 1, calm), TypeError)
  assert.throws(() => advanceTerrain([], 1, calm), RangeError)
  assert.throws(() => advanceTerrain([cell()], 0, calm), RangeError)
  assert.throws(() => advanceTerrain([cell(), cell()], 3, calm), RangeError)
  assert.throws(() => advanceTerrain([cell({height: -1})], 1, calm), RangeError)
  assert.throws(() => advanceTerrain([cell({water: 1.5})], 1, calm), RangeError)
  assert.throws(() => advanceTerrain([cell()], 1, null), TypeError)
  assert.throws(() => advanceTerrain([cell()], 1, {...calm, rain: -1}), RangeError)
  assert.throws(() => advanceTerrain([cell()], 1, {...calm, windX: 1.2}), TypeError)
  assert.throws(() => travelCost(null), TypeError)
  assert.throws(() => travelCost(cell({fire: -1})), RangeError)
  assert.throws(() => visibility(null), TypeError)
  assert.throws(() => visibility({...calm, heat: NaN}), RangeError)
})

test('does not mutate caller data; results are JSON-safe', () => {
  const cells = [cell({height: 2, water: 3}), cell({height: 0})]
  const weather = {rain: 0, heat: 0, windX: 1, windY: 0}
  const snap = JSON.parse(JSON.stringify(cells))
  const next = advanceTerrain(cells, 2, weather)
  assert.deepEqual(cells, snap)
  weather.rain = 9
  cells[0].water = 99
  assert.equal(JSON.stringify(next), JSON.stringify(JSON.parse(JSON.stringify(next))))
  assert.equal(next[0].water + next[1].water, 3)
})

test('water flows downhill synchronously and conserves without rain or heat', () => {
  const cells = [
    cell({height: 3, water: 2}),
    cell({height: 1}),
    cell({height: 0}),
    cell({height: 2}),
  ]
  const a = advanceTerrain(cells, 2, calm)
  assert.equal(a.reduce((s, c) => s + c.water, 0), 2)
  assert.deepEqual(a.map((c) => c.water), [1, 0, 1, 0])
  const b = advanceTerrain(a, 2, calm)
  assert.equal(b.reduce((s, c) => s + c.water, 0), 2)
  assert.deepEqual(b.map((c) => c.water), [0, 1, 1, 0])
  assert.deepEqual(
    advanceTerrain(
      [cell({height: 1, water: 1}), cell({height: 0}), cell({height: 0})],
      3,
      calm,
    ).map((c) => c.water),
    [0, 1, 0],
  )
})

test('rain quenches fire and heat evaporates; wind ignites downwind dry fuel', () => {
  const wet = advanceTerrain(
    [cell({fire: 2, vegetation: 3, water: 0, moisture: 0})],
    1,
    {rain: 2, heat: 0, windX: 0, windY: 0},
  )
  assert.equal(wet[0].fire, 0)
  assert.equal(wet[0].water, 2)

  const dry = advanceTerrain(
    [cell({water: 3, moisture: 2})],
    1,
    {rain: 0, heat: 2, windX: 0, windY: 0},
  )
  assert.equal(dry[0].water, 1)
  assert.equal(dry[0].moisture, 0)

  const grid = [
    cell({fire: 1, vegetation: 2}),
    cell({vegetation: 2, moisture: 0, water: 0}),
  ]
  const lit = advanceTerrain(grid, 2, {rain: 0, heat: 0, windX: 1, windY: 0})
  assert.equal(lit[0].vegetation, 1)
  assert.equal(lit[1].fire, 1)
  const calmFire = advanceTerrain(grid, 2, calm)
  assert.equal(calmFire[1].fire, 0)
})

test('regrowth uses moisture; travelCost and visibility are stable', () => {
  const grown = advanceTerrain(
    [cell({moisture: 2, vegetation: 1})],
    1,
    calm,
  )
  assert.deepEqual(grown[0], cell({moisture: 1, vegetation: 2}))
  assert.equal(travelCost(cell()), 1)
  assert.equal(travelCost(cell({water: 2, vegetation: 3})), 6)
  assert.equal(travelCost(cell({fire: 1, water: 9})), 1000)
  assert.equal(visibility(calm), 10)
  assert.equal(visibility({rain: 4, heat: 0, windX: 0, windY: 0}), 6)
  assert.equal(visibility({rain: 20, heat: 0, windX: 0, windY: 0}), 0)
  assert.equal(visibility({rain: 3, heat: 9, windX: -2, windY: 5}), 7)
})
