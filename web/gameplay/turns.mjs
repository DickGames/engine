// Pure turn-based tactical phases for Mauri 2D/3D. No imports.
// Usage:
//   const t = createTurns({
//     units:[{id:'a',team:'red',initiative:10,ap:4,x:0,y:0,sight:2}],
//     zones:[{x:1,y:0,cost:1,team:'blue'}], width:4, height:3,
//   })
//   t.begin(); t.advance(); t.move(1,0); t.react('b'); t.resume(); t.commit(); t.end()
//   t.visible('red') // {visible, explored}

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const DEFAULT_PHASES = Object.freeze(['upkeep', 'move', 'action', 'end'])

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

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) throw new TypeError('Expected finite ' + label)
  return n === 0 ? 0 : n
}

function cellKey(x, y) {
  return x + ',' + y
}

function parseCell(key) {
  const i = key.indexOf(',')
  return {x: Number(key.slice(0, i)), y: Number(key.slice(i + 1))}
}

function sortCells(cells) {
  return cells.slice().sort((a, b) => a.y - b.y || a.x - b.x)
}

/**
 * Higher initiative first; ties keep input order (stable).
 * @param {Array<{id:string,initiative:number}>} units
 */
export function initiativeOrder(units) {
  if (!Array.isArray(units)) throw new TypeError('units must be an array')
  const indexed = units.map((raw, i) => {
    plain(raw, 'units[' + i + ']')
    return {
      id: keyName(raw.id, 'units[' + i + '].id'),
      initiative: finite(raw.initiative, 'units[' + i + '].initiative'),
      _i: i,
    }
  })
  indexed.sort((a, b) => b.initiative - a.initiative || a._i - b._i)
  return indexed.map(({id, initiative}) => ({id, initiative}))
}

/**
 * Extra AP when entering a control zone owned by another team.
 * Own/neutral zones cost 0. Missing cell → 0.
 */
export function controlZoneCost(x, y, zones, team) {
  const cx = nonNegInt(x, 'x')
  const cy = nonNegInt(y, 'y')
  const teamId = keyName(team, 'team')
  if (!Array.isArray(zones)) throw new TypeError('zones must be an array')
  let extra = 0
  for (let i = 0; i < zones.length; i++) {
    const z = plain(zones[i], 'zones[' + i + ']')
    if (nonNegInt(z.x, 'zones[' + i + '].x') !== cx) continue
    if (nonNegInt(z.y, 'zones[' + i + '].y') !== cy) continue
    const owner = keyName(z.team, 'zones[' + i + '].team')
    const cost = nonNegInt(z.cost, 'zones[' + i + '].cost')
    if (owner !== teamId && cost > extra) extra = cost
  }
  return extra
}

function copyUnit(raw, i) {
  plain(raw, 'units[' + i + ']')
  const id = keyName(raw.id, 'units[' + i + '].id')
  const team = keyName(raw.team, 'units[' + i + '].team')
  const initiative = finite(raw.initiative, 'units[' + i + '].initiative')
  const ap = nonNegInt(raw.ap, 'units[' + i + '].ap')
  const x = nonNegInt(raw.x, 'units[' + i + '].x')
  const y = nonNegInt(raw.y, 'units[' + i + '].y')
  const sight = raw.sight === undefined ? 0 : nonNegInt(raw.sight, 'units[' + i + '].sight')
  return {id, team, initiative, ap, maxAp: ap, x, y, sight}
}

function copyZone(raw, i) {
  plain(raw, 'zones[' + i + ']')
  return {
    x: nonNegInt(raw.x, 'zones[' + i + '].x'),
    y: nonNegInt(raw.y, 'zones[' + i + '].y'),
    cost: nonNegInt(raw.cost, 'zones[' + i + '].cost'),
    team: keyName(raw.team, 'zones[' + i + '].team'),
  }
}

function copyPhases(raw) {
  if (raw === undefined) return DEFAULT_PHASES.slice()
  if (!Array.isArray(raw) || raw.length === 0) throw new TypeError('phases must be a non-empty array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const p = keyName(raw[i], 'phases[' + i + ']')
    if (seen.has(p)) throw new RangeError('duplicate phase "' + p + '"')
    seen.add(p)
    out.push(p)
  }
  return out
}

function cloneUnits(list) {
  return list.map((u) => ({
    id: u.id,
    team: u.team,
    initiative: u.initiative,
    ap: u.ap,
    maxAp: u.maxAp,
    x: u.x,
    y: u.y,
    sight: u.sight,
  }))
}

function cloneExplored(map) {
  const out = {}
  for (const team of Object.keys(map).sort()) {
    out[team] = [...map[team]].sort()
  }
  return out
}

function parseCellKey(key, label) {
  if (typeof key !== 'string' || key === '') {
    throw new TypeError(label + ' must be a cell key')
  }
  const i = key.indexOf(',')
  if (i <= 0 || i === key.length - 1) throw new TypeError(label + ' must be a cell key')
  const x = Number(key.slice(0, i))
  const y = Number(key.slice(i + 1))
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
    throw new RangeError(label + ' out of bounds')
  }
  return {x, y}
}

function parseExplored(raw, width, height) {
  plain(raw, 'explored')
  const out = Object.create(null)
  for (const team of Object.keys(raw)) {
    keyName(team, 'explored team')
    if (!Array.isArray(raw[team])) throw new TypeError('explored.' + team + ' must be an array')
    const set = new Set()
    for (let i = 0; i < raw[team].length; i++) {
      const label = 'explored.' + team + '[' + i + ']'
      const cell = parseCellKey(raw[team][i], label)
      if (width !== undefined && (cell.x >= width || cell.y >= height)) {
        throw new RangeError(label + ' out of bounds')
      }
      set.add(raw[team][i])
    }
    out[team] = set
  }
  return out
}

function unitView(u) {
  return {
    id: u.id,
    team: u.team,
    initiative: u.initiative,
    ap: u.ap,
    maxAp: u.maxAp,
    x: u.x,
    y: u.y,
    sight: u.sight,
  }
}

function sightCells(unit, width, height) {
  const cells = []
  const r = unit.sight
  if (r === 0) return cells
  const y0 = Math.max(0, unit.y - r)
  const y1 = Math.min(height - 1, unit.y + r)
  const x0 = Math.max(0, unit.x - r)
  const x1 = Math.min(width - 1, unit.x + r)
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (Math.max(Math.abs(x - unit.x), Math.abs(y - unit.y)) <= r) {
        cells.push({x, y})
      }
    }
  }
  return cells
}

function remember(explored, team, cells) {
  let set = explored[team]
  if (!set) {
    set = new Set()
    explored[team] = set
  }
  for (let i = 0; i < cells.length; i++) set.add(cellKey(cells[i].x, cells[i].y))
}

export function createTurns(configInput) {
  const cfg = plain(configInput, 'config')
  if (!Array.isArray(cfg.units) || cfg.units.length === 0) {
    throw new TypeError('units must be a non-empty array')
  }
  const width = posInt(cfg.width, 'width')
  const height = posInt(cfg.height, 'height')
  const phases = copyPhases(cfg.phases)
  const zones = []
  if (cfg.zones !== undefined) {
    if (!Array.isArray(cfg.zones)) throw new TypeError('zones must be an array')
    for (let i = 0; i < cfg.zones.length; i++) zones.push(copyZone(cfg.zones[i], i))
  }

  const units = []
  const byId = Object.create(null)
  for (let i = 0; i < cfg.units.length; i++) {
    const u = copyUnit(cfg.units[i], i)
    if (u.x >= width || u.y >= height) throw new RangeError('unit "' + u.id + '" outside grid')
    if (byId[u.id]) throw new RangeError('duplicate unit id "' + u.id + '"')
    byId[u.id] = u
    units.push(u)
  }

  const order = initiativeOrder(units).map((row) => row.id)
  let round = 1
  let cursor = 0
  let open = false
  let phaseIndex = 0
  let actorId = null
  let checkpoint = null
  let stack = []
  let explored = Object.create(null)

  function requireOpen(label) {
    if (!open) throw new RangeError(label + ' requires an open turn')
  }

  function requireNoReaction(label) {
    if (stack.length > 0) throw new RangeError(label + ' blocked during reaction')
  }

  function requireMutable(label) {
    requireOpen(label)
    if (checkpoint === null) throw new RangeError(label + ' blocked after commit')
  }

  function occupied(x, y, exceptId) {
    for (let i = 0; i < units.length; i++) {
      if (units[i].id === exceptId) continue
      if (units[i].x === x && units[i].y === y) return true
    }
    return false
  }

  function assertUnitIdentity(src, base, label) {
    if (src.id !== base.id) throw new RangeError(label + ' id mismatch')
    if (src.team !== base.team) throw new RangeError(label + ' team mismatch')
    if (src.maxAp !== base.maxAp) throw new RangeError(label + ' maxAp mismatch')
    if (src.ap > src.maxAp) throw new RangeError(label + ' ap exceeds maxAp')
  }

  function loadSnapUnit(raw, i, label) {
    const u = copyUnit(
      {
        id: raw.id,
        team: raw.team,
        initiative: raw.initiative,
        ap: raw.ap,
        x: raw.x,
        y: raw.y,
        sight: raw.sight,
      },
      i,
    )
    u.maxAp = nonNegInt(raw.maxAp, label + '.maxAp')
    if (u.x >= width || u.y >= height) throw new RangeError(label + ' outside grid')
    if (u.ap > u.maxAp) throw new RangeError(label + ' ap exceeds maxAp')
    return u
  }

  function currentActor() {
    if (!actorId) return null
    return byId[actorId]
  }

  function captureCheckpoint() {
    checkpoint = {
      units: cloneUnits(units),
      explored: parseExplored(cloneExplored(explored), width, height),
      phaseIndex,
      actorId,
      cursor,
      round,
    }
  }

  function applyCheckpoint(cp) {
    for (let i = 0; i < units.length; i++) {
      const src = cp.units.find((u) => u.id === units[i].id)
      if (!src) throw new RangeError('checkpoint missing unit')
      units[i].ap = src.ap
      units[i].x = src.x
      units[i].y = src.y
      units[i].maxAp = src.maxAp
      units[i].initiative = src.initiative
      units[i].team = src.team
      units[i].sight = src.sight
    }
    explored = parseExplored(cloneExplored(cp.explored), width, height)
    phaseIndex = cp.phaseIndex
    actorId = cp.actorId
    cursor = cp.cursor
    round = cp.round
  }

  function refreshTeamVision(team) {
    const keys = new Set()
    for (let i = 0; i < units.length; i++) {
      if (units[i].team !== team) continue
      const seen = sightCells(units[i], width, height)
      for (let j = 0; j < seen.length; j++) keys.add(cellKey(seen[j].x, seen[j].y))
    }
    const cells = [...keys].map(parseCell)
    remember(explored, team, cells)
    return sortCells(cells)
  }

  function status() {
    const actor = currentActor()
    return {
      round,
      phase: open ? phases[phaseIndex] : null,
      actor: actor ? actor.id : null,
      team: actor ? actor.team : null,
      ap: actor ? actor.ap : 0,
      open,
      committed: open && checkpoint === null,
      reacting: stack.length > 0,
      stack: stack.map((f) => f.actorId),
    }
  }

  function begin() {
    requireNoReaction('begin')
    if (open) throw new RangeError('turn already open')
    if (order.length === 0) throw new RangeError('no units')
    actorId = order[cursor]
    const actor = byId[actorId]
    actor.ap = actor.maxAp
    phaseIndex = 0
    open = true
    refreshTeamVision(actor.team)
    captureCheckpoint()
    return status()
  }

  function advance() {
    requireMutable('advance')
    requireNoReaction('advance')
    if (phaseIndex >= phases.length - 1) {
      throw new RangeError('already at last phase')
    }
    phaseIndex += 1
    return status()
  }

  function spend(n) {
    requireMutable('spend')
    const cost = nonNegInt(n, 'cost')
    const actor = currentActor()
    if (cost > actor.ap) throw new RangeError('insufficient action points')
    actor.ap -= cost
    return status()
  }

  function move(x, y) {
    requireMutable('move')
    const nx = nonNegInt(x, 'x')
    const ny = nonNegInt(y, 'y')
    if (nx >= width || ny >= height) throw new RangeError('destination outside grid')
    const actor = currentActor()
    if (occupied(nx, ny, actor.id)) throw new RangeError('destination occupied')
    const steps = Math.abs(nx - actor.x) + Math.abs(ny - actor.y)
    if (steps === 0) throw new RangeError('destination equals origin')
    const zoneExtra = controlZoneCost(nx, ny, zones, actor.team)
    const cost = steps + zoneExtra
    if (cost > actor.ap) throw new RangeError('insufficient action points')
    actor.ap -= cost
    actor.x = nx
    actor.y = ny
    refreshTeamVision(actor.team)
    return {cost, steps, zone: zoneExtra, ...status()}
  }

  function react(id) {
    requireMutable('react')
    const reactorId = keyName(id, 'reactor id')
    if (reactorId === actorId) throw new RangeError('actor cannot react to self')
    const reactor = byId[reactorId]
    if (!reactor) throw new RangeError('unknown reactor "' + reactorId + '"')
    for (let i = 0; i < stack.length; i++) {
      if (stack[i].actorId === reactorId) throw new RangeError('reaction cycle')
    }
    stack.push({
      actorId,
      phaseIndex,
      ap: byId[actorId].ap,
    })
    actorId = reactorId
    phaseIndex = 0
    return status()
  }

  function resume() {
    requireOpen('resume')
    if (stack.length === 0) throw new RangeError('no reaction to resume')
    const frame = stack.pop()
    actorId = frame.actorId
    phaseIndex = frame.phaseIndex
    byId[actorId].ap = frame.ap
    return status()
  }

  function rollback() {
    requireOpen('rollback')
    requireNoReaction('rollback')
    if (checkpoint === null) throw new RangeError('already committed')
    applyCheckpoint(checkpoint)
    open = true
    return status()
  }

  function commit() {
    requireOpen('commit')
    requireNoReaction('commit')
    if (checkpoint === null) throw new RangeError('already committed')
    checkpoint = null
    return status()
  }

  function end() {
    requireOpen('end')
    requireNoReaction('end')
    if (checkpoint !== null) throw new RangeError('commit required before end')
    open = false
    actorId = null
    phaseIndex = 0
    cursor += 1
    if (cursor >= order.length) {
      cursor = 0
      round += 1
    }
    return status()
  }

  function visible(teamInput) {
    const team = keyName(teamInput, 'team')
    const visibleCells = refreshTeamVision(team)
    const mem = explored[team] ? [...explored[team]].map(parseCell) : []
    return {
      team,
      visible: sortCells(visibleCells),
      explored: sortCells(mem),
    }
  }

  function list() {
    return units.map(unitView)
  }

  function snapshot() {
    return {
      width,
      height,
      phases: phases.slice(),
      zones: zones.map((z) => ({x: z.x, y: z.y, cost: z.cost, team: z.team})),
      units: cloneUnits(units),
      order: order.slice(),
      round,
      cursor,
      open,
      phaseIndex,
      actorId,
      checkpoint: checkpoint
        ? {
            units: cloneUnits(checkpoint.units),
            explored: cloneExplored(checkpoint.explored),
            phaseIndex: checkpoint.phaseIndex,
            actorId: checkpoint.actorId,
            cursor: checkpoint.cursor,
            round: checkpoint.round,
          }
        : null,
      stack: stack.map((f) => ({actorId: f.actorId, phaseIndex: f.phaseIndex, ap: f.ap})),
      explored: cloneExplored(explored),
    }
  }

  function restore(snapInput) {
    const snap = plain(snapInput, 'snapshot')
    if (snap.width !== width || snap.height !== height) {
      throw new RangeError('snapshot grid mismatch')
    }
    if (!Array.isArray(snap.phases) || snap.phases.length !== phases.length) {
      throw new RangeError('snapshot phases mismatch')
    }
    for (let i = 0; i < phases.length; i++) {
      if (snap.phases[i] !== phases[i]) throw new RangeError('snapshot phases mismatch')
    }
    if (!Array.isArray(snap.units) || snap.units.length !== units.length) {
      throw new RangeError('snapshot units mismatch')
    }
    const nextById = Object.create(null)
    for (let i = 0; i < snap.units.length; i++) {
      const label = 'snapshot.units[' + i + ']'
      const u = loadSnapUnit(snap.units[i], i, label)
      if (nextById[u.id]) throw new RangeError('duplicate snapshot unit')
      const base = byId[u.id]
      if (!base) throw new RangeError('snapshot unknown unit "' + u.id + '"')
      assertUnitIdentity(u, base, label)
      nextById[u.id] = u
    }
    for (let i = 0; i < units.length; i++) {
      if (!nextById[units[i].id]) throw new RangeError('snapshot missing unit "' + units[i].id + '"')
    }
    if (!Array.isArray(snap.order) || snap.order.length !== order.length) {
      throw new RangeError('snapshot order mismatch')
    }
    for (let i = 0; i < order.length; i++) {
      if (snap.order[i] !== order[i]) throw new RangeError('snapshot order mismatch')
    }
    const nextRound = posInt(snap.round, 'snapshot.round')
    const nextCursor = nonNegInt(snap.cursor, 'snapshot.cursor')
    if (nextCursor >= order.length) throw new RangeError('snapshot.cursor out of range')
    if (typeof snap.open !== 'boolean') throw new TypeError('snapshot.open must be boolean')
    const nextPhase = nonNegInt(snap.phaseIndex, 'snapshot.phaseIndex')
    if (nextPhase >= phases.length) throw new RangeError('snapshot.phaseIndex out of range')
    let nextActor = null
    if (snap.actorId != null) {
      nextActor = keyName(snap.actorId, 'snapshot.actorId')
      if (!nextById[nextActor]) throw new RangeError('snapshot actor unknown')
    }
    if (snap.open) {
      if (nextActor === null) throw new TypeError('open snapshot needs actorId')
    } else if (nextActor !== null) {
      throw new RangeError('closed snapshot cannot have actorId')
    }
    if (!Array.isArray(snap.stack)) throw new TypeError('snapshot.stack must be an array')
    if (!snap.open && snap.stack.length > 0) throw new RangeError('closed snapshot cannot have stack')
    const nextStack = []
    const stackSeen = new Set()
    for (let i = 0; i < snap.stack.length; i++) {
      const label = 'snapshot.stack[' + i + ']'
      const f = plain(snap.stack[i], label)
      const fid = keyName(f.actorId, label + '.actorId')
      const frameUnit = nextById[fid]
      if (!frameUnit) throw new RangeError(label + ' actor unknown')
      if (stackSeen.has(fid) || fid === nextActor) throw new RangeError('snapshot stack cycle')
      const framePhase = nonNegInt(f.phaseIndex, label + '.phaseIndex')
      if (framePhase >= phases.length) throw new RangeError(label + ' phase out of range')
      const frameAp = nonNegInt(f.ap, label + '.ap')
      if (frameAp > frameUnit.maxAp) throw new RangeError(label + ' ap exceeds maxAp')
      stackSeen.add(fid)
      nextStack.push({actorId: fid, phaseIndex: framePhase, ap: frameAp})
    }
    const nextExplored = parseExplored(snap.explored, width, height)
    let nextCheckpoint = null
    if (snap.checkpoint != null) {
      if (!snap.open) throw new RangeError('closed snapshot cannot have checkpoint')
      const cp = plain(snap.checkpoint, 'snapshot.checkpoint')
      if (!Array.isArray(cp.units) || cp.units.length !== units.length) {
        throw new RangeError('checkpoint units mismatch')
      }
      const cpById = Object.create(null)
      const cpUnits = []
      for (let i = 0; i < cp.units.length; i++) {
        const label = 'checkpoint.units[' + i + ']'
        const row = loadSnapUnit(cp.units[i], i, label)
        if (cpById[row.id]) throw new RangeError('duplicate checkpoint unit')
        const base = byId[row.id]
        if (!base) throw new RangeError(label + ' unknown unit')
        assertUnitIdentity(row, base, label)
        cpById[row.id] = row
        cpUnits.push(row)
      }
      for (let i = 0; i < units.length; i++) {
        if (!cpById[units[i].id]) throw new RangeError('checkpoint missing unit "' + units[i].id + '"')
      }
      const cpPhase = nonNegInt(cp.phaseIndex, 'checkpoint.phaseIndex')
      if (cpPhase >= phases.length) throw new RangeError('checkpoint.phaseIndex out of range')
      const cpActor = keyName(cp.actorId, 'checkpoint.actorId')
      if (!cpById[cpActor]) throw new RangeError('checkpoint actor unknown')
      const cpCursor = nonNegInt(cp.cursor, 'checkpoint.cursor')
      if (cpCursor >= order.length) throw new RangeError('checkpoint.cursor out of range')
      nextCheckpoint = {
        units: cpUnits,
        explored: parseExplored(cp.explored, width, height),
        phaseIndex: cpPhase,
        actorId: cpActor,
        cursor: cpCursor,
        round: posInt(cp.round, 'checkpoint.round'),
      }
    }

    // Apply only after full validation so failures leave prior state intact.
    for (let i = 0; i < units.length; i++) {
      const src = nextById[units[i].id]
      units[i].initiative = src.initiative
      units[i].ap = src.ap
      units[i].x = src.x
      units[i].y = src.y
      units[i].sight = src.sight
    }
    round = nextRound
    cursor = nextCursor
    open = snap.open
    phaseIndex = nextPhase
    actorId = nextActor
    stack = nextStack
    explored = nextExplored
    checkpoint = nextCheckpoint
  }

  return {
    begin,
    advance,
    spend,
    move,
    react,
    resume,
    rollback,
    commit,
    end,
    visible,
    status,
    list,
    snapshot,
    restore,
  }
}

export default createTurns
