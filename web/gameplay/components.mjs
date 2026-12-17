// Entity component store: requires/conflicts, links, JSON snapshots.
// Usage: const ecs = createComponents({ hp:{defaults:{v:10}}, armor:{requires:['hp']} })
// ecs.spawn('a', {hp:{}, armor:{}}); ecs.link('a','holds','b'); ecs.snapshot()

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function assertPlain(value, label) {
  if (!isPlainObject(value)) throw new TypeError('Expected ' + label + ' object')
  for (const key of Object.keys(value)) {
    if (UNSAFE.has(key)) throw new Error(label + ' has unsafe key "' + key + '"')
  }
  return value
}

function cloneJson(value, label = 'value', seen = new Set()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(label + ' must be finite JSON')
    return value === 0 ? 0 : value
  }
  if (typeof value !== 'object') throw new TypeError(label + ' must be JSON')
  if (seen.has(value)) throw new TypeError(label + ' has a cycle')
  seen.add(value)
  if (Array.isArray(value)) {
    const out = new Array(value.length)
    for (let i = 0; i < value.length; i++) out[i] = cloneJson(value[i], label + '[' + i + ']', seen)
    seen.delete(value)
    return out
  }
  assertPlain(value, label)
  const out = {}
  const keys = Object.keys(value).sort()
  for (const key of keys) out[key] = cloneJson(value[key], label + '.' + key, seen)
  seen.delete(value)
  return out
}

function requireId(id, label) {
  if (typeof id !== 'string' || id === '') throw new TypeError('Expected non-empty ' + label)
  if (UNSAFE.has(id)) throw new Error(label + ' has unsafe id "' + id + '"')
  return id
}

function requireNameList(raw, label, known) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new TypeError('Expected ' + label + ' array')
  const out = []
  for (let i = 0; i < raw.length; i++) {
    const name = raw[i]
    if (typeof name !== 'string' || name === '') {
      throw new TypeError('Expected string ' + label + '[' + i + ']')
    }
    if (!known.has(name)) throw new Error('Missing component: ' + name)
    if (!out.includes(name)) out.push(name)
  }
  return out
}

function topoNames(names, requiresOf) {
  const set = new Set(names)
  const indeg = new Map()
  const outs = new Map()
  for (const name of names) {
    indeg.set(name, 0)
    outs.set(name, [])
  }
  for (const name of names) {
    for (const dep of requiresOf(name)) {
      if (!set.has(dep)) continue
      outs.get(dep).push(name)
      indeg.set(name, indeg.get(name) + 1)
    }
  }
  const ready = names.filter((n) => indeg.get(n) === 0).sort()
  const order = []
  while (ready.length) {
    const cur = ready.shift()
    order.push(cur)
    const next = outs.get(cur).slice().sort()
    for (const succ of next) {
      const left = indeg.get(succ) - 1
      indeg.set(succ, left)
      if (left === 0) {
        let i = 0
        while (i < ready.length && ready[i] < succ) i++
        ready.splice(i, 0, succ)
      }
    }
  }
  if (order.length !== names.length) throw new Error('Cycle in component dependencies')
  return order
}

function compareLink(a, b) {
  return a.from < b.from ? -1 : a.from > b.from ? 1
    : a.relation < b.relation ? -1 : a.relation > b.relation ? 1
      : a.to < b.to ? -1 : a.to > b.to ? 1 : 0
}

function insertLink(links, link) {
  let i = 0
  while (i < links.length && compareLink(links[i], link) < 0) i++
  if (i < links.length && compareLink(links[i], link) === 0) return
  links.splice(i, 0, link)
}

export function createComponents(definitions) {
  assertPlain(definitions, 'definitions')
  const names = Object.keys(definitions).sort()
  const known = new Set(names)
  const defs = new Map()

  for (const name of names) {
    if (UNSAFE.has(name)) throw new Error('definitions has unsafe key "' + name + '"')
    const raw = definitions[name]
    assertPlain(raw, 'definitions.' + name)
    const requires = requireNameList(raw.requires, 'definitions.' + name + '.requires', known)
    const conflicts = requireNameList(raw.conflicts, 'definitions.' + name + '.conflicts', known)
    if (requires.includes(name)) throw new Error('Component requires itself: ' + name)
    if (conflicts.includes(name)) throw new Error('Component conflicts with itself: ' + name)
    for (const c of conflicts) {
      if (requires.includes(c)) throw new Error('Component ' + name + ' requires conflicting ' + c)
    }
    let defaults = {}
    if (raw.defaults !== undefined) {
      defaults = cloneJson(assertPlain(raw.defaults, 'definitions.' + name + '.defaults'), 'defaults')
    }
    defs.set(name, {requires: requires.slice().sort(), conflicts: conflicts.slice().sort(), defaults})
  }

  topoNames(names, (n) => defs.get(n).requires)

  /** @type {Map<string, Record<string, unknown>>} */
  const entities = new Map()
  /** @type {{from:string,relation:string,to:string}[]} */
  let links = []

  function materialize(name, value) {
    const defaults = defs.get(name).defaults
    if (value === undefined) return cloneJson(defaults)
    const v = cloneJson(value, 'components.' + name)
    if (isPlainObject(defaults) && isPlainObject(v) && Object.keys(defaults).length) {
      return Object.assign(cloneJson(defaults), v)
    }
    return v
  }

  function validateSet(present) {
    const namesPresent = Object.keys(present).sort()
    for (const name of namesPresent) {
      if (!defs.has(name)) throw new Error('Unknown component: ' + name)
    }
    for (const name of namesPresent) {
      const def = defs.get(name)
      for (const dep of def.requires) {
        if (!Object.prototype.hasOwnProperty.call(present, dep)) {
          throw new Error('Missing component: ' + dep)
        }
      }
      for (const other of def.conflicts) {
        if (Object.prototype.hasOwnProperty.call(present, other)) {
          throw new Error('Conflict: ' + name + ' vs ' + other)
        }
      }
    }
    return topoNames(namesPresent, (n) => defs.get(n).requires)
  }

  function buildComponents(record) {
    assertPlain(record, 'components')
    const present = {}
    const keys = Object.keys(record).sort()
    for (const name of keys) {
      if (!defs.has(name)) throw new Error('Unknown component: ' + name)
      present[name] = materialize(name, record[name])
    }
    validateSet(present)
    return present
  }

  function cloneEntityComponents(comps) {
    const out = {}
    for (const name of Object.keys(comps).sort()) out[name] = cloneJson(comps[name])
    return out
  }

  function entityLinks(id) {
    const out = []
    const inn = []
    for (const link of links) {
      if (link.from === id) out.push({relation: link.relation, to: link.to})
      if (link.to === id) inn.push({relation: link.relation, from: link.from})
    }
    return {out, in: inn}
  }

  function snapshotEntities() {
    const ids = [...entities.keys()].sort()
    return ids.map((id) => ({id, components: cloneEntityComponents(entities.get(id))}))
  }

  function snapshotLinks() {
    return links.map((l) => ({from: l.from, relation: l.relation, to: l.to}))
  }

  function replaceState(nextEntities, nextLinks) {
    entities.clear()
    for (const [id, comps] of nextEntities) entities.set(id, comps)
    links = nextLinks
  }

  return {
    spawn(id, componentsRecord) {
      const eid = requireId(id, 'id')
      if (entities.has(eid)) throw new Error('Duplicate entity: ' + eid)
      const comps = buildComponents(componentsRecord ?? {})
      entities.set(eid, comps)
      return this.get(eid)
    },

    patch(id, change) {
      const eid = requireId(id, 'id')
      if (!entities.has(eid)) throw new Error('Missing entity: ' + eid)
      assertPlain(change, 'patch')
      const next = cloneEntityComponents(entities.get(eid))
      const remove = change.remove
      if (remove !== undefined) {
        if (!Array.isArray(remove)) throw new TypeError('Expected remove array')
        for (let i = 0; i < remove.length; i++) {
          const name = remove[i]
          if (typeof name !== 'string' || name === '') {
            throw new TypeError('Expected string remove[' + i + ']')
          }
          delete next[name]
        }
      }
      const add = change.add
      if (add !== undefined) {
        assertPlain(add, 'add')
        for (const name of Object.keys(add).sort()) {
          if (!defs.has(name)) throw new Error('Unknown component: ' + name)
          next[name] = materialize(name, add[name])
        }
      }
      validateSet(next)
      entities.set(eid, next)
      return this.get(eid)
    },

    get(id) {
      const eid = requireId(id, 'id')
      if (!entities.has(eid)) throw new Error('Missing entity: ' + eid)
      return {
        id: eid,
        components: cloneEntityComponents(entities.get(eid)),
        links: entityLinks(eid),
      }
    },

    link(from, relation, to) {
      const a = requireId(from, 'from')
      const rel = requireId(relation, 'relation')
      const b = requireId(to, 'to')
      if (!entities.has(a)) throw new Error('Missing entity: ' + a)
      if (!entities.has(b)) throw new Error('Missing entity: ' + b)
      const next = links.filter((l) => !(l.from === a && l.relation === rel))
      insertLink(next, {from: a, relation: rel, to: b})
      links = next
      return {from: a, relation: rel, to: b}
    },

    despawn(id) {
      const eid = requireId(id, 'id')
      if (!entities.has(eid)) throw new Error('Missing entity: ' + eid)
      entities.delete(eid)
      links = links.filter((l) => l.from !== eid && l.to !== eid)
    },

    snapshot() {
      return {
        version: 1,
        entities: snapshotEntities(),
        links: snapshotLinks(),
      }
    },

    restore(snap) {
      if (!isPlainObject(snap)) throw new TypeError('Expected snapshot object')
      if (snap.version !== 1) throw new Error('Unsupported snapshot version')
      if (!Array.isArray(snap.entities)) throw new TypeError('Expected entities array')
      if (!Array.isArray(snap.links)) throw new TypeError('Expected links array')

      const nextEntities = new Map()
      for (let i = 0; i < snap.entities.length; i++) {
        const row = snap.entities[i]
        assertPlain(row, 'entities[' + i + ']')
        const eid = requireId(row.id, 'entities[' + i + '].id')
        if (nextEntities.has(eid)) throw new Error('Duplicate entity: ' + eid)
        nextEntities.set(eid, buildComponents(row.components ?? {}))
      }

      const nextLinks = []
      for (let i = 0; i < snap.links.length; i++) {
        const row = snap.links[i]
        assertPlain(row, 'links[' + i + ']')
        const a = requireId(row.from, 'links[' + i + '].from')
        const rel = requireId(row.relation, 'links[' + i + '].relation')
        const b = requireId(row.to, 'links[' + i + '].to')
        if (!nextEntities.has(a)) throw new Error('Missing entity: ' + a)
        if (!nextEntities.has(b)) throw new Error('Missing entity: ' + b)
        insertLink(nextLinks, {from: a, relation: rel, to: b})
      }

      replaceState(nextEntities, nextLinks)
      return this.snapshot()
    },

    explain(id) {
      const eid = requireId(id, 'id')
      if (!entities.has(eid)) throw new Error('Missing entity: ' + eid)
      const comps = entities.get(eid)
      const present = Object.keys(comps).sort()
      const order = validateSet(comps)
      const requires = {}
      const conflictPairs = []
      for (const name of present) {
        requires[name] = defs.get(name).requires.slice()
        for (const other of defs.get(name).conflicts) {
          if (present.includes(other) && name < other) conflictPairs.push([name, other])
        }
      }
      return {
        id: eid,
        components: present,
        order,
        requires,
        conflicts: conflictPairs,
        links: entityLinks(eid),
      }
    },

  }
}
