// Optional Chrome-trace timeline for frame cpu/gpu/physics/net/wasm debugging.
// Bounded ring, nested spans, marks, and counters. No imports.

const TID = {cpu: 1, gpu: 2, physics: 3, net: 4, wasm: 5, counter: 6}

function tidOf(category) {
  return TID[category] ?? 1
}

function cloneArgs(tick, args) {
  const out = Object.create(null)
  out.tick = tick
  if (args != null && typeof args === 'object') {
    for (const key of Object.keys(args)) out[key] = args[key]
  }
  return out
}

function cloneEvent(event) {
  const copy = {...event}
  if (event.args) copy.args = {...event.args}
  return copy
}

export function createTimeline({
  capacity = 4096,
  clock = () => performance.now(),
} = {}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new RangeError('Expected a positive capacity')
  if (typeof clock !== 'function') throw new TypeError('Expected clock function')

  const ring = new Array(capacity)
  let size = 0
  let next = 0

  function push(event) {
    ring[next] = event
    next = (next + 1) % capacity
    if (size < capacity) size++
  }

  function requireLabel(value, label) {
    if (typeof value !== 'string' || !value)
      throw new TypeError('Expected non-empty ' + label)
  }

  function requireTick(tick) {
    if (!Number.isSafeInteger(tick)) throw new TypeError('Expected integer tick')
  }

  function enter(category, name, tick, args) {
    requireLabel(category, 'category')
    requireLabel(name, 'name')
    requireTick(tick)
    const start = clock()
    let closed = false
    return function end() {
      if (closed) return
      closed = true
      const endTs = clock()
      push({
        name,
        cat: category,
        ph: 'X',
        ts: start * 1000,
        dur: Math.max(0, endTs - start) * 1000,
        pid: 1,
        tid: tidOf(category),
        args: cloneArgs(tick, args),
      })
    }
  }

  function mark(category, name, tick, args) {
    requireLabel(category, 'category')
    requireLabel(name, 'name')
    requireTick(tick)
    const ts = clock() * 1000
    const counter = category === 'counter'
    const event = {
      name,
      cat: category,
      ph: counter ? 'C' : 'I',
      ts,
      pid: 1,
      tid: tidOf(category),
      args: cloneArgs(tick, args),
    }
    if (!counter) event.s = 't'
    push(event)
  }

  function exportTrace() {
    const traceEvents = new Array(size)
    const start = size < capacity ? 0 : next
    for (let i = 0; i < size; i++) {
      traceEvents[i] = cloneEvent(ring[(start + i) % capacity])
    }
    return {traceEvents}
  }

  function clear() {
    size = 0
    next = 0
  }

  return {enter, mark, exportTrace, clear}
}

export default createTimeline
