// Stage-3 animation: atlas clips, tweens, seq/par tracks, markers.
// Host supplies timestamps in ms via advance(now). No module imports.

export function linear(t) {
  return t
}

export function easeInOutQuad(t) {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2
}

function requireDuration(ms) {
  if (!(Number.isFinite(ms) && ms >= 0)) throw RangeError('Expected a non-negative duration')
  return ms
}

function requireTrack(track) {
  if (!track || typeof track !== 'object' || !track.kind)
    throw TypeError('Expected a motion track')
  return track
}

function requireMarkName(name) {
  if (typeof name !== 'string' || !name) throw TypeError('Expected a non-empty marker name')
  return name
}

function normalizeFrameMs(frameMs, count) {
  if (Number.isFinite(frameMs)) {
    if (frameMs < 0) throw RangeError('Expected non-negative frameMs')
    return Array.from({length: count}, () => frameMs)
  }
  if (!Array.isArray(frameMs) || frameMs.length !== count)
    throw RangeError('Expected frameMs length to match frames')
  for (const ms of frameMs) {
    if (!(Number.isFinite(ms) && ms >= 0)) throw RangeError('Expected non-negative frame durations')
  }
  return frameMs
}

export function tween(durationMs, onUpdate, ease = linear) {
  requireDuration(durationMs)
  if (typeof onUpdate !== 'function') throw TypeError('Expected onUpdate function')
  if (typeof ease !== 'function') throw TypeError('Expected ease function')
  return {
    kind: 'tween',
    duration: durationMs,
    onUpdate,
    ease,
    markers: [],
  }
}

export function props(durationMs, values, target, ease = linear) {
  requireDuration(durationMs)
  if (!values || typeof values !== 'object') throw TypeError('Expected values object')
  if (!target || typeof target !== 'object') throw TypeError('Expected target object')
  const keys = Object.entries(values)
  if (keys.length === 0) throw RangeError('Expected at least one property')
  for (const [, pair] of keys) {
    if (!Array.isArray(pair) || pair.length !== 2)
      throw TypeError('Expected [from, to] pairs')
    if (!pair.every(Number.isFinite)) throw TypeError('Expected finite numbers')
  }
  return tween(durationMs, (_e, t) => {
    const et = ease(t)
    for (const [key, [from, to]] of keys) target[key] = from + (to - from) * et
  })
}

export function spriteClip(frames, frameMs, onFrame) {
  if (!Array.isArray(frames) || frames.length === 0)
    throw RangeError('Expected at least one frame')
  const durations = normalizeFrameMs(frameMs, frames.length)
  if (typeof onFrame !== 'function') throw TypeError('Expected onFrame function')
  const duration = durations.reduce((a, b) => a + b, 0)
  return {
    kind: 'clip',
    duration,
    frames,
    durations,
    onFrame,
    markers: [],
  }
}

export function mark(name) {
  return {kind: 'mark', name: requireMarkName(name), duration: 0, markers: []}
}

export function markers(track, list) {
  const base = requireTrack(track)
  if (!Array.isArray(list)) throw TypeError('Expected marker list')
  const extra = []
  for (const item of list) {
    if (!Array.isArray(item) || item.length !== 2) throw TypeError('Expected [ms, name] marker')
    const ms = requireDuration(item[0])
    extra.push([ms, requireMarkName(item[1])])
  }
  extra.sort((a, b) => a[0] - b[0])
  return {...base, markers: [...(base.markers ?? []), ...extra]}
}

export function seq(...tracks) {
  if (tracks.length === 0) throw RangeError('seq requires at least one track')
  const children = tracks.map(requireTrack)
  let duration = 0
  for (const child of children) duration += child.duration
  return {kind: 'seq', children, duration, markers: []}
}

export function par(...tracks) {
  if (tracks.length === 0) throw RangeError('par requires at least one track')
  const children = tracks.map(requireTrack)
  let duration = 0
  for (const child of children) if (child.duration > duration) duration = child.duration
  return {kind: 'par', children, duration, markers: []}
}

function markerCrossed(at, from, to) {
  if (to <= from) return false
  if (at > from && at <= to) return true
  return at === 0 && from === 0 && to > 0
}

function collectMarkerEvents(track, baseOffset, from, to, out) {
  if (track.kind === 'mark') {
    const at = baseOffset
    if (markerCrossed(at, from, to)) out.push({at, name: track.name})
    return
  }
  const start = baseOffset
  const end = baseOffset + track.duration
  for (const [ms, name] of track.markers ?? []) {
    const at = start + ms
    if (markerCrossed(at, from, to) && at <= end) out.push({at, name})
  }
  if (track.kind === 'seq') {
    let offset = start
    for (const child of track.children) {
      const childEnd = offset + child.duration
      if (child.kind === 'mark') {
        if (markerCrossed(offset, from, to)) out.push({at: offset, name: child.name})
      } else if (to > offset && from < childEnd) {
        const sliceFrom = Math.max(from, offset)
        const sliceTo = Math.min(to, childEnd)
        if (sliceTo > sliceFrom) collectMarkerEvents(child, offset, sliceFrom, sliceTo, out)
      }
      offset = childEnd
    }
    return
  }
  if (track.kind === 'par') {
    for (const child of track.children)
      collectMarkerEvents(child, start, from, to, out)
  }
}

function applyAt(track, time, ctx) {
  if (track.kind === 'seq') {
    let offset = 0
    for (const child of track.children) {
      const next = offset + child.duration
      if (time < next) return applyAt(child, Math.max(0, time - offset), ctx)
      offset = next
    }
    return applyAt(track.children.at(-1), track.children.at(-1).duration, ctx)
  }
  if (track.kind === 'par') {
    for (const child of track.children) {
      if (time <= child.duration) applyAt(child, time, ctx)
      else applyAt(child, child.duration, ctx)
    }
    return
  }
  if (track.kind === 'mark') return
  const local = Math.min(Math.max(0, time), track.duration)
  if (track.kind === 'tween') {
    const linearT = track.duration === 0 ? 1 : local / track.duration
    track.onUpdate(track.ease(linearT), linearT, local)
    return
  }
  if (track.kind === 'clip') {
    let acc = 0
    let index = track.frames.length - 1
    for (let i = 0; i < track.durations.length; i++) {
      const next = acc + track.durations[i]
      if (local < next || i === track.durations.length - 1) {
        index = i
        break
      }
      acc = next
    }
    track.onFrame(index, track.frames[index], local)
  }
}

function finishOnce(player, reason) {
  if (player.ended) return
  player.ended = true
  player.finished = reason === 'complete'
  player.cancelled = reason === 'cancel'
  player.skipped = reason === 'skip'
  player.onEnd?.({reason})
}

export function createPlayer(track, {onEnd, onMarker, speed = 1} = {}) {
  const root = requireTrack(track)
  if (!(Number.isFinite(speed) && speed > 0)) throw RangeError('Expected positive speed')
  if (onEnd != null && typeof onEnd !== 'function') throw TypeError('Expected onEnd function')
  if (onMarker != null && typeof onMarker !== 'function') throw TypeError('Expected onMarker function')

  const player = {
    time: 0,
    paused: false,
    finished: false,
    cancelled: false,
    skipped: false,
    ended: false,
    onEnd,
    onMarker,
    speed,
    lastNow: undefined,
    lastSample: 0,
    duration: root.duration,
  }

  function emitMarkers(from, to) {
    const events = []
    collectMarkerEvents(root, 0, from, to, events)
    events.sort((a, b) => a.at - b.at || a.name.localeCompare(b.name))
    for (const {name} of events) onMarker?.({name, time: player.time})
  }

  function sample(forceTime) {
    const t = forceTime ?? player.time
    applyAt(root, t, player)
    player.lastSample = t
  }

  function completeIfDone() {
    if (player.time >= root.duration) {
      player.time = root.duration
      finishOnce(player, 'complete')
    }
  }

  return {
    get active() {
      return !player.ended
    },
    get time() {
      return player.time
    },
    get duration() {
      return root.duration
    },
    get paused() {
      return player.paused
    },
    get finished() {
      return player.finished
    },
    get cancelled() {
      return player.cancelled
    },
    get skipped() {
      return player.skipped
    },
    pause() {
      if (player.ended) return
      player.paused = true
    },
    resume() {
      if (player.ended) return
      player.paused = false
      player.lastNow = undefined
    },
    seek(ms) {
      if (player.ended) return
      const t = requireDuration(ms)
      player.time = Math.min(t, root.duration)
      sample()
      if (player.time >= root.duration) finishOnce(player, 'complete')
    },
    cancel() {
      if (player.ended) return
      finishOnce(player, 'cancel')
    },
    skip() {
      if (player.ended) return
      player.time = root.duration
      sample()
      finishOnce(player, 'skip')
    },
    advance(now) {
      if (player.ended) return {active: false, time: player.time, duration: root.duration}
      if (!Number.isFinite(now)) return {active: !player.ended, time: player.time, duration: root.duration}
      if (player.paused) {
        player.lastNow = now
        return {active: true, time: player.time, duration: root.duration}
      }
      if (player.lastNow === undefined) player.lastNow = now
      let dt = now - player.lastNow
      player.lastNow = now
      if (dt < 0) dt = 0
      const prev = player.time
      player.time = Math.min(root.duration, player.time + dt * player.speed)
      emitMarkers(prev, player.time)
      sample()
      completeIfDone()
      return {active: !player.ended, time: player.time, duration: root.duration}
    },
  }
}