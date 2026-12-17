import test from 'node:test'
import assert from 'node:assert/strict'
import createSignals, {createSignals as named} from './signals.mjs'

test('named and default exports are the same factory', () => {
  assert.equal(createSignals, named)
})

test('rejects invalid subscribe, emit, and options', () => {
  const s = createSignals()
  assert.throws(() => s.subscribe('', 'a', () => {}), TypeError)
  assert.throws(() => s.subscribe('t', '', () => {}), TypeError)
  assert.throws(() => s.subscribe('t', 'a', null), TypeError)
  assert.throws(() => s.subscribe('t', 'a', () => {}, null), TypeError)
  assert.throws(() => s.subscribe('t', 'a', () => {}, {once: 1}), TypeError)
  assert.throws(() => s.subscribe('t', 'a', () => {}, {priority: NaN}), TypeError)
  assert.throws(() => s.emit('', 1), TypeError)
  assert.throws(() => s.emit('t', undefined), TypeError)
  assert.throws(() => s.emit('t', {a: () => {}}), TypeError)
  assert.throws(() => s.removeOwner(''), TypeError)
})

test('queues until flush and does not mutate caller payload', () => {
  const s = createSignals()
  const seen = []
  s.subscribe('hit', 'p', (p) => seen.push(p))
  const payload = {x: 1, nest: {y: 2}}
  s.emit('hit', payload)
  payload.x = 9
  payload.nest.y = 9
  assert.deepEqual(s.inspect().pending, [{topic: 'hit', payload: {x: 1, nest: {y: 2}}}])
  assert.deepEqual(seen, [])
  s.flush()
  assert.deepEqual(seen, [{x: 1, nest: {y: 2}}])
  seen[0].x = 3
  assert.equal(s.inspect().pending.length, 0)
})

test('delivers by priority then insertion; clones per listener', () => {
  const s = createSignals()
  const order = []
  s.subscribe('t', 'a', (p) => {
    order.push('a')
    p.n = 1
  }, {priority: 0})
  s.subscribe('t', 'b', (p) => {
    order.push('b' + p.n)
  }, {priority: 1})
  s.subscribe('t', 'c', (p) => {
    order.push('c' + p.n)
  }, {priority: 1})
  s.emit('t', {n: 0})
  s.flush()
  assert.deepEqual(order, ['b0', 'c0', 'a'])
})

test('nested emit waits for the next flush; reentrant flush throws', () => {
  const s = createSignals()
  const order = []
  s.subscribe('outer', 'a', () => {
    order.push('outer')
    s.emit('inner', {ok: true})
    assert.throws(() => s.flush(), /reentry/)
  })
  s.subscribe('inner', 'b', () => order.push('inner'))
  s.emit('outer', null)
  s.flush()
  assert.deepEqual(order, ['outer'])
  assert.equal(s.inspect().pending.length, 1)
  s.flush()
  assert.deepEqual(order, ['outer', 'inner'])
})

test('unsubscribe during dispatch and once; removeOwner clears', () => {
  const s = createSignals()
  const order = []
  let offB
  s.subscribe('t', 'a', () => {
    order.push('a')
    offB()
  }, {priority: 2})
  offB = s.subscribe('t', 'b', () => order.push('b'), {priority: 1})
  s.subscribe('t', 'c', () => order.push('c'), {once: true, priority: 0})
  s.emit('t', 1)
  s.flush()
  assert.deepEqual(order, ['a', 'c'])
  s.emit('t', 2)
  s.flush()
  assert.deepEqual(order, ['a', 'c', 'a'])
  s.removeOwner('a')
  s.emit('t', 3)
  s.flush()
  assert.deepEqual(order, ['a', 'c', 'a'])
  assert.deepEqual(s.inspect().subscribers, [])
})

test('handler exceptions are isolated with diagnostics', () => {
  const s = createSignals()
  const order = []
  s.subscribe('t', 'bad', () => {
    throw new Error('boom')
  }, {priority: 1})
  s.subscribe('t', 'ok', () => order.push('ok'), {priority: 0})
  s.emit('t', true)
  const fromFlush = s.flush()
  assert.deepEqual(order, ['ok'])
  assert.deepEqual(fromFlush, [{topic: 't', owner: 'bad', message: 'boom'}])
  assert.deepEqual(s.inspect().diagnostics, fromFlush)
})

test('inspect is JSON-safe and stable', () => {
  const s = createSignals()
  s.subscribe('z', 'o', () => {}, {priority: 1, once: true})
  s.subscribe('a', 'o', () => {})
  s.emit('z', {v: [1, null]})
  const snap = s.inspect()
  assert.equal(JSON.parse(JSON.stringify(snap)).pending[0].payload.v[1], null)
  assert.deepEqual(
    snap.subscribers.map((x) => [x.topic, x.priority, x.once]),
    [
      ['a', 0, false],
      ['z', 1, true],
    ],
  )
  assert.equal(snap.flushing, false)
})
