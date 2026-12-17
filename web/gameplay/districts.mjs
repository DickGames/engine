// Pure persistent district ownership + offline workshops for Mauri. No imports.
// Usage:
//   const d = createDistricts({time:0, active:'dock'})
//   d.spawn({id:'forge', region:'dock', owner:'a', stock:{ore:4}})
//   d.schedule({id:'job', entity:'forge', from:'ore', to:'bar', rate:1, total:10})
//   d.handoff('forge', {revision:0, region:'yard', owner:'b'})
//   d.enter('yard'); d.advanceTo(4); d.get('forge'); d.snapshot()

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const MAX = Number.MAX_SAFE_INTEGER

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(key, label) {
  if (typeof key !== 'string' || key === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  if (UNSAFE.has(key)) throw new Error('Unsafe ' + label + ' "' + key + '"')
  return key
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0 || n > MAX) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function addSafe(a, b, label) {
  if (b > MAX - a) throw new RangeError('Integer overflow in ' + label)
  const s = a + b
  return s === 0 ? 0 : s
}

function copyStock(src, label) {
  if (src == null) return Object.create(null)
  plain(src, label)
  const out = Object.create(null)
  for (const id of Object.keys(src)) {
    keyName(id, label + ' id')
    const n = src[id]
    if (!Number.isInteger(n) || n <= 0 || n > MAX) {
      throw new RangeError('Expected positive integer ' + label + '.' + id)
    }
    out[id] = n
  }
  return out
}

function sortedStock(stock) {
  const out = {}
  for (const id of Object.keys(stock).sort()) out[id] = stock[id]
  return out
}

function stockOf(row, item) {
  return row.stock[item] || 0
}

function addStock(row, item, n) {
  const next = addSafe(stockOf(row, item), n, 'stock.' + item)
  row.stock[item] = next
}

function removeStock(row, item, n) {
  const have = stockOf(row, item)
  if (have < n) throw new RangeError('Insufficient "' + item + '"')
  const next = have - n
  if (next === 0) delete row.stock[item]
  else row.stock[item] = next
}

function entityView(row) {
  return {
    id: row.id,
    region: row.region,
    owner: row.owner,
    revision: row.revision,
    stock: sortedStock(row.stock),
  }
}

function jobView(job) {
  return {
    id: job.id,
    entity: job.entity,
    from: job.from,
    to: job.to,
    rate: job.rate,
    total: job.total,
    done: job.done,
    start: job.start,
  }
}

function parseEntityRow(raw, label) {
  plain(raw, label)
  return {
    id: keyName(raw.id, label + '.id'),
    region: keyName(raw.region, label + '.region'),
    owner: keyName(raw.owner, label + '.owner'),
    revision: nonNegInt(raw.revision, label + '.revision'),
    stock: copyStock(raw.stock, label + '.stock'),
  }
}

function parseJobRow(raw, label) {
  plain(raw, label)
  const total = nonNegInt(raw.total, label + '.total')
  const done = nonNegInt(raw.done, label + '.done')
  if (done > total) throw new RangeError(label + '.done exceeds total')
  return {
    id: keyName(raw.id, label + '.id'),
    entity: keyName(raw.entity, label + '.entity'),
    from: keyName(raw.from, label + '.from'),
    to: keyName(raw.to, label + '.to'),
    rate: posInt(raw.rate, label + '.rate'),
    total,
    done,
    start: nonNegInt(raw.start, label + '.start'),
  }
}

// The target is absolute progress, independent of how often the host wakes up.
// Once complete, avoid multiplying an arbitrarily large elapsed time by rate.
function maxDoneAtTime(total, rate, start, time) {
  const elapsed = Math.max(0, time - start)
  return elapsed > Math.floor((total - 1) / rate) ? total : rate * elapsed
}

function cloneEntityStocks(entities) {
  const out = new Map()
  for (const [id, row] of entities) {
    const stock = Object.create(null)
    for (const k of Object.keys(row.stock)) stock[k] = row.stock[k]
    out.set(id, stock)
  }
  return out
}

function applyJobs(entities, jobs, time) {
  const ids = [...jobs.keys()].sort()
  const pending = []
  for (const id of ids) {
    const job = jobs.get(id)
    if (job.done >= job.total) continue
    if (time < job.start) continue
    const target = maxDoneAtTime(job.total, job.rate, job.start, time)
    if (target <= job.done) continue
    const ent = entities.get(job.entity)
    if (!ent) throw new RangeError('Unknown entity "' + job.entity + '" for job')
    pending.push({job, target, gain: target - job.done})
  }
  if (pending.length === 0) return
  const staged = cloneEntityStocks(entities)
  for (const {job, gain} of pending) {
    const stock = staged.get(job.entity)
    const next = addSafe(stock[job.to] || 0, gain, 'stock.' + job.to)
    stock[job.to] = next
  }
  for (const {job, target, gain} of pending) {
    addStock(entities.get(job.entity), job.to, gain)
    job.done = target
  }
}

export function createDistricts(optionsInput = {}) {
  const options = plain(optionsInput, 'options')
  let time = options.time === undefined ? 0 : nonNegInt(options.time, 'time')
  let active = null
  if (options.active != null) active = keyName(options.active, 'active')
  let entities = new Map()
  let jobs = new Map()

  function requireEntity(id, label) {
    const key = keyName(id, label)
    const row = entities.get(key)
    if (!row) throw new RangeError('Unknown entity "' + key + '"')
    return row
  }

  function spawn(input) {
    const raw = plain(input, 'spawn')
    const id = keyName(raw.id, 'id')
    if (entities.has(id)) throw new Error('Duplicate entity "' + id + '"')
    const row = {
      id,
      region: keyName(raw.region, 'region'),
      owner: keyName(raw.owner, 'owner'),
      revision: 0,
      stock: copyStock(raw.stock, 'stock'),
    }
    entities.set(id, row)
    return entityView(row)
  }

  function handoff(id, patchInput) {
    const row = requireEntity(id, 'id')
    const patch = plain(patchInput, 'handoff')
    const expected = nonNegInt(patch.revision, 'revision')
    if (expected !== row.revision) throw new RangeError('Stale revision')
    const hasRegion = patch.region !== undefined
    const hasOwner = patch.owner !== undefined
    if (!hasRegion && !hasOwner) {
      throw new TypeError('handoff requires region and/or owner')
    }
    const nextRegion = hasRegion ? keyName(patch.region, 'region') : row.region
    const nextOwner = hasOwner ? keyName(patch.owner, 'owner') : row.owner
    const nextRevision = addSafe(row.revision, 1, 'revision')
    row.region = nextRegion
    row.owner = nextOwner
    row.revision = nextRevision
    return entityView(row)
  }

  function get(id) {
    return entityView(requireEntity(id, 'id'))
  }

  function enter(region) {
    active = keyName(region, 'region')
    return active
  }

  function schedule(input) {
    const raw = plain(input, 'schedule')
    const id = keyName(raw.id, 'id')
    if (jobs.has(id)) throw new Error('Duplicate job "' + id + '"')
    const entityId = keyName(raw.entity, 'entity')
    const row = requireEntity(entityId, 'entity')
    const from = keyName(raw.from, 'from')
    const to = keyName(raw.to, 'to')
    const rate = posInt(raw.rate, 'rate')
    const want = posInt(raw.total, 'total')
    const available = stockOf(row, from)
    const total = want < available ? want : available
    if (total === 0) throw new RangeError('Insufficient "' + from + '"')
    removeStock(row, from, total)
    const job = {
      id,
      entity: entityId,
      from,
      to,
      rate,
      total,
      done: 0,
      start: time,
    }
    jobs.set(id, job)
    return jobView(job)
  }

  function advanceTo(toInput) {
    const to = nonNegInt(toInput, 'to')
    if (to < time) throw new RangeError('to must be >= time')
    applyJobs(entities, jobs, to)
    time = to
    return time
  }

  function snapshot() {
    const entityRows = []
    for (const id of [...entities.keys()].sort()) {
      entityRows.push(entityView(entities.get(id)))
    }
    const jobRows = []
    for (const id of [...jobs.keys()].sort()) {
      jobRows.push(jobView(jobs.get(id)))
    }
    return {
      version: 1,
      time,
      active,
      entities: entityRows,
      jobs: jobRows,
    }
  }

  function restore(snapInput) {
    const snap = plain(snapInput, 'snapshot')
    if (snap.version !== 1) throw new RangeError('Unsupported snapshot version')
    const nextTime = nonNegInt(snap.time, 'snapshot.time')
    let nextActive = null
    if (snap.active != null) nextActive = keyName(snap.active, 'snapshot.active')
    if (!Array.isArray(snap.entities)) throw new TypeError('snapshot.entities must be an array')
    if (!Array.isArray(snap.jobs)) throw new TypeError('snapshot.jobs must be an array')

    const nextEntities = new Map()
    for (let i = 0; i < snap.entities.length; i++) {
      const row = parseEntityRow(snap.entities[i], 'snapshot.entities[' + i + ']')
      if (nextEntities.has(row.id)) throw new Error('duplicate entity id "' + row.id + '"')
      nextEntities.set(row.id, row)
    }

    const nextJobs = new Map()
    for (let i = 0; i < snap.jobs.length; i++) {
      const job = parseJobRow(snap.jobs[i], 'snapshot.jobs[' + i + ']')
      if (nextJobs.has(job.id)) throw new Error('duplicate job id "' + job.id + '"')
      if (!nextEntities.has(job.entity)) {
        throw new RangeError('Unknown entity "' + job.entity + '" for job')
      }
      if (job.start > nextTime) throw new RangeError('job.start must be <= time')
      const cap = maxDoneAtTime(job.total, job.rate, job.start, nextTime)
      if (job.done < cap) throw new RangeError("snapshot job behind workshop progress")
      if (job.done > cap) {
        throw new RangeError('snapshot.jobs[' + i + '].done exceeds workshop progress at time')
      }
      nextJobs.set(job.id, job)
    }

    time = nextTime
    active = nextActive
    entities = nextEntities
    jobs = nextJobs
  }

  return {spawn, handoff, get, enter, schedule, advanceTo, snapshot, restore}
}

export default createDistricts
