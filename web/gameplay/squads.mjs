// NPC squad collective plan: leadership, morale/personality, shelter evacuation.
// Usage:
//   const s = createSquads({
//     members: [{id:'a',location:'yard',morale:0.9,personality:0.8}],
//     shelters: [{id:'cave',location:'cave',capacity:2}],
//     routes: [{from:'yard',to:'cave',cost:3}],
//   })
//   s.plan(); s.casualty('a'); s.setOccupied('cave',1); s.snapshot(); s.restore(snap)
//   planSquads({members,shelters,routes})

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const VERSION = 1
const LEADER_LOSS = 0.1

const REASONS = Object.freeze({
  dead: 'dead',
  no_leader: 'no_leader',
  no_escort: 'no_escort',
  no_route: 'no_route',
  capacity: 'capacity',
  no_shelter: 'no_shelter',
})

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

function unit(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new TypeError('Expected finite ' + label)
  if (n < 0 || n > 1) throw new RangeError(label + ' must be in [0, 1]')
  return n === 0 ? 0 : n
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

function finiteNonNeg(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
    throw new TypeError('Expected non-negative finite ' + label)
  }
  return n === 0 ? 0 : n
}

function bool(v, label, fallback) {
  if (v === undefined) return fallback
  if (typeof v !== 'boolean') throw new TypeError(label + ' must be boolean')
  return v
}

function cmpId(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function leadershipScore(m) {
  const s = m.morale * m.personality
  return s === 0 ? 0 : s
}

function parseMember(raw, label) {
  plain(raw, label)
  return {
    id: keyName(raw.id, label + '.id'),
    location: keyName(raw.location, label + '.location'),
    morale: unit(raw.morale, label + '.morale'),
    personality: unit(raw.personality, label + '.personality'),
    vulnerable: bool(raw.vulnerable, label + '.vulnerable', false),
    alive: bool(raw.alive, label + '.alive', true),
  }
}

function parseShelter(raw, label) {
  plain(raw, label)
  const capacity = posInt(raw.capacity, label + '.capacity')
  const occupied = raw.occupied === undefined ? 0 : nonNegInt(raw.occupied, label + '.occupied')
  if (occupied > capacity) throw new RangeError(label + '.occupied exceeds capacity')
  return {
    id: keyName(raw.id, label + '.id'),
    location: keyName(raw.location, label + '.location'),
    capacity,
    occupied,
  }
}

function parseRoute(raw, label) {
  plain(raw, label)
  return {
    from: keyName(raw.from, label + '.from'),
    to: keyName(raw.to, label + '.to'),
    cost: finiteNonNeg(raw.cost, label + '.cost'),
  }
}

function copyMembers(raw) {
  if (!Array.isArray(raw)) throw new TypeError('members must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const row = parseMember(raw[i], 'members[' + i + ']')
    if (seen.has(row.id)) throw new RangeError('duplicate member id "' + row.id + '"')
    seen.add(row.id)
    out.push(row)
  }
  out.sort((a, b) => cmpId(a.id, b.id))
  return out
}

function copyShelters(raw) {
  if (!Array.isArray(raw)) throw new TypeError('shelters must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const row = parseShelter(raw[i], 'shelters[' + i + ']')
    if (seen.has(row.id)) throw new RangeError('duplicate shelter id "' + row.id + '"')
    seen.add(row.id)
    out.push(row)
  }
  out.sort((a, b) => cmpId(a.id, b.id))
  return out
}

function copyRoutes(raw) {
  if (!Array.isArray(raw)) throw new TypeError('routes must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const row = parseRoute(raw[i], 'routes[' + i + ']')
    const key = row.from + '\0' + row.to
    if (seen.has(key)) throw new RangeError('duplicate route "' + row.from + '"->"' + row.to + '"')
    seen.add(key)
    out.push(row)
  }
  out.sort((a, b) => {
    const c = cmpId(a.from, b.from)
    return c !== 0 ? c : cmpId(a.to, b.to)
  })
  return out
}

function cloneMember(m) {
  return {
    id: m.id,
    location: m.location,
    morale: m.morale === 0 ? 0 : m.morale,
    personality: m.personality === 0 ? 0 : m.personality,
    vulnerable: m.vulnerable === true,
    alive: m.alive !== false,
  }
}

function cloneShelter(s) {
  return {
    id: s.id,
    location: s.location,
    capacity: s.capacity,
    occupied: s.occupied === 0 ? 0 : s.occupied,
  }
}

function cloneRoute(r) {
  return {from: r.from, to: r.to, cost: r.cost === 0 ? 0 : r.cost}
}

function buildGraph(routes) {
  const graph = Object.create(null)
  for (let i = 0; i < routes.length; i++) {
    const r = routes[i]
    if (!graph[r.from]) graph[r.from] = []
    graph[r.from].push({to: r.to, cost: r.cost})
  }
  for (const from of Object.keys(graph)) {
    graph[from].sort((a, b) => {
      const c = a.cost - b.cost
      return c !== 0 ? c : cmpId(a.to, b.to)
    })
  }
  return graph
}

/** Dijkstra; ties prefer lexicographically smaller next node then path. */
function shortestPath(graph, start, goal) {
  if (start === goal) return {path: [start], cost: 0}
  const dist = Object.create(null)
  const prev = Object.create(null)
  const visited = Object.create(null)
  dist[start] = 0
  const queue = [start]
  while (queue.length) {
    let bestI = 0
    for (let i = 1; i < queue.length; i++) {
      const a = queue[i]
      const b = queue[bestI]
      const da = dist[a]
      const db = dist[b]
      if (da < db || (da === db && a < b)) bestI = i
    }
    const u = queue.splice(bestI, 1)[0]
    if (visited[u]) continue
    visited[u] = true
    if (u === goal) break
    const edges = graph[u]
    if (!edges) continue
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i]
      if (visited[e.to]) continue
      const next = dist[u] + e.cost
      const cur = dist[e.to]
      if (cur === undefined || next < cur || (next === cur && u < prev[e.to])) {
        dist[e.to] = next === 0 ? 0 : next
        prev[e.to] = u
        queue.push(e.to)
      }
    }
  }
  if (dist[goal] === undefined) return null
  const path = []
  let cur = goal
  while (cur !== undefined) {
    path.push(cur)
    if (cur === start) break
    cur = prev[cur]
  }
  path.reverse()
  if (path[0] !== start) return null
  return {path, cost: dist[goal] === 0 ? 0 : dist[goal]}
}

function electLeader(alive) {
  let pool = alive.filter((m) => !m.vulnerable)
  if (pool.length === 0) pool = alive.slice()
  if (pool.length === 0) return null
  let best = pool[0]
  let bestScore = leadershipScore(best)
  for (let i = 1; i < pool.length; i++) {
    const m = pool[i]
    const score = leadershipScore(m)
    if (score > bestScore || (score === bestScore && m.id < best.id)) {
      best = m
      bestScore = score
    }
  }
  return best.id
}

function bestShelterFor(graph, from, shelters, need, reserved) {
  let best = null
  for (let i = 0; i < shelters.length; i++) {
    const sh = shelters[i]
    const used = (reserved[sh.id] || 0) + sh.occupied
    if (sh.capacity - used < need) continue
    const trip = shortestPath(graph, from, sh.location)
    if (!trip) continue
    if (
      best === null ||
      trip.cost < best.cost ||
      (trip.cost === best.cost && sh.id < best.shelter)
    ) {
      best = {
        shelter: sh.id,
        location: sh.location,
        path: trip.path,
        cost: trip.cost === 0 ? 0 : trip.cost,
      }
    }
  }
  return best
}

function bestPairShelter(graph, wardLoc, escortLoc, shelters, reserved) {
  let best = null
  for (let i = 0; i < shelters.length; i++) {
    const sh = shelters[i]
    const used = (reserved[sh.id] || 0) + sh.occupied
    if (sh.capacity - used < 2) continue
    const wardTrip = shortestPath(graph, wardLoc, sh.location)
    const escortTrip = shortestPath(graph, escortLoc, sh.location)
    if (!wardTrip || !escortTrip) continue
    const cost = wardTrip.cost + escortTrip.cost
    if (
      best === null ||
      cost < best.cost ||
      (cost === best.cost && sh.id < best.shelter)
    ) {
      best = {
        shelter: sh.id,
        location: sh.location,
        wardPath: wardTrip.path,
        escortPath: escortTrip.path,
        wardCost: wardTrip.cost === 0 ? 0 : wardTrip.cost,
        escortCost: escortTrip.cost === 0 ? 0 : escortTrip.cost,
        cost: cost === 0 ? 0 : cost,
      }
    }
  }
  return best
}

function pickEscort(candidates, exclude) {
  let best = null
  let bestScore = -1
  for (let i = 0; i < candidates.length; i++) {
    const m = candidates[i]
    if (exclude.has(m.id) || m.vulnerable || !m.alive) continue
    const score = leadershipScore(m)
    if (best === null || score > bestScore || (score === bestScore && m.id < best.id)) {
      best = m
      bestScore = score
    }
  }
  return best
}

function assignmentRow(member, shelter, path, cost, role, pair) {
  const row = {
    member,
    shelter,
    path: path.slice(),
    cost: cost === 0 ? 0 : cost,
    role,
  }
  if (pair !== undefined) row.pair = pair
  return row
}

function unassignedRow(member, reason) {
  return {member, reason}
}

/** Pure deterministic evacuation plan. Does not mutate inputs. */
export function planSquads(input) {
  const opts = plain(input, 'options')
  const members = copyMembers(opts.members === undefined ? [] : opts.members)
  const shelters = copyShelters(opts.shelters === undefined ? [] : opts.shelters)
  const routes = copyRoutes(opts.routes === undefined ? [] : opts.routes)
  const graph = buildGraph(routes)

  const assignments = []
  const unassigned = []
  const reserved = Object.create(null)
  const assigned = new Set()

  const alive = members.filter((m) => m.alive)
  const dead = members.filter((m) => !m.alive)
  for (let i = 0; i < dead.length; i++) {
    unassigned.push(unassignedRow(dead[i].id, REASONS.dead))
  }

  const leader = electLeader(alive)
  if (alive.length > 0 && leader === null) {
    for (let i = 0; i < alive.length; i++) {
      unassigned.push(unassignedRow(alive[i].id, REASONS.no_leader))
    }
    return finalizePlan(leader, assignments, unassigned, shelters, reserved)
  }

  if (shelters.length === 0) {
    for (let i = 0; i < alive.length; i++) {
      unassigned.push(unassignedRow(alive[i].id, REASONS.no_shelter))
    }
    return finalizePlan(leader, assignments, unassigned, shelters, reserved)
  }

  const vulnerable = alive.filter((m) => m.vulnerable).sort((a, b) => cmpId(a.id, b.id))
  for (let i = 0; i < vulnerable.length; i++) {
    const ward = vulnerable[i]
    if (assigned.has(ward.id)) continue
    const escort = pickEscort(alive, assigned)
    if (!escort) {
      unassigned.push(unassignedRow(ward.id, REASONS.no_escort))
      assigned.add(ward.id)
      continue
    }
    const pick = bestPairShelter(graph, ward.location, escort.location, shelters, reserved)
    if (!pick) {
      const anyReachable = shelters.some((sh) => {
        const w = shortestPath(graph, ward.location, sh.location)
        const e = shortestPath(graph, escort.location, sh.location)
        return w && e
      })
      unassigned.push(
        unassignedRow(ward.id, anyReachable ? REASONS.capacity : REASONS.no_route),
      )
      assigned.add(ward.id)
      continue
    }
    reserved[pick.shelter] = (reserved[pick.shelter] || 0) + 2
    assigned.add(ward.id)
    assigned.add(escort.id)
    assignments.push(
      assignmentRow(ward.id, pick.shelter, pick.wardPath, pick.wardCost, 'ward', escort.id),
    )
    assignments.push(
      assignmentRow(
        escort.id,
        pick.shelter,
        pick.escortPath,
        pick.escortCost,
        'escort',
        ward.id,
      ),
    )
  }

  const remaining = alive
    .filter((m) => !assigned.has(m.id))
    .sort((a, b) => {
      if (a.id === leader) return -1
      if (b.id === leader) return 1
      return cmpId(a.id, b.id)
    })

  for (let i = 0; i < remaining.length; i++) {
    const m = remaining[i]
    const pick = bestShelterFor(graph, m.location, shelters, 1, reserved)
    if (!pick) {
      const anyReachable = shelters.some((sh) => shortestPath(graph, m.location, sh.location))
      let reason = REASONS.no_shelter
      if (shelters.length > 0) reason = anyReachable ? REASONS.capacity : REASONS.no_route
      unassigned.push(unassignedRow(m.id, reason))
      assigned.add(m.id)
      continue
    }
    reserved[pick.shelter] = (reserved[pick.shelter] || 0) + 1
    assigned.add(m.id)
    assignments.push(assignmentRow(m.id, pick.shelter, pick.path, pick.cost, 'self'))
  }

  assignments.sort((a, b) => cmpId(a.member, b.member))
  unassigned.sort((a, b) => cmpId(a.member, b.member))
  return finalizePlan(leader, assignments, unassigned, shelters, reserved)
}

function finalizePlan(leader, assignments, unassigned, shelters, reserved) {
  const shelterViews = shelters.map((sh) => {
    const planned = reserved[sh.id] || 0
    return {
      id: sh.id,
      location: sh.location,
      capacity: sh.capacity,
      occupied: sh.occupied === 0 ? 0 : sh.occupied,
      reserved: planned === 0 ? 0 : planned,
      free: sh.capacity - sh.occupied - planned,
    }
  })
  return {
    leader,
    assignments: assignments.slice(),
    unassigned: unassigned.slice(),
    shelters: shelterViews,
  }
}

function parsePlan(raw, label) {
  plain(raw, label)
  const leader =
    raw.leader === null || raw.leader === undefined
      ? null
      : keyName(raw.leader, label + '.leader')
  if (!Array.isArray(raw.assignments)) throw new TypeError(label + '.assignments must be an array')
  if (!Array.isArray(raw.unassigned)) throw new TypeError(label + '.unassigned must be an array')
  if (!Array.isArray(raw.shelters)) throw new TypeError(label + '.shelters must be an array')

  const assignments = []
  for (let i = 0; i < raw.assignments.length; i++) {
    const row = plain(raw.assignments[i], label + '.assignments[' + i + ']')
    const role = keyName(row.role, label + '.assignments[' + i + '].role')
    if (role !== 'self' && role !== 'escort' && role !== 'ward') {
      throw new RangeError(label + '.assignments[' + i + '].role invalid')
    }
    if (!Array.isArray(row.path) || row.path.length === 0) {
      throw new TypeError(label + '.assignments[' + i + '].path must be a non-empty array')
    }
    const path = []
    for (let j = 0; j < row.path.length; j++) {
      path.push(keyName(row.path[j], label + '.assignments[' + i + '].path[' + j + ']'))
    }
    const entry = {
      member: keyName(row.member, label + '.assignments[' + i + '].member'),
      shelter: keyName(row.shelter, label + '.assignments[' + i + '].shelter'),
      path,
      cost: finiteNonNeg(row.cost, label + '.assignments[' + i + '].cost'),
      role,
    }
    if (row.pair !== undefined) {
      entry.pair = keyName(row.pair, label + '.assignments[' + i + '].pair')
    }
    assignments.push(entry)
  }

  const unassigned = []
  for (let i = 0; i < raw.unassigned.length; i++) {
    const row = plain(raw.unassigned[i], label + '.unassigned[' + i + ']')
    const reason = keyName(row.reason, label + '.unassigned[' + i + '].reason')
    if (!Object.prototype.hasOwnProperty.call(REASONS, reason)) {
      throw new RangeError(label + '.unassigned[' + i + '].reason invalid')
    }
    unassigned.push({
      member: keyName(row.member, label + '.unassigned[' + i + '].member'),
      reason,
    })
  }

  const shelterViews = []
  for (let i = 0; i < raw.shelters.length; i++) {
    const row = plain(raw.shelters[i], label + '.shelters[' + i + ']')
    const capacity = posInt(row.capacity, label + '.shelters[' + i + '].capacity')
    const occupied = nonNegInt(row.occupied, label + '.shelters[' + i + '].occupied')
    const reserved = nonNegInt(row.reserved, label + '.shelters[' + i + '].reserved')
    const free = nonNegInt(row.free, label + '.shelters[' + i + '].free')
    if (occupied + reserved + free !== capacity) {
      throw new RangeError(label + '.shelters[' + i + '] occupancy mismatch')
    }
    shelterViews.push({
      id: keyName(row.id, label + '.shelters[' + i + '].id'),
      location: keyName(row.location, label + '.shelters[' + i + '].location'),
      capacity,
      occupied,
      reserved,
      free,
    })
  }

  assignments.sort((a, b) => cmpId(a.member, b.member))
  unassigned.sort((a, b) => cmpId(a.member, b.member))
  shelterViews.sort((a, b) => cmpId(a.id, b.id))
  return {leader, assignments, unassigned, shelters: shelterViews}
}

function viewPlan(plan) {
  if (!plan) return null
  return {
    leader: plan.leader,
    assignments: plan.assignments.map((a) => {
      const row = {
        member: a.member,
        shelter: a.shelter,
        path: a.path.slice(),
        cost: a.cost === 0 ? 0 : a.cost,
        role: a.role,
      }
      if (a.pair !== undefined) row.pair = a.pair
      return row
    }),
    unassigned: plan.unassigned.map((u) => ({member: u.member, reason: u.reason})),
    shelters: plan.shelters.map((s) => ({
      id: s.id,
      location: s.location,
      capacity: s.capacity,
      occupied: s.occupied === 0 ? 0 : s.occupied,
      reserved: s.reserved === 0 ? 0 : s.reserved,
      free: s.free === 0 ? 0 : s.free,
    })),
  }
}

export function createSquads(options) {
  const opts = options === undefined ? {} : plain(options, 'options')
  let members = copyMembers(opts.members === undefined ? [] : opts.members)
  let shelters = copyShelters(opts.shelters === undefined ? [] : opts.shelters)
  let routes = copyRoutes(opts.routes === undefined ? [] : opts.routes)
  let plan = null

  function memberIndex(id) {
    for (let i = 0; i < members.length; i++) if (members[i].id === id) return i
    return -1
  }

  function shelterIndex(id) {
    for (let i = 0; i < shelters.length; i++) if (shelters[i].id === id) return i
    return -1
  }

  function runPlan() {
    plan = planSquads({members, shelters, routes})
    return viewPlan(plan)
  }

  function applyLeaderLoss(fallenId) {
    for (let i = 0; i < members.length; i++) {
      const m = members[i]
      if (!m.alive || m.id === fallenId) continue
      const next = m.morale - LEADER_LOSS
      m.morale = next <= 0 ? 0 : next > 1 ? 1 : next
    }
  }

  const api = {
    addMember(input) {
      const row = parseMember(input, 'member')
      if (memberIndex(row.id) !== -1) throw new RangeError('duplicate member id "' + row.id + '"')
      members.push(row)
      members.sort((a, b) => cmpId(a.id, b.id))
      plan = null
      return cloneMember(row)
    },

    addShelter(input) {
      const row = parseShelter(input, 'shelter')
      if (shelterIndex(row.id) !== -1) throw new RangeError('duplicate shelter id "' + row.id + '"')
      shelters.push(row)
      shelters.sort((a, b) => cmpId(a.id, b.id))
      plan = null
      return cloneShelter(row)
    },

    addRoute(input) {
      const row = parseRoute(input, 'route')
      for (let i = 0; i < routes.length; i++) {
        if (routes[i].from === row.from && routes[i].to === row.to) {
          throw new RangeError('duplicate route "' + row.from + '"->"' + row.to + '"')
        }
      }
      routes.push(row)
      routes.sort((a, b) => {
        const c = cmpId(a.from, b.from)
        return c !== 0 ? c : cmpId(a.to, b.to)
      })
      plan = null
      return cloneRoute(row)
    },

    plan() {
      return runPlan()
    },

    /** Mark member dead; leader loss drops survivor morale and forces replan. */
    casualty(memberId) {
      const id = keyName(memberId, 'memberId')
      const idx = memberIndex(id)
      if (idx < 0) throw new RangeError('Unknown member "' + id + '"')
      const wasLeader = plan !== null && plan.leader === id
      members[idx].alive = false
      if (wasLeader) applyLeaderLoss(id)
      return runPlan()
    },

    setOccupied(shelterId, occupiedInput) {
      const id = keyName(shelterId, 'shelterId')
      const idx = shelterIndex(id)
      if (idx < 0) throw new RangeError('Unknown shelter "' + id + '"')
      const occupied = nonNegInt(occupiedInput, 'occupied')
      if (occupied > shelters[idx].capacity) {
        throw new RangeError('occupied exceeds capacity')
      }
      shelters[idx].occupied = occupied
      return runPlan()
    },

    snapshot() {
      return {
        version: VERSION,
        members: members.map(cloneMember),
        shelters: shelters.map(cloneShelter),
        routes: routes.map(cloneRoute),
        plan: viewPlan(plan),
      }
    },

    restore(snapshot) {
      const snap = plain(snapshot, 'snapshot')
      if (snap.version !== VERSION) throw new RangeError('Unsupported snapshot version')
      const nextMembers = copyMembers(snap.members === undefined ? [] : snap.members)
      const nextShelters = copyShelters(snap.shelters === undefined ? [] : snap.shelters)
      const nextRoutes = copyRoutes(snap.routes === undefined ? [] : snap.routes)
      let nextPlan = null
      if (snap.plan !== null && snap.plan !== undefined) {
        nextPlan = parsePlan(snap.plan, 'snapshot.plan')
      }
      members = nextMembers
      shelters = nextShelters
      routes = nextRoutes
      plan = nextPlan
      return api.snapshot()
    },
  }

  return api
}

export {REASONS as SQUAD_UNASSIGNED_REASONS}

export default createSquads
