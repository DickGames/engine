import test from 'node:test'
import assert from 'node:assert/strict'
import {
  INITIAL,
  step,
  valid,
  snapshot,
  restore,
  trace,
  firstDivergence,
  createConvoy,
} from './convoy.mjs'

test('INITIAL and first thrust are deterministic', () => {
  assert.deepEqual(INITIAL, [1, 0, 0, 0, 0, 12, 6, 0, 0])
  assert.equal(valid(INITIAL), true)
  const next = step(INITIAL, 1, 1)
  assert.deepEqual(next, [1, 1, 3, 3, 1, 11, 6, 0, 0])
  assert.equal(valid(next), true)
})

test('does not mutate caller state or INITIAL', () => {
  const seed = INITIAL.slice()
  const out = step(seed, 0, 0)
  seed[5] = 0
  assert.equal(INITIAL[5], 12)
  assert.equal(out[5], 12)
  assert.throws(() => {
    INITIAL[1] = 99
  }, TypeError)
})

test('rejects invalid thrusts, done, and bad state', () => {
  assert.throws(() => step(INITIAL, 2, 0), RangeError)
  assert.throws(() => step(INITIAL, 0, -2), RangeError)
  assert.throws(() => step(INITIAL, 0.5, 0), RangeError)
  assert.throws(() => step(null, 0, 0), TypeError)
  assert.throws(() => step([1, 0, 0, 0, 0, 12, 6, 0], 0, 0), TypeError)
  assert.equal(valid([1, 0, 0, 0, 9, 12, 6, 0, 0]), false)
  assert.equal(valid([2, 0, 0, 0, 0, 12, 6, 0, 0]), false)
  // district must match position
  assert.equal(valid([1, 0, 10, 0, 0, 12, 6, 0, 0]), false)
  // done must match tick/position/hp
  assert.equal(valid([1, 0, 20, 0, 0, 12, 6, 1, 0]), false)
  const done = step([1, 49, 19, 1, 0, 5, 6, 1, 0], 0, 0)
  assert.equal(done[8], 2)
  assert.throws(() => step(done, 1, 1), /done/)
})

test('JSON snapshot round-trip and atomic restore', () => {
  const c = createConvoy()
  c.step(1, 1)
  c.step(1, 0)
  const snap = c.snapshot()
  assert.equal(snap.version, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap)
  assert.deepEqual(Object.keys(snap), ['version', 'state'])

  const kept = c.snapshot()
  assert.throws(
    () =>
      c.restore({
        version: 1,
        state: [1, 1, 3, 3, 1, 11, 6, 1, 0],
      }),
    /invariants/,
  )
  assert.deepEqual(c.snapshot(), kept)

  assert.throws(() => c.restore({version: 2, state: kept.state}), /version/)
  assert.deepEqual(c.snapshot(), kept)

  const wire = JSON.parse(JSON.stringify(snap))
  const other = createConvoy()
  other.restore(wire)
  assert.deepEqual(other.state(), snap.state)
  assert.deepEqual(restore(wire), snap.state)
})

test('collision softens velocity and damages hp', () => {
  // position 9, velocity 2 + thrust → 3 → cross 10 at speed 3
  const before = [1, 3, 9, 2, -1, 10, 6, 0, 0]
  assert.equal(valid(before), true)
  const after = step(before, 1, 1)
  assert.equal(after[6], 4)
  assert.equal(after[3], 1)
  assert.equal(after[2], 10)
  assert.equal(after[7], 1)
  assert.equal(valid(after), true)
})

test('win: reach position 20 with done=1', () => {
  let state = INITIAL.slice()
  // Coast with max thrust; accept district collision damage.
  for (let i = 0; i < 50 && state[8] === 0; i++) {
    const a = state[5] > 0 ? 1 : 0
    const b = state[5] > 1 ? 1 : 0
    state = step(state, a, b)
  }
  assert.equal(state[2], 20)
  assert.equal(state[8], 1)
  assert.equal(valid(state), true)
})

test('loss: hp depleted on boundary collision', () => {
  const before = [1, 0, 9, 2, -1, 12, 2, 0, 0]
  assert.equal(valid(before), true)
  const state = step(before, 1, 1)
  assert.equal(state[6], 0)
  assert.equal(state[8], 2)
  assert.equal(valid(state), true)
})

test('trace and firstDivergence diagnose mismatches', () => {
  const a = trace([
    [1, 1],
    [1, 0],
    [0, 0],
  ])
  const b = trace([
    [1, 1],
    [1, 0],
    [0, 0],
  ])
  assert.equal(firstDivergence(a, b), null)
  const c = trace([
    [1, 1],
    [-1, -1],
    [0, 0],
  ])
  const gap = firstDivergence(a, c)
  assert.equal(gap.index, 1)
  assert.deepEqual(gap.expected, a[1])
  assert.deepEqual(gap.actual, c[1])
  assert.deepEqual(firstDivergence(a, a.slice(0, 1)), {
    index: 1,
    expected: a[1],
    actual: undefined,
  })
  assert.throws(() => trace(null), TypeError)
  assert.throws(() => firstDivergence(null, []), TypeError)
})
