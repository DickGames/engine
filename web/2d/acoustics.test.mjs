import test from 'node:test'
import assert from 'node:assert/strict'
import {createAcoustics} from './acoustics.mjs'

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

function harness({sampleRate = 44100} = {}) {
  const gains = []
  const filters = []
  const compressors = []
  const convolvers = []
  const buffers = []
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

  class ConvolverNode {
    constructor() {
      this.buffer = null
      this.links = []
      convolvers.push(this)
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
    sampleRate,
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
    createConvolver() {
      return new ConvolverNode()
    },
    createBuffer(channels, length, rate) {
      const chans = Array.from({length: channels}, () => new Float32Array(length))
      const buf = {
        numberOfChannels: channels,
        length,
        sampleRate: rate,
        getChannelData(i) {
          return chans[i]
        },
      }
      buffers.push(buf)
      return buf
    },
  }

  return {
    context,
    gains,
    filters,
    compressors,
    convolvers,
    buffers,
    setTime(t) {
      time = t
    },
  }
}

const zone = {x: 0, y: 0, radius: 10, duration: 0.01, decay: 5, seed: 7, wet: 1}

test('rejects invalid context and zones', () => {
  assert.throws(() => createAcoustics(null, []), TypeError)
  assert.throws(() => createAcoustics({}, []), TypeError)
  const {context} = harness()
  assert.throws(() => createAcoustics(context, null), TypeError)
  assert.throws(() => createAcoustics(context, {}), TypeError)
  assert.throws(() => createAcoustics(context, [{x: 0, y: 0}]), TypeError)
  assert.throws(() => createAcoustics(context, [{x: 0, y: 0, radius: -1}]), RangeError)
  assert.throws(() => createAcoustics(context, [{...zone, duration: 0}]), RangeError)
  assert.throws(() => createAcoustics(context, {zones: [zone], dry: -1}), RangeError)
})

test('wires input through filter, compressor, dry and zone convolvers', () => {
  const {context, gains, filters, compressors, convolvers, buffers} = harness()
  const a = createAcoustics(context, {
    filter: {type: 'lowpass', frequency: 4000, Q: 0.5},
    compressor: {threshold: -18, ratio: 4},
    dry: 0.8,
    zones: [zone, {x: 20, y: 0, radius: 5, duration: 0.01, seed: 3}],
  })

  assert.equal(a.input, gains[0])
  assert.equal(filters.length, 1)
  assert.equal(filters[0].type, 'lowpass')
  assert.equal(filters[0].frequency.value, 4000)
  assert.equal(compressors.length, 1)
  assert.equal(compressors[0].threshold.value, -18)
  assert.equal(convolvers.length, 2)
  assert.equal(buffers.length, 2)
  assert.ok(convolvers[0].buffer)
  assert.equal(convolvers[0].buffer.length, Math.floor(0.01 * 44100))

  const dry = gains.find(g => g.gain.value === 0.8)
  assert.ok(dry)
  assert.ok(dry.links.includes(context.destination))
  for (const c of convolvers) assert.ok(c.links.length === 1)
})

test('listener crossfades wet sends across zone boundaries', () => {
  const {context, convolvers, gains} = harness()
  const a = createAcoustics(context, {
    fade: 0,
    zones: [
      {x: 0, y: 0, radius: 10, duration: 0.01, seed: 1, wet: 1},
      {x: 20, y: 0, radius: 10, duration: 0.01, seed: 2, wet: 1},
    ],
  })
  const wet0 = convolvers[0].links[0]
  const wet1 = convolvers[1].links[0]
  const dry = gains.find(
    g => g !== a.input && g !== wet0 && g !== wet1 && g.links.includes(context.destination),
  )
  assert.ok(dry)
  assert.equal(dry.gain.value, 1)

  a.listener(0, 0)
  assert.equal(wet0.gain.value, 1)
  assert.equal(wet1.gain.value, 0)

  a.listener(10, 0)
  assert.equal(wet0.gain.value, 0)
  assert.equal(wet1.gain.value, 0)

  a.listener(20, 0)
  assert.equal(wet0.gain.value, 0)
  assert.equal(wet1.gain.value, 1)

  a.listener(15, 0)
  assert.equal(wet0.gain.value, 0)
  assert.equal(wet1.gain.value, 0.5)
})

test('impulse responses are deterministic for a seed', () => {
  const a = harness()
  const b = harness()
  createAcoustics(a.context, [{...zone, seed: 42}])
  createAcoustics(b.context, [{...zone, seed: 42}])
  assert.deepEqual(
    [...a.buffers[0].getChannelData(0)],
    [...b.buffers[0].getChannelData(0)],
  )
  const other = harness()
  createAcoustics(other.context, [{...zone, seed: 99}])
  assert.notDeepEqual(
    [...a.buffers[0].getChannelData(0)],
    [...other.buffers[0].getChannelData(0)],
  )
})

test('dispose disconnects and blocks listener', () => {
  const {context, gains, convolvers} = harness()
  const a = createAcoustics(context, [zone])
  a.dispose()
  assert.equal(a.input.links.length, 0)
  for (const g of gains) assert.equal(g.links.length, 0)
  for (const c of convolvers) assert.equal(c.links.length, 0)
  assert.throws(() => a.listener(0, 0), /disposed/)
  a.dispose()
})

test('accepts zones array form and validates listener', () => {
  const {context} = harness()
  const a = createAcoustics(context, [zone])
  assert.ok(a.input)
  assert.throws(() => a.listener(NaN, 0), TypeError)
  assert.throws(() => a.listener(0, Infinity), TypeError)
})
