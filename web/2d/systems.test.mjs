import test from 'node:test'
import assert from 'node:assert/strict'
import {createSchedule} from './systems.mjs'

function sys(id, phase, run, after) {
  const s = {id, phase, run}
  if (after) s.after = after
  return s
}

test('orders by phase then declaration when independent', () => {
  const log = []
  const sch = createSchedule([
    sys('draw', 'presentation', () => log.push('draw')),
    sys('in', 'input', () => log.push('in')),
    sys('sim', 'simulation', () => log.push('sim')),
  ])
  assert.deepEqual(sch.order, ['in', 'sim', 'draw'])
  sch.step(null, 16)
  assert.deepEqual(log, ['in', 'sim', 'draw'])
})

test('stable topological order respects after within and across phases', () => {
  const sch = createSchedule([
    sys('b', 'simulation', () => {}, ['a']),
    sys('c', 'physics', () => {}, ['b']),
    sys('a', 'input', () => {}),
    sys('d', 'simulation', () => {}),
  ])
  assert.deepEqual(sch.order, ['a', 'b', 'd', 'c'])
})

test('rejects missing dependency', () => {
  assert.throws(
    () => createSchedule([sys('x', 'input', () => {}, ['nope'])]),
    /Missing system: nope/,
  )
})

test('rejects cycles', () => {
  assert.throws(
    () =>
      createSchedule([
        sys('a', 'simulation', () => {}, ['b']),
        sys('b', 'simulation', () => {}, ['a']),
      ]),
    /Cycle in system dependencies/,
  )
})

test('rejects phase inversion', () => {
  assert.throws(
    () =>
      createSchedule([
        sys('late', 'input', () => {}, ['early']),
        sys('early', 'presentation', () => {}),
      ]),
    /Phase inversion: late after early/,
  )
})

test('pause and resume skip execution', () => {
  const log = []
  const sch = createSchedule([
    sys('a', 'input', () => log.push('a')),
    sys('b', 'simulation', () => log.push('b')),
  ])
  sch.pause('a')
  sch.step({}, 1)
  assert.deepEqual(log, ['b'])
  sch.resume('a')
  sch.step({}, 1)
  assert.deepEqual(log, ['b', 'a', 'b'])
})

test('dispose runs optional dispose in reverse order once', () => {
  const log = []
  const sch = createSchedule([
    {
      id: 'first',
      phase: 'input',
      run() {},
      dispose() {
        log.push('first')
      },
    },
    {
      id: 'second',
      phase: 'presentation',
      run() {},
      dispose() {
        log.push('second')
      },
    },
  ])
  sch.dispose()
  assert.deepEqual(log, ['second', 'first'])
  sch.dispose()
  assert.deepEqual(log, ['second', 'first'])
})

test('step rejects reentry and disallows stepping after dispose', () => {
  const sch = createSchedule([sys('a', 'input', ctx => ctx.push('run'))])
  const ctx = []
  sch.step(ctx, 0)
  assert.deepEqual(ctx, ['run'])
  const inner = createSchedule([
    sys('n', 'input', () => {
      inner.step(ctx, 0)
    }),
  ])
  assert.throws(() => inner.step(null, 0), /Schedule reentry/)
  sch.dispose()
  assert.throws(() => sch.step(ctx, 0), /Schedule disposed/)
})

test('zero dt is allowed', () => {
  let n = 0
  const sch = createSchedule([sys('a', 'input', () => n++)])
  sch.step(null, 0)
  assert.equal(n, 1)
})

test('validates systems shape', () => {
  assert.throws(() => createSchedule(null), TypeError)
  assert.throws(() => createSchedule([{id: '', phase: 'input', run() {}}]), TypeError)
  assert.throws(() => createSchedule([{id: 'x', phase: 'nope', run() {}}]), RangeError)
  assert.throws(() => createSchedule([{id: 'x', phase: 'input', run: 1}]), TypeError)
  assert.throws(() => createSchedule([{id: 'x', phase: 'input', run() {}, after: 1}]), TypeError)
})