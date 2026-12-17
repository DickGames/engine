// Timeline director for camera paths, mixer buses, subtitles, once markers.
// No imports. Outputs adapter-ready samples.
// Usage:
//   const d = createDirection({
//     controls: true,
//     camera: { mode: 'group', position: [0, 0], zoom: 1 },
//     gains: { music: 1, dialogue: 1, sfx: 1 },
//   })
//   d.play({
//     id: 'intro',
//     keys: [
//       { time: 0, mode: 'cut', position: [0, 0], zoom: 1 },
//       { time: 2, mode: 'vehicle', position: [10, 0], zoom: 1.2, target: 'truck' },
//       { time: 5, mode: 'group', position: [4, 2], zoom: 0.9 },
//     ],
//     ducks: [{ time: 1, until: 3, bus: 'music', gain: 0.2 }],
//     subtitles: [{ time: 0.5, until: 2.5, id: 'hi', text: 'Hello' }],
//     markers: [{ time: 2, id: 'door' }],
//   })
//   d.seek(1); d.advance(1); d.pause(); d.resume(); d.interrupt()
//   d.snapshot(); d.restore(snap)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const MODES = new Set(['vehicle', 'group', 'cut'])
const BUSES = new Set(['music', 'dialogue', 'sfx'])

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(id, label) {
  if (typeof id !== 'string' || id === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  if (UNSAFE.has(id)) throw new Error('Unsafe ' + label + ' "' + id + '"')
  return id
}

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError('Expected finite ' + label)
  }
  return n === 0 ? 0 : n
}

function finiteNonNeg(n, label) {
  const v = finite(n, label)
  if (v < 0) throw new RangeError('Expected non-negative ' + label)
  return v === 0 ? 0 : v
}

function unitGain(n, label) {
  const v = finite(n, label)
  if (v < 0) throw new RangeError('Expected non-negative ' + label)
  return v === 0 ? 0 : v
}

function modeName(raw, label) {
  const m = keyName(raw, label)
  if (!MODES.has(m)) throw new RangeError(label + ' must be vehicle, group, or cut')
  return m
}

function busName(raw, label) {
  const b = keyName(raw, label)
  if (!BUSES.has(b)) throw new RangeError(label + ' must be music, dialogue, or sfx')
  return b
}

function copyPos(raw, label, dim) {
  if (!Array.isArray(raw) || (raw.length !== 2 && raw.length !== 3)) {
    throw new TypeError(label + ' must be length 2 or 3')
  }
  if (dim !== undefined && raw.length !== dim) {
    throw new RangeError(label + ' dimension mismatch')
  }
  const out = new Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = finite(raw[i], label + '[' + i + ']')
  return out
}

function copyCamera(raw, label, dim) {
  plain(raw, label)
  const mode = modeName(raw.mode, label + '.mode')
  const position = copyPos(raw.position, label + '.position', dim)
  const camera = {
    mode,
    position,
    zoom: finite(raw.zoom === undefined ? 1 : raw.zoom, label + '.zoom'),
  }
  if (raw.target !== undefined) camera.target = keyName(raw.target, label + '.target')
  return camera
}

function copyGains(raw, label) {
  plain(raw, label)
  return {
    music: unitGain(raw.music, label + '.music'),
    dialogue: unitGain(raw.dialogue, label + '.dialogue'),
    sfx: unitGain(raw.sfx, label + '.sfx'),
  }
}

function cloneCamera(cam) {
  const out = {mode: cam.mode, position: cam.position.slice(), zoom: cam.zoom}
  if (cam.target !== undefined) out.target = cam.target
  return out
}

function cloneGains(g) {
  return {music: g.music, dialogue: g.dialogue, sfx: g.sfx}
}

function copyKey(raw, label, dim) {
  plain(raw, label)
  const key = {
    time: finiteNonNeg(raw.time, label + '.time'),
    mode: modeName(raw.mode, label + '.mode'),
    position: copyPos(raw.position, label + '.position', dim),
    zoom: finite(raw.zoom === undefined ? 1 : raw.zoom, label + '.zoom'),
  }
  if (raw.target !== undefined) key.target = keyName(raw.target, label + '.target')
  return key
}

function parseKeys(list) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new TypeError('keys must be a non-empty array')
  }
  const first = copyKey(list[0], 'keys[0]')
  const keys = [first]
  const dim = first.position.length
  for (let i = 1; i < list.length; i++) {
    const key = copyKey(list[i], 'keys[' + i + ']', dim)
    if (key.time <= keys[i - 1].time) {
      throw new RangeError('keys must be strictly sorted by time')
    }
    keys.push(key)
  }
  return keys
}

function parseDucks(list) {
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new TypeError('ducks must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < list.length; i++) {
    plain(list[i], 'ducks[' + i + ']')
    const bus = busName(list[i].bus, 'ducks[' + i + '].bus')
    const time = finiteNonNeg(list[i].time, 'ducks[' + i + '].time')
    const until = finiteNonNeg(list[i].until, 'ducks[' + i + '].until')
    if (!(until > time)) throw new RangeError('ducks[' + i + '].until must be > time')
    const gain = unitGain(list[i].gain, 'ducks[' + i + '].gain')
    const id = bus + '@' + time + '-' + until
    if (seen.has(id)) throw new RangeError('duplicate duck "' + id + '"')
    seen.add(id)
    out.push({time, until, bus, gain})
  }
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1]
    const b = out[i]
    if (
      b.time < a.time ||
      (b.time === a.time && b.until < a.until) ||
      (b.time === a.time && b.until === a.until && b.bus < a.bus)
    ) {
      throw new RangeError('ducks must be sorted by time, until, bus')
    }
  }
  return out
}

function parseSubtitles(list) {
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new TypeError('subtitles must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < list.length; i++) {
    plain(list[i], 'subtitles[' + i + ']')
    const id = keyName(list[i].id, 'subtitles[' + i + '].id')
    if (seen.has(id)) throw new RangeError('duplicate subtitle id "' + id + '"')
    seen.add(id)
    if (typeof list[i].text !== 'string') {
      throw new TypeError('subtitles[' + i + '].text must be a string')
    }
    const time = finiteNonNeg(list[i].time, 'subtitles[' + i + '].time')
    const until = finiteNonNeg(list[i].until, 'subtitles[' + i + '].until')
    if (!(until > time)) throw new RangeError('subtitles[' + i + '].until must be > time')
    out.push({time, until, id, text: list[i].text})
  }
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1]
    const b = out[i]
    if (b.time < a.time || (b.time === a.time && b.id < a.id)) {
      throw new RangeError('subtitles must be sorted by time then id')
    }
  }
  return out
}

function parseMarkers(list) {
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new TypeError('markers must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < list.length; i++) {
    plain(list[i], 'markers[' + i + ']')
    const id = keyName(list[i].id, 'markers[' + i + '].id')
    if (seen.has(id)) throw new RangeError('duplicate marker id "' + id + '"')
    seen.add(id)
    out.push({time: finiteNonNeg(list[i].time, 'markers[' + i + '].time'), id})
  }
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1]
    const b = out[i]
    if (b.time < a.time || (b.time === a.time && b.id < a.id)) {
      throw new RangeError('markers must be sorted by time then id')
    }
  }
  return out
}

function parseShot(raw) {
  plain(raw, 'shot')
  const id = keyName(raw.id, 'shot.id')
  const keys = parseKeys(raw.keys)
  const ducks = parseDucks(raw.ducks)
  const subtitles = parseSubtitles(raw.subtitles)
  const markers = parseMarkers(raw.markers)
  return {id, keys, ducks, subtitles, markers, end: keys[keys.length - 1].time}
}

function lerp(a, b, t) {
  const v = a + (b - a) * t
  return v === 0 ? 0 : v
}

function hardSegment(a, b) {
  return a.mode === 'cut' || b.mode === 'cut'
}

function sampleCamera(keys, time) {
  const first = keys[0]
  const last = keys[keys.length - 1]
  if (time <= first.time) return cloneCamera(first)
  if (time >= last.time) return cloneCamera(last)
  let i = 1
  while (i < keys.length && keys[i].time < time) i++
  const a = keys[i - 1]
  const b = keys[i]
  if (hardSegment(a, b)) {
    return time < b.time ? cloneCamera(a) : cloneCamera(b)
  }
  const t = (time - a.time) / (b.time - a.time)
  const position = new Array(a.position.length)
  for (let d = 0; d < a.position.length; d++) {
    position[d] = lerp(a.position[d], b.position[d], t)
  }
  const out = {
    mode: a.mode,
    position,
    zoom: lerp(a.zoom, b.zoom, t),
  }
  if (a.target !== undefined) out.target = a.target
  return out
}

function applyDucks(base, ducks, time) {
  const gains = cloneGains(base)
  for (let i = 0; i < ducks.length; i++) {
    const d = ducks[i]
    if (time < d.time || time >= d.until) continue
    if (d.gain < gains[d.bus]) gains[d.bus] = d.gain
  }
  return gains
}

function activeSubtitles(subs, time) {
  const out = []
  for (let i = 0; i < subs.length; i++) {
    const s = subs[i]
    if (time >= s.time && time < s.until) out.push({id: s.id, text: s.text})
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return out
}

function cloneKey(k) {
  const out = {
    time: k.time,
    mode: k.mode,
    position: k.position.slice(),
    zoom: k.zoom,
  }
  if (k.target !== undefined) out.target = k.target
  return out
}

function cloneDuck(d) {
  return {time: d.time, until: d.until, bus: d.bus, gain: d.gain}
}

function cloneSub(s) {
  return {time: s.time, until: s.until, id: s.id, text: s.text}
}

function cloneMarker(m) {
  return {time: m.time, id: m.id}
}

function cloneShotFull(shot) {
  return {
    id: shot.id,
    keys: shot.keys.map(cloneKey),
    ducks: shot.ducks.map(cloneDuck),
    subtitles: shot.subtitles.map(cloneSub),
    markers: shot.markers.map(cloneMarker),
    end: shot.end,
  }
}

function statusOf(shot, paused, time) {
  if (!shot) return 'idle'
  if (paused) return 'paused'
  if (time >= shot.end) return 'done'
  return 'playing'
}

export function createDirection(input) {
  const opts = input === undefined ? {} : plain(input, 'options')
  let controls = opts.controls === undefined ? true : !!opts.controls
  let camera =
    opts.camera === undefined
      ? {mode: 'group', position: [0, 0], zoom: 1}
      : copyCamera(opts.camera, 'camera')
  let gains =
    opts.gains === undefined
      ? {music: 1, dialogue: 1, sfx: 1}
      : copyGains(opts.gains, 'gains')

  let preShot = null
  let shot = null
  let time = 0
  let paused = false
  let fired = new Set()

  function sampleBody(includeMarkers) {
    if (!shot) {
      return {
        time,
        status: 'idle',
        controls,
        camera: cloneCamera(camera),
        gains: cloneGains(gains),
        subtitles: [],
        markers: [],
      }
    }
    const cam = sampleCamera(shot.keys, time)
    const out = {
      time,
      status: statusOf(shot, paused, time),
      controls: false,
      camera: cam,
      gains: applyDucks(preShot.gains, shot.ducks, time),
      subtitles: activeSubtitles(shot.subtitles, time),
      markers: Array.isArray(includeMarkers) ? includeMarkers.slice() : [],
    }
    return out
  }

  function play(raw) {
    if (shot) throw new RangeError('shot already active; interrupt first')
    const next = parseShot(raw)
    preShot = {
      controls,
      camera: cloneCamera(camera),
      gains: cloneGains(gains),
    }
    shot = next
    time = next.keys[0].time
    paused = false
    fired = new Set()
    return sampleBody([])
  }

  function seek(at) {
    const t = finiteNonNeg(at, 'time')
    if (!shot) {
      time = t
      return sampleBody([])
    }
    time = t
    return sampleBody([])
  }

  function advance(dt) {
    const step = finiteNonNeg(dt, 'dt')
    if (!shot) {
      time = finite(time + step, 'time')
      return sampleBody([])
    }
    if (paused) return sampleBody([])
    const from = time
    const to = from + step
    time = to
    const due = []
    for (let i = 0; i < shot.markers.length; i++) {
      const m = shot.markers[i]
      if (fired.has(m.id)) continue
      if (m.time < from || m.time > to) continue
      fired.add(m.id)
      due.push(m.id)
    }
    return sampleBody(due)
  }

  function pause() {
    if (!shot) throw new RangeError('no active shot')
    if (statusOf(shot, paused, time) === 'done') throw new RangeError('shot already done')
    paused = true
    return sampleBody([])
  }

  function resume() {
    if (!shot) throw new RangeError('no active shot')
    if (!paused) throw new RangeError('shot is not paused')
    paused = false
    return sampleBody([])
  }

  function interrupt() {
    if (!shot || !preShot) throw new RangeError('no active shot')
    controls = preShot.controls
    camera = cloneCamera(preShot.camera)
    gains = cloneGains(preShot.gains)
    shot = null
    preShot = null
    paused = false
    fired = new Set()
    time = 0
    return sampleBody([])
  }

  function setControls(value) {
    if (shot) throw new RangeError('cannot set controls during shot')
    controls = !!value
    return sampleBody([])
  }

  function setCamera(raw) {
    if (shot) throw new RangeError('cannot set camera during shot')
    camera = copyCamera(raw, 'camera')
    return sampleBody([])
  }

  function setGains(raw) {
    if (shot) throw new RangeError('cannot set gains during shot')
    gains = copyGains(raw, 'gains')
    return sampleBody([])
  }

  function snapshot() {
    const snap = {
      version: 1,
      time,
      paused,
      controls,
      camera: cloneCamera(camera),
      gains: cloneGains(gains),
      fired: [...fired].sort(),
      shot: null,
      preShot: null,
    }
    if (shot) {
      snap.shot = cloneShotFull(shot)
      snap.preShot = {
        controls: preShot.controls,
        camera: cloneCamera(preShot.camera),
        gains: cloneGains(preShot.gains),
      }
    }
    return snap
  }

  function restore(snapInput) {
    const snap = plain(snapInput, 'snapshot')
    if (snap.version !== 1) throw new RangeError('Unsupported snapshot version')
    const nextTime = finiteNonNeg(snap.time, 'snapshot.time')
    if (typeof snap.paused !== 'boolean') throw new TypeError('snapshot.paused must be boolean')
    if (typeof snap.controls !== 'boolean') throw new TypeError('snapshot.controls must be boolean')
    const nextCamera = copyCamera(snap.camera, 'snapshot.camera')
    const nextGains = copyGains(snap.gains, 'snapshot.gains')
    if (!Array.isArray(snap.fired)) throw new TypeError('snapshot.fired must be an array')
    const nextFired = new Set()
    let prevFire = ''
    for (let i = 0; i < snap.fired.length; i++) {
      const id = keyName(snap.fired[i], 'snapshot.fired[' + i + ']')
      if (id < prevFire) throw new RangeError('snapshot.fired must be sorted')
      if (nextFired.has(id)) throw new RangeError('duplicate fired id "' + id + '"')
      nextFired.add(id)
      prevFire = id
    }

    let nextShot = null
    let nextPre = null
    if (snap.shot != null) {
      nextShot = parseShot(snap.shot)
      if (snap.preShot == null) throw new TypeError('snapshot.preShot required with shot')
      plain(snap.preShot, 'snapshot.preShot')
      if (typeof snap.preShot.controls !== 'boolean') {
        throw new TypeError('snapshot.preShot.controls must be boolean')
      }
      nextPre = {
        controls: snap.preShot.controls,
        camera: copyCamera(snap.preShot.camera, 'snapshot.preShot.camera'),
        gains: copyGains(snap.preShot.gains, 'snapshot.preShot.gains'),
      }
      for (const id of nextFired) {
        if (!nextShot.markers.some((m) => m.id === id)) {
          throw new RangeError('snapshot.fired unknown marker "' + id + '"')
        }
      }
      if (snap.paused && nextTime >= nextShot.end) {
        throw new RangeError('paused snapshot cannot be past shot end')
      }
    } else if (snap.preShot != null) {
      throw new TypeError('snapshot.preShot requires shot')
    } else if (snap.paused) {
      throw new RangeError('idle snapshot cannot be paused')
    } else if (nextFired.size > 0) {
      throw new RangeError('idle snapshot cannot have fired markers')
    }

    time = nextTime
    paused = snap.paused
    controls = snap.controls
    camera = nextCamera
    gains = nextGains
    fired = nextFired
    shot = nextShot
    preShot = nextPre
    return snapshot()
  }

  return {
    play,
    seek,
    advance,
    pause,
    resume,
    interrupt,
    setControls,
    setCamera,
    setGains,
    sample() {
      return sampleBody([])
    },
    snapshot,
    restore,
  }
}

export default createDirection
