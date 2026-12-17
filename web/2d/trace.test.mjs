import test from 'node:test'
import assert from 'node:assert/strict'
import {createTrace, firstDivergence} from './trace.mjs'

test('rejects bad capacity and clock', () => {
  assert.throws(() => createTrace({capacity: 0}), RangeError)
  assert.throws(() => createTrace({capacity: 1.5}), RangeError)
  assert.throws(() => createTrace({clock: null}), TypeError)
})

test('measure returns result, records duration, and keeps timing on throw', () => {
  let t = 0
  const trace = createTrace({clock: () => t})
  trace.begin(1)
  assert.equal(
    trace.measure('ok', () => {
      t += 4
      return 42
    }),
    42,
  )
  assert.throws(
    () =>
      trace.measure('boom', () => {
        t += 3
        throw new Error('fail')
      }),
    /fail/,
  )
  trace.count('hits', 2)
  trace.count('hits', 1)
  trace.end('h1')
  const [row] = trace.snapshot()
  assert.equal(row.tick, 1)
  assert.equal(row.hash, 'h1')
  assert.equal(row.timings.ok, 4)
  assert.equal(row.timings.boom, 3)
  assert.equal(row.counts.hits, 3)
})

test('ring wraps and snapshot is detached ordered history', () => {
  const trace = createTrace({capacity: 2, clock: () => 0})
  for (let i = 0; i < 3; i++) {
    trace.begin(i)
    trace.end('h' + i)
  }
  const snap = trace.snapshot()
  assert.deepEqual(
    snap.map((e) => ({tick: e.tick, hash: e.hash})),
    [
      {tick: 1, hash: 'h1'},
      {tick: 2, hash: 'h2'},
    ],
  )
  snap[0].hash = 'mutated'
  snap[0].owners.x = 1
  assert.equal(trace.snapshot()[0].hash, 'h1')
  assert.equal(trace.snapshot()[0].owners.x, undefined)
})

test('allocate tracks live owners; release is idempotent; leak shows in owners', () => {
  const trace = createTrace({capacity: 4, clock: () => 0})
  const freeA = trace.allocate('atlas', 100)
  const freeB = trace.allocate('atlas', 50)
  const leak = trace.allocate('mesh', 20)
  assert.deepEqual({...trace.owners()}, {atlas: 150, mesh: 20})
  freeA()
  freeA()
  freeB()
  assert.deepEqual({...trace.owners()}, {mesh: 20})
  trace.begin(7)
  trace.end('ok')
  const [row] = trace.snapshot()
  assert.deepEqual({...row.owners}, {mesh: 20})
  assert.deepEqual({...trace.owners()}, {mesh: 20})
  leak()
  assert.deepEqual(trace.owners(), Object.create(null))
})

test('firstDivergence finds hash mismatch and missing sides', () => {
  assert.equal(firstDivergence([{tick: 1, hash: 'a'}], [{tick: 1, hash: 'a'}]), null)
  assert.deepEqual(
    firstDivergence(
      [
        {tick: 1, hash: 'a'},
        {tick: 2, hash: 'b'},
      ],
      [
        {tick: 1, hash: 'a'},
        {tick: 2, hash: 'c'},
      ],
    ),
    {tick: 2, expected: 'b', actual: 'c'},
  )
  assert.deepEqual(firstDivergence([{tick: 3, hash: 'x'}], []), {
    tick: 3,
    expected: 'x',
    actual: undefined,
  })
  assert.deepEqual(firstDivergence([], [{tick: 4, hash: 'y'}]), {
    tick: 4,
    expected: undefined,
    actual: 'y',
  })
})
