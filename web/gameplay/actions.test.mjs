import test from 'node:test'
import assert from 'node:assert/strict'
import createActions, {createActions as named} from './actions.mjs'

test('named and default exports are the same factory', () => {
  assert.equal(createActions, named)
})

test('rejects invalid actor, plan, tick, and preview args', () => {
  const a = createActions()
  assert.throws(() => a.start('', {action: 'x', ticks: 1}), TypeError)
  assert.throws(() => a.start('a', {}), TypeError)
  assert.throws(() => a.start('a', {action: '', ticks: 1}), TypeError)
  assert.throws(() => a.start('a', {action: 'x', ticks: 0}), RangeError)
  assert.throws(() => a.start('a', {action: 'x', ticks: 1.5}), RangeError)
  assert.throws(() => a.start('a', {sequence: []}), RangeError)
  assert.throws(() => a.start('a', {action: 'x', ticks: 1, extra: true}), TypeError)
  assert.throws(() => a.start('a', {action: 'x', ticks: 1, sequence: []}), TypeError)
  assert.throws(() => a.tick(0), RangeError)
  assert.throws(() => a.preview('a', {action: 'x', ticks: 1}, -1), RangeError)
  assert.throws(() => a.cancel(''), TypeError)
  a.start('busy', {action: 'x', ticks: 2})
  assert.throws(() => a.start('busy', {action: 'y', ticks: 1}), /duplicate actor busy/)
})

test('leaf emits start and finish once per tick step', () => {
  const a = createActions()
  a.start('hero', {action: 'walk', ticks: 2})
  assert.deepEqual(a.tick(2), [
    {actor: 'hero', action: 'walk', type: 'start', tick: 1},
    {actor: 'hero', action: 'walk', type: 'finish', tick: 2},
  ])
  assert.equal(a.explain('hero').status, 'idle')
})

test('sequence starts next child on the following tick', () => {
  const a = createActions()
  a.start('u', {
    sequence: [
      {action: 'a', ticks: 1},
      {action: 'b', ticks: 1},
    ],
  })
  assert.deepEqual(
    a.tick(3).map((e) => e.type + ':' + e.action + '@' + e.tick),
    ['start:a@1', 'finish:a@1', 'start:b@2', 'finish:b@2'],
  )
})

test('parallel children start on the same tick', () => {
  const a = createActions()
  a.start('u', {
    parallel: [
      {action: 'left', ticks: 2},
      {action: 'right', ticks: 2},
    ],
  })
  const events = a.tick(2)
  const starts = events.filter((e) => e.type === 'start')
  assert.equal(starts.length, 2)
  assert.equal(starts[0].tick, 1)
  assert.equal(starts[1].tick, 1)
  assert.deepEqual(
    starts.map((e) => e.action).sort(),
    ['left', 'right'],
  )
})

test('locks are atomic; fair lower actor id wins', () => {
  const a = createActions()
  a.start('b', {action: 'wait', ticks: 2, locks: ['door']})
  a.start('a', {action: 'take', ticks: 2, locks: ['door']})
  const events = a.tick(4)
  assert.equal(events.find((e) => e.actor === 'a' && e.type === 'finish').tick, 2)
  assert.equal(events.find((e) => e.actor === 'b' && e.type === 'start').tick, 2)
})

test('cancel emits cancel and releases locks for waiting actors', () => {
  const a = createActions()
  a.start('b', {action: 'hold', ticks: 5, locks: ['x']})
  a.tick(1)
  a.start('a', {action: 'take', ticks: 2, locks: ['x']})
  const cancelled = a.cancel('b')
  assert.deepEqual(cancelled, [{actor: 'b', action: 'hold', type: 'cancel', tick: 1}])
  const events = a.tick(2)
  assert.equal(events.some((e) => e.actor === 'a' && e.type === 'start'), true)
})

test('does not mutate caller plan object', () => {
  const a = createActions()
  const plan = {action: 'm', ticks: 1, locks: ['l']}
  a.start('p', plan)
  plan.ticks = 9
  plan.locks.push('other')
  a.tick(1)
  assert.deepEqual(a.snapshot().plans.p, {action: 'm', ticks: 1, locks: ['l']})
})

test('snapshot restore and preview isolate from live state', () => {
  const a = createActions()
  a.start('u', {action: 'live', ticks: 4})
  a.tick(1)
  const snap = a.snapshot()
  const preview = a.preview('u', {action: 'sim', ticks: 1}, 2)
  assert.deepEqual(preview.map((e) => e.action), ['sim', 'sim'])
  assert.equal(preview[0].type, 'start')
  assert.equal(preview[1].type, 'finish')
  a.cancel('u')
  a.start('u', {action: 'other', ticks: 9})
  const b = createActions()
  b.restore(snap)
  const replay = b.tick(3)
  assert.equal(replay[0].action, 'live')
  assert.throws(() => b.restore({version: 2, tick: 0, locks: {}, actors: {}, plans: {}}), RangeError)
})

test('nested sequence and parallel release locks when done', () => {
  const a = createActions()
  a.start('u', {
    sequence: [
      {
        parallel: [
          {action: 'p1', ticks: 1, locks: ['slot']},
          {action: 'p2', ticks: 1},
        ],
      },
      {action: 'tail', ticks: 1},
    ],
  })
  a.tick(3)
  assert.equal(Object.keys(a.snapshot().locks).length, 0)
})

test('restore rejects lock conflicts in snapshot', () => {
  const a = createActions()
  a.start('u', {action: 'run', ticks: 3, locks: ['k']})
  a.tick(1)
  const snap = a.snapshot()
  snap.locks.k = 'other'
  const b = createActions()
  assert.throws(() => b.restore(snap), /mismatch/)
})