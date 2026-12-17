// Pure stack inventory: weight/volume caps, reservations, equip, wear/repair.
// Usage: const bag=createInventory({potion:{weight:1,volume:1},sword:{weight:5,volume:2,slot:'hand',durability:10}},{weight:20})
// bag.add('potion',3); bag.reserve('craft','potion',1); bag.equip('sword'); bag.snapshot()

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError('Expected finite ' + label)
  }
  return n === 0 ? 0 : n
}

function nonNeg(n, label) {
  const v = finite(n, label)
  if (v < 0) throw new RangeError('Expected non-negative ' + label)
  return v
}

function keyName(key, label) {
  if (typeof key !== 'string' || !key) throw new TypeError('Expected non-empty ' + label)
  if (UNSAFE.has(key)) throw new Error('Unsafe key "' + key + '"')
  return key
}

function countN(n, label) {
  if (n === undefined) return 1
  if (!Number.isInteger(n) || n <= 0) throw new RangeError('Expected positive integer ' + label)
  return n
}

function copyCatalog(src) {
  plain(src, 'catalog')
  const out = Object.create(null)
  for (const id of Object.keys(src)) {
    keyName(id, 'catalog id')
    const raw = plain(src[id], 'catalog.' + id)
    const entry = {
      weight: nonNeg(raw.weight, 'catalog.' + id + '.weight'),
      volume: nonNeg(raw.volume, 'catalog.' + id + '.volume'),
    }
    if (raw.slot !== undefined) entry.slot = keyName(raw.slot, 'catalog.' + id + '.slot')
    if (raw.durability !== undefined) {
      const d = finite(raw.durability, 'catalog.' + id + '.durability')
      if (!Number.isInteger(d) || d <= 0) {
        throw new RangeError('Expected positive integer catalog.' + id + '.durability')
      }
      entry.durability = d
    }
    out[id] = entry
  }
  return out
}

function copyLimits(src) {
  if (src == null) return Object.create(null)
  plain(src, 'limits')
  const out = Object.create(null)
  if (src.weight !== undefined) out.weight = nonNeg(src.weight, 'limits.weight')
  if (src.volume !== undefined) out.volume = nonNeg(src.volume, 'limits.volume')
  return out
}

function sortedKeys(obj) {
  return Object.keys(obj).sort()
}

export function createInventory(catalogInput, limitsInput) {
  const catalog = copyCatalog(catalogInput)
  const limits = copyLimits(limitsInput)
  let items = Object.create(null)
  let reserved = Object.create(null)
  let equipped = Object.create(null)
  let durability = Object.create(null)

  function known(id) {
    return Object.prototype.hasOwnProperty.call(catalog, id)
  }

  function requireItem(id) {
    const key = keyName(id, 'id')
    if (!known(key)) throw new RangeError('Unknown item "' + key + '"')
    return key
  }

  function owned(id) {
    return items[id] || 0
  }

  function reservedOf(id) {
    let n = 0
    for (const token of Object.keys(reserved)) {
      const row = reserved[token]
      if (row.id === id) n += row.n
    }
    return n
  }

  function equippedOf(id) {
    for (const slot of Object.keys(equipped)) {
      if (equipped[slot] === id) return 1
    }
    return 0
  }

  function availableOf(id) {
    return owned(id) - reservedOf(id) - equippedOf(id)
  }

  function totals(extraId, extraN) {
    let weight = 0
    let volume = 0
    const ids = new Set(Object.keys(items))
    if (extraId) ids.add(extraId)
    for (const id of ids) {
      let n = owned(id)
      if (extraId === id) n += extraN
      if (n <= 0) continue
      const entry = catalog[id]
      weight += entry.weight * n
      volume += entry.volume * n
    }
    return {
      weight: weight === 0 ? 0 : weight,
      volume: volume === 0 ? 0 : volume,
    }
  }

  function assertFit(extraId, extraN) {
    const used = totals(extraId, extraN)
    if (limits.weight !== undefined && used.weight > limits.weight) {
      throw new RangeError('Weight limit exceeded')
    }
    if (limits.volume !== undefined && used.volume > limits.volume) {
      throw new RangeError('Volume limit exceeded')
    }
  }

  function ensureDurability(id) {
    const max = catalog[id].durability
    if (max === undefined) return
    if (!Object.prototype.hasOwnProperty.call(durability, id)) durability[id] = max
  }

  function clearIfEmpty(id) {
    if (owned(id) > 0) return
    delete items[id]
    delete durability[id]
    for (const slot of Object.keys(equipped)) {
      if (equipped[slot] === id) delete equipped[slot]
    }
  }

  function addCount(id, n) {
    items[id] = owned(id) + n
    ensureDurability(id)
  }

  function removeCount(id, n) {
    const next = owned(id) - n
    if (next < 0) throw new RangeError('Insufficient "' + id + '"')
    if (next === 0) delete items[id]
    else items[id] = next
    clearIfEmpty(id)
  }

  function available(id) {
    return availableOf(requireItem(id))
  }

  function add(id, n) {
    const key = requireItem(id)
    const count = countN(n, 'n')
    assertFit(key, count)
    addCount(key, count)
    return availableOf(key)
  }

  function reserve(token, id, n) {
    const tok = keyName(token, 'token')
    if (Object.prototype.hasOwnProperty.call(reserved, tok)) {
      throw new Error('Duplicate reserve token "' + tok + '"')
    }
    const key = requireItem(id)
    const count = countN(n, 'n')
    if (availableOf(key) < count) throw new RangeError('Insufficient available "' + key + '"')
    reserved[tok] = {id: key, n: count}
    return availableOf(key)
  }

  function release(token) {
    const tok = keyName(token, 'token')
    if (!Object.prototype.hasOwnProperty.call(reserved, tok)) {
      throw new RangeError('Unknown reserve token "' + tok + '"')
    }
    const row = reserved[tok]
    delete reserved[tok]
    return availableOf(row.id)
  }

  function consume(token) {
    const tok = keyName(token, 'token')
    if (!Object.prototype.hasOwnProperty.call(reserved, tok)) {
      throw new RangeError('Unknown reserve token "' + tok + '"')
    }
    const row = reserved[tok]
    delete reserved[tok]
    removeCount(row.id, row.n)
    return availableOf(row.id)
  }

  function transfer(other, id, n) {
    if (other == null || typeof other !== 'object' || typeof other.add !== 'function') {
      throw new TypeError('Expected inventory')
    }
    const key = requireItem(id)
    const count = countN(n, 'n')
    if (availableOf(key) < count) throw new RangeError('Insufficient available "' + key + '"')
    const prevDur = Object.prototype.hasOwnProperty.call(durability, key) ? durability[key] : undefined
    const removingAll = owned(key) === count
    removeCount(key, count)
    try {
      other.add(key, count)
    } catch (err) {
      addCount(key, count)
      if (removingAll && prevDur !== undefined) durability[key] = prevDur
      throw err
    }
    return availableOf(key)
  }

  function equip(id) {
    const key = requireItem(id)
    const slot = catalog[key].slot
    if (slot === undefined) throw new RangeError('Item "' + key + '" has no slot')
    if (Object.prototype.hasOwnProperty.call(equipped, slot)) {
      throw new Error('Slot "' + slot + '" occupied')
    }
    if (availableOf(key) < 1) throw new RangeError('Insufficient available "' + key + '"')
    equipped[slot] = key
    return slot
  }

  function unequip(slot) {
    const name = keyName(slot, 'slot')
    if (!Object.prototype.hasOwnProperty.call(equipped, name)) {
      throw new RangeError('Empty slot "' + name + '"')
    }
    const id = equipped[name]
    delete equipped[name]
    return id
  }

  function wear(id, amount) {
    const key = requireItem(id)
    const max = catalog[key].durability
    if (max === undefined) throw new RangeError('Item "' + key + '" has no durability')
    if (owned(key) < 1) throw new RangeError('Missing "' + key + '"')
    const amt = finite(amount, 'amount')
    if (!Number.isInteger(amt) || amt <= 0) throw new RangeError('Expected positive integer amount')
    ensureDurability(key)
    if (durability[key] < amt) throw new RangeError('Durability overspend')
    durability[key] -= amt
    return durability[key]
  }

  function repair(id, amount) {
    const key = requireItem(id)
    const max = catalog[key].durability
    if (max === undefined) throw new RangeError('Item "' + key + '" has no durability')
    if (owned(key) < 1) throw new RangeError('Missing "' + key + '"')
    const amt = finite(amount, 'amount')
    if (!Number.isInteger(amt) || amt <= 0) throw new RangeError('Expected positive integer amount')
    ensureDurability(key)
    if (durability[key] + amt > max) throw new RangeError('Durability overspend')
    durability[key] += amt
    return durability[key]
  }

  function snapshot() {
    const outItems = {}
    for (const id of sortedKeys(items)) outItems[id] = items[id]
    const outReserved = {}
    for (const token of sortedKeys(reserved)) {
      const row = reserved[token]
      outReserved[token] = {id: row.id, n: row.n}
    }
    const outEquipped = {}
    for (const slot of sortedKeys(equipped)) outEquipped[slot] = equipped[slot]
    const outDurability = {}
    for (const id of sortedKeys(durability)) outDurability[id] = durability[id]
    return {
      items: outItems,
      reserved: outReserved,
      equipped: outEquipped,
      durability: outDurability,
    }
  }

  function restore(snap) {
    plain(snap, 'snapshot')
    plain(snap.items, 'snapshot.items')
    plain(snap.reserved, 'snapshot.reserved')
    plain(snap.equipped, 'snapshot.equipped')
    plain(snap.durability, 'snapshot.durability')

    const nextItems = Object.create(null)
    for (const id of Object.keys(snap.items)) {
      const key = requireItem(id)
      const n = snap.items[id]
      if (!Number.isInteger(n) || n <= 0) throw new RangeError('Expected positive integer count')
      nextItems[key] = n
    }

    const nextReserved = Object.create(null)
    const reservedNeed = Object.create(null)
    for (const token of Object.keys(snap.reserved)) {
      keyName(token, 'token')
      const row = plain(snap.reserved[token], 'snapshot.reserved.' + token)
      const id = requireItem(row.id)
      const n = countN(row.n, 'n')
      nextReserved[token] = {id, n}
      reservedNeed[id] = (reservedNeed[id] || 0) + n
    }

    const nextEquipped = Object.create(null)
    const equippedNeed = Object.create(null)
    for (const slot of Object.keys(snap.equipped)) {
      keyName(slot, 'slot')
      const id = requireItem(snap.equipped[slot])
      if (catalog[id].slot !== slot) {
        throw new RangeError('Item "' + id + '" does not use slot "' + slot + '"')
      }
      if (Object.prototype.hasOwnProperty.call(nextEquipped, slot)) {
        throw new Error('Duplicate slot "' + slot + '"')
      }
      nextEquipped[slot] = id
      equippedNeed[id] = (equippedNeed[id] || 0) + 1
    }

    for (const id of Object.keys(reservedNeed)) {
      const need = reservedNeed[id] + (equippedNeed[id] || 0)
      if ((nextItems[id] || 0) < need) {
        throw new RangeError('Snapshot over-reserves "' + id + '"')
      }
    }
    for (const id of Object.keys(equippedNeed)) {
      if ((nextItems[id] || 0) < equippedNeed[id] + (reservedNeed[id] || 0)) {
        throw new RangeError('Snapshot over-equips "' + id + '"')
      }
    }

    const nextDurability = Object.create(null)
    for (const id of Object.keys(snap.durability)) {
      const key = requireItem(id)
      const max = catalog[key].durability
      if (max === undefined) throw new RangeError('Item "' + key + '" has no durability')
      if ((nextItems[key] || 0) < 1) throw new RangeError('Durability without item "' + key + '"')
      const d = snap.durability[id]
      if (!Number.isInteger(d) || d < 0 || d > max) {
        throw new RangeError('Invalid durability for "' + key + '"')
      }
      nextDurability[key] = d
    }
    for (const id of Object.keys(nextItems)) {
      if (catalog[id].durability !== undefined && !Object.prototype.hasOwnProperty.call(nextDurability, id)) {
        nextDurability[id] = catalog[id].durability
      }
    }

    const prevItems = items
    const prevReserved = reserved
    const prevEquipped = equipped
    const prevDurability = durability
    items = nextItems
    reserved = nextReserved
    equipped = nextEquipped
    durability = nextDurability
    try {
      assertFit(null, 0)
    } catch (err) {
      items = prevItems
      reserved = prevReserved
      equipped = prevEquipped
      durability = prevDurability
      throw err
    }
  }

  return {
    add,
    reserve,
    release,
    consume,
    available,
    transfer,
    equip,
    unequip,
    wear,
    repair,
    snapshot,
    restore,
  }
}

export default createInventory
