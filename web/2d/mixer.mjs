// Web Audio mixer on an injected AudioContext: effect buses, positional
// stereo attenuation, priority voice limit, fades/crossfade. No imports.

/**
 * @param {AudioContext} context host-owned context (not created or closed here)
 * @param {{voiceLimit?: number}} [options]
 */
export function createMixer(context, {voiceLimit = 32} = {}) {
  if (
    context == null ||
    typeof context !== 'object' ||
    typeof context.createGain !== 'function' ||
    typeof context.createBufferSource !== 'function'
  )
    throw new TypeError('Expected AudioContext')
  if (!Number.isSafeInteger(voiceLimit) || voiceLimit < 0)
    throw new RangeError('Expected a non-negative voiceLimit')

  const ctx = context
  const master = ctx.createGain()
  master.gain.value = 1
  master.connect(ctx.destination)

  const buses = new Map()
  const voices = new Set()
  let listenerX = 0
  let listenerY = 0
  let disposed = false

  function requireId(id, label) {
    if (typeof id !== 'string' || !id) throw new TypeError(`Expected ${label} string`)
    return id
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

  function assertAlive() {
    if (disposed) throw new Error('Mixer disposed')
  }

  function disconnectQuiet(node) {
    try {
      node?.disconnect?.()
    } catch {
      /* ignore */
    }
  }

  function wireBus(entry, filterOpt, compressorOpt) {
    const wantFilter = filterOpt && filterOpt !== false
    const wantComp = compressorOpt && compressorOpt !== false
    if (wantFilter) {
      if (typeof ctx.createBiquadFilter !== 'function')
        throw new TypeError('AudioContext lacks createBiquadFilter')
      if (filterOpt.frequency != null) requireFinite('filter.frequency', filterOpt.frequency)
      if (filterOpt.Q != null) requireFinite('filter.Q', filterOpt.Q)
    }
    if (wantComp && typeof compressorOpt === 'object') {
      if (typeof ctx.createDynamicsCompressor !== 'function')
        throw new TypeError('AudioContext lacks createDynamicsCompressor')
      for (const key of ['threshold', 'knee', 'ratio', 'attack', 'release']) {
        if (compressorOpt[key] != null)
          requireFinite(`compressor.${key}`, compressorOpt[key])
      }
    } else if (wantComp && typeof ctx.createDynamicsCompressor !== 'function') {
      throw new TypeError('AudioContext lacks createDynamicsCompressor')
    }

    disconnectQuiet(entry.input)
    disconnectQuiet(entry.filter)
    disconnectQuiet(entry.compressor)
    disconnectQuiet(entry.gain)

    entry.filter = null
    entry.compressor = null

    let node = entry.input
    if (wantFilter) {
      const f = ctx.createBiquadFilter()
      f.type = filterOpt.type ?? 'lowpass'
      f.frequency.value = filterOpt.frequency ?? 22050
      f.Q.value = filterOpt.Q ?? 1
      entry.filter = f
      node.connect(f)
      node = f
    }
    if (wantComp) {
      const c = ctx.createDynamicsCompressor()
      if (typeof compressorOpt === 'object') {
        for (const key of ['threshold', 'knee', 'ratio', 'attack', 'release']) {
          if (compressorOpt[key] != null) c[key].value = compressorOpt[key]
        }
      }
      entry.compressor = c
      node.connect(c)
      node = c
    }
    node.connect(entry.gain)
    entry.gain.connect(master)
  }

  /**
   * Ensure or update an effects bus: input → optional filter → optional compressor → gain → master.
   * @param {string} id
   * @param {{gain?: number, filter?: object|false, compressor?: boolean|object|false}} [options]
   */
  function bus(id, options = {}) {
    assertAlive()
    requireId(id, 'bus id')
    if (options == null || typeof options !== 'object')
      throw new TypeError('Expected bus options object')

    let entry = buses.get(id)
    if (!entry) {
      entry = {
        id,
        input: ctx.createGain(),
        gain: ctx.createGain(),
        filter: null,
        compressor: null,
      }
      entry.input.gain.value = 1
      entry.gain.gain.value = 1
      entry.input.connect(entry.gain)
      entry.gain.connect(master)
      buses.set(id, entry)
    }

    if (options.gain !== undefined) {
      entry.gain.gain.value = requireNonNeg('gain', options.gain)
    }

    const touchFilter = options.filter !== undefined
    const touchComp = options.compressor !== undefined
    if (touchFilter || touchComp) {
      const filterOpt = touchFilter
        ? options.filter
        : entry.filter
          ? {type: entry.filter.type, frequency: entry.filter.frequency.value, Q: entry.filter.Q.value}
          : false
      const compressorOpt = touchComp
        ? options.compressor
        : entry.compressor
          ? true
          : false
      wireBus(entry, filterOpt, compressorOpt)
    }

    return entry
  }

  function spatial(x, y, radius) {
    if (x === undefined && y === undefined) return {gain: 1, pan: 0}
    requireFinite('x', x)
    requireFinite('y', y)
    const r = radius === undefined ? 1 : requireNonNeg('radius', radius)
    const dx = x - listenerX
    const dy = y - listenerY
    const dist = Math.hypot(dx, dy)
    const gain = r <= 0 ? 0 : Math.max(0, 1 - dist / r)
    const pan = r <= 0 ? 0 : Math.max(-1, Math.min(1, dx / r))
    return {gain, pan}
  }

  function dropVoice(voice) {
    if (!voices.delete(voice)) return
    try {
      voice.source.onended = null
      voice.source.stop?.()
    } catch {
      /* ignore */
    }
    disconnectQuiet(voice.source)
    disconnectQuiet(voice.gain)
    disconnectQuiet(voice.panner)
    if (voice.timer != null) clearTimeout(voice.timer)
  }

  function fadeTo(voice, value, ms) {
    const g = voice.gain.gain
    const t = ctx.currentTime
    const dur = Math.max(ms, 0) / 1000
    try {
      g.cancelScheduledValues?.(t)
      g.setValueAtTime?.(g.value, t)
      if (dur <= 0) g.value = value
      else if (typeof g.linearRampToValueAtTime === 'function')
        g.linearRampToValueAtTime(value, t + dur)
      else g.value = value
    } catch {
      g.value = value
    }
  }

  function stopVoice(voice, fadeMs = 0) {
    if (!voices.has(voice)) return
    const ms = requireNonNeg('fadeMs', fadeMs)
    if (ms <= 0) {
      dropVoice(voice)
      return
    }
    if (voice.stopping) return
    voice.stopping = true
    fadeTo(voice, 0, ms)
    voice.timer = setTimeout(() => dropVoice(voice), ms + 16)
  }

  function stealLowest(priority) {
    let weakest = null
    for (const v of voices) {
      if (v.stopping) continue
      if (!weakest || v.priority < weakest.priority) weakest = v
    }
    if (!weakest || weakest.priority > priority) return false
    dropVoice(weakest)
    return true
  }

  /**
   * Set the 2D listener used for positional attenuation and stereo pan.
   * @param {number} x
   * @param {number} y
   */
  function listener(x, y) {
    assertAlive()
    listenerX = requireFinite('x', x)
    listenerY = requireFinite('y', y)
    for (const voice of voices) {
      if (voice.x === undefined) continue
      const {gain, pan} = spatial(voice.x, voice.y, voice.radius)
      voice.targetGain = gain
      if (!voice.stopping) voice.gain.gain.value = gain
      if (voice.panner) voice.panner.pan.value = pan
    }
  }

  /**
   * Play a buffer on a bus. Positional when x/y given. May steal a lower-priority voice.
   * With fadeMs, fades in and crossfades out other voices on the same bus.
   * @returns {{stop(fadeMs?: number): void, priority: number}|null}
   */
  function play(busId, buffer, options = {}) {
    assertAlive()
    requireId(busId, 'bus id')
    if (buffer == null || typeof buffer !== 'object')
      throw new TypeError('Expected AudioBuffer')
    if (options == null || typeof options !== 'object')
      throw new TypeError('Expected play options object')

    const entry = buses.get(busId) ?? bus(busId)
    const priority =
      options.priority === undefined ? 0 : requireFinite('priority', options.priority)
    const fadeMs =
      options.fadeMs === undefined ? 0 : requireNonNeg('fadeMs', options.fadeMs)
    const radius =
      options.radius === undefined ? 1 : requireNonNeg('radius', options.radius)

    if (voices.size >= voiceLimit && !stealLowest(priority)) return null

    const {gain: atten, pan} = spatial(options.x, options.y, radius)
    const source = ctx.createBufferSource()
    source.buffer = buffer
    if (options.loop) source.loop = true

    const gain = ctx.createGain()
    gain.gain.value = fadeMs > 0 ? 0 : atten

    let panner = null
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner()
      panner.pan.value = pan
      source.connect(gain)
      gain.connect(panner)
      panner.connect(entry.input)
    } else {
      source.connect(gain)
      gain.connect(entry.input)
    }

    const voice = {
      source,
      gain,
      panner,
      priority,
      targetGain: atten,
      x: options.x,
      y: options.y,
      radius,
      busId,
      stopping: false,
      timer: null,
      stop(ms = 0) {
        stopVoice(voice, ms)
      },
    }
    voices.add(voice)

    if (fadeMs > 0) {
      for (const other of [...voices]) {
        if (other !== voice && other.busId === busId) stopVoice(other, fadeMs)
      }
      fadeTo(voice, atten, fadeMs)
    }

    source.onended = () => dropVoice(voice)
    try {
      source.start(0)
    } catch {
      dropVoice(voice)
      return null
    }
    return voice
  }

  /** Stop all voices, optionally fading out. */
  function stop(fadeMs = 0) {
    assertAlive()
    const ms = requireNonNeg('fadeMs', fadeMs)
    for (const voice of [...voices]) stopVoice(voice, ms)
  }

  /** Disconnect buses and stop voices. Does not close the injected context. */
  function dispose() {
    if (disposed) return
    disposed = true
    for (const voice of [...voices]) dropVoice(voice)
    for (const entry of buses.values()) {
      disconnectQuiet(entry.input)
      disconnectQuiet(entry.filter)
      disconnectQuiet(entry.compressor)
      disconnectQuiet(entry.gain)
    }
    buses.clear()
    disconnectQuiet(master)
  }

  return {
    bus,
    listener,
    play,
    stop,
    dispose,
    get active() {
      return voices.size
    },
    get disposed() {
      return disposed
    },
  }
}
