import test from 'node:test'
import assert from 'node:assert/strict'
import createDirection, {createDirection as named} from './direction.mjs'

function base() {
  return createDirection({
    controls: true,
    camera: {mode: 'group', position: [0, 0], zoom: 1},
    gains: {music: 1, dialogue: 1, sfx: 1},
  })
}

function introShot() {
  return {
    id: 'intro',
    keys: [
      {time: 0, mode: 'cut', position: [0, 0], zoom: 1},
      {time: 2, mode: 'vehicle', position: [10, 0], zoom: 1.2, target: 'truck'},
      {time: 5, mode: 'group', position: [4, 2], zoom: 0.9},
    ],
    ducks: [{time: 1, until: 3, bus: 'music', gain: 0.2}],
    subtitles: [{time: 0.5, until: 2.5, id: 'hi', text: 'Hello'}],
    markers: [
      {time: 1, id: 'a'},
      {time: 2, id: 'door'},
    ],
  }
}

test('named and default exports are the same factory', () => {
  assert.equal(createDirection, named)
})

test('rejects invalid create, play, seek, advance, and restore', () => {
  assert.throws(() => createDirection(null), TypeError)
  assert.throws(
    () => createDirection({camera: {mode: 'fly', position: [0, 0], zoom: 1}}),
    RangeError,
  )
  assert.throws(
    () => createDirection({gains: {music: -1, dialogue: 1, sfx: 1}}),
    RangeError,
  )
  const d = base()
  assert.throws(() => d.play(null), TypeError)
  assert.throws(() => d.play({id: 'x', keys: []}), TypeError)
  assert.throws(
    () =>
      d.play({
        id: 'x',
        keys: [
          {time: 1, mode: 'cut', position: [0, 0], zoom: 1},
          {time: 0, mode: 'cut', position: [1, 0], zoom: 1},
        ],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      d.play({
        id: 'x',
        keys: [
          {time: 0, mode: 'group', position: [0, 0], zoom: 1},
          {time: 1, mode: 'group', position: [0, 0, 0], zoom: 1},
        ],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      d.play({
        id: 'x',
        keys: [{time: 0, mode: 'group', position: [0, 0], zoom: 1}],
        markers: [
          {time: 1, id: 'b'},
          {time: 1, id: 'a'},
        ],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      d.play({
        id: 'x',
        keys: [{time: 0, mode: 'group', position: [0, 0], zoom: 1}],
        markers: [
          {time: 1, id: 'a'},
          {time: 1, id: 'a'},
        ],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      d.play({
        id: 'x',
        keys: [{time: 0, mode: 'group', position: [0, 0], zoom: 1}],
        ducks: [{time: 1, until: 1, bus: 'music', gain: 0.5}],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      d.play({
        id: 'x',
        keys: [{time: 0, mode: 'group', position: [0, 0], zoom: 1}],
        ducks: [{time: 0, until: 1, bus: 'voice', gain: 0.5}],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      d.play({
        id: 'x',
        keys: [{time: 0, mode: 'group', position: [0, 0], zoom: 1}],
        subtitles: [{time: 0, until: 1, id: 'a', text: 1}],
      }),
    TypeError,
  )
  assert.throws(() => d.seek(-1), RangeError)
  assert.throws(() => d.advance(-0.1), RangeError)
  assert.throws(() => d.advance(Infinity), TypeError)
  assert.throws(() => d.pause(), RangeError)
  assert.throws(() => d.resume(), RangeError)
  assert.throws(() => d.interrupt(), RangeError)
  assert.throws(() => d.restore(null), TypeError)
  assert.throws(
    () =>
      d.restore({
        version: 2,
        time: 0,
        paused: false,
        controls: true,
        camera: {mode: 'group', position: [0, 0], zoom: 1},
        gains: {music: 1, dialogue: 1, sfx: 1},
        fired: [],
        shot: null,
        preShot: null,
      }),
    RangeError,
  )
})

test('seek samples without firing; advance fires markers once; no caller mutation', () => {
  const shot = introShot()
  const keys = shot.keys
  const markers = shot.markers
  const d = base()
  const start = d.play(shot)
  keys[1].position[0] = 99
  markers.push({time: 1.5, id: 'hack'})
  shot.ducks.push({time: 0, until: 1, bus: 'sfx', gain: 0})

  assert.equal(start.status, 'playing')
  assert.equal(start.controls, false)
  assert.equal(start.camera.mode, 'cut')
  assert.deepEqual(start.markers, [])

  const mid = d.seek(1)
  assert.deepEqual(mid.camera.position, [0, 0])
  assert.equal(mid.camera.mode, 'cut')
  assert.equal(mid.gains.music, 0.2)
  assert.deepEqual(mid.subtitles, [{id: 'hi', text: 'Hello'}])
  assert.deepEqual(mid.markers, [])

  d.seek(0)
  const first = d.advance(1)
  assert.deepEqual(first.markers, ['a'])
  assert.equal(first.gains.music, 0.2)
  assert.equal(JSON.stringify(first), JSON.stringify(JSON.parse(JSON.stringify(first))))

  const second = d.advance(1)
  assert.deepEqual(second.markers, ['door'])
  assert.equal(second.camera.mode, 'vehicle')
  assert.deepEqual(second.camera.position, [10, 0])
  assert.equal(second.camera.target, 'truck')

  d.seek(0)
  assert.deepEqual(d.advance(3).markers, [])
})

test('cut holds then snaps; vehicle/group lerp; pause resume; interrupt restores pre-shot', () => {
  const d = createDirection({
    controls: true,
    camera: {mode: 'group', position: [3, 3], zoom: 2, target: 'party'},
    gains: {music: 0.8, dialogue: 1, sfx: 0.5},
  })
  d.play({
    id: 'ride',
    keys: [
      {time: 0, mode: 'cut', position: [0, 0], zoom: 1},
      {time: 2, mode: 'cut', position: [8, 0], zoom: 2},
      {time: 4, mode: 'vehicle', position: [12, 0], zoom: 2},
      {time: 6, mode: 'group', position: [12, 4], zoom: 1},
    ],
  })

  assert.deepEqual(d.seek(1).camera.position, [0, 0])
  assert.deepEqual(d.seek(2).camera.position, [8, 0])
  const lerp = d.seek(5)
  assert.deepEqual(lerp.camera.position, [12, 2])
  assert.equal(lerp.camera.mode, 'vehicle')

  d.seek(3)
  const paused = d.pause()
  assert.equal(paused.status, 'paused')
  assert.deepEqual(d.advance(10).camera.position, [8, 0])
  assert.equal(d.resume().status, 'playing')
  const moved = d.advance(1)
  assert.deepEqual(moved.camera.position, [12, 0])
  assert.equal(moved.camera.mode, 'vehicle')

  d.advance(10)
  assert.equal(d.sample().status, 'done')
  assert.throws(() => d.pause(), RangeError)

  const back = d.interrupt()
  assert.equal(back.status, 'idle')
  assert.equal(back.controls, true)
  assert.deepEqual(back.camera, {mode: 'group', position: [3, 3], zoom: 2, target: 'party'})
  assert.deepEqual(back.gains, {music: 0.8, dialogue: 1, sfx: 0.5})
  assert.deepEqual(d.advance(1).markers, [])
})

test('snapshot JSON round-trip is atomic on bad restore', () => {
  const d = base()
  d.setGains({music: 0.9, dialogue: 1, sfx: 0.7})
  d.play(introShot())
  d.advance(2)
  const snap = d.snapshot()
  assert.equal(snap.version, 1)
  assert.deepEqual(snap.fired, ['a', 'door'])
  assert.ok(snap.shot.keys[0].time <= snap.shot.keys[1].time)
  const json = JSON.stringify(snap)
  assert.equal(json, JSON.stringify(JSON.parse(json)))

  const other = createDirection({
    controls: false,
    camera: {mode: 'cut', position: [9, 9], zoom: 3},
    gains: {music: 0, dialogue: 0, sfx: 0},
  })
  other.restore(JSON.parse(json))
  assert.deepEqual(other.snapshot(), JSON.parse(json))
  assert.deepEqual(other.sample().camera.position, d.sample().camera.position)
  assert.deepEqual(other.advance(1).markers, [])

  const pristine = other.snapshot()
  const pristineJson = JSON.stringify(pristine)
  assert.throws(() => other.restore({...pristine, version: 2}), RangeError)
  assert.deepEqual(other.snapshot(), JSON.parse(pristineJson))
  assert.throws(
    () => other.restore({...pristine, fired: ['door', 'a']}),
    RangeError,
  )
  assert.deepEqual(other.snapshot(), JSON.parse(pristineJson))
  assert.throws(
    () => other.restore({...pristine, fired: ['a', 'door', 'ghost']}),
    RangeError,
  )
  assert.deepEqual(other.snapshot(), JSON.parse(pristineJson))
  assert.throws(
    () =>
      other.restore({
        ...pristine,
        shot: {...pristine.shot, keys: []},
      }),
    TypeError,
  )
  assert.deepEqual(other.snapshot(), JSON.parse(pristineJson))

  snap.shot.keys[0].position[0] = 77
  assert.notEqual(other.snapshot().shot.keys[0].position[0], 77)
})

test('idle setters and second play require interrupt', () => {
  const d = base()
  const cam = {mode: 'vehicle', position: [1, 2, 3], zoom: 1.5, target: 'car'}
  d.setCamera(cam)
  cam.position[0] = 99
  assert.deepEqual(d.sample().camera.position, [1, 2, 3])
  d.setControls(false)
  assert.equal(d.sample().controls, false)
  d.play({
    id: 'one',
    keys: [{time: 0, mode: 'cut', position: [0, 0, 0], zoom: 1}],
  })
  assert.throws(() => d.setCamera({mode: 'group', position: [0, 0, 0], zoom: 1}), RangeError)
  assert.throws(
    () =>
      d.play({
        id: 'two',
        keys: [{time: 0, mode: 'cut', position: [1, 0, 0], zoom: 1}],
      }),
    RangeError,
  )
  d.interrupt()
  assert.equal(d.sample().controls, false)
  assert.deepEqual(d.sample().camera.position, [1, 2, 3])
})
