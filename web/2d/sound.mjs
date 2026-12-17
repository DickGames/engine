// Optional WebAudio: unlock on gesture, group volume buses, voice limit,
// stacked pause reasons, mute. No autoplay. Zero dependencies.

export function createSound({
  voiceLimit = 32,
  groups: groupInit = {},
  master: masterInit = 1,
  AudioContext: Context = globalThis.AudioContext ?? globalThis.webkitAudioContext,
} = {}) {
  if (!Number.isSafeInteger(voiceLimit) || voiceLimit < 0)
    throw RangeError('Expected a non-negative voiceLimit')
  if (!(Number.isFinite(masterInit) && masterInit >= 0))
    throw RangeError('Expected a non-negative master volume')
  if (!groupInit || typeof groupInit !== 'object')
    throw TypeError('Expected groups object')

  const levels = Object.create(null)
  for (const [name, value] of Object.entries(groupInit)) {
    if (typeof name !== 'string' || !name)
      throw TypeError('Expected a non-empty group name')
    if (!(Number.isFinite(value) && value >= 0))
      throw RangeError('Expected a non-negative group volume')
    levels[name] = value
  }

  let disposed = false
  let muted = false
  let masterVolume = Object.hasOwn(levels, 'master') ? levels.master : masterInit
  let ctx = null
  let master = null
  const buses = new Map()
  const voices = new Set()
  const reasons = new Set()

  function requireReason(reason) {
    if (typeof reason !== 'string' || !reason)
      throw TypeError('Expected a non-empty pause reason')
    return reason
  }

  function requireGroup(name) {
    if (typeof name !== 'string' || !name)
      throw TypeError('Expected a non-empty group name')
    return name
  }

  function applyMasterGain() {
    if (master) master.gain.value = muted ? 0 : masterVolume
  }

  function busNode(name) {
    if (name === 'master') return master
    let bus = buses.get(name)
    if (!bus) {
      const gain = ctx.createGain()
      const volume = levels[name] ?? 1
      levels[name] = volume
      gain.gain.value = volume
      gain.connect(master)
      bus = {gain, volume}
      buses.set(name, bus)
    }
    return bus.gain
  }

  function live() {
    return (
      !disposed &&
      !muted &&
      reasons.size === 0 &&
      ctx != null &&
      ctx.state === 'running'
    )
  }

  function track(stop, cleanup) {
    const voice = {stop, cleanup}
    voices.add(voice)
    return voice
  }

  function drop(voice) {
    if (!voices.delete(voice)) return
    try {
      voice.cleanup?.()
    } catch {}
  }

  function stopAll() {
    for (const voice of [...voices]) {
      try {
        voice.stop()
      } catch {}
      drop(voice)
    }
  }

  function unlock() {
    if (disposed) return Promise.resolve(false)
    if (!ctx) {
      if (typeof Context !== 'function') return Promise.resolve(false)
      try {
        ctx = new Context()
        master = ctx.createGain()
        applyMasterGain()
        master.connect(ctx.destination)
        for (const name of Object.keys(levels)) {
          if (name !== 'master') busNode(name)
        }
      } catch {
        ctx = null
        master = null
        return Promise.resolve(false)
      }
    }
    if (reasons.size > 0) return Promise.resolve(ctx.state === 'running')
    const resume = ctx.resume?.()
    return Promise.resolve(resume)
      .then(() => ctx != null && ctx.state === 'running')
      .catch(() => false)
  }

  function tone(hz, ms, options = {}) {
    if (!live()) return false
    if (!(Number.isFinite(hz) && hz > 0))
      throw RangeError('Expected a positive frequency')
    if (!(Number.isFinite(ms) && ms >= 0))
      throw RangeError('Expected a non-negative duration')
    if (voices.size >= voiceLimit) return false
    const group = requireGroup(options.group ?? 'master')
    const osc = ctx.createOscillator()
    const env = ctx.createGain()
    const dur = Math.max(ms, 1) / 1000
    const t = ctx.currentTime
    osc.frequency.value = hz
    env.gain.setValueAtTime(0.035, t)
    env.gain.exponentialRampToValueAtTime(0.001, t + dur)
    osc.connect(env)
    env.connect(busNode(group))
    const voice = track(
      () => {
        try {
          osc.stop()
        } catch {}
      },
      () => {
        try {
          osc.disconnect()
          env.disconnect()
        } catch {}
      },
    )
    osc.onended = () => drop(voice)
    osc.start(t)
    osc.stop(t + dur)
    return true
  }

  function play(buffer, options = {}) {
    if (!live()) return false
    if (buffer == null || typeof buffer !== 'object')
      throw TypeError('Expected AudioBuffer')
    if (voices.size >= voiceLimit) return false
    const group = requireGroup(options.group ?? 'master')
    const source = ctx.createBufferSource()
    source.buffer = buffer
    if (options.loop) source.loop = true
    source.connect(busNode(group))
    const voice = track(
      () => {
        try {
          source.stop()
        } catch {}
      },
      () => {
        try {
          source.disconnect()
        } catch {}
      },
    )
    source.onended = () => drop(voice)
    source.start(options.when ?? 0)
    return true
  }

  function pause(reason) {
    if (disposed) return
    requireReason(reason)
    const idle = reasons.size === 0
    reasons.add(reason)
    if (idle && ctx?.state === 'running' && typeof ctx.suspend === 'function')
      void ctx.suspend().catch(() => {})
  }

  function resume(reason) {
    if (disposed) return
    requireReason(reason)
    if (!reasons.delete(reason)) return
    if (reasons.size === 0 && ctx != null && ctx.state === 'suspended')
      void Promise.resolve(ctx.resume?.()).catch(() => {})
  }

  function mute(value) {
    if (disposed) return muted
    muted = !!value
    applyMasterGain()
    return muted
  }

  function volume(group, value) {
    const name = requireGroup(group)
    if (value === undefined) {
      if (name === 'master') return masterVolume
      return levels[name] ?? buses.get(name)?.volume ?? 1
    }
    if (!(Number.isFinite(value) && value >= 0))
      throw RangeError('Expected a non-negative volume')
    if (name === 'master') {
      masterVolume = value
      applyMasterGain()
      return masterVolume
    }
    levels[name] = value
    const bus = buses.get(name)
    if (bus) {
      bus.volume = value
      bus.gain.gain.value = value
    } else if (ctx) {
      busNode(name)
      const created = buses.get(name)
      created.volume = value
      created.gain.gain.value = value
    }
    return value
  }

  function dispose() {
    if (disposed) return
    disposed = true
    stopAll()
    reasons.clear()
    for (const bus of buses.values()) {
      try {
        bus.gain.disconnect()
      } catch {}
    }
    buses.clear()
    if (master) {
      try {
        master.disconnect()
      } catch {}
    }
    master = null
    const closing = ctx
    ctx = null
    if (closing && typeof closing.close === 'function')
      void closing.close().catch(() => {})
  }

  return {
    unlock,
    tone,
    play,
    pause,
    resume,
    mute,
    volume,
    dispose,
    get active() {
      return voices.size
    },
    get muted() {
      return muted
    },
    get paused() {
      return reasons.size > 0
    },
    get unlocked() {
      return ctx != null
    },
    get disposed() {
      return disposed
    },
    reasons() {
      return [...reasons]
    },
  }
}
