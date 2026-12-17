import test from 'node:test'
import assert from 'node:assert/strict'
import createSequence, {createSequence as named} from './sequence.mjs'

const keys2 = [
  {time: 0, position: [0, 0], zoom: 1, gain: 1},
  {time: 2, position: [10, 0], zoom: 3, gain: 0},
]

test('named and default exports are the same factory', () => {
  assert.equal(createSequence, named)
})

test('rejects invalid keys, events, seek, and advance', () => {
  assert.throws(() => createSequence(null), TypeError)
  assert.throws(() => createSequence({keys: []}), TypeError)
  assert.throws(
    () =>
      createSequence({
        keys: [
          {time: 1, position: [0, 0], zoom: 1, gain: 1},
          {time: 0, position: [1, 0], zoom: 1, gain: 1},
        ],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      createSequence({
        keys: [
          {time: 0, position: [0, 0], zoom: 1, gain: 1},
          {time: 1, position: [0, 0, 0], zoom: 1, gain: 1},
        ],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      createSequence({
        keys: [{time: 0, position: [0], zoom: 1, gain: 1}],
      }),
    TypeError,
  )
  assert.throws(
    () =>
      createSequence({
        keys: [{time: -1, position: [0, 0], zoom: 1, gain: 1}],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      createSequence({
        keys: [{time: 0, position: [0, 0], zoom: NaN, gain: 1}],
      }),
    TypeError,
  )
  assert.throws(
    () =>
      createSequence({
        keys: keys2,
        events: [{time: 1, id: ''}],
      }),
    TypeError,
  )
  assert.throws(
    () =>
      createSequence({
        keys: keys2,
        events: [
          {time: 1, id: 'b'},
          {time: 1, id: 'a'},
        ],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      createSequence({
        keys: keys2,
        events: [
          {time: 1, id: 'a'},
          {time: 1, id: 'a'},
        ],
      }),
    RangeError,
  )
  const s = createSequence({keys: keys2})
  assert.throws(() => s.seek(-1), RangeError)
  assert.throws(() => s.advance(-0.1), RangeError)
  assert.throws(() => s.advance(Infinity), TypeError)
})

test('seek samples without firing; advance interpolates and fires once', () => {
  const inputKeys = [
    {time: 0, position: [0, 0], zoom: 1, gain: 1},
    {time: 2, position: [10, 0], zoom: 3, gain: 0},
  ]
  const inputEvents = [
    {time: 0, id: 'start'},
    {time: 1, id: 'a'},
    {time: 1, id: 'b'},
  ]
  const s = createSequence({keys: inputKeys, events: inputEvents})
  inputKeys[1].position[0] = 99
  inputEvents.push({time: 1.5, id: 'hack'})

  const mid = s.seek(1)
  assert.deepEqual(mid.position, [5, 0])
  assert.equal(mid.zoom, 2)
  assert.equal(mid.gain, 0.5)
  assert.equal(mid.events, undefined)

  s.seek(0)
  const first = s.advance(1)
  assert.deepEqual(first.events, ['start', 'a', 'b'])
  assert.deepEqual(first.position, [5, 0])
  assert.equal(JSON.stringify(first), JSON.stringify(JSON.parse(JSON.stringify(first))))

  const second = s.advance(1)
  assert.deepEqual(second.events, [])
  assert.deepEqual(second.position, [10, 0])
  assert.equal(second.zoom, 3)
  assert.equal(second.gain, 0)
})

test('rewind does not duplicate events; cancel restores initial and blocks events', () => {
  const s = createSequence({
    keys: [
      {time: 0, position: [0, 2, 0], zoom: 1, gain: 1},
      {time: 4, position: [8, 2, 0], zoom: 1, gain: 0},
    ],
    events: [
      {time: 1, id: 'beat'},
      {time: 3, id: 'sting'},
    ],
  })

  assert.deepEqual(s.advance(2).events, ['beat'])
  s.seek(0)
  const again = s.advance(2)
  assert.deepEqual(again.events, [])
  assert.deepEqual(again.position, [4, 2, 0])

  s.advance(2)
  const pose = s.cancel()
  assert.deepEqual(pose, {position: [0, 2, 0], zoom: 1, gain: 1})
  const after = s.advance(3)
  assert.deepEqual(after.events, [])
  assert.deepEqual(after.position, [0, 2, 0])
  assert.equal(after.zoom, 1)
  assert.equal(after.gain, 1)

  const seeked = s.seek(4)
  assert.deepEqual(seeked.position, [8, 2, 0])
  assert.deepEqual(s.advance(1).events, [])
})
