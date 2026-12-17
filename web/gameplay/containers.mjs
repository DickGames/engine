// Nested container tree: recursive weight/volume/slots, atomic moves, equip pickup.
// Usage: const c=createContainers({bag:{weight:1,volume:1,slots:4,capacityWeight:10,capacityVolume:8,slot:'back'},gem:{weight:2,volume:1}})
// c.create('pack','bag'); c.equip('pack'); c.create('g','gem'); c.pickup('g'); c.move('g','pack'); c.snapshot()

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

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

function nonNeg(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError('Expected finite ' + label)
  }
  if (n < 0) throw new RangeError('Expected non-negative ' + label)
  return n === 0 ? 0 : n
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError('Expected positive integer ' + label)
  }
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
    if (raw.slots !== undefined) {
      entry.slots = posInt(raw.slots, 'catalog.' + id + '.slots')
      if (raw.capacityWeight !== undefined) {
        entry.capacityWeight = nonNeg(raw.capacityWeight, 'catalog.' + id + '.capacityWeight')
      }
      if (raw.capacityVolume !== undefined) {
        entry.capacityVolume = nonNeg(raw.capacityVolume, 'catalog.' + id + '.capacityVolume')
      }
    } else if (raw.capacityWeight !== undefined || raw.capacityVolume !== undefined) {
      throw new TypeError('catalog.' + id + ' capacity requires slots')
    }
    if (raw.slot !== undefined) entry.slot = keyName(raw.slot, 'catalog.' + id + '.slot')
    out[id] = entry
  }
  return out
}

function sortedIds(ids) {
  return ids.slice().sort()
}

export function createContainers(catalogInput) {
  const catalog = copyCatalog(catalogInput)
  let items = Object.create(null)
  let equipped = Object.create(null)

  function knownKind(kind) {
    return Object.prototype.hasOwnProperty.call(catalog, kind)
  }

  function requireKind(kind) {
    const key = keyName(kind, 'kind')
    if (!knownKind(key)) throw new RangeError('Unknown kind "' + key + '"')
    return key
  }

  function requireId(id) {
    const key = keyName(id, 'id')
    if (!Object.prototype.hasOwnProperty.call(items, key)) {
      throw new RangeError('Unknown item "' + key + '"')
    }
    return key
  }

  function isContainer(kind) {
    return catalog[kind].slots !== undefined
  }

  function childrenOf(id, map) {
    const out = []
    for (const child of Object.keys(map)) {
      if (map[child].parent === id) out.push(child)
    }
    return sortedIds(out)
  }

  function subtree(id, map) {
    const kind = map[id].kind
    const entry = catalog[kind]
    let weight = entry.weight
    let volume = entry.volume
    for (const child of childrenOf(id, map)) {
      const sub = subtree(child, map)
      weight += sub.weight
      volume += sub.volume
    }
    return {
      weight: weight === 0 ? 0 : weight,
      volume: volume === 0 ? 0 : volume,
    }
  }

  function contentsLoad(id, map) {
    let weight = 0
    let volume = 0
    const kids = childrenOf(id, map)
    for (const child of kids) {
      const sub = subtree(child, map)
      weight += sub.weight
      volume += sub.volume
    }
    return {
      weight: weight === 0 ? 0 : weight,
      volume: volume === 0 ? 0 : volume,
      slots: kids.length,
    }
  }

  function assertGraph(map, eq) {
    const ids = Object.keys(map)
    for (const id of ids) {
      const row = map[id]
      if (!knownKind(row.kind)) throw new RangeError('Unknown kind "' + row.kind + '"')
      if (row.parent !== null) {
        if (!Object.prototype.hasOwnProperty.call(map, row.parent)) {
          throw new RangeError('Missing parent "' + row.parent + '"')
        }
        if (!isContainer(map[row.parent].kind)) {
          throw new RangeError('Parent "' + row.parent + '" is not a container')
        }
      }
    }
    for (const id of ids) {
      let cur = map[id].parent
      const seen = Object.create(null)
      seen[id] = true
      while (cur !== null) {
        if (seen[cur]) throw new RangeError('Cycle involving "' + id + '"')
        seen[cur] = true
        cur = map[cur].parent
      }
    }
    for (const id of ids) {
      if (!isContainer(map[id].kind)) continue
      const entry = catalog[map[id].kind]
      const load = contentsLoad(id, map)
      if (load.slots > entry.slots) throw new RangeError('Slot limit exceeded on "' + id + '"')
      if (entry.capacityWeight !== undefined && load.weight > entry.capacityWeight) {
        throw new RangeError('Weight limit exceeded on "' + id + '"')
      }
      if (entry.capacityVolume !== undefined && load.volume > entry.capacityVolume) {
        throw new RangeError('Volume limit exceeded on "' + id + '"')
      }
    }
    const usedSlots = Object.create(null)
    for (const slot of Object.keys(eq)) {
      keyName(slot, 'slot')
      const id = eq[slot]
      if (!Object.prototype.hasOwnProperty.call(map, id)) {
        throw new RangeError('Equipped missing item "' + id + '"')
      }
      const want = catalog[map[id].kind].slot
      if (want !== slot) throw new RangeError('Item "' + id + '" does not use slot "' + slot + '"')
      if (map[id].parent !== null) {
        throw new RangeError('Equipped item "' + id + '" must be free')
      }
      if (usedSlots[slot]) throw new Error('Duplicate slot "' + slot + '"')
      usedSlots[slot] = true
    }
  }

  function create(id, kind) {
    const key = keyName(id, 'id')
    if (Object.prototype.hasOwnProperty.call(items, key)) {
      throw new Error('Duplicate item "' + key + '"')
    }
    const k = requireKind(kind)
    items[key] = {kind: k, parent: null}
  }

  function remove(id) {
    const key = requireId(id)
    if (childrenOf(key, items).length) throw new Error('Container "' + key + '" is not empty')
    for (const slot of Object.keys(equipped)) {
      if (equipped[slot] === key) delete equipped[slot]
    }
    delete items[key]
  }

  function wouldCycle(id, parent, map) {
    let cur = parent
    while (cur !== null) {
      if (cur === id) return true
      cur = map[cur].parent
    }
    return false
  }

  function put(id, parent) {
    const key = requireId(id)
    const dest = requireId(parent)
    if (key === dest) throw new RangeError('Cannot place item inside itself')
    if (!isContainer(items[dest].kind)) {
      throw new RangeError('Parent "' + dest + '" is not a container')
    }
    if (wouldCycle(key, dest, items)) {
      throw new RangeError('Cycle involving "' + key + '"')
    }
    for (const slot of Object.keys(equipped)) {
      if (equipped[slot] === key) {
        throw new Error('Item "' + key + '" is equipped')
      }
    }
    const prev = items[key].parent
    if (prev === dest) return dest
    const nextItems = Object.create(null)
    for (const other of Object.keys(items)) {
      nextItems[other] = {kind: items[other].kind, parent: items[other].parent}
    }
    nextItems[key] = {kind: items[key].kind, parent: dest}
    assertGraph(nextItems, equipped)
    items = nextItems
    return dest
  }

  function take(id) {
    const key = requireId(id)
    if (items[key].parent === null) return null
    const prev = items[key].parent
    items[key] = {kind: items[key].kind, parent: null}
    return prev
  }

  function move(id, parent) {
    return put(id, parent)
  }

  function equip(id) {
    const key = requireId(id)
    const slot = catalog[items[key].kind].slot
    if (slot === undefined) throw new RangeError('Item "' + key + '" has no slot')
    if (Object.prototype.hasOwnProperty.call(equipped, slot)) {
      throw new Error('Slot "' + slot + '" occupied')
    }
    if (items[key].parent !== null) {
      throw new RangeError('Item "' + key + '" must be free to equip')
    }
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

  function backpackId() {
    for (const slot of Object.keys(equipped).sort()) {
      const id = equipped[slot]
      if (isContainer(items[id].kind)) return id
    }
    return null
  }

  function pickup(id) {
    const key = requireId(id)
    if (items[key].parent !== null) {
      throw new RangeError('Item "' + key + '" is already held')
    }
    for (const slot of Object.keys(equipped)) {
      if (equipped[slot] === key) throw new Error('Item "' + key + '" is equipped')
    }
    const bag = backpackId()
    if (bag === null) throw new Error('No equipped backpack')
    put(key, bag)
    return bag
  }

  function parentOf(id) {
    return items[requireId(id)].parent
  }

  function children(id) {
    return childrenOf(requireId(id), items)
  }

  function load(id) {
    const key = requireId(id)
    if (!isContainer(items[key].kind)) {
      throw new RangeError('Item "' + key + '" is not a container')
    }
    return contentsLoad(key, items)
  }

  function snapshot() {
    const outItems = {}
    for (const id of Object.keys(items).sort()) {
      const row = items[id]
      outItems[id] = {kind: row.kind, parent: row.parent}
    }
    const outEquipped = {}
    for (const slot of Object.keys(equipped).sort()) outEquipped[slot] = equipped[slot]
    return {items: outItems, equipped: outEquipped}
  }

  function restore(snap) {
    plain(snap, 'snapshot')
    plain(snap.items, 'snapshot.items')
    plain(snap.equipped, 'snapshot.equipped')
    const nextItems = Object.create(null)
    for (const id of Object.keys(snap.items)) {
      keyName(id, 'id')
      const row = plain(snap.items[id], 'snapshot.items.' + id)
      const kind = requireKind(row.kind)
      let parent = row.parent
      if (parent !== null) parent = keyName(parent, 'parent')
      nextItems[id] = {kind, parent}
    }
    const nextEquipped = Object.create(null)
    for (const slot of Object.keys(snap.equipped)) {
      keyName(slot, 'slot')
      nextEquipped[slot] = keyName(snap.equipped[slot], 'equipped id')
    }
    assertGraph(nextItems, nextEquipped)
    items = nextItems
    equipped = nextEquipped
  }

  return {
    create,
    remove,
    put,
    take,
    move,
    equip,
    unequip,
    pickup,
    parent: parentOf,
    children,
    load,
    snapshot,
    restore,
  }
}

export default createContainers
