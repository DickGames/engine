import test from 'node:test'
import assert from 'node:assert/strict'
import {createFrame} from './frame.mjs'

test('createFrame packs sixteen floats and reuses the buffer', () => {
  const frame = createFrame(2)
  assert.equal(frame.version, 1)
  assert.equal(frame.data.length, 32)
  assert.equal(frame.count, 0)
  assert.deepEqual(frame.batches, [])
  const before = frame.data
  frame.sprite(1, 2, 3, 4, {
    u: 0.1,
    v: 0.2,
    uw: 0.3,
    vh: 0.4,
    opacity: 0.5,
    pivotX: 0.25,
    pivotY: 0.75,
    rotation: 1.5,
    r: 0.2,
    g: 0.4,
    b: 0.6,
  })
  assert.equal(frame.count, 1)
  assert.strictEqual(frame.data, before)
  assert.deepEqual(
    [...frame.data.subarray(0, 16)],
    [1, 2, 3, 4, 0.1, 0.2, 0.3, 0.4, 0.5, 0.25, 0.75, 1.5, 0.2, 0.4, 0.6, 0].map(
      Math.fround,
    ),
  )
  frame.sprite(10, 20, 30, 40)
  assert.equal(frame.count, 2)
  assert.deepEqual(
    [...frame.data.subarray(16, 32)],
    [10, 20, 30, 40, 0, 0, 1, 1, 1, 0, 0, 0, 1, 1, 1, 0],
  )
  assert.throws(() => frame.sprite(0, 0, 1, 1), /full.*capacity=2/)
  frame.reset()
  assert.equal(frame.count, 0)
  assert.deepEqual(frame.batches, [])
  frame.sprite(0, 0, 1, 1)
  assert.equal(frame.count, 1)
  assert.throws(() => createFrame(0), RangeError)
  assert.throws(() => createFrame(1.5), RangeError)
})

test('createFrame flips adjust UV origin and write negative size', () => {
  const frame = createFrame(4)
  frame.sprite(0, 0, 8, 8, {u: 0.1, v: 0.2, uw: 0.3, vh: 0.4, flipX: true})
  assert.deepEqual(
    [...frame.data.subarray(4, 8)],
    [Math.fround(0.1 + 0.3), Math.fround(0.2), Math.fround(-0.3), Math.fround(0.4)],
  )
  frame.sprite(0, 0, 8, 8, {u: 0.1, v: 0.2, uw: 0.3, vh: 0.4, flipY: true})
  assert.deepEqual(
    [...frame.data.subarray(20, 24)],
    [Math.fround(0.1), Math.fround(0.2 + 0.4), Math.fround(0.3), Math.fround(-0.4)],
  )
  frame.sprite(0, 0, 8, 8, {
    u: 0.1,
    v: 0.2,
    uw: 0.3,
    vh: 0.4,
    flipX: true,
    flipY: true,
  })
  assert.deepEqual(
    [...frame.data.subarray(36, 40)],
    [
      Math.fround(0.1 + 0.3),
      Math.fround(0.2 + 0.4),
      Math.fround(-0.3),
      Math.fround(-0.4),
    ],
  )
})

test('createFrame merges adjacent compatible batches and splits on change', () => {
  const frame = createFrame(8)
  const clipA = [1, 2, 3, 4]
  frame.sprite(0, 0, 1, 1, {page: 0, filter: 'nearest', clip: clipA})
  frame.sprite(1, 0, 1, 1, {page: 0, filter: 'nearest', clip: [1, 2, 3, 4]})
  assert.equal(frame.batches.length, 1)
  assert.deepEqual(frame.batches[0], {
    start: 0,
    count: 2,
    page: 0,
    filter: 'nearest',
    clip: [1, 2, 3, 4],
  })
  assert.notStrictEqual(frame.batches[0].clip, clipA)

  frame.sprite(2, 0, 1, 1, {page: 1, filter: 'nearest'})
  frame.sprite(3, 0, 1, 1, {page: 1, filter: 'linear'})
  frame.sprite(4, 0, 1, 1, {page: 1, filter: 'linear', clip: [0, 0, 10, 10]})
  frame.sprite(5, 0, 1, 1, {page: 1, filter: 'linear', clip: [0, 0, 10, 10]})
  assert.equal(frame.batches.length, 4)
  assert.deepEqual(
    frame.batches.map(b => ({start: b.start, count: b.count, page: b.page, filter: b.filter, clip: b.clip})),
    [
      {start: 0, count: 2, page: 0, filter: 'nearest', clip: [1, 2, 3, 4]},
      {start: 2, count: 1, page: 1, filter: 'nearest', clip: null},
      {start: 3, count: 1, page: 1, filter: 'linear', clip: null},
      {start: 4, count: 2, page: 1, filter: 'linear', clip: [0, 0, 10, 10]},
    ],
  )
  const covered = frame.batches.reduce((n, b) => n + b.count, 0)
  assert.equal(covered, frame.count)
  assert.equal(frame.batches[0].start, 0)
  for (let i = 1; i < frame.batches.length; i++) {
    const prev = frame.batches[i - 1]
    assert.equal(frame.batches[i].start, prev.start + prev.count)
  }
})

test('createFrame pools batch objects across reset', () => {
  const frame = createFrame(4)
  frame.sprite(0, 0, 1, 1, {page: 0})
  frame.sprite(0, 0, 1, 1, {page: 1})
  const first = frame.batches[0]
  const second = frame.batches[1]
  frame.reset()
  assert.equal(frame.batches.length, 0)
  frame.sprite(0, 0, 1, 1, {page: 2})
  frame.sprite(0, 0, 1, 1, {page: 3})
  assert.strictEqual(frame.batches[0], second)
  assert.strictEqual(frame.batches[1], first)
  assert.equal(frame.batches[0].page, 2)
  assert.equal(frame.batches[1].page, 3)
})

test('createFrame validates page, filter, clip and flips', () => {
  const frame = createFrame(2)
  assert.throws(() => frame.sprite(0, 0, 1, 1, {page: -1}), RangeError)
  assert.throws(() => frame.sprite(0, 0, 1, 1, {page: 1.5}), RangeError)
  assert.throws(() => frame.sprite(0, 0, 1, 1, {filter: 'bicubic'}), RangeError)
  assert.throws(() => frame.sprite(0, 0, 1, 1, {clip: [1, 2, 3]}), TypeError)
  assert.throws(() => frame.sprite(0, 0, 1, 1, {clip: [1, 2, 3, 4.5]}), TypeError)
  assert.throws(() => frame.sprite(0, 0, 1, 1, {flipX: 1}), TypeError)
  assert.throws(() => frame.sprite(0, 0, 1, 1, {opacity: NaN}), TypeError)
  assert.equal(frame.count, 0)
  assert.deepEqual(frame.batches, [])
})
