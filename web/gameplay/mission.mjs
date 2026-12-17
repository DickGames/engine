// Authoritative grid tactics: intents, ray hits, reactions, forecast. No imports.
// Usage:
//   const m = createMission({
//     width: 5, height: 3,
//     walls: [{x:2,y:0}], cover: [{x:2,y:1}],
//     actors: [
//       {id:'a', owner:'p1', team:'red', hp:10, ap:4, x:0, y:1, power:4, initiative:10},
//       {id:'b', owner:'p2', team:'blue', hp:6, ap:3, x:4, y:1, power:3, initiative:8},
//     ],
//   })
//   m.preview({type:'attack', actor:'a', owner:'p1', version:0, target:'b'})
//   m.apply({type:'move', actor:'a', owner:'p1', version:0, x:1, y:1}); m.undo(); m.commit()

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const VERSION = 1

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

function cellKey(x, y) {
  return x + ',' + y
}

function sortCells(cells) {
  return cells.slice().sort((a, b) => a.y - b.y || a.x - b.x)
}

function copyCell(raw, label) {
  plain(raw, label)
  return {x: nonNegInt(raw.x, label + '.x'), y: nonNegInt(raw.y, label + '.y')}
}

function copyCells(raw, label, width, height) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new TypeError(label + ' must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const c = copyCell(raw[i], label + '[' + i + ']')
    if (c.x >= width || c.y >= height) throw new RangeError(label + '[' + i + '] outside grid')
    const k = cellKey(c.x, c.y)
    if (seen.has(k)) throw new RangeError(label + ' duplicate cell ' + k)
    seen.add(k)
    out.push(c)
  }
  return sortCells(out)
}

function copyActor(raw, i, width, height) {
  plain(raw, 'actors[' + i + ']')
  const id = keyName(raw.id, 'actors[' + i + '].id')
  const owner = keyName(raw.owner, 'actors[' + i + '].owner')
  const team = keyName(raw.team, 'actors[' + i + '].team')
  const hp = nonNegInt(raw.hp, 'actors[' + i + '].hp')
  const ap = nonNegInt(raw.ap, 'actors[' + i + '].ap')
  const x = nonNegInt(raw.x, 'actors[' + i + '].x')
  const y = nonNegInt(raw.y, 'actors[' + i + '].y')
  if (x >= width || y >= height) throw new RangeError('actor "' + id + '" outside grid')
  const power = raw.power === undefined ? 1 : nonNegInt(raw.power, 'actors[' + i + '].power')
  const initiative =
    raw.initiative === undefined ? 0 : nonNegInt(raw.initiative, 'actors[' + i + '].initiative')
  return {
    id,
    owner,
    team,
    hp,
    maxHp: hp,
    ap,
    maxAp: ap,
    x,
    y,
    power,
    initiative,
    guarding: false,
  }
}

function actorView(a) {
  return {
    id: a.id,
    owner: a.owner,
    team: a.team,
    hp: a.hp,
    maxHp: a.maxHp,
    ap: a.ap,
    maxAp: a.maxAp,
    x: a.x,
    y: a.y,
    power: a.power,
    initiative: a.initiative,
    guarding: a.guarding,
  }
}

function cloneActors(list) {
  return list.map(actorView)
}

function initiativeOrder(actors) {
  const indexed = actors.map((a, i) => ({id: a.id, initiative: a.initiative, _i: i}))
  indexed.sort((a, b) => b.initiative - a.initiative || a._i - b._i)
  return indexed.map((r) => r.id)
}

/** Bresenham cells from (x0,y0) to (x1,y1), inclusive. */
export function rayCells(x0, y0, x1, y1) {
  if (
    !Number.isInteger(x0) ||
    !Number.isInteger(y0) ||
    !Number.isInteger(x1) ||
    !Number.isInteger(y1)
  ) {
    throw new TypeError('ray coordinates must be integers')
  }
  const points = []
  let x = x0
  let y = y0
  const dx = Math.abs(x1 - x0)
  const sx = x0 < x1 ? 1 : -1
  const dy = -Math.abs(y1 - y0)
  const sy = y0 < y1 ? 1 : -1
  let err = dx + dy
  for (;;) {
    points.push({x, y})
    if (x === x1 && y === y1) break
    const e2 = 2 * err
    if (e2 >= dy) {
      err += dy
      x += sx
    }
    if (e2 <= dx) {
      err += dx
      y += sy
    }
  }
  return points
}

function setFromCells(cells) {
  const s = new Set()
  for (let i = 0; i < cells.length; i++) s.add(cellKey(cells[i].x, cells[i].y))
  return s
}

function livingTeams(actors) {
  const teams = new Set()
  for (let i = 0; i < actors.length; i++) {
    if (actors[i].hp > 0) teams.add(actors[i].team)
  }
  return [...teams].sort()
}

function victoryOf(actors) {
  const teams = livingTeams(actors)
  if (teams.length === 1) return teams[0]
  if (teams.length === 0) return null
  return null
}

export function createMission(configInput) {
  const cfg = plain(configInput, 'config')
  const width = posInt(cfg.width, 'width')
  const height = posInt(cfg.height, 'height')
  const walls = copyCells(cfg.walls !== undefined ? cfg.walls : cfg.solids, 'walls', width, height)
  const cover = copyCells(cfg.cover, 'cover', width, height)
  const wallSet = setFromCells(walls)
  const coverSet = setFromCells(cover)
  for (const k of coverSet) {
    if (wallSet.has(k)) throw new RangeError('cover cell overlaps wall ' + k)
  }

  if (!Array.isArray(cfg.actors) || cfg.actors.length === 0) {
    throw new TypeError('actors must be a non-empty array')
  }
  const actors = []
  const byId = Object.create(null)
  const occ = new Map()
  for (let i = 0; i < cfg.actors.length; i++) {
    const a = copyActor(cfg.actors[i], i, width, height)
    if (byId[a.id]) throw new RangeError('duplicate actor id "' + a.id + '"')
    const ck = cellKey(a.x, a.y)
    if (wallSet.has(ck)) throw new RangeError('actor "' + a.id + '" on wall')
    if (occ.has(ck)) throw new RangeError('actor "' + a.id + '" overlaps another')
    byId[a.id] = a
    occ.set(ck, a.id)
    actors.push(a)
  }

  const moveCost = cfg.moveCost === undefined ? 1 : nonNegInt(cfg.moveCost, 'moveCost')
  const attackCost = cfg.attackCost === undefined ? 1 : nonNegInt(cfg.attackCost, 'attackCost')
  const guardCost = cfg.guardCost === undefined ? 1 : nonNegInt(cfg.guardCost, 'guardCost')

  let order = initiativeOrder(actors).filter((id) => byId[id].hp > 0)
  let cursor = 0
  let round = 1
  let version = 0
  let pending = null
  let events = []

  function rebuildOcc() {
    occ.clear()
    for (let i = 0; i < actors.length; i++) {
      if (actors[i].hp <= 0) continue
      occ.set(cellKey(actors[i].x, actors[i].y), actors[i].id)
    }
  }

  function currentActor() {
    if (order.length === 0) return null
    return byId[order[cursor]] || null
  }

  function capturePending() {
    pending = {
      actors: cloneActors(actors),
      order: order.slice(),
      cursor,
      round,
      version,
      events: events.slice(),
    }
  }

  function applyPending(cp) {
    for (let i = 0; i < actors.length; i++) {
      const src = cp.actors.find((u) => u.id === actors[i].id)
      if (!src) throw new RangeError('pending missing actor')
      actors[i].hp = src.hp
      actors[i].maxHp = src.maxHp
      actors[i].ap = src.ap
      actors[i].maxAp = src.maxAp
      actors[i].x = src.x
      actors[i].y = src.y
      actors[i].power = src.power
      actors[i].initiative = src.initiative
      actors[i].guarding = src.guarding
      actors[i].owner = src.owner
      actors[i].team = src.team
    }
    order = cp.order.slice()
    cursor = cp.cursor
    round = cp.round
    version = cp.version
    events = cp.events.slice()
    rebuildOcc()
  }

  function status() {
    const actor = currentActor()
    const win = victoryOf(actors)
    return {
      round,
      version,
      actor: actor && actor.hp > 0 ? actor.id : null,
      team: actor && actor.hp > 0 ? actor.team : null,
      owner: actor && actor.hp > 0 ? actor.owner : null,
      ap: actor && actor.hp > 0 ? actor.ap : 0,
      pending: pending !== null,
      victory: win,
      living: livingTeams(actors),
      events: events.slice(),
    }
  }

  function list() {
    return actors
      .slice()
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .map(actorView)
  }

  /**
   * Physical ray from origin cell to target cell.
   * Intermediate walls occlude. First living actor after origin is hit.
   * Cover cells before the hit reduce damage factor.
   */
  function castRay(x0, y0, x1, y1, exceptId) {
    const cells = rayCells(x0, y0, x1, y1)
    let covered = false
    for (let i = 1; i < cells.length; i++) {
      const c = cells[i]
      const k = cellKey(c.x, c.y)
      if (wallSet.has(k)) {
        return {kind: 'wall', x: c.x, y: c.y, cover: covered, cells}
      }
      const aid = occ.get(k)
      if (aid && aid !== exceptId) {
        return {kind: 'actor', actor: aid, x: c.x, y: c.y, cover: covered, cells}
      }
      if (coverSet.has(k) && !(c.x === x1 && c.y === y1)) covered = true
    }
    if (coverSet.has(cellKey(x1, y1))) covered = true
    return {kind: 'clear', x: x1, y: y1, cover: covered, cells}
  }

  function damageFor(attacker, covered) {
    const raw = attacker.power
    if (!covered) return raw
    return Math.floor(raw / 2)
  }

  function requireLiveTurn(intent) {
    plain(intent, 'intent')
    const type = keyName(intent.type, 'intent.type')
    if (type !== 'move' && type !== 'attack' && type !== 'guard') {
      throw new RangeError('intent.type must be move, attack, or guard')
    }
    const actorId = keyName(intent.actor, 'intent.actor')
    const owner = keyName(intent.owner, 'intent.owner')
    const ver = nonNegInt(intent.version, 'intent.version')
    const win = victoryOf(actors)
    if (win !== null) throw new RangeError('mission already decided')
    const actor = byId[actorId]
    if (!actor) throw new RangeError('unknown actor "' + actorId + '"')
    if (actor.hp <= 0) throw new RangeError('actor "' + actorId + '" defeated')
    const cur = currentActor()
    if (!cur || cur.id !== actorId) throw new RangeError('not actor turn')
    if (actor.owner !== owner) throw new RangeError('owner mismatch')
    if (ver !== version) throw new RangeError('stale version')
    return {type, actor, owner, ver}
  }

  function spend(actor, cost, label) {
    if (cost > actor.ap) throw new RangeError('insufficient AP for ' + label)
    actor.ap -= cost
  }

  function hitActor(attacker, target, covered, tag) {
    const dmg = damageFor(attacker, covered)
    target.hp = Math.max(0, target.hp - dmg)
    const ev = {
      type: 'hit',
      tag,
      from: attacker.id,
      to: target.id,
      damage: dmg,
      cover: covered,
      hp: target.hp,
    }
    events.push(ev)
    if (target.hp === 0) {
      target.guarding = false
      events.push({type: 'defeat', actor: target.id, team: target.team})
      rebuildOcc()
      pruneOrder()
    }
    return ev
  }

  function pruneOrder() {
    const alive = order.filter((id) => byId[id] && byId[id].hp > 0)
    if (alive.length === 0) {
      order = []
      cursor = 0
      return
    }
    const curId = order[cursor]
    order = alive
    let idx = order.indexOf(curId)
    if (idx < 0) idx = cursor % order.length
    cursor = idx
  }

  function advanceTurn() {
    if (order.length === 0) return
    cursor += 1
    if (cursor >= order.length) {
      cursor = 0
      round += 1
      order = initiativeOrder(actors).filter((id) => byId[id].hp > 0)
    }
    const next = currentActor()
    if (next) {
      next.ap = next.maxAp
      next.guarding = false
    }
    version += 1
  }

  function losClear(a, b) {
    const hit = castRay(a.x, a.y, b.x, b.y, a.id)
    return hit.kind === 'actor' && hit.actor === b.id
  }

  function runReactions(mover) {
    const chain = []
    const guards = actors
      .filter((g) => g.hp > 0 && g.guarding && g.team !== mover.team)
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    for (let i = 0; i < guards.length; i++) {
      const g = guards[i]
      if (mover.hp <= 0) break
      if (!losClear(g, mover)) continue
      const covered = castRay(g.x, g.y, mover.x, mover.y, g.id).cover
      const ev = hitActor(g, mover, covered, 'reaction')
      chain.push(ev)
      events.push({type: 'reaction', from: g.id, to: mover.id})
    }
    return chain
  }

  function execMove(actor, x, y) {
    const nx = nonNegInt(x, 'intent.x')
    const ny = nonNegInt(y, 'intent.y')
    if (nx >= width || ny >= height) throw new RangeError('destination outside grid')
    const dk = cellKey(nx, ny)
    if (wallSet.has(dk)) throw new RangeError('destination blocked by wall')
    if (occ.has(dk) && occ.get(dk) !== actor.id) throw new RangeError('destination occupied')
    const steps = Math.abs(nx - actor.x) + Math.abs(ny - actor.y)
    if (steps === 0) throw new RangeError('destination equals origin')
    const cost = steps * moveCost
    spend(actor, cost, 'move')
    occ.delete(cellKey(actor.x, actor.y))
    actor.x = nx
    actor.y = ny
    occ.set(dk, actor.id)
    actor.guarding = false
    events.push({type: 'move', actor: actor.id, x: nx, y: ny, cost, steps})
    const reactions = runReactions(actor)
    return {type: 'move', cost, steps, reactions}
  }

  function execAttack(actor, targetId) {
    const tid = keyName(targetId, 'intent.target')
    const target = byId[tid]
    if (!target) throw new RangeError('unknown target "' + tid + '"')
    if (target.hp <= 0) throw new RangeError('target defeated')
    if (target.id === actor.id) throw new RangeError('cannot attack self')
    spend(actor, attackCost, 'attack')
    const hit = castRay(actor.x, actor.y, target.x, target.y, actor.id)
    if (hit.kind === 'wall') throw new RangeError('attack occluded by wall')
    if (hit.kind === 'actor' && hit.actor !== target.id) {
      throw new RangeError('attack occluded by actor "' + hit.actor + '"')
    }
    if (hit.kind === 'clear') throw new RangeError('attack missed target cell')
    actor.guarding = false
    const ev = hitActor(actor, target, hit.cover, 'attack')
    return {type: 'attack', cost: attackCost, hit: ev, cover: hit.cover}
  }

  function execGuard(actor) {
    spend(actor, guardCost, 'guard')
    actor.guarding = true
    events.push({type: 'guard', actor: actor.id})
    return {type: 'guard', cost: guardCost}
  }

  function executeIntent(intent) {
    const parsed = requireLiveTurn(intent)
    let receipt
    if (parsed.type === 'move') receipt = execMove(parsed.actor, intent.x, intent.y)
    else if (parsed.type === 'attack') receipt = execAttack(parsed.actor, intent.target)
    else receipt = execGuard(parsed.actor)
    return {...receipt, status: status()}
  }

  function apply(intent) {
    const started = pending === null
    if (started) capturePending()
    const rollback = {
      actors: cloneActors(actors),
      order: order.slice(),
      cursor,
      round,
      version,
      events: events.slice(),
    }
    try {
      return executeIntent(intent)
    } catch (err) {
      applyPending(rollback)
      if (started) pending = null
      throw err
    }
  }

  function undo() {
    if (pending === null) throw new RangeError('nothing to undo')
    applyPending(pending)
    pending = null
    return status()
  }

  function commit() {
    if (pending === null) throw new RangeError('nothing to commit')
    pending = null
    const win = victoryOf(actors)
    if (win === null) advanceTurn()
    else version += 1
    return status()
  }

  function cloneFromSnap(snap) {
    const sim = createMission({
      width: snap.width,
      height: snap.height,
      walls: snap.walls,
      cover: snap.cover,
      actors: snap.actors.map((a) => ({
        id: a.id,
        owner: a.owner,
        team: a.team,
        hp: a.maxHp,
        ap: a.maxAp,
        x: a.x,
        y: a.y,
        power: a.power,
        initiative: a.initiative,
      })),
      moveCost: snap.moveCost,
      attackCost: snap.attackCost,
      guardCost: snap.guardCost,
    })
    sim.restore(snap)
    return sim
  }

  function preview(intent) {
    const snap = snapshot()
    const sim = cloneFromSnap(snap)
    const receipt = sim.apply(intent)
    const after = sim.commit()
    return {
      receipt,
      status: after,
      actors: sim.list(),
      events: after.events,
      victory: after.victory,
    }
  }

  function snapshot() {
    return {
      version: VERSION,
      width,
      height,
      moveCost,
      attackCost,
      guardCost,
      walls: sortCells(walls),
      cover: sortCells(cover),
      actors: list().map((a) => ({
        id: a.id,
        owner: a.owner,
        team: a.team,
        hp: a.hp,
        maxHp: a.maxHp,
        ap: a.ap,
        maxAp: a.maxAp,
        x: a.x,
        y: a.y,
        power: a.power,
        initiative: a.initiative,
        guarding: a.guarding,
      })),
      order: order.slice(),
      cursor,
      round,
      stateVersion: version,
      pending: pending
        ? {
            actors: pending.actors.map(actorView).sort((a, b) => (a.id < b.id ? -1 : 1)),
            order: pending.order.slice(),
            cursor: pending.cursor,
            round: pending.round,
            version: pending.version,
            events: pending.events.slice(),
          }
        : null,
      events: events.slice(),
    }
  }

  function restore(raw) {
    const snap = plain(raw, 'snapshot')
    if (snap.version !== VERSION) throw new RangeError('Unsupported snapshot version')
    if (posInt(snap.width, 'snapshot.width') !== width) {
      throw new RangeError('snapshot.width mismatch')
    }
    if (posInt(snap.height, 'snapshot.height') !== height) {
      throw new RangeError('snapshot.height mismatch')
    }
    if (nonNegInt(snap.moveCost, 'snapshot.moveCost') !== moveCost) {
      throw new RangeError('snapshot.moveCost mismatch')
    }
    if (nonNegInt(snap.attackCost, 'snapshot.attackCost') !== attackCost) {
      throw new RangeError('snapshot.attackCost mismatch')
    }
    if (nonNegInt(snap.guardCost, 'snapshot.guardCost') !== guardCost) {
      throw new RangeError('snapshot.guardCost mismatch')
    }

    const nextWalls = copyCells(snap.walls, 'snapshot.walls', width, height)
    if (JSON.stringify(sortCells(nextWalls)) !== JSON.stringify(sortCells(walls))) {
      throw new RangeError('snapshot.walls mismatch')
    }
    const nextCover = copyCells(snap.cover, 'snapshot.cover', width, height)
    if (JSON.stringify(sortCells(nextCover)) !== JSON.stringify(sortCells(cover))) {
      throw new RangeError('snapshot.cover mismatch')
    }

    if (!Array.isArray(snap.actors)) throw new TypeError('snapshot.actors must be an array')
    if (snap.actors.length !== actors.length) throw new RangeError('snapshot.actors length mismatch')

    const nextActors = []
    const seen = new Set()
    for (let i = 0; i < snap.actors.length; i++) {
      const row = plain(snap.actors[i], 'snapshot.actors[' + i + ']')
      const id = keyName(row.id, 'snapshot.actors[' + i + '].id')
      if (!byId[id]) throw new RangeError('snapshot unknown actor "' + id + '"')
      if (seen.has(id)) throw new RangeError('snapshot duplicate actor "' + id + '"')
      seen.add(id)
      const base = byId[id]
      const owner = keyName(row.owner, 'snapshot.actors[' + i + '].owner')
      if (owner !== base.owner) throw new RangeError('snapshot owner mismatch for "' + id + '"')
      const team = keyName(row.team, 'snapshot.actors[' + i + '].team')
      if (team !== base.team) throw new RangeError('snapshot team mismatch for "' + id + '"')
      const maxHp = nonNegInt(row.maxHp, 'snapshot.actors[' + i + '].maxHp')
      const hp = nonNegInt(row.hp, 'snapshot.actors[' + i + '].hp')
      if (hp > maxHp) throw new RangeError('snapshot hp exceeds maxHp')
      const maxAp = nonNegInt(row.maxAp, 'snapshot.actors[' + i + '].maxAp')
      const ap = nonNegInt(row.ap, 'snapshot.actors[' + i + '].ap')
      if (ap > maxAp) throw new RangeError('snapshot ap exceeds maxAp')
      const x = nonNegInt(row.x, 'snapshot.actors[' + i + '].x')
      const y = nonNegInt(row.y, 'snapshot.actors[' + i + '].y')
      if (x >= width || y >= height) throw new RangeError('snapshot actor outside grid')
      const power = nonNegInt(row.power, 'snapshot.actors[' + i + '].power')
      const initiative = nonNegInt(row.initiative, 'snapshot.actors[' + i + '].initiative')
      if (row.guarding !== true && row.guarding !== false) {
        throw new TypeError('snapshot.actors[' + i + '].guarding must be boolean')
      }
      if (wallSet.has(cellKey(x, y)) && hp > 0) {
        throw new RangeError('snapshot actor on wall')
      }
      nextActors.push({
        id,
        owner,
        team,
        hp,
        maxHp,
        ap,
        maxAp,
        x,
        y,
        power,
        initiative,
        guarding: row.guarding,
      })
    }
    for (let i = 0; i < actors.length; i++) {
      if (!seen.has(actors[i].id)) throw new RangeError('snapshot missing actor "' + actors[i].id + '"')
    }

    if (!Array.isArray(snap.order)) throw new TypeError('snapshot.order must be an array')
    const nextOrder = []
    const orderSeen = new Set()
    for (let i = 0; i < snap.order.length; i++) {
      const id = keyName(snap.order[i], 'snapshot.order[' + i + ']')
      if (!seen.has(id)) throw new RangeError('snapshot.order unknown "' + id + '"')
      if (orderSeen.has(id)) throw new RangeError('snapshot.order duplicate')
      orderSeen.add(id)
      nextOrder.push(id)
    }
    const nextCursor = nonNegInt(snap.cursor, 'snapshot.cursor')
    if (nextOrder.length > 0 && nextCursor >= nextOrder.length) {
      throw new RangeError('snapshot.cursor out of range')
    }
    const nextRound = posInt(snap.round, 'snapshot.round')
    const nextVersion = nonNegInt(snap.stateVersion, 'snapshot.stateVersion')
    if (!Array.isArray(snap.events)) throw new TypeError('snapshot.events must be an array')
    const nextEvents = snap.events.map((e, i) => {
      plain(e, 'snapshot.events[' + i + ']')
      return {...e}
    })

    let nextPending = null
    if (snap.pending !== null && snap.pending !== undefined) {
      const p = plain(snap.pending, 'snapshot.pending')
      if (!Array.isArray(p.actors)) throw new TypeError('snapshot.pending.actors must be an array')
      nextPending = {
        actors: p.actors.map((row, i) => {
          plain(row, 'snapshot.pending.actors[' + i + ']')
          return actorView({
            id: keyName(row.id, 'pending.actor.id'),
            owner: keyName(row.owner, 'pending.actor.owner'),
            team: keyName(row.team, 'pending.actor.team'),
            hp: nonNegInt(row.hp, 'pending.actor.hp'),
            maxHp: nonNegInt(row.maxHp, 'pending.actor.maxHp'),
            ap: nonNegInt(row.ap, 'pending.actor.ap'),
            maxAp: nonNegInt(row.maxAp, 'pending.actor.maxAp'),
            x: nonNegInt(row.x, 'pending.actor.x'),
            y: nonNegInt(row.y, 'pending.actor.y'),
            power: nonNegInt(row.power, 'pending.actor.power'),
            initiative: nonNegInt(row.initiative, 'pending.actor.initiative'),
            guarding: row.guarding === true,
          })
        }),
        order: Array.isArray(p.order) ? p.order.map((id) => keyName(id, 'pending.order')) : [],
        cursor: nonNegInt(p.cursor, 'pending.cursor'),
        round: posInt(p.round, 'pending.round'),
        version: nonNegInt(p.version, 'pending.version'),
        events: Array.isArray(p.events) ? p.events.map((e) => ({...plain(e, 'pending.event')})) : [],
      }
    }

    // Atomic assign after full validation
    const byNext = Object.create(null)
    for (const a of nextActors) byNext[a.id] = a
    for (let i = 0; i < actors.length; i++) {
      const src = byNext[actors[i].id]
      actors[i].hp = src.hp
      actors[i].maxHp = src.maxHp
      actors[i].ap = src.ap
      actors[i].maxAp = src.maxAp
      actors[i].x = src.x
      actors[i].y = src.y
      actors[i].power = src.power
      actors[i].initiative = src.initiative
      actors[i].guarding = src.guarding
    }
    order = nextOrder
    cursor = nextCursor
    round = nextRound
    version = nextVersion
    events = nextEvents
    pending = nextPending
    rebuildOcc()
    return snapshot()
  }

  function ray(fromId, toId) {
    const a = byId[keyName(fromId, 'from')]
    const b = byId[keyName(toId, 'to')]
    if (!a || !b) throw new RangeError('unknown ray endpoint')
    return castRay(a.x, a.y, b.x, b.y, a.id)
  }

  return {
    status,
    list,
    walls: () => sortCells(walls),
    cover: () => sortCells(cover),
    ray,
    apply,
    undo,
    commit,
    preview,
    snapshot,
    restore,
  }
}

export default createMission
