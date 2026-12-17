import test from 'node:test'
import assert from 'node:assert/strict'
import {createSpatialAudio} from './spatial-audio.mjs'

function param(value = 0) {
  return {
    value,
    setValueAtTime(v) {
      this.value = v
    },
    linearRampToValueAtTime(v) {
      this.value = v
    },
    cancelScheduledValues() {},
  }
}

function harness({voiceLimit, zones, mixer} = {}) {
  const gains = []
  const panners = []
  const sources = []
  const mediaSources = []
  let time = 0
  let state = 'running'
  const listener = {
    position: [0, 0, 0],
    forward: [0, 0, -1],
    up: [0, 1, 0],
    setPosition(x, y, z) {
      this.position = [x, y, z]
    },
    setOrientation(fx, fy, fz, ux, uy, uz) {
      this.forward = [fx, fy, fz]
      this.up = [ux, uy, uz]
    },
  }

  class GainNode {
    constructor() {
      this.gain = param(1)
      this.links = []
      gains.push(this)
    }
    connect(node) {
      this.links.push(node)
      return node
    }
    disconnect() {
      this.links.length = 0
    }
  }

  class PannerNode {
    constructor() {
      this.panningModel = 'equalpower'
      this.distanceModel = 'inverse'
      this.refDistance = 1
      this.maxDistance = 10000
      this.rolloffFactor = 1
      this.position = [0, 0, 0]
      this.orientation = [1, 0, 0]
      this.links = []
      panners.push(this)
    }
    setPosition(x, y, z) {
      this.position = [x, y, z]
    }
    setOrientation(x, y, z) {
      this.orientation = [x, y, z]
    }
    connect(node) {
      this.links.push(node)
      return node
    }
    disconnect() {
      this.links.length = 0
    }
  }

  class BufferSourceNode {
    constructor() {
      this.buffer = null
      this.loop = false
      this.onended = null
      this.started = false
      this.offset = 0
      this.links = []
      sources.push(this)
    }
    connect(node) {
      this.links.push(node)
      return node
    }
    disconnect() {
      this.links.length = 0
    }
    start(_when = 0, offset = 0) {
      this.started = true
      this.offset = offset
    }
    stop() {
      this.onended?.()
    }
  }

  class MediaElementSourceNode {
    constructor(media) {
      this.media = media
      this.links = []
      mediaSources.push(this)
    }
    connect(node) {
      this.links.push(node)
      return node
    }
    disconnect() {
      this.links.length = 0
    }
  }

  const context = {
    destination: {name: 'destination'},
    listener,
    get currentTime() {
      return time
    },
    get state() {
      return state
    },
    suspend() {
      state = 'suspended'
      return Promise.resolve()
    },
    resume() {
      state = 'running'
      return Promise.resolve()
    },
    createGain() {
      return new GainNode()
    },
    createPanner() {
      return new PannerNode()
    },
    createBufferSource() {
      return new BufferSourceNode()
    },
    createStereoPanner() {
      return {
        pan: param(0),
        links: [],
        connect(node) {
          this.links.push(node)
          return node
        },
        disconnect() {
          this.links.length = 0
        },
      }
    },
    createBiquadFilter() {
      return {
        type: 'lowpass',
        frequency: param(22050),
        Q: param(1),
        links: [],
        connect(node) {
          this.links.push(node)
          return node
        },
        disconnect() {
          this.links.length = 0
        },
      }
    },
    createDynamicsCompressor() {
      return {
        threshold: param(-24),
        knee: param(30),
        ratio: param(12),
        attack: param(0.003),
        release: param(0.25),
        links: [],
        connect(node) {
          this.links.push(node)
          return node
        },
        disconnect() {
          this.links.length = 0
        },
      }
    },
    createMediaElementSource(media) {
      // Web Audio: only one MediaElementSource per element.
      if (mediaSources.some(s => s.media === media)) {
        const err = new Error('HTMLMediaElement already connected elsewhere')
        err.name = 'InvalidStateError'
        throw err
      }
      return new MediaElementSourceNode(media)
    },
  }

  function createMedia({readyState = 4} = {}) {
    const listeners = new Map()
    const media = {
      currentTime: 0,
      loop: false,
      readyState,
      paused: true,
      play() {
        this.paused = false
        return Promise.resolve()
      },
      pause() {
        this.paused = true
      },
      addEventListener(type, fn) {
        const list = listeners.get(type) ?? []
        list.push(fn)
        listeners.set(type, list)
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type)
        if (!list) return
        const i = list.indexOf(fn)
        if (i >= 0) list.splice(i, 1)
      },
      emit(type) {
        for (const fn of [...(listeners.get(type) ?? [])]) fn()
      },
    }
    return media
  }

  const audio = createSpatialAudio(context, {voiceLimit, zones, mixer})
  return {
    context,
    audio,
    gains,
    panners,
    sources,
    mediaSources,
    listener,
    createMedia,
    setTime(t) {
      time = t
    },
    get state() {
      return state
    },
  }
}

const buffer = {duration: 1, numberOfChannels: 1, sampleRate: 44100, length: 44100}

test('rejects invalid context, options and zone bounds', () => {
  assert.throws(() => createSpatialAudio(null), TypeError)
  assert.throws(() => createSpatialAudio({}), TypeError)
  const {context} = harness()
  assert.throws(() => createSpatialAudio(context, null), TypeError)
  assert.throws(() => createSpatialAudio(context, {voiceLimit: -1}), RangeError)
  assert.throws(
    () =>
      createSpatialAudio(context, {
        zones: [{id: 'a', min: [1, 0, 0], max: [0, 1, 1]}],
      }),
    RangeError,
  )
  const audio = createSpatialAudio(context)
  assert.throws(() => audio.listener([0, 0]), TypeError)
  assert.throws(() => audio.zone('z', {min: [0, 0, 0], max: [1, 1, -1]}), RangeError)
  assert.throws(() => audio.play('', buffer), TypeError)
  assert.throws(() => audio.play('sfx', null), TypeError)
  assert.throws(() => audio.pause(''), TypeError)
})

test('listener pose updates AudioListener; distance gain follows position', () => {
  const {audio, listener, gains, panners} = harness()
  audio.listener([0, 0, 0], [0, 0, -1], [0, 1, 0])
  assert.deepEqual(listener.position, [0, 0, 0])
  assert.deepEqual(listener.forward, [0, 0, -1])
  assert.deepEqual(listener.up, [0, 1, 0])

  const voice = audio.play('world', buffer, {
    position: [10, 0, 0],
    refDistance: 1,
    maxDistance: 11,
    rolloffFactor: 1,
    distanceModel: 'linear',
    gain: 1,
  })
  assert.ok(voice)
  assert.equal(panners[0].position[0], 10)
  assert.equal(panners[0].distanceModel, 'linear')
  assert.equal(panners[0].rolloffFactor, 0)
  const voiceGain = gains.find(g => Math.abs(g.gain.value - 0) < 1e-9 || g.gain.value < 1)
  assert.ok(voiceGain)
  // dist 10, linear: 1 - (10-1)/(11-1) = 0.1
  assert.ok(Math.abs(voiceGain.gain.value - 0.1) < 1e-9)

  audio.listener([10, 0, 0])
  assert.ok(Math.abs(voiceGain.gain.value - 1) < 1e-9)

  audio.listener([30, 0, 0])
  assert.equal(voiceGain.gain.value, 0)
})

test('AABB zone gains multiply inside bounds and stay neutral outside', () => {
  const {audio, gains} = harness({
    zones: [{id: 'cave', min: [-1, -1, -1], max: [1, 1, 1], gain: 0.5}],
  })
  audio.listener([0, 0, 0])
  const voice = audio.play('amb', buffer, {gain: 1})
  assert.ok(voice)
  const voiceGain = [...gains].reverse().find(g => g.gain.value === 0.5 || g.gain.value === 1)
  assert.ok(voiceGain)
  assert.equal(voiceGain.gain.value, 0.5)

  audio.listener([5, 0, 0])
  assert.equal(voiceGain.gain.value, 1)

  audio.zone('cave', null)
  audio.listener([0, 0, 0])
  assert.equal(voiceGain.gain.value, 1)

  audio.zone('wet', {min: [0, 0, 0], max: [2, 2, 2], gain: 0.25})
  audio.zone('echo', {min: [0, 0, 0], max: [2, 2, 2], gain: 0.5})
  audio.listener([1, 1, 1])
  assert.ok(Math.abs(voiceGain.gain.value - 0.125) < 1e-9)
})

test('named buses reuse mixer routing', () => {
  const {audio, context} = harness()
  const bus = audio.bus('sfx', {gain: 0.4})
  assert.equal(bus.id, 'sfx')
  assert.equal(bus.gain.gain.value, 0.4)
  const voice = audio.play('sfx', buffer, {position: [0, 0, 0]})
  assert.ok(voice)
  assert.equal(voice.busId, 'sfx')
  assert.equal(audio.mixer.disposed, false)
  assert.ok(context.destination)
})

test('media stream seek pause resume and concurrent pause reasons', () => {
  const h = harness()
  const {audio, createMedia, mediaSources} = h
  const media = createMedia()
  const voice = audio.play('music', media, {position: [1, 0, 0], offset: 2})
  assert.ok(voice)
  assert.equal(mediaSources.length, 1)
  assert.equal(media.currentTime, 2)
  assert.equal(media.paused, false)
  assert.equal(audio.active, 1)

  voice.seek(5)
  assert.equal(media.currentTime, 5)

  audio.pause('hidden')
  audio.pause('ad')
  assert.equal(audio.paused, true)
  assert.deepEqual(audio.reasons().sort(), ['ad', 'hidden'])
  assert.equal(media.paused, true)
  assert.equal(h.state, 'suspended')
  assert.equal(audio.play('sfx', buffer), null)
  assert.equal(audio.play('music', media), null)

  audio.resume('hidden')
  assert.equal(audio.paused, true)
  assert.equal(media.paused, true)
  assert.equal(h.state, 'suspended')
  assert.equal(audio.play('sfx', buffer), null)
  audio.resume('ad')
  assert.equal(audio.paused, false)
  assert.equal(media.paused, false)
  assert.equal(h.state, 'running')
})

test('pending media play waits for canplay; scene release cancels it', () => {
  const {audio, createMedia, mediaSources} = harness()
  audio.scene('level-a')
  const media = createMedia({readyState: 1})
  const voice = audio.play('music', media, {loop: true})
  assert.ok(voice)
  assert.equal(voice.pending, true)
  assert.equal(audio.pending, 1)
  assert.equal(audio.active, 0)
  assert.equal(mediaSources.length, 0)

  audio.release()
  assert.equal(audio.pending, 0)
  assert.equal(voice.pending, false)
  media.readyState = 4
  media.emit('canplay')
  assert.equal(mediaSources.length, 0)
  assert.equal(audio.active, 0)
})

test('switching scene stops prior scene voices and drops pending', () => {
  const {audio, createMedia, sources} = harness()
  audio.scene('one')
  const keep = audio.play('sfx', buffer, {scene: false})
  const bound = audio.play('world', buffer)
  const pendingMedia = createMedia({readyState: 0})
  const waiting = audio.play('music', pendingMedia)
  assert.ok(keep)
  assert.ok(bound)
  assert.ok(waiting)
  assert.equal(audio.active, 2)
  assert.equal(audio.pending, 1)

  audio.scene('two')
  assert.equal(audio.sceneId, 'two')
  assert.equal(audio.pending, 0)
  assert.equal(waiting.pending, false)
  assert.equal(audio.active, 1)
  assert.equal(keep.busId, 'sfx')
  assert.equal(sources.filter(s => s.started).length >= 1, true)
  keep.stop()
  assert.equal(audio.active, 0)
})

test('pending play blocked by pause starts after resume', () => {
  const {audio, createMedia, mediaSources} = harness()
  const media = createMedia({readyState: 1})
  const voice = audio.play('music', media)
  assert.ok(voice)
  audio.pause('menu')
  media.readyState = 4
  media.emit('canplay')
  assert.equal(mediaSources.length, 0)
  assert.equal(audio.pending, 1)
  audio.resume('menu')
  assert.equal(mediaSources.length, 1)
  assert.equal(audio.active, 1)
  assert.equal(voice.pending, false)
})

test('voice limit steals lower priority; stop and dispose clean up', () => {
  const {audio, panners} = harness({voiceLimit: 1})
  const a = audio.play('a', buffer, {priority: 1, position: [0, 0, 0]})
  assert.ok(a)
  assert.equal(audio.play('b', buffer, {priority: 0}), null)
  const c = audio.play('c', buffer, {priority: 2, position: [1, 0, 0]})
  assert.ok(c)
  assert.equal(audio.active, 1)
  assert.equal(panners.length, 2)

  c.stop()
  assert.equal(audio.active, 0)
  audio.play('d', buffer)
  audio.dispose()
  assert.equal(audio.disposed, true)
  assert.equal(audio.active, 0)
  assert.throws(() => audio.play('e', buffer), /disposed/)
})

test('buffer seek restarts at offset; errors on bad seek', () => {
  const {audio, sources} = harness()
  const voice = audio.play('sfx', buffer, {offset: 0.25})
  assert.ok(voice)
  assert.equal(sources[0].offset, 0.25)
  voice.seek(0.5)
  assert.equal(sources[1].offset, 0.5)
  assert.throws(() => voice.seek(-1), RangeError)
})

test('replaying same media element reuses MediaElementSource', () => {
  const {audio, createMedia, mediaSources} = harness()
  const media = createMedia()
  const first = audio.play('music', media, {offset: 1})
  assert.ok(first)
  assert.equal(mediaSources.length, 1)
  const sourceNode = mediaSources[0]
  first.stop()
  assert.equal(audio.active, 0)
  assert.equal(media.paused, true)

  const second = audio.play('music', media, {offset: 3})
  assert.ok(second)
  assert.equal(mediaSources.length, 1)
  assert.equal(mediaSources[0], sourceNode)
  assert.equal(media.currentTime, 3)
  assert.equal(media.paused, false)
  assert.equal(audio.active, 1)
})

test('late async media play rejection after stop is swallowed', async () => {
  const {audio, createMedia, mediaSources} = harness()
  let rejectPlay
  const media = createMedia()
  const nativePlay = media.play.bind(media)
  media.play = () =>
    new Promise((_, reject) => {
      rejectPlay = reject
    })
  const voice = audio.play('music', media)
  assert.ok(voice)
  assert.equal(mediaSources.length, 1)
  voice.stop()
  assert.equal(audio.active, 0)
  rejectPlay(new Error('NotAllowedError'))
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(audio.active, 0)
  assert.equal(audio.disposed, false)

  media.play = nativePlay
  const again = audio.play('music', media)
  assert.ok(again)
  assert.equal(mediaSources.length, 1)
  assert.equal(media.paused, false)
  again.stop()
})
