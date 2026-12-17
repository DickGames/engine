import test from 'node:test'
import assert from 'node:assert/strict'
import createWorkQueue, {createWorkQueue as named} from './work-queue.mjs'

function mockWorker() {
  const sent = []
  const worker = {
    sent,
    terminated: false,
    postMessage(data, transfer) {
      sent.push({data, transfer})
    },
    terminate() {
      worker.terminated = true
    },
  }
  return worker
}

function reply(worker, data) {
  worker.onmessage({data})
}

test('named and default exports are the same factory', () => {
  assert.equal(createWorkQueue, named)
})

test('rejects invalid worker and limit', () => {
  assert.throws(() => createWorkQueue(null), TypeError)
  assert.throws(() => createWorkQueue({}), TypeError)
  assert.throws(() => createWorkQueue(mockWorker(), {limit: 0}), RangeError)
  assert.throws(() => createWorkQueue(mockWorker(), {limit: 1.5}), RangeError)
})

test('submit transfers buffer and resolves matching reply', async () => {
  const worker = mockWorker()
  const queue = createWorkQueue(worker)
  const input = new Uint8Array([1, 2, 3]).buffer
  const pending = queue.submit(7, input)
  assert.equal(worker.sent.length, 1)
  assert.deepEqual(worker.sent[0].data, {id: 1, revision: 7, buffer: input})
  assert.deepEqual(worker.sent[0].transfer, [input])
  const out = new Uint8Array([9]).buffer
  reply(worker, {id: 1, revision: 7, buffer: out})
  assert.equal(await pending, out)
  queue.dispose()
})

test('keeps a single inflight job and bounds outstanding work', async () => {
  const worker = mockWorker()
  const queue = createWorkQueue(worker, {limit: 2})
  const a = queue.submit(1, new ArrayBuffer(1))
  const b = queue.submit(2, new ArrayBuffer(1))
  assert.equal(worker.sent.length, 1)
  assert.equal(worker.sent[0].data.id, 1)
  await assert.rejects(queue.submit(3, new ArrayBuffer(1)), /full/)
  reply(worker, {id: 1, revision: 1, buffer: new ArrayBuffer(1)})
  await a
  assert.equal(worker.sent.length, 2)
  assert.equal(worker.sent[1].data.id, 2)
  reply(worker, {id: 2, revision: 2, buffer: new ArrayBuffer(2)})
  assert.equal((await b).byteLength, 2)
  queue.dispose()
})

test('invalidate rejects stale queued and inflight work; late replies are dropped', async () => {
  const worker = mockWorker()
  const queue = createWorkQueue(worker, {limit: 4})
  const a = queue.submit(1, new ArrayBuffer(1))
  const b = queue.submit(2, new ArrayBuffer(1))
  const c = queue.submit(5, new ArrayBuffer(1))
  queue.invalidate(5)
  await assert.rejects(a, /Stale/)
  await assert.rejects(b, /Stale/)
  assert.equal(worker.sent.length, 1)
  reply(worker, {id: 1, revision: 1, buffer: new ArrayBuffer(1)})
  assert.equal(worker.sent.length, 2)
  assert.equal(worker.sent[1].data.revision, 5)
  reply(worker, {id: 3, revision: 5, buffer: new ArrayBuffer(8)})
  assert.equal((await c).byteLength, 8)
  await assert.rejects(queue.submit(4, new ArrayBuffer(1)), /Stale/)
  queue.dispose()
})

test('reply error rejects the job; mismatched reply disposes the queue', async () => {
  const worker = mockWorker()
  const queue = createWorkQueue(worker)
  const failed = queue.submit(1, new ArrayBuffer(1))
  reply(worker, {id: 1, revision: 1, buffer: new ArrayBuffer(1), error: 'boom'})
  await assert.rejects(failed, /boom/)

  const again = createWorkQueue(worker)
  const pending = again.submit(2, new ArrayBuffer(1))
  const queued = again.submit(3, new ArrayBuffer(1))
  reply(worker, {id: 99, revision: 2, buffer: new ArrayBuffer(1)})
  await assert.rejects(pending, /Mismatched/)
  await assert.rejects(queued, /Mismatched/)
  assert.equal(worker.terminated, true)
})

test('worker crash and dispose reject outstanding work', async () => {
  const worker = mockWorker()
  const queue = createWorkQueue(worker, {limit: 3})
  const a = queue.submit(1, new ArrayBuffer(1))
  const b = queue.submit(2, new ArrayBuffer(1))
  worker.onerror({message: 'lost'})
  await assert.rejects(a, /lost/)
  await assert.rejects(b, /lost/)
  assert.equal(worker.terminated, true)
  await assert.rejects(queue.submit(3, new ArrayBuffer(1)), /disposed/)

  const worker2 = mockWorker()
  const queue2 = createWorkQueue(worker2)
  const c = queue2.submit(1, new ArrayBuffer(1))
  queue2.dispose()
  await assert.rejects(c, /disposed/)
  assert.equal(worker2.terminated, true)
  queue2.dispose()
})

test('submit validates buffer and revision', () => {
  const queue = createWorkQueue(mockWorker())
  assert.throws(() => queue.submit(1, new Uint8Array(1)), TypeError)
  assert.throws(() => queue.submit(NaN, new ArrayBuffer(1)), TypeError)
  assert.throws(() => queue.invalidate(NaN), TypeError)
  queue.dispose()
})
