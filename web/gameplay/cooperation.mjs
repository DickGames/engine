// Multi-actor cooperation: join gate, exclusive resource holds, balance costs.
// Usage:
//   const c = createCooperation({wood: 10})
//   c.begin({id: 'lift', actors: ['a', 'b'], resources: ['crate'], ticks: 2, costs: {wood: 1}})
//   c.join('lift', 'a'); c.join('lift', 'b') // launches same tick once all joined
//   c.advance(2); c.snapshot(); c.restore(snap); c.preview(1)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const MAX = Number.MAX_SAFE_INTEGER

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(id, label) {
  if (typeof id !== 'string' || id === '') throw new TypeError('Expected non-empty ' + label)
  if (UNSAFE.has(id)) throw new Error('Unsafe ' + label + ' "' + id + '"')
  return id
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function addSafe(a, b, label) {
  if (b > MAX - a) throw new RangeError('Integer overflow in ' + label)
  const s = a + b
  return s === 0 ? 0 : s
}

function copyBalances(src, label) {
  plain(src, label)
  const out = Object.create(null)
  for (const id of Object.keys(src)) {
    keyName(id, label + ' key')
    out[id] = nonNegInt(src[id], label + '.' + id)
  }
  return out
}

function sortedRecord(src) {
  const out = {}
  for (const id of Object.keys(src).sort()) out[id] = src[id]
  return out
}

function copyIdList(raw, label) {
  if (!Array.isArray(raw)) throw new TypeError('Expected ' + label + ' array')
  if (raw.length === 0) throw new RangeError('Expected non-empty ' + label)
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const id = keyName(raw[i], label + '[' + i + ']')
    if (seen.has(id)) throw new RangeError('duplicate ' + label + ' entry "' + id + '"')
    seen.add(id)
    out.push(id)
  }
  return out
}

function copyCosts(raw, label) {
  if (raw === undefined) return Object.create(null)
  plain(raw, label)
  const out = Object.create(null)
  for (const id of Object.keys(raw)) {
    keyName(id, label + ' key')
    out[id] = posInt(raw[id], label + '.' + id)
  }
  return out
}

function copyResourceList(raw, label) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new TypeError('Expected ' + label + ' array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const id = keyName(raw[i], label + '[' + i + ']')
    if (seen.has(id)) throw new RangeError('duplicate ' + label + ' entry "' + id + '"')
    seen.add(id)
    out.push(id)
  }
  return out.sort()
}

function eventBegin(id, tick, actors, resources, duration, costs) {
  return {
    type: 'begin',
    id,
    tick,
    actors: actors.slice(),
    resources: resources.slice(),
    ticks: duration,
    costs: sortedRecord(costs),
  }
}

function eventJoin(id, actor, tick) {
  return {type: 'join', id, actor, tick}
}

function eventLaunch(id, tick) {
  return {type: 'launch', id, tick}
}

function eventComplete(id, tick) {
  return {type: 'complete', id, tick}
}

function eventCancel(id, tick) {
  return {type: 'cancel', id, tick}
}

function sessionView(row) {
  return {
    id: row.id,
    actors: row.actors.slice(),
    joined: [...row.joined].sort(),
    resources: row.resources.slice(),
    costs: sortedRecord(row.costs),
    ticks: row.ticks,
    remaining: row.status === 'running' ? row.remaining : null,
    status: row.status,
  }
}

export function createCooperation(initialBalances) {
  let balances = copyBalances(initialBalances, 'balances')
  let tick = 0
  const sessions = new Map()
  const resourceHold = new Map()
  const actorBusy = new Map()

  function balanceOf(id) {
    return Object.prototype.hasOwnProperty.call(balances, id) ? balances[id] : 0
  }

  function heldOf(id, skipId) {
    let n = 0
    for (const row of sessions.values()) {
      if (row.status !== 'running') continue
      if (skipId !== undefined && row.id === skipId) continue
      const part = row.costs[id]
      if (part) n = addSafe(n, part, 'held.' + id)
    }
    return n
  }

  function availableOf(id, skipId) {
    return balanceOf(id) - heldOf(id, skipId)
  }

  function assertActorsFree(actors, skipId) {
    for (let i = 0; i < actors.length; i++) {
      const owner = actorBusy.get(actors[i])
      if (owner !== undefined && owner !== skipId) {
        throw new RangeError('Actor "' + actors[i] + '" already in cooperation "' + owner + '"')
      }
    }
  }

  function assertResourcesFree(resources, skipId) {
    for (let i = 0; i < resources.length; i++) {
      const owner = resourceHold.get(resources[i])
      if (owner !== undefined && owner !== skipId) {
        throw new RangeError('Resource "' + resources[i] + '" held by "' + owner + '"')
      }
    }
  }

  function assertAffordable(costs, skipId) {
    for (const id of Object.keys(costs).sort()) {
      if (availableOf(id, skipId) < costs[id]) {
        throw new RangeError('Insufficient "' + id + '"')
      }
    }
  }

  function spendCosts(costs) {
    for (const id of Object.keys(costs).sort()) {
      if (!Object.prototype.hasOwnProperty.call(balances, id)) balances[id] = 0
      balances[id] = balances[id] - costs[id]
    }
  }

  function bindActors(id, actors) {
    for (let i = 0; i < actors.length; i++) actorBusy.set(actors[i], id)
  }

  function unbindActors(actors) {
    for (let i = 0; i < actors.length; i++) actorBusy.delete(actors[i])
  }

  function bindResources(id, resources) {
    for (let i = 0; i < resources.length; i++) resourceHold.set(resources[i], id)
  }

  function unbindResources(resources) {
    for (let i = 0; i < resources.length; i++) resourceHold.delete(resources[i])
  }

  function requireSession(id, label) {
    const key = keyName(id, label)
    const row = sessions.get(key)
    if (!row) throw new RangeError('Unknown cooperation "' + key + '"')
    return row
  }

  function tryLaunch(row, events) {
    assertResourcesFree(row.resources, row.id)
    assertAffordable(row.costs, row.id)
    bindResources(row.id, row.resources)
    row.status = 'running'
    row.remaining = row.ticks
    events.push(eventLaunch(row.id, tick))
  }

  function begin(input) {
    const opts = plain(input, 'options')
    const id = keyName(opts.id, 'id')
    if (sessions.has(id)) throw new RangeError('Duplicate cooperation "' + id + '"')
    const actors = copyIdList(opts.actors, 'actors')
    const resources = copyResourceList(opts.resources, 'resources')
    const duration = posInt(opts.ticks, 'ticks')
    const costs = copyCosts(opts.costs, 'costs')

    assertActorsFree(actors, null)

    const row = {
      id,
      actors,
      joined: new Set(),
      resources,
      costs,
      ticks: duration,
      remaining: null,
      status: 'pending',
    }
    sessions.set(id, row)
    bindActors(id, actors)
    return eventBegin(id, tick, actors, resources, duration, costs)
  }

  function join(id, actorInput) {
    const row = requireSession(id, 'id')
    const actor = keyName(actorInput, 'actor')
    if (row.status !== 'pending') throw new RangeError('Cooperation "' + row.id + '" is not pending')
    if (!row.actors.includes(actor)) {
      throw new RangeError('Actor "' + actor + '" is not required for "' + row.id + '"')
    }
    if (row.joined.has(actor)) throw new RangeError('Actor "' + actor + '" already joined "' + row.id + '"')

    const events = []
    row.joined.add(actor)
    events.push(eventJoin(row.id, actor, tick))

    if (row.joined.size === row.actors.length) {
      try {
        tryLaunch(row, events)
      } catch (err) {
        row.joined.delete(actor)
        throw err
      }
    }
    return events
  }

  function removeSession(row, spend) {
    if (row.status === 'running') {
      unbindResources(row.resources)
      if (spend) spendCosts(row.costs)
    }
    sessions.delete(row.id)
    unbindActors(row.actors)
  }

  function cancel(id) {
    const row = requireSession(id, 'id')
    removeSession(row, false)
    return [eventCancel(row.id, tick)]
  }

  function stepOnce(events) {
    tick = addSafe(tick, 1, 'tick')
    const ids = [...sessions.keys()].sort()
    for (let i = 0; i < ids.length; i++) {
      const row = sessions.get(ids[i])
      if (!row || row.status !== 'running') continue
      row.remaining -= 1
      if (row.remaining > 0) continue
      removeSession(row, true)
      events.push(eventComplete(row.id, tick))
    }
  }

  function advance(stepsInput) {
    const steps = posInt(stepsInput, 'ticks')
    const events = []
    for (let i = 0; i < steps; i++) stepOnce(events)
    return events
  }

  function snapshot() {
    const rows = []
    for (const id of [...sessions.keys()].sort()) {
      rows.push(sessionView(sessions.get(id)))
    }
    return {
      version: 1,
      tick,
      balances: sortedRecord(balances),
      sessions: rows,
    }
  }

  function parseSessionRow(raw, label) {
    plain(raw, label)
    const id = keyName(raw.id, label + '.id')
    const actors = copyIdList(raw.actors, label + '.actors')
    if (!Array.isArray(raw.joined)) throw new TypeError(label + '.joined must be an array')
    const joinedList = []
    const joinedSeen = new Set()
    for (let i = 0; i < raw.joined.length; i++) {
      const a = keyName(raw.joined[i], label + '.joined[' + i + ']')
      if (joinedSeen.has(a)) throw new RangeError(label + ' duplicate joined "' + a + '"')
      if (!actors.includes(a)) throw new RangeError(label + ' joined actor not required')
      joinedSeen.add(a)
      joinedList.push(a)
    }
    const resources = copyResourceList(raw.resources, label + '.resources')
    const costs = copyCosts(raw.costs, label + '.costs')
    const duration = posInt(raw.ticks, label + '.ticks')
    const status = raw.status
    if (status !== 'pending' && status !== 'running') {
      throw new TypeError(label + '.status must be pending or running')
    }
    let remaining = null
    if (status === 'running') {
      remaining = posInt(raw.remaining, label + '.remaining')
      if (remaining > duration) throw new RangeError(label + '.remaining exceeds ticks')
      if (joinedList.length !== actors.length) {
        throw new RangeError(label + ' running session must have all actors joined')
      }
    } else if (raw.remaining !== null && raw.remaining !== undefined) {
      throw new TypeError(label + '.remaining must be null when pending')
    }
    return {
      id,
      actors,
      joined: new Set(joinedList),
      resources,
      costs,
      ticks: duration,
      remaining,
      status,
    }
  }

  function restore(raw) {
    const snap = plain(raw, 'snapshot')
    if (snap.version !== 1) throw new RangeError('Unsupported snapshot version')
    const nextTick = nonNegInt(snap.tick, 'snapshot.tick')
    const nextBalances = copyBalances(snap.balances, 'snapshot.balances')
    if (!Array.isArray(snap.sessions)) throw new TypeError('snapshot.sessions must be an array')

    const nextSessions = new Map()
    const nextResourceHold = new Map()
    const nextActorBusy = new Map()
    const held = Object.create(null)

    for (let i = 0; i < snap.sessions.length; i++) {
      const row = parseSessionRow(snap.sessions[i], 'snapshot.sessions[' + i + ']')
      if (nextSessions.has(row.id)) throw new RangeError('duplicate cooperation "' + row.id + '"')
      for (let a = 0; a < row.actors.length; a++) {
        const actor = row.actors[a]
        if (nextActorBusy.has(actor)) {
          throw new RangeError('snapshot actor overlap on "' + actor + '"')
        }
        nextActorBusy.set(actor, row.id)
      }
      if (row.status === 'running') {
        for (let r = 0; r < row.resources.length; r++) {
          const res = row.resources[r]
          if (nextResourceHold.has(res)) {
            throw new RangeError('snapshot resource overlap on "' + res + '"')
          }
          nextResourceHold.set(res, row.id)
        }
        for (const key of Object.keys(row.costs)) {
          held[key] = addSafe(held[key] || 0, row.costs[key], 'snapshot held.' + key)
        }
      }
      nextSessions.set(row.id, row)
    }

    for (const key of Object.keys(held).sort()) {
      const have = Object.prototype.hasOwnProperty.call(nextBalances, key) ? nextBalances[key] : 0
      if (have < held[key]) {
        throw new RangeError('snapshot over-holds "' + key + '"')
      }
    }

    balances = nextBalances
    tick = nextTick
    sessions.clear()
    resourceHold.clear()
    actorBusy.clear()
    for (const [id, row] of nextSessions) sessions.set(id, row)
    for (const [res, id] of nextResourceHold) resourceHold.set(res, id)
    for (const [actor, id] of nextActorBusy) actorBusy.set(actor, id)
    return snapshot()
  }

  function preview(stepsInput) {
    const steps = posInt(stepsInput, 'ticks')
    const sim = createCooperation({})
    sim.restore(JSON.parse(JSON.stringify(snapshot())))
    return sim.advance(steps)
  }

  return {begin, join, advance, cancel, snapshot, restore, preview}
}

export default createCooperation

/**
 * In-process transaction for synchronous simulation effects. Every participant
 * must own a complete, detached snapshot. Return a failed receipt or throw to
 * abort. Publish external effects only after this function returns successfully.
 */
export function commitEffects(participants, change) {
  if (!Array.isArray(participants) || !participants.length || typeof change !== 'function' ||
      change.constructor?.name === 'AsyncFunction') throw new TypeError('Expected synchronous effects')
  const save = [...new Set(participants)].map(target => {
    if (typeof target?.restore !== 'function') throw new TypeError('Expected restorable participant')
    return [target, target.snapshot()]
  })
  try {
    const result = change()
    if (typeof result?.then === 'function') throw new TypeError('Expected synchronous receipt')
    if (result?.ok === false) throw new Error(result.message ?? result.code ?? 'Effect rejected')
    return result
  } catch (cause) {
    const errors = [cause]
    for (const [target, before] of save.reverse()) {
      try {
        const restored = target.restore(before)
        if (restored?.ok === false) throw new Error(restored.message ?? 'Restore rejected')
      } catch (error) { errors.push(error) }
    }
    if (errors.length > 1) throw new AggregateError(errors, 'Failed to restore all participants')
    throw cause
  }
}
