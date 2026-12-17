import test from 'node:test'
import assert from 'node:assert/strict'
import {createSound} from './sound.mjs'

function param(value = 1) {
  return {
    value,
    setValueAtTime(v) {
      this.value = v
    },
    exponentialRampToValueAtTime(v) {
      this.value = v
    },
  }
}

function harness(options = {}) {
  let state = 'suspended'
  let time = 0
  const sources = []
  const oscillators = []
  const gains = []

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

  class OscillatorNode {
    constructor() {
      this.frequency = param(0)
      this.onended = null
      this.links = []
      oscillators.push(this)
    }
    connect(node) {
      this.links.push(node)
      return node
    }
    disconnect() {
      this.links.length = 0
    }
    start() {}
    stop() {}
  }

  class BufferSourceNode {
    constructor() {
      this.buffer = null
      this.loop = false
      this.onended = null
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
    start() {}
    stop() {
      this.onended?.()
    }
  }

  class MockAudioContext {
    constructor() {
      this.destination = {name: 'destination'}
    }
    get state() {
      return state
    }
    get currentTime() {
      return time
    }
    resume() {
      state = 'running'
      return Promise.resolve()
    }
    suspend() {
      state = 'suspended'
      return Promise.resolve()
    }
    close() {
      state = 'closed'
      return Promise.resolve()
    }
    createGain() {
      return new GainNode()
    }
    createOscillator() {
      return new OscillatorNode()
    }
    createBufferSource() {
      return new BufferSourceNode()
    }
  }

  const sound = createSound({AudioContext: MockAudioContext, ...options})
  return {sound, sources, oscillators, gains, get state() { return state }}
}

test('rejects invalid voiceLimit, master and groups', () => {
  assert.throws(() => createSound({voiceLimit: -1}), RangeError)
  assert.throws(() => createSound({voiceLimit: 1.5}), RangeError)
  assert.throws(() => createSound({master: -0.1}), RangeError)
  assert.throws(() => createSound({groups: null}), TypeError)
  assert.throws(() => createSound({groups: {'': 1}}), TypeError)
  assert.throws(() => createSound({groups: {sfx: -1}}), RangeError)
})

test('no autoplay: tone and play stay silent until unlock', async () => {
  const {sound: s} = harness({voiceLimit: 4})
  assert.equal(s.unlocked, false)
  assert.equal(s.tone(440, 50), false)
  assert.equal(s.play({duration: 0.1}), false)
  assert.equal(s.active, 0)
  assert.equal(await s.unlock(), true)
  assert.equal(s.unlocked, true)
  assert.equal(s.tone(440, 80), true)
  assert.equal(s.active, 1)
  assert.equal(s.play({duration: 0.2}), true)
  assert.equal(s.active, 2)
})

test('pause reasons stack; ad keeps audio suspended after tab returns', async () => {
  const {sound: s} = harness()
  await s.unlock()
  assert.equal(s.tone(220, 40), true)
  s.pause('hidden')
  s.pause('ad')
  assert.equal(s.paused, true)
  assert.deepEqual(s.reasons().sort(), ['ad', 'hidden'])
  assert.equal(s.tone(440, 10), false)
  s.resume('hidden')
  assert.equal(s.paused, true)
  assert.equal(s.tone(440, 10), false)
  s.resume('ad')
  assert.equal(s.paused, false)
  assert.equal(s.tone(440, 10), true)
  assert.throws(() => s.pause(''), TypeError)
  s.resume('missing')
  assert.equal(s.paused, false)
})

test('mute silences output and blocks new voices until unmuted', async () => {
  const {sound: s, gains} = harness({groups: {sfx: 0.5}})
  await s.unlock()
  const master = gains[0]
  assert.equal(s.mute(true), true)
  assert.equal(s.muted, true)
  assert.equal(master.gain.value, 0)
  assert.equal(s.tone(880, 20, {group: 'sfx'}), false)
  assert.equal(s.mute(false), false)
  assert.equal(master.gain.value, 1)
  assert.equal(s.tone(880, 20, {group: 'sfx'}), true)
})

test('volume group buses get and set independently of master', async () => {
  const {sound: s, gains} = harness({
    master: 0.8,
    groups: {sfx: 0.4, music: 0.2},
  })
  assert.equal(s.volume('master'), 0.8)
  assert.equal(s.volume('sfx'), 0.4)
  await s.unlock()
  assert.equal(s.volume('music', 0.6), 0.6)
  assert.equal(s.volume('music'), 0.6)
  const music = gains.find(g => g.gain.value === 0.6)
  assert.ok(music)
  assert.equal(s.volume('master', 1), 1)
  assert.equal(s.play({duration: 1}, {group: 'music'}), true)
  assert.throws(() => s.volume('sfx', -1), RangeError)
})

test('voice limit drops new plays; ended voices free slots', async () => {
  const {sound: s, sources} = harness({voiceLimit: 1})
  await s.unlock()
  assert.equal(s.play({duration: 1}), true)
  assert.equal(s.active, 1)
  assert.equal(s.play({duration: 1}), false)
  assert.equal(s.tone(100, 10), false)
  sources[0].onended()
  assert.equal(s.active, 0)
  assert.equal(s.play({duration: 1}), true)
  assert.equal(s.active, 1)
})

test('dispose closes context and ignores further control', async () => {
  const {sound: s} = harness({voiceLimit: 2})
  await s.unlock()
  s.tone(100, 30)
  s.pause('menu')
  s.dispose()
  assert.equal(s.disposed, true)
  assert.equal(s.active, 0)
  assert.equal(s.paused, false)
  s.pause('menu')
  s.resume('menu')
  s.mute(true)
  assert.equal(s.muted, false)
  assert.equal(await s.unlock(), false)
  assert.equal(s.play({duration: 1}), false)
})
