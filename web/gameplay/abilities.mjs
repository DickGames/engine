// Pure ability energy, cooldowns, and reserve/commit/cancel for Mauri. No imports.
// Usage: const ab=createAbilities({energy:10,maxEnergy:10,regen:1}); ab.check('dash',{cost:3,cooldown:2});
// ab.reserve('t1','dash',{cost:3,cooldown:2}); ab.commit('t1'); ab.tick();

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const MAX = Number.MAX_SAFE_INTEGER

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function keyName(key, label) {
  if (typeof key !== 'string' || !key) throw new TypeError('Expected non-empty ' + label)
  if (UNSAFE.has(key)) throw new Error('Unsafe key "' + key + '"')
  return key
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

function parseSpec(raw, label) {
  const spec = plain(raw, label)
  const keys = Object.keys(spec)
  for (const k of keys) {
    if (k !== 'cost' && k !== 'cooldown') {
      throw new TypeError(label + ' has unknown field "' + k + '"')
    }
  }
  if (!keys.includes('cost') || !keys.includes('cooldown')) {
    throw new TypeError('Expected ' + label + ' with cost and cooldown')
  }
  return {
    cost: nonNegInt(spec.cost, label + '.cost'),
    cooldown: nonNegInt(spec.cooldown, label + '.cooldown'),
  }
}

function copyConfig(raw) {
  plain(raw, 'config')
  const maxEnergy = posInt(raw.maxEnergy, 'maxEnergy')
  const energy = nonNegInt(raw.energy, 'energy')
  const regen = nonNegInt(raw.regen, 'regen')
  if (energy > maxEnergy) throw new RangeError('energy exceeds maxEnergy')
  return {energy, maxEnergy, regen}
}

function sortedRecord(src, mapValue) {
  const out = {}
  for (const key of Object.keys(src).sort()) {
    out[key] = mapValue ? mapValue(src[key], key) : src[key]
  }
  return out
}

export function createAbilities(configInput) {
  const base = copyConfig(configInput)
  let energy = base.energy
  const maxEnergy = base.maxEnergy
  const regen = base.regen
  let cooldowns = Object.create(null)
  let reserved = Object.create(null)

  function busyId(id) {
    for (const token of Object.keys(reserved)) {
      if (reserved[token].id === id) return true
    }
    return false
  }

  function check(id, specInput, allowed = true) {
    const abilityId = keyName(id, 'ability id')
    const spec = parseSpec(specInput, 'spec')
    if (allowed !== true && allowed !== false) {
      throw new TypeError('Expected boolean allowed')
    }
    if (!allowed) return {ok: false, reason: 'disabled'}
    if (busyId(abilityId)) return {ok: false, reason: 'busy'}
    if ((cooldowns[abilityId] || 0) > 0) return {ok: false, reason: 'cooldown'}
    if (energy < spec.cost) return {ok: false, reason: 'energy'}
    return {ok: true, reason: ''}
  }

  function reserve(token, id, specInput) {
    const tok = keyName(token, 'token')
    if (Object.prototype.hasOwnProperty.call(reserved, tok)) {
      throw new Error('Duplicate reserve token "' + tok + '"')
    }
    const abilityId = keyName(id, 'ability id')
    const spec = parseSpec(specInput, 'spec')
    const verdict = check(abilityId, spec, true)
    if (!verdict.ok) throw new RangeError('Cannot reserve: ' + verdict.reason)
    energy -= spec.cost
    reserved[tok] = {id: abilityId, cost: spec.cost, cooldown: spec.cooldown}
    return {id: abilityId, cost: spec.cost, cooldown: spec.cooldown}
  }

  function commit(token) {
    const tok = keyName(token, 'token')
    if (!Object.prototype.hasOwnProperty.call(reserved, tok)) {
      throw new RangeError('Unknown reserve token "' + tok + '"')
    }
    const row = reserved[tok]
    delete reserved[tok]
    if (row.cooldown > 0) cooldowns[row.id] = row.cooldown
    return {id: row.id, cooldown: row.cooldown}
  }

  function cancel(token) {
    const tok = keyName(token, 'token')
    if (!Object.prototype.hasOwnProperty.call(reserved, tok)) {
      throw new RangeError('Unknown reserve token "' + tok + '"')
    }
    const row = reserved[tok]
    delete reserved[tok]
    const next = addSafe(energy, row.cost, 'energy')
    energy = next > maxEnergy ? maxEnergy : next
    return {id: row.id, refund: row.cost}
  }

  function tick(n = 1) {
    const steps = n === undefined ? 1 : nonNegInt(n, 'n')
    if (steps === 0) return
    if (regen > 0) {
      const gain = regen * steps
      const capped = gain > MAX - energy ? MAX - energy : gain
      const next = energy + capped
      energy = next > maxEnergy ? maxEnergy : next
    }
    if (steps > 0) {
      const nextCd = Object.create(null)
      for (const id of Object.keys(cooldowns)) {
        const left = cooldowns[id] - steps
        if (left > 0) nextCd[id] = left
      }
      cooldowns = nextCd
    }
  }

  function snapshot() {
    const outReserved = {}
    for (const token of Object.keys(reserved).sort()) {
      const row = reserved[token]
      outReserved[token] = {id: row.id, cost: row.cost, cooldown: row.cooldown}
    }
    return {
      energy,
      maxEnergy,
      regen,
      cooldowns: sortedRecord(cooldowns),
      reserved: outReserved,
    }
  }

  function restore(snap) {
    plain(snap, 'snapshot')
    const nextEnergy = nonNegInt(snap.energy, 'snapshot.energy')
    const nextMax = posInt(snap.maxEnergy, 'snapshot.maxEnergy')
    const nextRegen = nonNegInt(snap.regen, 'snapshot.regen')
    if (nextEnergy > nextMax) throw new RangeError('snapshot.energy exceeds maxEnergy')
    plain(snap.cooldowns, 'snapshot.cooldowns')
    plain(snap.reserved, 'snapshot.reserved')
    const nextCooldowns = Object.create(null)
    for (const id of Object.keys(snap.cooldowns)) {
      const key = keyName(id, 'cooldown id')
      const left = nonNegInt(snap.cooldowns[id], 'snapshot.cooldowns.' + key)
      if (left > 0) nextCooldowns[key] = left
    }
    const nextReserved = Object.create(null)
    for (const token of Object.keys(snap.reserved)) {
      const tok = keyName(token, 'reserve token')
      if (Object.prototype.hasOwnProperty.call(nextReserved, tok)) {
        throw new RangeError('Duplicate reserve token in snapshot')
      }
      const row = plain(snap.reserved[token], 'snapshot.reserved.' + tok)
      const spec = parseSpec(
        {cost: row.cost, cooldown: row.cooldown},
        'snapshot.reserved.' + tok,
      )
      const abilityId = keyName(row.id, 'snapshot.reserved.' + tok + '.id')
      nextReserved[tok] = {id: abilityId, cost: spec.cost, cooldown: spec.cooldown}
    }
    for (const id of Object.keys(nextReserved)) {
      const abilityId = nextReserved[id].id
      if (busyIdFrom(nextReserved, abilityId, id)) {
        throw new RangeError('Snapshot has simultaneous "' + abilityId + '"')
      }
    }
    let reservedCost = 0
    for (const token of Object.keys(nextReserved)) reservedCost += nextReserved[token].cost
    if (reservedCost > nextEnergy) throw new RangeError('Snapshot over-reserves energy')
    if (nextMax !== maxEnergy || nextRegen !== regen) {
      throw new RangeError('Snapshot maxEnergy or regen mismatch')
    }

    energy = nextEnergy
    cooldowns = nextCooldowns
    reserved = nextReserved
  }

  function busyIdFrom(map, abilityId, skipToken) {
    for (const token of Object.keys(map)) {
      if (token === skipToken) continue
      if (map[token].id === abilityId) return true
    }
    return false
  }

  return {check, reserve, commit, cancel, tick, snapshot, restore}
}

export default createAbilities