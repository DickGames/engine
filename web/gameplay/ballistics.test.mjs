import test from 'node:test'
import assert from 'node:assert/strict'
import ballistics, {intercept, aoe} from './ballistics.mjs'

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`)

test('default export matches named helpers', () => {
  assert.equal(ballistics.intercept, intercept)
  assert.equal(ballistics.aoe, aoe)
})

test('intercept validates shot, target, and options', () => {
  assert.throws(() => intercept(null, {position: [1, 0]}), TypeError)
  assert.throws(
    () => intercept({origin: [0], speed: 1, gravity: [0, -1]}, {position: [1, 0]}),
    TypeError,
  )
  assert.throws(
    () => intercept({origin: [0, 0], speed: 0, gravity: [0, -1]}, {position: [1, 0]}),
    RangeError,
  )
  assert.throws(
    () => intercept({origin: [0, 0], speed: 1, gravity: [0, -1, 0]}, {position: [1, 0]}),
    RangeError,
  )
  assert.throws(
    () =>
      intercept(
        {origin: [0, 0], speed: 1, gravity: [0, -1]},
        {position: [1, 0, 0]},
      ),
    RangeError,
  )
  assert.throws(
    () =>
      intercept(
        {origin: [0, 0], speed: 1, gravity: [0, -1]},
        {position: [1, 0]},
        {maxTime: -1},
      ),
    RangeError,
  )
  assert.throws(
    () =>
      intercept(
        {origin: [0, 0], speed: 1, gravity: [0, -1]},
        {position: [1, 0]},
        {prefer: 'mid'},
      ),
    TypeError,
  )
  assert.throws(
    () =>
      intercept(
        {origin: [0, 0], speed: 1, gravity: [0, -1]},
        {position: [1, 0]},
        {obstructed: 1},
      ),
    TypeError,
  )
})

test('intercept 2D flat shot; does not mutate caller data', () => {
  const shot = {origin: [0, 0], speed: 10, gravity: [0, 0]}
  const target = {position: [40, 0], velocity: [0, 0]}
  const snap = JSON.stringify({shot, target})
  const hit = intercept(shot, target, {maxTime: 8, samples: 5})
  assert.equal(hit.ok, true)
  near(hit.time, 4)
  near(hit.velocity[0], 10)
  near(hit.velocity[1], 0)
  assert.deepEqual(hit.impact, [40, 0])
  assert.equal(hit.samples.length, 5)
  assert.equal(hit.arc, 'low')
  assert.equal(JSON.stringify({shot, target}), snap)
  shot.origin[0] = 99
  assert.equal(hit.impact[0], 40)
})

test('intercept 2D gravity arc and unreachable', () => {
  const shot = {origin: [0, 0], speed: 20, gravity: [0, -10]}
  const far = intercept(shot, {position: [30, 0]}, {maxTime: 6, steps: 128, samples: 4})
  assert.equal(far.ok, true)
  near(far.impact[0], 30, 1e-3)
  near(far.impact[1], 0, 1e-3)
  const weak = intercept(
    {origin: [0, 0], speed: 1, gravity: [0, -10]},
    {position: [50, 0]},
    {maxTime: 4, steps: 64},
  )
  assert.deepEqual(weak, {ok: false, reason: 'unreachable'})
})

test('intercept 3D moving target + obstruction', () => {
  const shot = {origin: [0, 0, 0], speed: 15, gravity: [0, -9.81, 0]}
  const target = {position: [20, 0, 5], velocity: [1, 0, 0]}
  const hit = intercept(shot, target, {maxTime: 5, steps: 128, samples: 6})
  assert.equal(hit.ok, true)
  assert.equal(hit.velocity.length, 3)
  assert.equal(hit.impact.length, 3)
  assert.equal(hit.samples.length, 6)
  near(lenApprox(hit.velocity), 15, 1e-3)

  const blocked = intercept(shot, {position: [10, 0, 0]}, {
    maxTime: 4,
    samples: 4,
    obstructed: (from, to) => from[0] < 5 && to[0] >= 5,
  })
  assert.deepEqual(blocked, {ok: false, reason: 'obstructed'})
})

test('intercept prefer high arc when two roots exist', () => {
  const shot = {origin: [0, 0], speed: 25, gravity: [0, -10]}
  const low = intercept(shot, {position: [20, 0]}, {maxTime: 8, steps: 160, prefer: 'low'})
  const high = intercept(shot, {position: [20, 0]}, {maxTime: 8, steps: 160, prefer: 'high'})
  assert.equal(low.ok && high.ok, true)
  if (low.ok && high.ok) {
    assert.ok(high.time >= low.time)
    if (high.time > low.time + 1e-6) {
      assert.equal(low.arc, 'low')
      assert.equal(high.arc, 'high')
    }
  }
})

test('aoe validates query and entities', () => {
  assert.throws(() => aoe(null, []), TypeError)
  assert.throws(() => aoe({origin: [0, 0], shape: 'disk', radius: 1}, []), TypeError)
  assert.throws(() => aoe({origin: [0, 0], shape: 'circle', radius: -1}, []), RangeError)
  assert.throws(() => aoe({origin: [0, 0], shape: 'circle', radius: 1}, null), TypeError)
  assert.throws(
    () => aoe({origin: [0, 0], shape: 'cone', radius: 1, halfAngle: 1}, []),
    TypeError,
  )
  assert.throws(
    () =>
      aoe(
        {origin: [0, 0], shape: 'cone', radius: 1, halfAngle: 1, direction: [0, 0]},
        [],
      ),
    RangeError,
  )
})

test('aoe circle and cone filter by teams in 2D and 3D', () => {
  const ents2 = [
    {id: 'b', position: [3, 0], team: 'foe'},
    {id: 'a', position: [2, 0], team: 'foe'},
    {id: 'c', position: [1, 0], team: 'ally'},
    {id: 'd', position: [8, 0], team: 'foe'},
  ]
  const snap = JSON.stringify(ents2)
  const circle = aoe(
    {origin: [0, 0], shape: 'circle', radius: 5, teams: ['foe']},
    ents2,
  )
  assert.deepEqual(
    circle.map((h) => h.id),
    ['a', 'b'],
  )
  near(circle[0].distance, 2)
  assert.equal(JSON.stringify(ents2), snap)

  const cone = aoe(
    {
      origin: [0, 0],
      shape: 'cone',
      radius: 10,
      halfAngle: Math.PI / 6,
      direction: [1, 0],
      teams: ['foe'],
    },
    [
      {id: 'on', position: [4, 0], team: 'foe'},
      {id: 'off', position: [0, 4], team: 'foe'},
    ],
  )
  assert.deepEqual(
    cone.map((h) => h.id),
    ['on'],
  )

  const cone3 = aoe(
    {
      origin: [0, 0, 0],
      shape: 'cone',
      radius: 10,
      halfAngle: Math.PI / 4,
      direction: [1, 0, 0],
      teams: ['x'],
    },
    [
      {id: 'hit', position: [3, 0.1, 0], team: 'x'},
      {id: 'miss', position: [0, 3, 0], team: 'x'},
      {id: 'team', position: [2, 0, 0], team: 'y'},
    ],
  )
  assert.deepEqual(
    cone3.map((h) => h.id),
    ['hit'],
  )
})

test('aoe stable distance ties break by id', () => {
  const hits = aoe({origin: [0, 0], shape: 'circle', radius: 10}, [
    {id: 'b', position: [5, 0]},
    {id: 'a', position: [5, 0]},
  ])
  assert.deepEqual(
    hits.map((h) => h.id),
    ['a', 'b'],
  )
  assert.ok(Number.isFinite(hits[0].distance))
  assert.equal(Object.is(hits[0].distance, -0), false)
})

function lenApprox(v) {
  let s = 0
  for (let i = 0; i < v.length; i++) s += v[i] * v[i]
  return Math.sqrt(s)
}
