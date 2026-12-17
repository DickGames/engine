// Standalone clip graph: keyframed poses, crossfades, one-shot events.
// Host drives time with advance(dtMs). No module imports.

function requireClips(clips) {
  if (!clips || typeof clips !== 'object') throw new TypeError('Expected clips object')
  const out = Object.create(null)
  for (const [name, raw] of Object.entries(clips)) {
    if (typeof name !== 'string' || !name) throw new TypeError('Expected clip name')
    if (!raw || typeof raw !== 'object') throw new TypeError('Expected clip object')
    const duration = raw.duration
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < 0)
      throw new RangeError('Expected non-negative duration')
    const loop = !!raw.loop
    const keys = Array.isArray(raw.keys) ? raw.keys.slice() : []
    for (const k of keys) {
      if (!k || typeof k !== 'object') throw new TypeError('Expected keyframe')
      if (typeof k.time !== 'number' || !Number.isFinite(k.time) || k.time < 0)
        throw new RangeError('Expected non-negative key time')
      if (!k.values || typeof k.values !== 'object') throw new TypeError('Expected key values')
    }
    keys.sort((a, b) => a.time - b.time)
    const events = Array.isArray(raw.events) ? raw.events.slice() : []
    for (const e of events) {
      if (!e || typeof e !== 'object') throw new TypeError('Expected event')
      if (typeof e.time !== 'number' || !Number.isFinite(e.time) || e.time < 0)
        throw new RangeError('Expected non-negative event time')
      if (typeof e.name !== 'string' || !e.name) throw new TypeError('Expected event name')
    }
    events.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name))
    out[name] = {duration, loop, keys, events}
  }
  return out
}

function sampleClip(clip, time) {
  const keys = clip.keys
  const pose = Object.create(null)
  if (keys.length === 0) return pose
  const t = clip.loop && clip.duration > 0 ? ((time % clip.duration) + clip.duration) % clip.duration : Math.min(Math.max(time, 0), clip.duration)
  if (t <= keys[0].time) return Object.assign(pose, keys[0].values)
  const last = keys[keys.length - 1]
  if (t >= last.time) return Object.assign(pose, last.values)
  let i = 1
  while (i < keys.length && keys[i].time < t) i++
  const a = keys[i - 1]
  const b = keys[i]
  const span = b.time - a.time
  const u = span > 0 ? (t - a.time) / span : 0
  const names = new Set([...Object.keys(a.values), ...Object.keys(b.values)])
  for (const k of names) {
    const av = a.values[k]
    const bv = b.values[k]
    if (typeof av === 'number' && typeof bv === 'number') pose[k] = av + (bv - av) * u
    else pose[k] = bv !== undefined ? bv : av
  }
  return pose
}

function blendPoses(layers) {
  const pose = Object.create(null)
  let wSum = 0
  for (const layer of layers) wSum += layer.weight
  if (!(wSum > 0)) {
    if (layers.length) return sampleClip(layers[layers.length - 1].clip, layers[layers.length - 1].time)
    return pose
  }
  const acc = Object.create(null)
  for (const layer of layers) {
    if (!(layer.weight > 0)) continue
    const p = sampleClip(layer.clip, layer.time)
    const w = layer.weight / wSum
    for (const k of Object.keys(p)) {
      const v = p[k]
      if (typeof v !== 'number') continue
      acc[k] = (acc[k] || 0) + v * w
    }
  }
  return Object.assign(pose, acc)
}

function collectCrossings(clip, prev, next) {
  const hit = []
  for (const e of clip.events) {
    if (e.time > prev && e.time <= next) hit.push(e.name)
  }
  return hit
}

function advanceLayer(layer, dt, emit) {
  const clip = layer.clip
  let prev = layer.time
  let remain = dt
  const events = []
  if (!(remain > 0)) return events
  if (clip.loop && clip.duration > 0) {
    while (remain > 0) {
      const room = clip.duration - prev
      if (remain < room) {
        const next = prev + remain
        if (emit) events.push(...collectCrossings(clip, prev, next))
        layer.time = next
        return events
      }
      if (emit) events.push(...collectCrossings(clip, prev, clip.duration))
      remain -= room
      prev = 0
      layer.time = 0
    }
    return events
  }
  const next = Math.min(prev + remain, clip.duration)
  if (emit) events.push(...collectCrossings(clip, prev, next))
  layer.time = next
  return events
}

/**
 * @param {Record<string, {duration:number, loop?:boolean, keys?:object[], events?:object[]}>} clips
 * @param {string} initial
 */
export function createAnimationGraph(clips, initial) {
  const map = requireClips(clips)
  if (typeof initial !== 'string' || !initial) throw new TypeError('Expected initial state')
  if (!map[initial]) throw new RangeError('Unknown initial clip')

  let state = initial
  let paused = false
  let ended = false
  /** @type {{name:string, clip:object, time:number, weight:number}[]} */
  let layers = [{name: initial, clip: map[initial], time: 0, weight: 1}]
  /** @type {{duration:number, elapsed:number, start:number[], target:number}|null} */
  let blend = null

  function targetLayer() {
    return layers[blend ? blend.target : layers.length - 1]
  }

  function finishBlend() {
    const t = layers[blend.target]
    layers = [{name: t.name, clip: t.clip, time: t.time, weight: 1}]
    blend = null
  }

  function applyBlendWeights() {
    if (!blend) return
    const u = blend.duration > 0 ? Math.min(1, blend.elapsed / blend.duration) : 1
    for (let i = 0; i < layers.length; i++) {
      const s = blend.start[i] || 0
      layers[i].weight = i === blend.target ? s + (1 - s) * u : s * (1 - u)
    }
    if (u >= 1) finishBlend()
  }

  function play(name, blendMs = 0) {
    if (typeof name !== 'string' || !name) throw new TypeError('Expected clip name')
    const clip = map[name]
    if (!clip) throw new RangeError('Unknown clip')
    const ms = blendMs == null ? 0 : blendMs
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0)
      throw new RangeError('Expected non-negative blendMs')
    state = name
    ended = false
    if (!(ms > 0) || layers.length === 0) {
      layers = [{name, clip, time: 0, weight: 1}]
      blend = null
      return
    }
    applyBlendWeights()
    layers.push({name, clip, time: 0, weight: 0})
    blend = {
      duration: ms,
      elapsed: 0,
      start: layers.map((l) => l.weight),
      target: layers.length - 1,
    }
    applyBlendWeights()
  }

  function seek(timeMs) {
    if (typeof timeMs !== 'number' || !Number.isFinite(timeMs) || timeMs < 0)
      throw new RangeError('Expected non-negative time')
    const layer = targetLayer()
    const clip = layer.clip
    if (clip.loop && clip.duration > 0) layer.time = timeMs % clip.duration
    else {
      layer.time = Math.min(timeMs, clip.duration)
      ended = !clip.loop && layer.time >= clip.duration && clip.duration > 0
    }
  }

  function sample() {
    applyBlendWeights()
    return blendPoses(layers)
  }

  function advance(dtMs) {
    if (typeof dtMs !== 'number' || !Number.isFinite(dtMs) || dtMs < 0)
      throw new RangeError('Expected non-negative dtMs')
    const events = []
    if (!paused && dtMs > 0) {
      const target = blend ? blend.target : layers.length - 1
      for (let i = 0; i < layers.length; i++) {
        const emit = i === target
        const hit = advanceLayer(layers[i], dtMs, emit)
        if (emit) events.push(...hit)
      }
      if (blend) {
        blend.elapsed += dtMs
        applyBlendWeights()
      }
      const cur = targetLayer()
      if (!cur.clip.loop && cur.time >= cur.clip.duration && cur.clip.duration >= 0) ended = true
    }
    return {pose: sample(), events, state, ended}
  }

  return {
    play,
    advance,
    sample,
    seek,
    pause() {
      paused = true
    },
    resume() {
      paused = false
    },
    get state() {
      return state
    },
    get ended() {
      return ended
    },
    get paused() {
      return paused
    },
  }
}
