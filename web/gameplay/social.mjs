// Role assignment, daily schedule windows, and pair trust/reputation for Mauri.
// Usage:
//   assignRoles(agents, jobs)
//   scheduleAt([{id:'sleep',start:1320,end:420}], 100)
//   const r = createRelations(); r.changeTrust('a','b',0.2); r.snapshot()

const DAY = 1440
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const DEFAULT_MIN = -1
const DEFAULT_MAX = 1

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

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(label + ' must be an object')
  }
  return value
}

function copySkills(raw, label) {
  plain(raw, label)
  const out = Object.create(null)
  for (const key of Object.keys(raw)) {
    requireId(key, label + ' role')
    out[key] = finite(raw[key], label + '.' + key)
  }
  return out
}

function parseAgents(agents) {
  if (!Array.isArray(agents)) throw new TypeError('agents must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < agents.length; i++) {
    const row = plain(agents[i], 'agents[' + i + ']')
    const id = requireId(row.id, 'agents[' + i + '].id')
    if (seen.has(id)) throw new Error('duplicate agent id "' + id + '"')
    seen.add(id)
    let available = true
    if (row.available !== undefined) {
      if (typeof row.available !== 'boolean') {
        throw new TypeError('agents[' + i + '].available must be boolean')
      }
      available = row.available
    }
    out.push({ id, skills: copySkills(row.skills, 'agents[' + i + '].skills'), available })
  }
  return out
}

function parseJobs(jobs) {
  if (!Array.isArray(jobs)) throw new TypeError('jobs must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < jobs.length; i++) {
    const row = plain(jobs[i], 'jobs[' + i + ']')
    const id = requireId(row.id, 'jobs[' + i + '].id')
    if (seen.has(id)) throw new Error('duplicate job id "' + id + '"')
    seen.add(id)
    const role = requireId(row.role, 'jobs[' + i + '].role')
    const priority = row.priority === undefined ? 0 : finite(row.priority, 'jobs[' + i + '].priority')
    out.push({ id, role, priority })
  }
  return out
}

function compareJobs(a, b) {
  if (a.priority !== b.priority) return b.priority - a.priority
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Stable unique agent↔job allocation by priority then skill, ties by agent id. */
export function assignRoles(agentsInput, jobsInput) {
  const agents = parseAgents(agentsInput)
  const jobs = parseJobs(jobsInput).sort(compareJobs)
  const used = new Set()
  const assignments = []

  for (const job of jobs) {
    let best = null
    let bestScore = -Infinity
    for (const agent of agents) {
      if (!agent.available || used.has(agent.id)) continue
      if (!Object.prototype.hasOwnProperty.call(agent.skills, job.role)) continue
      const score = agent.skills[job.role]
      if (
        best === null ||
        score > bestScore ||
        (score === bestScore && agent.id < best.id)
      ) {
        best = agent
        bestScore = score
      }
    }
    if (best) {
      used.add(best.id)
      assignments.push({ agent: best.id, job: job.id })
    }
  }
  return assignments
}

function parseMinute(minute) {
  const m = finite(minute, 'minute')
  if (!Number.isInteger(m)) throw new RangeError('minute must be an integer')
  return ((m % DAY) + DAY) % DAY
}

function parseSchedule(schedule) {
  if (!Array.isArray(schedule)) throw new TypeError('schedule must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < schedule.length; i++) {
    const row = plain(schedule[i], 'schedule[' + i + ']')
    const id = requireId(row.id, 'schedule[' + i + '].id')
    if (seen.has(id)) throw new Error('duplicate schedule id "' + id + '"')
    seen.add(id)
    const start = parseMinute(row.start)
    const end = parseMinute(row.end)
    out.push({ id, start, end })
  }
  return out
}

function inWindow(minute, start, end) {
  if (start === end) return true
  if (start < end) return minute >= start && minute < end
  return minute >= start || minute < end
}

/** Entries active at minute-of-day; start > end wraps across midnight. */
export function scheduleAt(scheduleInput, minuteInput) {
  const schedule = parseSchedule(scheduleInput)
  const minute = parseMinute(minuteInput)
  const hits = []
  for (const entry of schedule) {
    if (inWindow(minute, entry.start, entry.end)) {
      hits.push({ id: entry.id, start: entry.start, end: entry.end })
    }
  }
  hits.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.start - b.start))
  return hits
}

function pairKey(a, b) {
  return a + '\0' + b
}

function clamp(value, min, max) {
  if (value < min) return min
  if (value > max) return max
  return value === 0 ? 0 : value
}

function parseBound(value, fallback, label) {
  if (value === undefined) return fallback
  return finite(value, label)
}

/** Directed pair trust/reputation store, values clamped to [min, max]. */
export function createRelations(optionsInput = {}) {
  const options = optionsInput == null ? {} : plain(optionsInput, 'options')
  let min = parseBound(options.min, DEFAULT_MIN, 'options.min')
  let max = parseBound(options.max, DEFAULT_MAX, 'options.max')
  if (min > max) throw new RangeError('options.min must be <= options.max')

  /** @type {Map<string, {from:string,to:string,trust:number,reputation:number}>} */
  const pairs = new Map()

  function edge(fromInput, toInput) {
    const from = requireId(fromInput, 'from')
    const to = requireId(toInput, 'to')
    if (from === to) throw new Error('from and to must differ')
    const key = pairKey(from, to)
    let row = pairs.get(key)
    if (!row) {
      row = { from, to, trust: 0, reputation: 0 }
      pairs.set(key, row)
    }
    return row
  }

  function read(fromInput, toInput, field) {
    const from = requireId(fromInput, 'from')
    const to = requireId(toInput, 'to')
    if (from === to) throw new Error('from and to must differ')
    const row = pairs.get(pairKey(from, to))
    return row ? row[field] : 0
  }

  function change(fromInput, toInput, amountInput, field) {
    const amount = finite(amountInput, 'amount')
    const row = edge(fromInput, toInput)
    row[field] = clamp(row[field] + amount, min, max)
    return row[field]
  }

  return {
    changeTrust(from, to, amount) {
      return change(from, to, amount, 'trust')
    },
    changeReputation(from, to, amount) {
      return change(from, to, amount, 'reputation')
    },
    trust(from, to) {
      return read(from, to, 'trust')
    },
    reputation(from, to) {
      return read(from, to, 'reputation')
    },
    snapshot() {
      const entries = []
      for (const row of pairs.values()) {
        if (row.trust === 0 && row.reputation === 0) continue
        entries.push({
          from: row.from,
          to: row.to,
          trust: row.trust === 0 ? 0 : row.trust,
          reputation: row.reputation === 0 ? 0 : row.reputation,
        })
      }
      entries.sort((a, b) => {
        if (a.from !== b.from) return a.from < b.from ? -1 : 1
        return a.to < b.to ? -1 : a.to > b.to ? 1 : 0
      })
      return {
        min: min === 0 ? 0 : min,
        max: max === 0 ? 0 : max,
        entries,
      }
    },
    restore(snapshot) {
      const snap = plain(snapshot, 'snapshot')
      const nextMin = finite(snap.min, 'snapshot.min')
      const nextMax = finite(snap.max, 'snapshot.max')
      if (nextMin > nextMax) throw new RangeError('snapshot.min must be <= snapshot.max')
      if (!Array.isArray(snap.entries)) throw new TypeError('snapshot.entries must be an array')
      const next = new Map()
      for (let i = 0; i < snap.entries.length; i++) {
        const raw = plain(snap.entries[i], 'snapshot.entries[' + i + ']')
        const from = requireId(raw.from, 'snapshot.entries[' + i + '].from')
        const to = requireId(raw.to, 'snapshot.entries[' + i + '].to')
        if (from === to) throw new Error('snapshot pair from and to must differ')
        const key = pairKey(from, to)
        if (next.has(key)) throw new Error('duplicate snapshot pair "' + from + '" -> "' + to + '"')
        next.set(key, {
          from,
          to,
          trust: clamp(finite(raw.trust, 'snapshot.entries[' + i + '].trust'), nextMin, nextMax),
          reputation: clamp(
            finite(raw.reputation, 'snapshot.entries[' + i + '].reputation'),
            nextMin,
            nextMax,
          ),
        })
      }
      min = nextMin
      max = nextMax
      pairs.clear()
      for (const [key, row] of next) pairs.set(key, row)
    },
  }
}

export default { assignRoles, scheduleAt, createRelations }
