import test from 'node:test'
import assert from 'node:assert/strict'
import {createParallelSchedule} from './parallel-systems.mjs'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return {promise, resolve, reject}
}

function sys(id, phase, run, extra = {}) {
  return {id, phase, run, ...extra}
}

test('orders by phase and after; merges results in system order', async () => {
  const sch = createParallelSchedule([
    sys('draw', 'presentation', async () => 'draw'),
    sys('sim', 'simulation', async () => 'sim', {after: ['in']}),
    sys('in', 'input', async () => 'in'),
    sys('extra', 'simulation', async () => 'extra'),
  ])
  assert.deepEqual(sch.order, ['in', 'sim', 'extra', 'draw'])
  assert.deepEqual(await sch.step(null, 0), ['in', 'sim', 'extra', 'draw'])
})

test('gates: concurrency limit and read/write conflicts serialize', async () => {
  let active = 0
  let peak = 0
  const gates = new Map()

  function gated(id, resources) {
    return sys(id, 'simulation', () => {
      active++
      peak = Math.max(peak, active)
      const gate = deferred()
      gates.set(id, gate)
      return gate.promise.finally(() => {
        active--
      })
    }, resources)
  }

  const sch = createParallelSchedule(
    [
      gated('a', {reads: ['x']}),
      gated('b', {reads: ['x']}),
      gated('c', {writes: ['x']}),
      gated('d', {writes: ['y']}),
    ],
    {limit: 2},
  )

  const step = sch.step(null, 1)
  while (gates.size < 2) await Promise.resolve()
  assert.deepEqual([...gates.keys()].sort(), ['a', 'b'])
  assert.equal(peak, 2)
  assert.equal(gates.has('c'), false)

  gates.get('a').resolve('a')
  gates.get('b').resolve('b')
  while (!gates.has('c') || !gates.has('d')) await Promise.resolve()
  assert.ok(peak <= 2)

  gates.get('c').resolve('c')
  gates.get('d').resolve('d')
  assert.deepEqual(await step, ['a', 'b', 'c', 'd'])
  assert.ok(peak <= 2)
})

test('rejects cycles', () => {
  assert.throws(
    () =>
      createParallelSchedule([
        sys('a', 'simulation', () => {}, {after: ['b']}),
        sys('b', 'simulation', () => {}, {after: ['a']}),
      ]),
    /Cycle in system dependencies/,
  )
})

test('abort drains inflight and skips the rest', async () => {
  const gate = deferred()
  let startedB = false
  const sch = createParallelSchedule(
    [
      sys('a', 'input', () => gate.promise),
      sys('b', 'input', async () => {
        startedB = true
        return 'b'
      }),
    ],
    {limit: 1},
  )
  const ac = new AbortController()
  const step = sch.step(null, 0, {signal: ac.signal})
  await Promise.resolve()
  ac.abort(new Error('stop'))
  gate.resolve('a')
  await assert.rejects(step, /stop/)
  assert.equal(startedB, false)
})

test('failure drains inflight then rejects', async () => {
  const gate = deferred()
  let finishedB = false
  const sch = createParallelSchedule(
    [
      sys('a', 'input', async () => {
        await Promise.resolve()
        throw new Error('boom')
      }),
      sys('b', 'input', () =>
        gate.promise.then(v => {
          finishedB = true
          return v
        }),
      ),
    ],
    {limit: 2},
  )
  const step = sch.step(null, 0)
  await Promise.resolve()
  await Promise.resolve()
  gate.resolve('b')
  await assert.rejects(step, /boom/)
  assert.equal(finishedB, true)
})
