import test from 'node:test'
import assert from 'node:assert/strict'
import {createMixer} from './mixer.mjs'

function param(value = 1) {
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

function harness() {
  const gains = []
  const filters = []
  const compressors = []
  const panners = []
  const sources = []
  let time = 0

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

  class BiquadFilterNode {
    constructor() {
      this.type = 'lowpass'
      this.frequency = param(22050)
      this.Q = param(1)
      this.links = []
      filters.push(this)
    }
    connect(node) {
      this.links.push(node)
      return node
    }
    disconnect() {
      this.links.length = 0
    }
  }

  class DynamicsCompressorNode {
    constructor() {
      this.threshold = param(-24)
      this.knee = param(30)
      this.ratio = param(12)
      this.attack = param(0.003)
      this.release = param(0.25)
      this.links = []
      compressors.push(this)
    }
    connect(node) {
      this.links.push(node)
      return node
    }
    disconnect() {
      this.links.length = 0
    }
  }

  class StereoPannerNode {
    constructor() {
      this.pan = param(0)
      this.links = []
      panners.push(this)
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
      this.links = []
      this.started = false
      sources.push(this)
    }
    connect(node) {
      this.links.push(node)
      return node
    }
    disconnect() {
      this.links.length = 0
    }
    start() {
      this.started = true
    }
    stop() {
      this.onended?.()
    }
  }

  const context = {
    destination: {name: 'destination'},
    get currentTime() {
      return time
    },
    createGain() {
      return new GainNode()
    },
    createBiquadFilter() {
      return new BiquadFilterNode()
    },
    createDynamicsCompressor() {
      return new DynamicsCompressorNode()
    },
    createStereoPanner() {
      return new StereoPannerNode()
    },
    createBufferSource() {
      return new BufferSourceNode()
    },
  }

  return {context, gains, filters, compressors, panners, sources, setTime(t) { time = t }}
}

const buffer = {duration: 1, numberOfChannels: 1, sampleRate: 44100, length: 44100}

test('rejects invalid context and voiceLimit', () => {
  assert.throws(() => createMixer(null), TypeError)
  assert.throws(() => createMixer({}), TypeError)
  const {context} = harness()
  assert.throws(() => createMixer(context, {voiceLimit: -1}), RangeError)
  assert.throws(() => createMixer(context, {voiceLimit: 1.5}), RangeError)
})

test('bus wires gain, filter and optional compressor to master', () => {
  const {context, gains, filters, compressors} = harness()
  const m = createMixer(context)
  const master = gains[0]
  assert.deepEqual(master.links, [context.destination])

  m.bus('sfx', {
    gain: 0.5,
    filter: {type: 'highpass', frequency: 400, Q: 0.7},
    compressor: {threshold: -18, ratio: 4},
  })
  assert.equal(filters.length, 1)
  assert.equal(filters[0].type, 'highpass')
  assert.equal(filters[0].frequency.value, 400)
  assert.equal(compressors.length, 1)
  assert.equal(compressors[0].threshold.value, -18)
  const busGain = gains.find(g => g.gain.value === 0.5)
  assert.ok(busGain)
  assert.ok(busGain.links.includes(master))
  assert.throws(() => m.bus(''), TypeError)
  assert.throws(() => m.bus('sfx', {gain: -1}), RangeError)
})

test('positional attenuation and stereo pan follow listener', () => {
  const {context, panners, gains} = harness()
  const m = createMixer(context)
  m.listener(0, 0)
  const voice = m.play('world', buffer, {x: 5, y: 0, radius: 10})
  assert.ok(voice)
  assert.equal(m.active, 1)
  assert.equal(panners[0].pan.value, 0.5)
  const voiceGain = gains.find(g => g.gain.value === 0.5)
  assert.ok(voiceGain)

  m.listener(5, 0)
  assert.equal(voiceGain.gain.value, 1)
  assert.equal(panners[0].pan.value, 0)

  m.listener(20, 0)
  assert.equal(voiceGain.gain.value, 0)
})

test('priority limit steals lower priority and rejects weaker', () => {
  const {context} = harness()
  const m = createMixer(context, {voiceLimit: 1})
  const a = m.play('a', buffer, {priority: 1})
  assert.ok(a)
  assert.equal(m.play('b', buffer, {priority: 0}), null)
  assert.equal(m.active, 1)
  const c = m.play('c', buffer, {priority: 2})
  assert.ok(c)
  assert.equal(m.active, 1)
  assert.equal(c.priority, 2)
})

test('fadeMs crossfades bus voices; stop and dispose clean up', () => {
  const {context, sources, gains} = harness()
  const m = createMixer(context)
  const first = m.play('music', buffer, {loop: true})
  assert.ok(first)
  assert.equal(sources[0].loop, true)

  const second = m.play('music', buffer, {fadeMs: 50})
  assert.ok(second)
  assert.equal(m.active, 2)
  assert.ok(first.stopping)
  assert.equal(second.gain.gain.value, 1)

  second.stop()
  assert.equal(m.active, 1)

  m.stop()
  assert.equal(m.active, 0)

  m.play('sfx', buffer)
  m.dispose()
  assert.equal(m.disposed, true)
  assert.equal(m.active, 0)
  assert.throws(() => m.play('sfx', buffer), /disposed/)
  assert.equal(gains[0].links.length, 0)
})

test('validates play arguments', () => {
  const {context} = harness()
  const m = createMixer(context)
  assert.throws(() => m.play('', buffer), TypeError)
  assert.throws(() => m.play('sfx', null), TypeError)
  assert.throws(() => m.play('sfx', buffer, {radius: -1}), RangeError)
  assert.throws(() => m.play('sfx', buffer, {fadeMs: -1}), RangeError)
  assert.throws(() => m.listener(NaN, 0), TypeError)
})
