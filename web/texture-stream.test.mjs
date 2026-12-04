import test from 'node:test'
import assert from 'node:assert/strict'
import {streamRows,textureUpgrades} from './texture-stream.mjs'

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

test('texture recovery releases staging and only retries unfinished sources', async () => {
  const events = []
  let broken = true
  const resume = textureUpgrades([1,2].map(id => ({id,rowBytes:2,height:1})), {
    delays:[],
    open: ({id}) => source([broken && id === 1 ? [1] : [1,2]]),
    write: ({id}) => events.push('write'+id),
    cancel: ({id}) => events.push('cancel'+id)
  })
  const first = resume()
  assert.equal(resume(),first)
  assert.equal(await first,false)
  broken = false
  assert.equal(await resume(),true)
  assert.deepEqual(events,['cancel1','write2','write1'])
})
