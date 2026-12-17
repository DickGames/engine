import test from 'node:test'
import assert from 'node:assert/strict'
import createQueue, {createQueue as named, formationSlots} from './coordination.mjs'

test('default and named createQueue export match', () => {
  assert.equal(createQueue, named)
})

test('createQueue rejects invalid capacity', () => {
  assert.throws(() => createQueue(0), RangeError)
  assert.throws(() => createQueue(1.5), RangeError)
  assert.throws(() => createQueue(NaN), RangeError)
})

test('atomic group acquire and release', () => {
  const q = createQueue(4)
  const a = q.acquire({id: 'g1', slots: 3, now: 0})
  assert.equal(a.ok, true)
  assert.equal(a.slots, 3)
  assert.equal(q.used(), 3)
  assert.equal(q.available(), 1)
  const b = q.tryAcquire({id: 'g2', slots: 2, now: 0})
  assert.equal(b.ok, false)
  assert.equal(b.reason, 'insufficient')
  q.release(a.token, 0)
  assert.equal(q.used(), 0)
})

test('fifo queue with no overtaking until timeout', () => {
  const q = createQueue(2)
  const held = q.acquire({id: 'held', slots: 1, now: 0})
  const w1 = q.acquire({id: 'first', slots: 2, now: 1})
  assert.equal(w1.ok, false)
  assert.equal(w1.queued, true)
  assert.equal(w1.position, 0)
  const w2 = q.acquire({id: 'second', slots: 1, now: 2})
  assert.equal(w2.position, 1)
  const skip = q.tryAcquire({id: 'skip', slots: 1, now: 3})
  assert.equal(skip.ok, false)
  assert.equal(skip.reason, 'busy')
  assert.equal(q.used(), 1)
  const rel = q.release(held.token, 4)
  assert.equal(rel.granted.length, 1)
  assert.equal(rel.granted[0].id, 'first')
  assert.equal(rel.granted[0].slots, 2)
  assert.equal(q.used(), 2)
  assert.equal(q.acquire({id: 'x', slots: 1, now: 5}).queued, true)
})

test('wait timeout drops head and grants next waiter', () => {
  const q = createQueue(3)
  q.acquire({id: 'blk', slots: 2, now: 0})
  q.acquire({id: 'slow', slots: 2, now: 1, waitMs: 5})
  q.acquire({id: 'fast', slots: 1, now: 2, waitMs: 100})
  const t = q.tick(10)
  assert.equal(t.timedOut.length, 1)
  assert.equal(t.timedOut[0].id, 'slow')
  assert.equal(t.granted.length, 1)
  assert.equal(t.granted[0].id, 'fast')
  assert.equal(q.used(), 3)
})

test('timed leases expire on tick and free slots', () => {
  const q = createQueue(2)
  const h = q.acquire({id: 'a', slots: 2, now: 0, leaseMs: 10})
  assert.equal(h.leaseUntil, 10)
  const e = q.tick(10)
  assert.equal(e.expired.length, 1)
  assert.equal(e.expired[0].token, h.token)
  assert.equal(q.used(), 0)
  const g = q.acquire({id: 'b', slots: 2, now: 10})
  assert.equal(g.ok, true)
})

test('snapshot and restore are JSON-safe and independent', () => {
  const q = createQueue(3)
  q.acquire({id: 'a', slots: 1, now: 0, leaseMs: 50})
  q.acquire({id: 'b', slots: 2, now: 1})
  const blocked = q.acquire({id: 'wait', slots: 1, now: 2})
  const snap = q.snapshot()
  const json = JSON.parse(JSON.stringify(snap))
  const q2 = createQueue(3)
  const restored = q2.restore(json)
  assert.deepEqual(restored, snap)
  assert.notEqual(restored.holds, snap.holds)
  assert.equal(q2.cancel(blocked.waiterSeq), true)
  assert.equal(q.snapshot().waiters.length, 1)
  assert.equal(q2.snapshot().waiters.length, 0)
})

test('restore rejects bad snapshots', () => {
  const q = createQueue(2)
  assert.throws(() => q.restore(null), TypeError)
  assert.throws(() => q.restore({capacity: 3, used: 0, nextSeq: 1, holds: [], waiters: []}), RangeError)
  assert.throws(
    () => q.restore({capacity: 2, used: 1, nextSeq: 1, holds: [], waiters: []}),
    RangeError,
  )
})

test('acquire validation errors', () => {
  const q = createQueue(2)
  assert.throws(() => q.acquire(null), TypeError)
  assert.throws(() => q.acquire({id: '', now: 0}), TypeError)
  assert.throws(() => q.acquire({id: 'a', slots: 0, now: 0}), RangeError)
  assert.throws(() => q.acquire({id: 'a', slots: 3, now: 0}), RangeError)
  assert.throws(() => q.acquire({id: 'a', now: NaN}), TypeError)
  assert.throws(() => q.release('nope'), RangeError)
})

test('formationSlots deterministic V behind heading', () => {
  const a = formationSlots([0, 0], [0, 1], 3, 2)
  const b = formationSlots([0, 0], [0, 1], 3, 2)
  assert.deepEqual(a, b)
  assert.deepEqual(a[0], [-2, -2])
  assert.deepEqual(a[1], [2, -2])
  assert.deepEqual(a[2], [-4, -4])
  assert.deepEqual(formationSlots([1, 2], [0, 1], 0, 1), [])
})

test('formationSlots rejects invalid input', () => {
  assert.throws(() => formationSlots([0], [0, 1], 1, 1), TypeError)
  assert.throws(() => formationSlots([0, 0], [0, 0], 1, 1), RangeError)
  assert.throws(() => formationSlots([0, 0], [1, 0], 1, 0), RangeError)
  assert.throws(() => formationSlots([0, 0], [1, 0], 1.2, 1), RangeError)
})

test('formationSlots does not mutate caller arrays', () => {
  const leader = [0, 0]
  const heading = [0, 1]
  formationSlots(leader, heading, 1, 1)
  assert.deepEqual(leader, [0, 0])
  heading[0] = 9
  assert.deepEqual(formationSlots([0, 0], [0, 1], 1, 1)[0], [-1, -1])
})

test('cancel removes a queued waiter by seq', () => {
  const q = createQueue(1)
  q.acquire({id: 'hold', now: 0})
  const w = q.acquire({id: 'wait', slots: 1, now: 1})
  assert.equal(q.cancel(w.waiterSeq), true)
  assert.equal(q.cancel(w.waiterSeq), false)
  q.release('h1', 2)
  assert.equal(q.tick(2).granted.length, 0)
  assert.equal(q.used(), 0)
})