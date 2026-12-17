import test from 'node:test'
import assert from 'node:assert/strict'
import createSimulation, {
  createSimulation as named,
  precision,
  expandRecurring,
  nextOccurrence,
} from './clock.mjs'

test('named and default exports are the same factory', () => {
  assert.equal(createSimulation, named)
})

test('rejects invalid create, schedule, advance, and restore', () => {
  assert.throws(() => createSimulation(null), TypeError)
  assert.throws(() => createSimulation({tick: -1}), RangeError)
  assert.throws(() => createSimulation({tick: 1.5}), RangeError)
  const s = createSimulation()
  assert.throws(() => s.schedule(null), TypeError)
  assert.throws(() => s.schedule({id: '', at: 0, actor: 'a', payload: null}), TypeError)
  assert.throws(() => s.schedule({id: 'e', at: -1, actor: 'a', payload: null}), RangeError)
  assert.throws(() => s.schedule({id: 'e', at: 0, actor: '', payload: null}), TypeError)
  assert.throws(() => s.schedule({id: 'e', at: 0, actor: 'a', payload: undefined}), TypeError)
  assert.throws(() => s.schedule({id: 'e', at: 0, actor: 'a', payload: {['__proto__']: 1}}), /unsafe/i)
  assert.throws(() => s.schedule({id: 'e', at: 0, actor: 'a', payload: () => {}}), TypeError)
  assert.throws(() => s.advance(-1), RangeError)
  assert.throws(() => s.advance(1.2), RangeError)
  s.advance(5)
  assert.throws(() => s.advance(4), RangeError)
  assert.throws(() => s.schedule({id: 'late', at: 4, actor: 'a', payload: null}), RangeError)
  assert.throws(() => s.restore(null), TypeError)
  assert.throws(() => s.restore({version: 2, tick: 0, pending: [], delivered: []}), RangeError)
  assert.throws(
    () => s.restore({version: 1, tick: 0, pending: [{id: 'x', at: 0, actor: 'a', payload: null}], delivered: ['x']}),
    /duplicate/,
  )
})

test('advance returns due events once, sorted by at then id; no caller mutation', () => {
  const s = createSimulation({tick: 0})
  const payload = {n: 1, nest: {y: 2}}
  s.schedule({id: 'b', at: 3, actor: 'npc', payload})
  s.schedule({id: 'a', at: 3, actor: 'npc', payload: {n: 0}})
  s.schedule({id: 'c', at: 5, actor: 'boss', payload: null})
  payload.n = 9
  payload.nest.y = 9
  assert.deepEqual(s.advance(2), [])
  assert.deepEqual(s.snapshot().tick, 2)
  const due = s.advance(3)
  assert.deepEqual(due.map((e) => e.id), ['a', 'b'])
  assert.deepEqual(due[1].payload, {n: 1, nest: {y: 2}})
  due[1].payload.n = 7
  assert.deepEqual(s.advance(3), [])
  assert.deepEqual(s.advance(5).map((e) => e.id), ['c'])
  assert.throws(() => s.schedule({id: 'a', at: 6, actor: 'npc', payload: null}), /duplicate/)
  assert.throws(() => s.schedule({id: 'c', at: 6, actor: 'boss', payload: null}), /duplicate/)
})

test('snapshot restore is JSON-safe and keeps delivered ids blocked', () => {
  const s = createSimulation()
  s.schedule({id: 'once', at: 2, actor: 'a', payload: {ok: true}})
  s.schedule({id: 'later', at: 9, actor: 'b', payload: [1, 2]})
  s.advance(2)
  const snap = s.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  assert.deepEqual(snap.delivered, ['once'])
  assert.deepEqual(snap.pending.map((e) => e.id), ['later'])
  const other = createSimulation({tick: 99})
  other.restore(snap)
  assert.deepEqual(other.snapshot(), snap)
  assert.throws(() => other.schedule({id: 'once', at: 10, actor: 'a', payload: null}), /duplicate/)
  snap.pending[0].payload[0] = 99
  assert.deepEqual(other.snapshot().pending[0].payload, [1, 2])
  assert.throws(
    () => other.restore({version: 1, tick: 1.5, pending: [], delivered: []}),
    RangeError,
  )
  assert.deepEqual(other.snapshot().tick, 2)
})

test('precision bands with stable near/far ties', () => {
  assert.equal(precision(0, {near: 8, far: 32}), 'full')
  assert.equal(precision(8, {near: 8, far: 32}), 'full')
  assert.equal(precision(8.1, {near: 8, far: 32}), 'route')
  assert.equal(precision(32, {near: 8, far: 32}), 'route')
  assert.equal(precision(32.1, {near: 8, far: 32}), 'background')
  assert.equal(precision(5, {near: 5, far: 5}), 'full')
  assert.throws(() => precision(-1, {near: 1, far: 2}), TypeError)
  assert.throws(() => precision(1, {near: 3, far: 2}), RangeError)
  assert.throws(() => precision(NaN, {near: 1, far: 2}), TypeError)
  assert.throws(() => precision(1, null), TypeError)
})

test('recurring helpers expand and nextOccurrence are deterministic', () => {
  const rows = expandRecurring({
    id: 'chime',
    every: 60,
    from: 0,
    until: 180,
    actor: 'bell',
    payload: {tone: 1},
  })
  assert.deepEqual(rows.map((r) => [r.id, r.at]), [
    ['chime#0', 0],
    ['chime#1', 60],
    ['chime#2', 120],
    ['chime#3', 180],
  ])
  const seed = {tone: 1}
  const limited = expandRecurring({
    id: 'pulse',
    every: 10,
    from: 5,
    count: 2,
    actor: 'sys',
    payload: seed,
  })
  seed.tone = 9
  assert.deepEqual(limited.map((r) => r.payload), [{tone: 1}, {tone: 1}])
  assert.throws(() => expandRecurring({id: 'x', every: 0, actor: 'a'}), RangeError)
  assert.throws(() => expandRecurring({id: 'x', every: 1, actor: 'a'}), RangeError)
  assert.equal(nextOccurrence(0, 60, 0), 0)
  assert.equal(nextOccurrence(0, 60, 1), 60)
  assert.equal(nextOccurrence(10, 5, 10), 10)
  assert.equal(nextOccurrence(10, 5, 12), 15)
  assert.throws(() => nextOccurrence(0, 0, 0), RangeError)

  const s = createSimulation()
  for (const row of rows) s.schedule(row)
  assert.deepEqual(s.advance(120).map((e) => e.id), ['chime#0', 'chime#1', 'chime#2'])
})
