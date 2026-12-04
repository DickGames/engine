import test from 'node:test'
import assert from 'node:assert/strict'
import {streamRows} from './texture-stream.mjs'

function source(parts) {
  return new ReadableStream({
    pull(controller) {
      const next = parts.shift()
      if (next instanceof Error) controller.error(next)
      else if (next) controller.enqueue(Uint8Array.from(next))
      else controller.close()
    }
  })
}
test('uploads bounded whole rows despite arbitrary transport boundaries', async () => {
  const calls = []
  await streamRows(source([[1], [2,3,4,5], [6]]), 2, 3,
    (start, bytes) => calls.push([start, ...bytes]),
    {budget:5, yieldTurn:()=>calls.push('frame')})
  assert.deepEqual(calls, [[0,1,2,3,4], 'frame', [4,5,6]])
})
test('never makes corrupted, short or oversized replacements visible', async () => {
  for (const parts of [[[1]], [[1,2,3]], [[1,2], [3]], [[1,2], Error('checksum')]]) {
    let installed = false
    await assert.rejects(streamRows(source(parts), 2, 1, () => { installed = true }))
    assert.equal(installed,false)
  }
})
