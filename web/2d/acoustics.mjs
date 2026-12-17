// Standalone spatial reverb chain for AudioContext or OfflineAudioContext.
// Deterministic impulse responses; wet crossfade by listener distance to zones.
// Does not create or close the host context.

/**
 * Acoustics send graph for offline or live verification:
 *
 *   input → filter → compressor ┬→ dry → destination
 *                               └→ per zone: Convolver(IR) → wet → destination
 *
 * @param {BaseAudioContext} context host-owned (OfflineAudioContext works)
 * @param {object[]|{zones: object[], filter?: object|false, compressor?: object|false, dry?: number, fade?: number}} zones
 *   Circular zones `{x, y, radius, duration?, decay?, wet?, seed?}`.
 *   IR length `duration` (s), exponential `decay`, max send `wet`, LCG `seed`.
 * @returns {{input: GainNode, listener(x: number, y: number): void, dispose(): void}}
 *
 * Offline check: connect a BufferSource to `input`, call `listener`,
 * `await context.startRendering()`, then `dispose()`. Same seeds → same IR.
 */
export function createAcoustics(context, zones) {
  if (
    context == null ||
    typeof context !== 'object' ||
    typeof context.createGain !== 'function' ||
    typeof context.createBuffer !== 'function' ||
    typeof context.createConvolver !== 'function'
  )
    throw new TypeError('Expected AudioContext')

  const opts = normalizeOptions(zones)
  const ctx = context
  const rate = requirePositive('sampleRate', ctx.sampleRate ?? 44100)
  const fade = opts.fade

  const input = ctx.createGain()
  input.gain.value = 1

  let node = input
  let filter = null
  let compressor = null

  if (opts.filter !== false) {
    if (typeof ctx.createBiquadFilter !== 'function')
      throw new TypeError('AudioContext lacks createBiquadFilter')
    filter = ctx.createBiquadFilter()
    const f = opts.filter && typeof opts.filter === 'object' ? opts.filter : {}
    filter.type = f.type ?? 'lowpass'
    filter.frequency.value = finiteOpt('filter.frequency', f.frequency, 5000)
    filter.Q.value = finiteOpt('filter.Q', f.Q, 0.7)
    node.connect(filter)
    node = filter
  }

  if (opts.compressor !== false) {
    if (typeof ctx.createDynamicsCompressor !== 'function')
      throw new TypeError('AudioContext lacks createDynamicsCompressor')
    compressor = ctx.createDynamicsCompressor()
    const c = opts.compressor && typeof opts.compressor === 'object' ? opts.compressor : {}
    for (const key of ['threshold', 'knee', 'ratio', 'attack', 'release']) {
      if (c[key] != null) compressor[key].value = requireFinite(`compressor.${key}`, c[key])
    }
    node.connect(compressor)
    node = compressor
  }

  const dry = ctx.createGain()
  dry.gain.value = opts.dry
  node.connect(dry)
  dry.connect(ctx.destination)

  const sends = []
  for (let i = 0; i < opts.zones.length; i++) {
    const z = opts.zones[i]
    const ir = makeImpulse(ctx, rate, z.duration, z.decay, z.seed ^ (i * 0x9e3779b9))
    const convolver = ctx.createConvolver()
    convolver.buffer = ir
    const wet = ctx.createGain()
    wet.gain.value = 0
    node.connect(convolver)
    convolver.connect(wet)
    wet.connect(ctx.destination)
    sends.push({x: z.x, y: z.y, radius: z.radius, wetMax: z.wet, wet, convolver})
  }

  let disposed = false
  let lx = 0
  let ly = 0

  function setWet(param, value) {
    const t = ctx.currentTime ?? 0
    try {
      param.cancelScheduledValues?.(t)
      param.setValueAtTime?.(param.value, t)
      if (fade <= 0) param.value = value
      else if (typeof param.linearRampToValueAtTime === 'function')
        param.linearRampToValueAtTime(value, t + fade)
      else param.value = value
    } catch {
      param.value = value
    }
  }

  function applyListener() {
    for (const s of sends) {
      const d = Math.hypot(lx - s.x, ly - s.y)
      const w = s.radius <= 0 ? 0 : Math.max(0, 1 - d / s.radius) * s.wetMax
      setWet(s.wet.gain, w)
    }
  }

  function listener(x, y) {
    if (disposed) throw new Error('Acoustics disposed')
    lx = requireFinite('x', x)
    ly = requireFinite('y', y)
    applyListener()
  }

  function dispose() {
    if (disposed) return
    disposed = true
    for (const s of sends) {
      disconnectQuiet(s.wet)
      disconnectQuiet(s.convolver)
    }
    for (const n of [dry, compressor, filter, input]) disconnectQuiet(n)
    sends.length = 0
  }

  applyListener()
  return {input, listener, dispose}
}

function normalizeOptions(zones) {
  let list
  let filter = {}
  let compressor = {}
  let dry = 1
  let fade = 0.05

  if (Array.isArray(zones)) {
    list = zones
  } else if (zones != null && typeof zones === 'object') {
    if (zones.filter !== undefined) filter = zones.filter
    if (zones.compressor !== undefined) compressor = zones.compressor
    if (zones.dry !== undefined) dry = requireNonNeg('dry', zones.dry)
    if (zones.fade !== undefined) fade = requireNonNeg('fade', zones.fade)
    list = zones.zones
    if (!Array.isArray(list)) throw new TypeError('Expected zones array')
  } else {
    throw new TypeError('Expected zones array')
  }

  const out = []
  for (let i = 0; i < list.length; i++) {
    const z = list[i]
    if (z == null || typeof z !== 'object') throw new TypeError('Expected zone object')
    out.push({
      x: requireFinite('x', z.x),
      y: requireFinite('y', z.y),
      radius: requireNonNeg('radius', z.radius),
      duration: z.duration === undefined ? 0.25 : requirePositive('duration', z.duration),
      decay: z.decay === undefined ? 4 : requirePositive('decay', z.decay),
      wet: z.wet === undefined ? 1 : requireNonNeg('wet', z.wet),
      seed: z.seed === undefined ? i + 1 : requireFinite('seed', z.seed),
    })
  }
  return {zones: out, filter, compressor, dry, fade}
}

function makeImpulse(ctx, rate, duration, decay, seed) {
  const length = Math.max(1, Math.floor(duration * rate))
  const channels = 2
  const buffer = ctx.createBuffer(channels, length, rate)
  let s = (seed >>> 0) || 1
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch)
    s = (s * 1664525 + 1013904223) >>> 0
    let t = s
    for (let i = 0; i < length; i++) {
      t = (t * 1664525 + 1013904223) >>> 0
      data[i] = ((t / 0x100000000) * 2 - 1) * Math.exp((-decay * i) / rate)
    }
  }
  return buffer
}

function requireFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new TypeError(`Expected finite ${name}`)
  return value
}

function requireNonNeg(name, value) {
  requireFinite(name, value)
  if (value < 0) throw new RangeError(`Expected non-negative ${name}`)
  return value
}

function requirePositive(name, value) {
  requireFinite(name, value)
  if (!(value > 0)) throw new RangeError(`Expected positive ${name}`)
  return value
}

function finiteOpt(name, value, fallback) {
  return value == null ? fallback : requireFinite(name, value)
}

function disconnectQuiet(node) {
  try {
    node?.disconnect?.()
  } catch {
    /* ignore */
  }
}
