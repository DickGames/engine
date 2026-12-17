// Optional browser Web Audio 3D spatial sound: listener pose, PannerNode,
// distance + AABB zone gains, named buses via createMixer. MediaElementSource
// streaming with seek, pause/resume, pending play and scene release.
// No DOM at import. Does not create or close the host AudioContext.

import {createMixer} from './2d/mixer.mjs'

/**
 * @param {AudioContext|OfflineAudioContext|object} context host-owned context
 * @param {{
 *   mixer?: ReturnType<typeof createMixer>,
 *   voiceLimit?: number,
 *   zones?: Array<{id: string, min: number[], max: number[], gain?: number}>,
 * }} [options]
 */
export function createSpatialAudio(context, options = {}) {
  if (
    context == null ||
    typeof context !== 'object' ||
    typeof context.createGain !== 'function' ||
    typeof context.createPanner !== 'function' ||
    typeof context.createBufferSource !== 'function'
  )
    throw new TypeError('Expected AudioContext with createPanner')
  if (options == null || typeof options !== 'object')
    throw new TypeError('Expected options object')

  const voiceLimit =
    options.voiceLimit === undefined
      ? 32
      : requireNonNegInt('voiceLimit', options.voiceLimit)

  const ownsMixer = options.mixer == null
  const mixer =
    options.mixer ??
    createMixer(context, {voiceLimit})
  if (
    typeof mixer !== 'object' ||
    typeof mixer.bus !== 'function' ||
    typeof mixer.dispose !== 'function'
  )
    throw new TypeError('Expected mixer with bus and dispose')

  const ctx = context
  const voices = new Set()
  const pending = new Set()
  const zones = new Map()
  const mediaSources = new WeakMap()
  const reasons = new Set()
  let disposed = false
  let sceneId = null
  let sceneGen = 0
  let lx = 0
  let ly = 0
  let lz = 0

  if (Array.isArray(options.zones)) {
    for (const z of options.zones) {
      if (z == null || typeof z !== 'object') throw new TypeError('Expected zone object')
      setZone(z.id, z)
    }
  }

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

  function requireNonNegInt(name, value) {
    if (!Number.isSafeInteger(value) || value < 0)
      throw new RangeError(`Expected a non-negative ${name}`)
    return value
  }

  function requireVec3(name, value) {
    if (!Array.isArray(value) || value.length !== 3)
      throw new TypeError(`Expected ${name} [x, y, z]`)
    return [
      requireFinite(`${name}[0]`, value[0]),
      requireFinite(`${name}[1]`, value[1]),
      requireFinite(`${name}[2]`, value[2]),
    ]
  }

  function assertAlive() {
    if (disposed) throw new Error('SpatialAudio disposed')
  }

  function disconnectQuiet(node) {
    try {
      node?.disconnect?.()
    } catch {
      /* ignore */
    }
  }

  function setParam(obj, key, value) {
    if (obj == null) return
    const param = obj[key]
    if (param && typeof param === 'object' && 'value' in param) param.value = value
  }

  function setListenerPose(position, forward, up) {
    const listener = ctx.listener
    if (!listener) return
    const [x, y, z] = position
    if (typeof listener.setPosition === 'function') listener.setPosition(x, y, z)
    else {
      setParam(listener, 'positionX', x)
      setParam(listener, 'positionY', y)
      setParam(listener, 'positionZ', z)
    }
    if (forward) {
      const [fx, fy, fz] = forward
      const [ux, uy, uz] = up ?? [0, 1, 0]
      if (typeof listener.setOrientation === 'function')
        listener.setOrientation(fx, fy, fz, ux, uy, uz)
      else {
        setParam(listener, 'forwardX', fx)
        setParam(listener, 'forwardY', fy)
        setParam(listener, 'forwardZ', fz)
        setParam(listener, 'upX', ux)
        setParam(listener, 'upY', uy)
        setParam(listener, 'upZ', uz)
      }
    }
  }

  function setPannerPosition(panner, position) {
    const [x, y, z] = position
    if (typeof panner.setPosition === 'function') panner.setPosition(x, y, z)
    else {
      setParam(panner, 'positionX', x)
      setParam(panner, 'positionY', y)
      setParam(panner, 'positionZ', z)
    }
  }

  function setPannerOrientation(panner, orientation) {
    if (!orientation) return
    const [x, y, z] = orientation
    if (typeof panner.setOrientation === 'function') panner.setOrientation(x, y, z)
    else {
      setParam(panner, 'orientationX', x)
      setParam(panner, 'orientationY', y)
      setParam(panner, 'orientationZ', z)
    }
  }

  function distanceGain(position, opts) {
    if (!position) return 1
    const ref = opts.refDistance
    const max = opts.maxDistance
    const rolloff = opts.rolloffFactor
    const model = opts.distanceModel
    const dist = Math.hypot(position[0] - lx, position[1] - ly, position[2] - lz)
    if (model === 'linear') {
      if (max <= ref) return dist <= ref ? 1 : 0
      return Math.max(0, Math.min(1, 1 - (rolloff * (dist - ref)) / (max - ref)))
    }
    if (model === 'exponential') {
      if (dist <= 0 || ref <= 0) return 1
      return Math.max(0, Math.pow(Math.max(dist, ref) / ref, -rolloff))
    }
    // inverse (default)
    if (dist <= ref) return 1
    return ref / (ref + rolloff * (Math.max(dist, ref) - ref))
  }

  function zoneGainAt(x, y, z) {
    if (zones.size === 0) return 1
    let gain = 1
    let inside = false
    for (const zoned of zones.values()) {
      const {min, max, gain: zg} = zoned
      if (
        x >= min[0] &&
        x <= max[0] &&
        y >= min[1] &&
        y <= max[1] &&
        z >= min[2] &&
        z <= max[2]
      ) {
        inside = true
        gain *= zg
      }
    }
    return inside ? gain : 1
  }

  function voiceOutputGain(voice) {
    const base = voice.baseGain
    const dist = distanceGain(voice.position, voice)
    const zone = zoneGainAt(lx, ly, lz)
    // Distance is applied here; panner.rolloffFactor stays 0 to avoid doubling.
    return base * dist * zone
  }

  function applyVoiceGain(voice) {
    if (voice.stopping) return
    const value = voiceOutputGain(voice)
    voice.targetGain = value
    try {
      voice.gain.gain.value = value
    } catch {
      /* ignore */
    }
  }

  function refreshGains() {
    for (const voice of voices) applyVoiceGain(voice)
  }

  function setZone(id, bounds) {
    const key = requireId(id, 'zone id')
    if (bounds == null) {
      zones.delete(key)
      refreshGains()
      return
    }
    if (typeof bounds !== 'object') throw new TypeError('Expected zone bounds object')
    const min = requireVec3('min', bounds.min)
    const max = requireVec3('max', bounds.max)
    if (min[0] > max[0] || min[1] > max[1] || min[2] > max[2])
      throw new RangeError('Expected zone min <= max')
    const gain = bounds.gain === undefined ? 1 : requireNonNeg('gain', bounds.gain)
    zones.set(key, {id: key, min, max, gain})
    refreshGains()
  }

  function live() {
    return !disposed && reasons.size === 0
  }

  function cancelPending(entry) {
    if (!pending.delete(entry)) return
    entry.cancelled = true
    entry.blocked = false
    if (entry.media && entry.onCanPlay) {
      try {
        entry.media.removeEventListener?.('canplay', entry.onCanPlay)
      } catch {
        /* ignore */
      }
    }
  }

  function flushBlockedPending() {
    for (const entry of [...pending]) {
      if (entry.blocked && !entry.cancelled) entry.onCanPlay?.()
    }
  }

  function cancelAllPending() {
    for (const entry of [...pending]) cancelPending(entry)
  }

  function dropVoice(voice) {
    if (!voices.delete(voice)) return
    voice.waiting = false
    voice.playEpoch = (voice.playEpoch ?? 0) + 1
    if (voice.pendingEntry) {
      cancelPending(voice.pendingEntry)
      voice.pendingEntry = null
    }
    if (voice.media) {
      try {
        voice.media.pause?.()
      } catch {
        /* ignore */
      }
    }
    try {
      if (voice.source && voice.kind === 'buffer') {
        voice.source.onended = null
        voice.source.stop?.()
      }
    } catch {
      /* ignore */
    }
    // Always disconnect graph outputs; MediaElementSource stays cached in
    // mediaSources so the same element can be replayed without a second
    // createMediaElementSource (InvalidStateError in Web Audio).
    disconnectQuiet(voice.source)
    disconnectQuiet(voice.gain)
    disconnectQuiet(voice.panner)
    if (voice.timer != null) clearTimeout(voice.timer)
  }

  function fadeTo(voice, value, ms) {
    const g = voice.gain.gain
    const t = ctx.currentTime ?? 0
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
    if (voice.pendingEntry) {
      cancelPending(voice.pendingEntry)
      voice.pendingEntry = null
      voice.waiting = false
      voices.delete(voice)
      return
    }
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
      if (v.stopping || v.waiting) continue
      if (!weakest || v.priority < weakest.priority) weakest = v
    }
    if (!weakest || weakest.priority > priority) return false
    dropVoice(weakest)
    return true
  }

  function mediaElementSource(media) {
    let source = mediaSources.get(media)
    if (source) return source
    if (typeof ctx.createMediaElementSource !== 'function')
      throw new TypeError('AudioContext lacks createMediaElementSource')
    source = ctx.createMediaElementSource(media)
    mediaSources.set(media, source)
    return source
  }

  function isMedia(source) {
    return (
      source != null &&
      typeof source === 'object' &&
      typeof source.play === 'function' &&
      typeof source.pause === 'function' &&
      'currentTime' in source
    )
  }

  function isBuffer(source) {
    return source != null && typeof source === 'object' && !isMedia(source)
  }

  function wirePanner(opts) {
    const panner = ctx.createPanner()
    panner.panningModel = opts.panningModel
    // Distance attenuation is applied on the voice gain (with AABB zones) so
    // Node fakes and browsers stay consistent; keep model metadata on the node.
    panner.distanceModel = opts.distanceModel
    panner.refDistance = opts.refDistance
    panner.maxDistance = opts.maxDistance
    panner.rolloffFactor = 0
    if (opts.position) setPannerPosition(panner, opts.position)
    if (opts.orientation) setPannerOrientation(panner, opts.orientation)
    return panner
  }

  function parsePlayOptions(options) {
    if (options == null || typeof options !== 'object')
      throw new TypeError('Expected play options object')
    const position =
      options.position === undefined ? null : requireVec3('position', options.position)
    const orientation =
      options.orientation === undefined
        ? null
        : requireVec3('orientation', options.orientation)
    return {
      priority:
        options.priority === undefined ? 0 : requireFinite('priority', options.priority),
      loop: !!options.loop,
      position,
      orientation,
      refDistance:
        options.refDistance === undefined
          ? 1
          : requireNonNeg('refDistance', options.refDistance),
      maxDistance:
        options.maxDistance === undefined
          ? 10000
          : requirePositive('maxDistance', options.maxDistance),
      rolloffFactor:
        options.rolloffFactor === undefined
          ? 1
          : requireNonNeg('rolloffFactor', options.rolloffFactor),
      distanceModel: options.distanceModel ?? 'inverse',
      panningModel: options.panningModel ?? 'equalpower',
      gain: options.gain === undefined ? 1 : requireNonNeg('gain', options.gain),
      offset: options.offset === undefined ? 0 : requireNonNeg('offset', options.offset),
      bindScene: options.scene !== false,
    }
  }

  function requirePositive(name, value) {
    requireFinite(name, value)
    if (!(value > 0)) throw new RangeError(`Expected positive ${name}`)
    return value
  }

  function attachGraph(voice, sourceNode, busId) {
    const entry = mixer.bus(busId)
    const gain = ctx.createGain()
    const panner = wirePanner(voice)
    voice.source = sourceNode
    voice.gain = gain
    voice.panner = panner
    gain.gain.value = voice.waiting ? 0 : voiceOutputGain(voice)
    sourceNode.connect(gain)
    gain.connect(panner)
    panner.connect(entry.input)
  }

  function startBuffer(voice, buffer) {
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.loop = voice.loop
    attachGraph(voice, source, voice.busId)
    applyVoiceGain(voice)
    source.onended = () => dropVoice(voice)
    try {
      source.start(0, voice.offset)
    } catch {
      dropVoice(voice)
      return false
    }
    voice.started = true
    voice.waiting = false
    return true
  }

  function watchMediaPlay(voice, playResult) {
    const epoch = voice.playEpoch ?? 0
    Promise.resolve(playResult).then(
      () => {},
      () => {
        // Late rejection after stop/dispose must not surface as unhandled.
        if ((voice.playEpoch ?? 0) !== epoch) return
      },
    )
  }

  function startMedia(voice, media) {
    const source = mediaElementSource(media)
    attachGraph(voice, source, voice.busId)
    applyVoiceGain(voice)
    try {
      media.currentTime = voice.offset
    } catch {
      /* ignore */
    }
    media.loop = voice.loop
    voice.media = media
    voice.playEpoch = (voice.playEpoch ?? 0) + 1
    const playResult = media.play?.()
    watchMediaPlay(voice, playResult)
    voice.started = true
    voice.waiting = false
    voice.mediaPaused = false
    return true
  }

  function makeVoice(busId, opts, gen) {
    const voice = {
      busId,
      priority: opts.priority,
      loop: opts.loop,
      position: opts.position,
      orientation: opts.orientation,
      refDistance: opts.refDistance,
      maxDistance: opts.maxDistance,
      rolloffFactor: opts.rolloffFactor,
      distanceModel: opts.distanceModel,
      panningModel: opts.panningModel,
      baseGain: opts.gain,
      offset: opts.offset,
      targetGain: opts.gain,
      bindScene: opts.bindScene,
      sceneGen: gen,
      kind: null,
      source: null,
      gain: null,
      panner: null,
      media: null,
      waiting: false,
      pendingEntry: null,
      started: false,
      stopping: false,
      mediaPaused: false,
      playEpoch: 0,
      timer: null,
      stop(ms = 0) {
        stopVoice(voice, ms)
      },
      pause() {
        if (!voices.has(voice) || !voice.media) return
        try {
          voice.media.pause?.()
        } catch {
          /* ignore */
        }
        voice.mediaPaused = true
      },
      resume() {
        if (!voices.has(voice) || !voice.media || !live()) return
        voice.mediaPaused = false
        voice.playEpoch = (voice.playEpoch ?? 0) + 1
        const result = voice.media.play?.()
        watchMediaPlay(voice, result)
      },
      seek(seconds) {
        assertAlive()
        const t = requireNonNeg('seconds', seconds)
        voice.offset = t
        if (voice.media) {
          try {
            voice.media.currentTime = t
          } catch {
            /* ignore */
          }
          return
        }
        if (voice.kind === 'buffer' && voice.started && voices.has(voice)) {
          const buffer = voice.source?.buffer
          if (!buffer) return
          try {
            voice.source.onended = null
            voice.source.stop?.()
          } catch {
            /* ignore */
          }
          disconnectQuiet(voice.source)
          disconnectQuiet(voice.gain)
          disconnectQuiet(voice.panner)
          voice.started = false
          voice.stopping = false
          startBuffer(voice, buffer)
        }
      },
      get pending() {
        return !!voice.pendingEntry || (voice.waiting && !voice.started)
      },
    }
    return voice
  }

  /**
   * Ensure or update a named bus on the shared mixer.
   * @param {string} id
   * @param {object} [busOptions]
   */
  function bus(id, busOptions) {
    assertAlive()
    return mixer.bus(id, busOptions)
  }

  /**
   * Set 3D listener position and optional orientation (forward, up).
   * @param {number[]} position
   * @param {number[]} [forward]
   * @param {number[]} [up]
   */
  function listener(position, forward, up) {
    assertAlive()
    const pos = requireVec3('position', position)
    lx = pos[0]
    ly = pos[1]
    lz = pos[2]
    const fwd = forward === undefined ? null : requireVec3('forward', forward)
    const upv = up === undefined ? (fwd ? [0, 1, 0] : null) : requireVec3('up', up)
    setListenerPose(pos, fwd, upv)
    refreshGains()
  }

  /**
   * Add, update, or remove an AABB zone gain (null removes).
   * @param {string} id
   * @param {{min: number[], max: number[], gain?: number}|null} [bounds]
   */
  function zone(id, bounds) {
    assertAlive()
    setZone(id, bounds === undefined ? null : bounds)
  }

  /**
   * Play a buffer or media element on a bus with optional 3D position.
   * Media that is not yet ready stays pending until canplay or scene release.
   * @returns {object|null}
   */
  function play(busId, source, playOptions = {}) {
    assertAlive()
    requireId(busId, 'bus id')
    const opts = parsePlayOptions(playOptions)
    if (!live()) return null

    if (voices.size >= voiceLimit && !stealLowest(opts.priority)) return null

    const gen = sceneGen
    const voice = makeVoice(busId, opts, gen)
    voices.add(voice)

    if (isMedia(source)) {
      voice.kind = 'media'
      const media = source
      const ready =
        typeof media.readyState === 'number' ? media.readyState >= 2 : true
      if (ready) {
        if (!startMedia(voice, media)) return null
        return voice
      }
      voice.waiting = true
      const entry = {
        voice,
        media,
        cancelled: false,
        blocked: false,
        onCanPlay: null,
      }
      entry.onCanPlay = () => {
        if (entry.cancelled || disposed) return
        if (opts.bindScene && sceneGen !== gen) {
          cancelPending(entry)
          voices.delete(voice)
          return
        }
        if (!live()) {
          entry.blocked = true
          return
        }
        entry.blocked = false
        cancelPending(entry)
        voice.pendingEntry = null
        if (!startMedia(voice, media)) return
      }
      voice.pendingEntry = entry
      pending.add(entry)
      try {
        media.addEventListener?.('canplay', entry.onCanPlay)
      } catch {
        entry.onCanPlay()
      }
      return voice
    }

    if (!isBuffer(source)) throw new TypeError('Expected AudioBuffer or media element')
    voice.kind = 'buffer'
    if (!startBuffer(voice, source)) return null
    return voice
  }

  /** Stacked pause: first reason suspends context and pauses media voices. */
  function pause(reason) {
    if (disposed) return
    requireId(reason, 'pause reason')
    const idle = reasons.size === 0
    reasons.add(reason)
    if (!idle) return
    for (const voice of voices) {
      if (voice.media && voice.started && !voice.stopping) {
        try {
          voice.media.pause?.()
        } catch {
          /* ignore */
        }
        voice.mediaPaused = true
      }
    }
    if (typeof ctx.suspend === 'function') void Promise.resolve(ctx.suspend()).catch(() => {})
  }

  /** Resume when all pause reasons are cleared. */
  function resume(reason) {
    if (disposed) return
    requireId(reason, 'pause reason')
    if (!reasons.delete(reason)) return
    if (reasons.size > 0) return
    if (typeof ctx.resume === 'function')
      void Promise.resolve(ctx.resume()).catch(() => {})
    for (const voice of voices) {
      if (voice.media && voice.mediaPaused && voice.started && !voice.stopping) {
        voice.mediaPaused = false
        voice.playEpoch = (voice.playEpoch ?? 0) + 1
        const result = voice.media.play?.()
        watchMediaPlay(voice, result)
      }
    }
    flushBlockedPending()
  }

  /**
   * Bind work to a scene id. Switching scenes releases the previous scene.
   * Pass null to release without binding a new scene.
   * @param {string|null} id
   */
  function scene(id) {
    assertAlive()
    if (id == null) {
      release()
      return null
    }
    const next = requireId(id, 'scene id')
    if (sceneId === next) return sceneId
    releaseSceneVoices()
    sceneId = next
    sceneGen++
    return sceneId
  }

  function releaseSceneVoices() {
    cancelAllPending()
    for (const voice of [...voices]) {
      if (voice.bindScene) dropVoice(voice)
    }
  }

  /** Cancel pending plays and stop scene-bound voices. */
  function release() {
    if (disposed) return
    releaseSceneVoices()
    sceneId = null
    sceneGen++
  }

  function stop(fadeMs = 0) {
    assertAlive()
    const ms = requireNonNeg('fadeMs', fadeMs)
    cancelAllPending()
    for (const voice of [...voices]) stopVoice(voice, ms)
  }

  function dispose() {
    if (disposed) return
    disposed = true
    cancelAllPending()
    for (const voice of [...voices]) dropVoice(voice)
    reasons.clear()
    zones.clear()
    sceneId = null
    if (ownsMixer) mixer.dispose()
  }

  return {
    bus,
    listener,
    zone,
    play,
    pause,
    resume,
    scene,
    release,
    stop,
    dispose,
    get mixer() {
      return mixer
    },
    get active() {
      return [...voices].filter(v => !v.waiting).length
    },
    get pending() {
      return pending.size
    },
    get paused() {
      return reasons.size > 0
    },
    get disposed() {
      return disposed
    },
    get sceneId() {
      return sceneId
    },
    reasons() {
      return [...reasons]
    },
  }
}
