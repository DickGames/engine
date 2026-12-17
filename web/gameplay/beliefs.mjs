// Confidence-based shareable NPC knowledge for Mauri 2D/3D. No imports.
// Usage:
//   const b = createBeliefs({ ttl: 100 })
//   b.report({ id:'wolf', subject:'wolf', position:[1,2], confidence:1, at:0, source:'self', faction:'town' })
//   b.hear([{ id:'wolf', subject:'wolf', position:[3,4], confidence:0.8, at:5, source:'scout', faction:'town' }])
//   b.setTrust('scout', 0.9); b.setThreat('wolf', 0.7); b.recall(10); b.share(10)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be an object')
  }
  return value
}

function requireId(value, label) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(label + ' must be a non-empty string')
  }
  if (UNSAFE.has(value)) throw new Error(label + ' has unsafe id "' + value + '"')
  return value
}

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError(label + ' must be finite')
  }
  return n === 0 ? 0 : n
}

function unit(n, label) {
  const v = finite(n, label)
  if (v < 0 || v > 1) throw new RangeError(label + ' must be in [0, 1]')
  return v === 0 ? 0 : v
}

function clamp01(n) {
  if (n <= 0) return 0
  if (n >= 1) return 1
  return n
}

function nonNeg(n, label) {
  const v = finite(n, label)
  if (v < 0) throw new RangeError(label + ' must be >= 0')
  return v === 0 ? 0 : v
}

function copyPos(raw, label) {
  if (!Array.isArray(raw) || (raw.length !== 2 && raw.length !== 3)) {
    throw new TypeError(label + ' must be [x,y] or [x,y,z]')
  }
  const out = new Array(raw.length)
  for (let i = 0; i < raw.length; i++) out[i] = finite(raw[i], label + '[' + i + ']')
  return out
}

function bool(value, label, fallback) {
  if (value === undefined) return fallback
  if (typeof value !== 'boolean') throw new TypeError(label + ' must be boolean')
  return value
}

function parseEntry(raw, label) {
  const row = plain(raw, label)
  const entry = {
    id: requireId(row.id, label + '.id'),
    subject: requireId(row.subject, label + '.subject'),
    position: copyPos(row.position, label + '.position'),
    confidence: unit(row.confidence, label + '.confidence'),
    at: finite(row.at, label + '.at'),
    source: requireId(row.source, label + '.source'),
    faction: requireId(row.faction, label + '.faction'),
    persistent: bool(row.persistent, label + '.persistent', false),
    private: bool(row.private, label + '.private', false),
  }
  return entry
}

function cloneEntry(e) {
  return {
    id: e.id,
    subject: e.subject,
    position: e.position.slice(),
    confidence: e.confidence === 0 ? 0 : e.confidence,
    at: e.at === 0 ? 0 : e.at,
    source: e.source,
    faction: e.faction,
    persistent: e.persistent === true,
    private: e.private === true,
  }
}

function viewEntry(e, confidence) {
  return {
    id: e.id,
    subject: e.subject,
    position: e.position.slice(),
    confidence: confidence === 0 ? 0 : confidence,
    at: e.at === 0 ? 0 : e.at,
    source: e.source,
    faction: e.faction,
    persistent: e.persistent === true,
    private: e.private === true,
  }
}

/** Newer at wins; same at prefers higher confidence, then smaller source, then subject. */
function preferIncoming(prev, next) {
  if (next.at !== prev.at) return next.at > prev.at
  if (next.confidence !== prev.confidence) return next.confidence > prev.confidence
  if (next.source !== prev.source) return next.source < prev.source
  if (next.subject !== prev.subject) return next.subject < prev.subject
  return false
}

function compareViews(a, b) {
  if (a.confidence !== b.confidence) return b.confidence - a.confidence
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  if (a.subject !== b.subject) return a.subject < b.subject ? -1 : 1
  if (a.source !== b.source) return a.source < b.source ? -1 : 1
  return 0
}

function faded(peak, at, now, ttl, persistent) {
  if (persistent) return peak
  if (ttl <= 0) return -1
  const age = now - at
  if (age >= ttl) return -1
  if (age <= 0) return peak
  const c = peak * (1 - age / ttl)
  if (c <= 0) return 0
  return c > 1 ? 1 : c
}

function parseScoreMap(raw, label) {
  if (raw === undefined) return new Map()
  plain(raw, label)
  const out = new Map()
  for (const key of Object.keys(raw)) {
    out.set(requireId(key, label + ' key'), unit(raw[key], label + '.' + key))
  }
  return out
}

function dumpScores(map) {
  const out = {}
  const keys = [...map.keys()].sort()
  for (const k of keys) {
    const v = map.get(k)
    out[k] = v === 0 ? 0 : v
  }
  return out
}

/**
 * Deterministic belief store: timestamped merge, TTL / persistent memory,
 * trust-weighted gossip, threat scores, and private-filtered sharing.
 */
export function createBeliefs(optionsInput) {
  const options = optionsInput == null ? {} : plain(optionsInput, 'options')
  let ttl = options.ttl === undefined ? 60 : nonNeg(options.ttl, 'options.ttl')
  let trustFloor =
    options.trustFloor === undefined ? 0 : unit(options.trustFloor, 'options.trustFloor')

  /** @type {Map<string, ReturnType<typeof cloneEntry>>} */
  const beliefs = new Map()
  /** @type {Map<string, number>} */
  const trusts = new Map()
  /** @type {Map<string, number>} */
  const threats = new Map()

  function trustOf(source) {
    return trusts.has(source) ? trusts.get(source) : 1
  }

  function put(entry) {
    beliefs.set(entry.id, cloneEntry(entry))
  }

  function listAt(now, publicOnly, filter) {
    const t = finite(now, 'now')
    const faction = filter && filter.faction !== undefined
      ? requireId(filter.faction, 'filter.faction')
      : null
    const minConfidence = filter && filter.minConfidence !== undefined
      ? unit(filter.minConfidence, 'filter.minConfidence')
      : 0
    const rows = []
    for (const [key, row] of beliefs) {
      const conf = faded(row.confidence, row.at, t, ttl, row.persistent)
      if (conf < 0) {
        beliefs.delete(key)
        continue
      }
      if (publicOnly && row.private) continue
      if (faction !== null && row.faction !== faction) continue
      if (conf < minConfidence) continue
      rows.push(viewEntry(row, conf))
    }
    rows.sort(compareViews)
    return rows
  }

  return {
    report(raw) {
      const entry = parseEntry(raw, 'report')
      const prev = beliefs.get(entry.id)
      if (prev && !preferIncoming(prev, entry)) {
        return { accepted: false, reason: 'stale', belief: cloneEntry(prev) }
      }
      put(entry)
      return { accepted: true, reason: null, belief: cloneEntry(entry) }
    },

    hear(reportsInput) {
      if (!Array.isArray(reportsInput)) throw new TypeError('reports must be an array')
      const accepted = []
      const rejected = []
      for (let i = 0; i < reportsInput.length; i++) {
        const entry = parseEntry(reportsInput[i], 'reports[' + i + ']')
        const trust = trustOf(entry.source)
        if (trust < trustFloor) {
          rejected.push({ id: entry.id, reason: 'trust', source: entry.source })
          continue
        }
        const scaled = {
          ...entry,
          confidence: clamp01(entry.confidence * trust),
          private: false,
        }
        const prev = beliefs.get(scaled.id)
        if (prev && !preferIncoming(prev, scaled)) {
          rejected.push({ id: scaled.id, reason: 'stale', source: scaled.source })
          continue
        }
        put(scaled)
        accepted.push(cloneEntry(scaled))
      }
      accepted.sort(compareViews)
      rejected.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.source < b.source ? -1 : a.source > b.source ? 1 : 0))
      return { accepted, rejected }
    },

    recall(now) {
      return listAt(now, false, null)
    },

    share(now, filterInput) {
      const filter = filterInput == null ? null : plain(filterInput, 'filter')
      return listAt(now, true, filter)
    },

    trust(source) {
      return trustOf(requireId(source, 'source'))
    },

    setTrust(source, value) {
      const id = requireId(source, 'source')
      const v = unit(value, 'trust')
      trusts.set(id, v)
      return v
    },

    threat(subject) {
      const id = requireId(subject, 'subject')
      return threats.has(id) ? threats.get(id) : 0
    },

    setThreat(subject, value) {
      const id = requireId(subject, 'subject')
      const v = unit(value, 'threat')
      threats.set(id, v)
      return v
    },

    snapshot() {
      const entries = []
      for (const row of beliefs.values()) entries.push(cloneEntry(row))
      entries.sort(compareViews)
      return {
        ttl: ttl === 0 ? 0 : ttl,
        trustFloor: trustFloor === 0 ? 0 : trustFloor,
        entries,
        trust: dumpScores(trusts),
        threat: dumpScores(threats),
      }
    },

    restore(snapshot) {
      const snap = plain(snapshot, 'snapshot')
      const nextTtl = nonNeg(snap.ttl, 'snapshot.ttl')
      const nextFloor = unit(snap.trustFloor, 'snapshot.trustFloor')
      if (!Array.isArray(snap.entries)) throw new TypeError('snapshot.entries must be an array')
      const nextBeliefs = new Map()
      for (let i = 0; i < snap.entries.length; i++) {
        const e = parseEntry(snap.entries[i], 'snapshot.entries[' + i + ']')
        if (nextBeliefs.has(e.id)) {
          throw new Error('duplicate snapshot belief id "' + e.id + '"')
        }
        nextBeliefs.set(e.id, e)
      }
      const nextTrust = parseScoreMap(snap.trust, 'snapshot.trust')
      const nextThreat = parseScoreMap(snap.threat, 'snapshot.threat')
      ttl = nextTtl
      trustFloor = nextFloor
      beliefs.clear()
      for (const [k, v] of nextBeliefs) beliefs.set(k, v)
      trusts.clear()
      for (const [k, v] of nextTrust) trusts.set(k, v)
      threats.clear()
      for (const [k, v] of nextThreat) threats.set(k, v)
    },
  }
}

const beliefs = { createBeliefs }
export default beliefs
