// Deferred topic bus: emit queues JSON payloads; flush delivers by priority then
// insertion. Nested emit waits for the next flush. Usage:
//   const s = createSignals()
//   const off = s.subscribe('hit', 'player', (p) => {}, {priority: 1})
//   s.emit('hit', {x: 1}); s.flush(); off()

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function cloneJson(value, label = 'value', seen = new Set()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(label + ' must be finite JSON')
    return value === 0 ? 0 : value
  }
  if (typeof value !== 'object') throw new TypeError(label + ' must be JSON')
  if (seen.has(value)) throw new TypeError(label + ' has a cycle')
  seen.add(value)
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) out[i] = cloneJson(value[i], label + '[' + i + ']', seen)
    seen.delete(value)
    return out
  }
  if (!isPlainObject(value)) throw new TypeError(label + ' must be a plain object')
  const out = {}
  for (const key of Object.keys(value)) {
    if (UNSAFE.has(key)) throw new TypeError(label + ' has unsafe key "' + key + '"')
    out[key] = cloneJson(value[key], label + '.' + key, seen)
  }
  seen.delete(value)
  return out
}

function requireTopic(topic) {
  if (typeof topic !== 'string' || topic === '') throw new TypeError('Expected non-empty topic')
  return topic
}

function requireOwner(owner) {
  if (typeof owner !== 'string' || owner === '') throw new TypeError('Expected non-empty owner')
  return owner
}

function compareSubs(a, b) {
  return b.priority - a.priority || a.seq - b.seq
}

export function createSignals() {
  const byTopic = new Map()
  let pending = []
  let seq = 0
  let flushing = false
  let diagnostics = []

  function listFor(topic) {
    let list = byTopic.get(topic)
    if (!list) {
      list = []
      byTopic.set(topic, list)
    }
    return list
  }

  function dropSub(sub) {
    if (sub.dead) return
    sub.dead = true
    const list = byTopic.get(sub.topic)
    if (!list) return
    const i = list.indexOf(sub)
    if (i !== -1) list.splice(i, 1)
    if (list.length === 0) byTopic.delete(sub.topic)
  }

  function deliver(topic, payload) {
    const list = byTopic.get(topic)
    if (!list || list.length === 0) return
    const ordered = list.slice().sort(compareSubs)
    for (const sub of ordered) {
      if (sub.dead) continue
      try {
        sub.fn(cloneJson(payload, 'payload'))
      } catch (error) {
        diagnostics.push({
          topic,
          owner: sub.owner,
          message: error instanceof Error ? error.message : String(error),
        })
      }
      if (sub.once) dropSub(sub)
    }
  }

  return {
    subscribe(topic, owner, fn, options = {}) {
      requireTopic(topic)
      requireOwner(owner)
      if (typeof fn !== 'function') throw new TypeError('Expected function')
      if (options == null || typeof options !== 'object' || Array.isArray(options)) {
        throw new TypeError('Expected options object')
      }
      const once = options.once === undefined ? false : options.once
      if (typeof once !== 'boolean') throw new TypeError('Expected boolean once')
      const priority = options.priority === undefined ? 0 : options.priority
      if (typeof priority !== 'number' || !Number.isFinite(priority)) {
        throw new TypeError('Expected finite priority')
      }
      const sub = {
        topic,
        owner,
        fn,
        once,
        priority: priority === 0 ? 0 : priority,
        seq: seq++,
        dead: false,
      }
      listFor(topic).push(sub)
      return function unsubscribe() {
        dropSub(sub)
      }
    },

    emit(topic, payload) {
      requireTopic(topic)
      pending.push({topic, payload: cloneJson(payload, 'payload')})
    },

    flush() {
      if (flushing) throw new Error('Signals flush reentry')
      flushing = true
      diagnostics = []
      const batch = pending
      pending = []
      try {
        for (const item of batch) deliver(item.topic, item.payload)
      } finally {
        flushing = false
      }
      return diagnostics.map((d) => ({topic: d.topic, owner: d.owner, message: d.message}))
    },

    removeOwner(owner) {
      requireOwner(owner)
      const doomed = []
      for (const list of byTopic.values()) {
        for (const sub of list) {
          if (sub.owner === owner) doomed.push(sub)
        }
      }
      for (const sub of doomed) dropSub(sub)
    },

    inspect() {
      const live = []
      for (const list of byTopic.values()) {
        for (const sub of list) {
          if (!sub.dead) live.push(sub)
        }
      }
      live.sort((a, b) => {
        if (a.topic !== b.topic) return a.topic < b.topic ? -1 : 1
        return compareSubs(a, b)
      })
      return {
        flushing,
        pending: pending.map((item) => ({
          topic: item.topic,
          payload: cloneJson(item.payload, 'payload'),
        })),
        subscribers: live.map((sub) => ({
          topic: sub.topic,
          owner: sub.owner,
          once: sub.once,
          priority: sub.priority,
        })),
        diagnostics: diagnostics.map((d) => ({
          topic: d.topic,
          owner: d.owner,
          message: d.message,
        })),
      }
    },
  }
}

export default createSignals
