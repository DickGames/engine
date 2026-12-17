import test from 'node:test'
import assert from 'node:assert/strict'
import createTimeline, {createTimeline as named} from './timeline.mjs'

test('named and default exports are the same factory', () => {
  assert.equal(createTimeline, named)
})

test('rejects bad capacity and clock', () => {
  assert.throws(() => createTimeline({capacity: 0}), RangeError)
  assert.throws(() => createTimeline({capacity: 1.5}), RangeError)
  assert.throws(() => createTimeline({clock: null}), TypeError)
})

test('enter/end records nested complete spans with tick args', () => {
  let t = 10
  const tl = createTimeline({capacity: 8, clock: () => t})
  const endFrame = tl.enter('cpu', 'frame', 3, {phase: 'update'})
  t = 12
  const endPhys = tl.enter('physics', 'step', 3)
  t = 15
  endPhys()
  t = 18
  endFrame()
  const {traceEvents} = tl.exportTrace()
  assert.equal(traceEvents.length, 2)
  assert.equal(traceEvents[0].ph, 'X')
  assert.equal(traceEvents[0].cat, 'physics')
  assert.equal(traceEvents[0].name, 'step')
  assert.equal(traceEvents[0].ts, 12000)
  assert.equal(traceEvents[0].dur, 3000)
  assert.equal(traceEvents[0].tid, 3)
  assert.equal(traceEvents[0].args.tick, 3)
  assert.equal(traceEvents[1].cat, 'cpu')
  assert.equal(traceEvents[1].dur, 8000)
  assert.equal(traceEvents[1].tid, 1)
  assert.equal(traceEvents[1].args.phase, 'update')
  endFrame()
  assert.equal(tl.exportTrace().traceEvents.length, 2)
})

test('mark emits instant and counter events; frame lanes differ', () => {
  let t = 1
  const tl = createTimeline({capacity: 16, clock: () => t})
  tl.mark('gpu', 'submit', 9, {passes: 2})
  t = 2
  tl.mark('net', 'recv', 9)
  t = 3
  tl.mark('wasm', 'call', 9)
  t = 4
  tl.mark('counter', 'entities', 9, {entities: 40})
  const events = tl.exportTrace().traceEvents
  assert.equal(events[0].ph, 'I')
  assert.equal(events[0].s, 't')
  assert.equal(events[0].tid, 2)
  assert.equal(events[0].args.passes, 2)
  assert.equal(events[1].tid, 4)
  assert.equal(events[2].tid, 5)
  assert.equal(events[3].ph, 'C')
  assert.equal(events[3].args.entities, 40)
  assert.equal(events[3].s, undefined)
})

test('ring is bounded; clear resets; export is detached', () => {
  let t = 0
  const tl = createTimeline({capacity: 2, clock: () => t})
  tl.mark('cpu', 'a', 0)
  t = 1
  tl.mark('cpu', 'b', 1)
  t = 2
  tl.mark('cpu', 'c', 2)
  const snap = tl.exportTrace()
  assert.deepEqual(
    snap.traceEvents.map((e) => e.name),
    ['b', 'c'],
  )
  snap.traceEvents[0].name = 'mutated'
  snap.traceEvents[0].args.tick = -1
  assert.equal(tl.exportTrace().traceEvents[0].name, 'b')
  assert.equal(tl.exportTrace().traceEvents[0].args.tick, 1)
  tl.clear()
  assert.deepEqual(tl.exportTrace(), {traceEvents: []})
  t = 3
  tl.mark('cpu', 'd', 3)
  assert.equal(tl.exportTrace().traceEvents[0].name, 'd')
})

test('rejects bad enter/mark labels and tick', () => {
  const tl = createTimeline({clock: () => 0})
  assert.throws(() => tl.enter('', 'x', 0), TypeError)
  assert.throws(() => tl.enter('cpu', '', 0), TypeError)
  assert.throws(() => tl.enter('cpu', 'x', 1.5), TypeError)
  assert.throws(() => tl.mark(null, 'x', 0), TypeError)
  assert.throws(() => tl.mark('cpu', 'x', NaN), TypeError)
})
