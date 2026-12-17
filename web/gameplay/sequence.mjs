// Camera/audio cinematic track for Mauri 2D/3D. No imports.
// Usage:
//   const s = createSequence({
//     keys: [{time:0,position:[0,0],zoom:1,gain:1},{time:2,position:[10,0],zoom:2,gain:0}],
//     events: [{time:1,id:'cut'}],
//   })
//   s.seek(0.5)           // sample only
//   s.advance(1)          // {position,zoom,gain,events:['cut']}
//   s.cancel()            // initial pose; no further events

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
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
  return v
}

function keyName(id, label) {
  if (typeof id !== 'string' || id === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  return id
}

function copyPosition(raw, label, dim) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 3) {
    throw new TypeError(label + ' position must be length 2 or 3')
  }
  if (dim !== undefined && raw.length !== dim) {
    throw new RangeError(label + ' position dimension mismatch')
  }
  const out = new Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = finite(raw[i], label + '.position[' + i + ']')
  return out
}

function copyKey(raw, label, dim) {
  plain(raw, label)
  return {
    time: finiteNonNeg(raw.time, label + '.time'),
    position: copyPosition(raw.position, label, dim),
    zoom: finite(raw.zoom, label + '.zoom'),
    gain: finite(raw.gain, label + '.gain'),
  }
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

function parseEvents(list) {
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new TypeError('events must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < list.length; i++) {
    plain(list[i], 'events[' + i + ']')
    const id = keyName(list[i].id, 'events[' + i + '].id')
    if (seen.has(id)) throw new RangeError('duplicate event id "' + id + '"')
    seen.add(id)
    out.push({time: finiteNonNeg(list[i].time, 'events[' + i + '].time'), id})
  }
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1]
    const b = out[i]
    if (b.time < a.time || (b.time === a.time && b.id < a.id)) {
      throw new RangeError('events must be sorted by time then id')
    }
  }
  return out
}

function lerp(a, b, t) {
  const v = a + (b - a) * t
  return v === 0 ? 0 : v
}

function sampleAt(keys, time) {
  const first = keys[0]
  const last = keys[keys.length - 1]
  if (time <= first.time) {
    return {
      position: first.position.slice(),
      zoom: first.zoom,
      gain: first.gain,
    }
  }
  if (time >= last.time) {
    return {
      position: last.position.slice(),
      zoom: last.zoom,
      gain: last.gain,
    }
  }
  let i = 1
  while (i < keys.length && keys[i].time < time) i++
  const a = keys[i - 1]
  const b = keys[i]
  const t = (time - a.time) / (b.time - a.time)
  const position = new Array(a.position.length)
  for (let d = 0; d < a.position.length; d++) {
    position[d] = lerp(a.position[d], b.position[d], t)
  }
  return {
    position,
    zoom: lerp(a.zoom, b.zoom, t),
    gain: lerp(a.gain, b.gain, t),
  }
}

export function createSequence(input) {
  const opts = plain(input, 'options')
  const keys = parseKeys(opts.keys)
  const events = parseEvents(opts.events)
  const start = keys[0].time
  let time = start
  let cancelled = false
  const fired = new Set()

  function seek(at) {
    time = finiteNonNeg(at, 'time')
    return sampleAt(keys, time)
  }

  function advance(dt) {
    const step = finiteNonNeg(dt, 'dt')
    if (cancelled) {
      const pose = sampleAt(keys, start)
      pose.events = []
      return pose
    }
    const from = time
    const to = from + step
    time = to
    const pose = sampleAt(keys, time)
    const due = []
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]
      if (fired.has(ev.id)) continue
      if (ev.time < from || ev.time > to) continue
      fired.add(ev.id)
      due.push(ev.id)
    }
    pose.events = due
    return pose
  }

  function cancel() {
    cancelled = true
    time = start
    return sampleAt(keys, start)
  }

  return {seek, advance, cancel}
}

export default createSequence
