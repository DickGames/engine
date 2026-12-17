// Prefab templates with extends, multi-scene spawn groups, generational pool.
// Usage:
//   const p = createPrefabs({
//     max: 8,
//     templates: {
//       npc: { components: { hp: { v: 10 } } },
//       guard: { extends: 'npc', components: { guard: { post: 'gate' } } },
//       merchant: { extends: 'guard', components: { merchant: { stall: 'n' } }, remove: ['guard'] },
//       pair: {
//         members: {
//           actor: { extends: 'merchant' },
//           stall: { components: { mark: {} } },
//         },
//         links: [{ from: 'actor', relation: 'tends', to: 'stall' }],
//       },
//     },
//   })
//   p.loadScene('yard'); const g = p.spawn('yard', 'pair')
//   p.record(g.members.actor); p.link(a, 'sees', b); p.unloadScene('yard')

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])
const DEFAULT_MAX = 64

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function plain(value, label) {
  if (!isPlainObject(value)) throw new TypeError('Expected ' + label + ' object')
  return value
}

function keyName(key, label) {
  if (typeof key !== 'string' || key === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  if (UNSAFE.has(key)) throw new Error(label + ' has unsafe id "' + key + '"')
  return key
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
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
  if (!isPlainObject(value)) throw new TypeError(label + ' must be a plain object')
  const out = {}
  for (const key of Object.keys(value).sort()) {
    if (UNSAFE.has(key)) throw new TypeError(label + ' has unsafe key "' + key + '"')
    out[key] = cloneJson(value[key], label + '.' + key, seen)
  }
  seen.delete(value)
  return out
}

function copyComponents(raw, label) {
  if (raw === undefined) return {}
  return cloneJson(plain(raw, label), label)
}

function copyRemove(raw, label) {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) throw new TypeError('Expected ' + label + ' array')
  const out = []
  for (let i = 0; i < raw.length; i++) {
    const name = keyName(raw[i], label + '[' + i + ']')
    if (!out.includes(name)) out.push(name)
  }
  return out
}

function mergeComponents(base, overlay, remove) {
  const out = {}
  for (const key of Object.keys(base).sort()) out[key] = cloneJson(base[key])
  for (const name of remove) delete out[name]
  for (const key of Object.keys(overlay).sort()) out[key] = cloneJson(overlay[key])
  return out
}

function parseLeaf(raw, label) {
  plain(raw, label)
  for (const key of Object.keys(raw)) {
    if (key !== 'extends' && key !== 'components' && key !== 'remove' && key !== 'members' && key !== 'links') {
      throw new TypeError(label + ' has unknown field "' + key + '"')
    }
  }
  if (raw.members !== undefined) {
    throw new TypeError(label + ' cannot mix members with leaf fields here')
  }
  if (raw.links !== undefined) {
    throw new TypeError(label + ' links belong on group templates')
  }
  return {
    extends: raw.extends === undefined ? null : keyName(raw.extends, label + '.extends'),
    components: copyComponents(raw.components, label + '.components'),
    remove: copyRemove(raw.remove, label + '.remove'),
  }
}

function parseLink(raw, label, memberIds) {
  plain(raw, label)
  const from = keyName(raw.from, label + '.from')
  const relation = keyName(raw.relation, label + '.relation')
  const to = keyName(raw.to, label + '.to')
  if (!memberIds.has(from)) throw new Error(label + ' from unknown member "' + from + '"')
  if (!memberIds.has(to)) throw new Error(label + ' to unknown member "' + to + '"')
  if (from === to) throw new Error(label + ' cannot link a member to itself')
  return { from, relation, to }
}

function parseTemplate(raw, label) {
  plain(raw, label)
  for (const key of Object.keys(raw)) {
    if (key !== 'extends' && key !== 'components' && key !== 'remove' && key !== 'members' && key !== 'links') {
      throw new TypeError(label + ' has unknown field "' + key + '"')
    }
  }
  if (raw.members !== undefined) {
    if (raw.extends !== undefined || raw.components !== undefined || raw.remove !== undefined) {
      throw new TypeError(label + ' group templates use members only')
    }
    plain(raw.members, label + '.members')
    const memberIds = Object.keys(raw.members).sort()
    if (memberIds.length === 0) throw new Error(label + '.members must not be empty')
    const members = Object.create(null)
    const idSet = new Set()
    for (const id of memberIds) {
      keyName(id, label + '.members id')
      if (idSet.has(id)) throw new Error(label + ' duplicate member "' + id + '"')
      idSet.add(id)
      members[id] = parseLeaf(raw.members[id], label + '.members.' + id)
    }
    const links = []
    if (raw.links !== undefined) {
      if (!Array.isArray(raw.links)) throw new TypeError('Expected ' + label + '.links array')
      for (let i = 0; i < raw.links.length; i++) {
        links.push(parseLink(raw.links[i], label + '.links[' + i + ']', idSet))
      }
      links.sort(compareNamedLink)
    }
    return { kind: 'group', members, links, memberIds }
  }
  if (raw.links !== undefined) {
    throw new TypeError(label + ' links require members')
  }
  const leaf = parseLeaf(raw, label)
  return { kind: 'leaf', ...leaf }
}

function compareNamedLink(a, b) {
  return a.from < b.from ? -1 : a.from > b.from ? 1
    : a.relation < b.relation ? -1 : a.relation > b.relation ? 1
      : a.to < b.to ? -1 : a.to > b.to ? 1 : 0
}

function compareHandleLink(a, b) {
  return a.from.index - b.from.index || a.from.generation - b.from.generation
    || (a.relation < b.relation ? -1 : a.relation > b.relation ? 1 : 0)
    || a.to.index - b.to.index || a.to.generation - b.to.generation
}

function handleOf(index, generation) {
  return { index, generation }
}

function publicHandle(h) {
  return { index: h.index, generation: h.generation }
}

export function createPrefabs(definitions) {
  plain(definitions, 'definitions')
  for (const key of Object.keys(definitions)) {
    if (key !== 'max' && key !== 'templates') {
      throw new TypeError('definitions has unknown field "' + key + '"')
    }
  }
  const max = definitions.max === undefined ? DEFAULT_MAX : posInt(definitions.max, 'max')
  plain(definitions.templates, 'templates')

  const templateNames = Object.keys(definitions.templates).sort()
  const templates = Object.create(null)
  for (const name of templateNames) {
    keyName(name, 'template name')
    templates[name] = parseTemplate(definitions.templates[name], 'templates.' + name)
  }

  const resolvedCache = Object.create(null)

  function cachedLeaf(name, stack) {
    if (Object.prototype.hasOwnProperty.call(resolvedCache, name)) {
      return resolvedCache[name]
    }
    const def = templates[name]
    if (!def) throw new Error('Unknown template "' + name + '"')
    if (def.kind !== 'leaf') {
      throw new Error('Template "' + name + '" is a group; resolve members instead')
    }
    if (stack.has(name)) throw new Error('Cycle in template extends involving "' + name + '"')
    stack.add(name)
    let base = {}
    if (def.extends !== null) {
      if (!Object.prototype.hasOwnProperty.call(templates, def.extends)) {
        throw new Error('Missing extends target "' + def.extends + '" from "' + name + '"')
      }
      const parent = templates[def.extends]
      if (parent.kind !== 'leaf') {
        throw new Error('Template "' + name + '" cannot extend group "' + def.extends + '"')
      }
      base = cachedLeaf(def.extends, stack)
    }
    stack.delete(name)
    const components = mergeComponents(base, def.components, def.remove)
    resolvedCache[name] = components
    return components
  }

  function resolveLeaf(name, stack) {
    return cloneJson(cachedLeaf(name, stack))
  }

  for (const name of templateNames) {
    const def = templates[name]
    if (def.kind === 'leaf') cachedLeaf(name, new Set())
    else {
      for (const id of def.memberIds) {
        const member = def.members[id]
        if (member.extends !== null) {
          if (!Object.prototype.hasOwnProperty.call(templates, member.extends)) {
            throw new Error('Missing extends target "' + member.extends + '" from "' + name + '.' + id + '"')
          }
          if (templates[member.extends].kind !== 'leaf') {
            throw new Error('Member "' + id + '" cannot extend group "' + member.extends + '"')
          }
          cachedLeaf(member.extends, new Set())
        }
      }
    }
  }

  function materializeLeaf(def) {
    let base = {}
    if (def.extends !== null) base = cachedLeaf(def.extends, new Set())
    return mergeComponents(base, def.components, def.remove)
  }

  function expandTemplate(name) {
    keyName(name, 'template')
    const def = templates[name]
    if (!def) throw new Error('Unknown template "' + name + '"')
    if (def.kind === 'leaf') {
      return {
        kind: 'leaf',
        members: { root: resolveLeaf(name, new Set()) },
        links: [],
      }
    }
    const members = Object.create(null)
    for (const id of def.memberIds) {
      members[id] = materializeLeaf(def.members[id])
    }
    return {
      kind: 'group',
      members,
      links: def.links.map((l) => ({ from: l.from, relation: l.relation, to: l.to })),
    }
  }

  /** @type {({live:false, generation:number}|{live:true, generation:number, scene:string, localId:string, group:number, template:string, components:object})[]} */
  const slots = new Array(max)
  /** @type {number[]} */
  const free = []
  for (let i = max - 1; i >= 0; i--) {
    slots[i] = { live: false, generation: 0 }
    free.push(i)
  }

  /** @type {Map<number, {scene:string, template:string, memberIds:string[], indices:number[]}>} */
  const groups = new Map()
  let nextGroup = 1
  /** @type {{from:{index:number,generation:number}, relation:string, to:{index:number,generation:number}}[]} */
  let links = []
  /** @type {Set<string>} */
  const scenes = new Set()

  function requireScene(id, label) {
    const scene = keyName(id, label)
    if (!scenes.has(scene)) throw new Error('Scene not loaded: ' + scene)
    return scene
  }

  function liveAt(handle, label) {
    plain(handle, label)
    const index = nonNegInt(handle.index, label + '.index')
    const generation = nonNegInt(handle.generation, label + '.generation')
    if (index >= max) throw new RangeError(label + ' index out of range')
    const slot = slots[index]
    if (!slot.live || slot.generation !== generation) {
      throw new Error('Stale prefab handle')
    }
    return { index, generation, slot }
  }

  function allocSlot() {
    if (free.length === 0) throw new RangeError('Prefab pool capacity ' + max + ' exceeded')
    return free.pop()
  }

  function freeSlot(index) {
    const slot = slots[index]
    if (!slot.live) return
    const nextGen = slot.generation + 1
    slots[index] = { live: false, generation: nextGen }
    free.push(index)
  }

  function releaseGroup(groupId) {
    const group = groups.get(groupId)
    if (!group) return
    for (const index of group.indices) freeSlot(index)
    groups.delete(groupId)
  }

  function dropLinksForIndices(indices) {
    const doomed = new Set(indices)
    links = links.filter((l) => !doomed.has(l.from.index) && !doomed.has(l.to.index))
  }

  function insertLink(list, link) {
    const entry = {
      from: publicHandle(link.from),
      relation: link.relation,
      to: publicHandle(link.to),
    }
    const next = list.filter((l) => !(l.from.index === entry.from.index
      && l.from.generation === entry.from.generation
      && l.relation === entry.relation))
    let j = 0
    while (j < next.length && compareHandleLink(next[j], entry) < 0) j++
    if (j < next.length && compareHandleLink(next[j], entry) === 0) return next
    next.splice(j, 0, entry)
    return next
  }

  function entityView(index) {
    const slot = slots[index]
    const handle = handleOf(index, slot.generation)
    return {
      handle: publicHandle(handle),
      scene: slot.scene,
      localId: slot.localId,
      template: slot.template,
      group: slot.group,
      components: cloneJson(slot.components),
    }
  }

  function snapshotEntities() {
    const rows = []
    for (let i = 0; i < max; i++) {
      const slot = slots[i]
      if (!slot.live) continue
      rows.push({
        index: i,
        generation: slot.generation,
        scene: slot.scene,
        localId: slot.localId,
        template: slot.template,
        group: slot.group,
        components: cloneJson(slot.components),
      })
    }
    rows.sort((a, b) => (a.scene < b.scene ? -1 : a.scene > b.scene ? 1 : 0)
      || (a.localId < b.localId ? -1 : a.localId > b.localId ? 1 : 0)
      || a.index - b.index)
    return rows
  }

  function snapshotLinks() {
    return links.map((l) => ({
      from: publicHandle(l.from),
      relation: l.relation,
      to: publicHandle(l.to),
    }))
  }

  function snapshotGroups() {
    const rows = []
    for (const [id, group] of groups) {
      rows.push({
        id,
        scene: group.scene,
        template: group.template,
        members: group.memberIds.map((localId, i) => ({
          localId,
          index: group.indices[i],
        })),
      })
    }
    rows.sort((a, b) => a.id - b.id)
    return rows
  }

  function snapshotFree() {
    return free.slice().sort((a, b) => a - b)
  }

  function snapshotGens() {
    return slots.map((s) => s.generation)
  }

  return {
    resolve(name) {
      const expanded = expandTemplate(name)
      if (expanded.kind === 'leaf') {
        return { components: cloneJson(expanded.members.root) }
      }
      const members = {}
      for (const id of Object.keys(expanded.members).sort()) {
        members[id] = cloneJson(expanded.members[id])
      }
      return {
        members,
        links: expanded.links.map((l) => ({ from: l.from, relation: l.relation, to: l.to })),
      }
    },

    loadScene(id) {
      const scene = keyName(id, 'scene')
      if (scenes.has(scene)) throw new Error('Scene already loaded: ' + scene)
      scenes.add(scene)
      return scene
    },

    unloadScene(id) {
      const scene = requireScene(id, 'scene')
      const groupIds = new Set()
      const indices = []
      for (let i = 0; i < max; i++) {
        const slot = slots[i]
        if (slot.live && slot.scene === scene) {
          groupIds.add(slot.group)
          indices.push(i)
        }
      }
      dropLinksForIndices(indices)
      for (const gid of groupIds) releaseGroup(gid)
      scenes.delete(scene)
      return scene
    },

    scenes() {
      return [...scenes].sort()
    },

    spawn(sceneId, templateName) {
      const scene = requireScene(sceneId, 'scene')
      const name = keyName(templateName, 'template')
      const expanded = expandTemplate(name)
      const memberIds = Object.keys(expanded.members).sort()
      const need = memberIds.length
      if (free.length < need) {
        throw new RangeError('Prefab pool capacity ' + max + ' exceeded')
      }

      const allocated = []
      try {
        for (let i = 0; i < need; i++) allocated.push(allocSlot())
      } catch (err) {
        for (const index of allocated) free.push(index)
        free.sort((a, b) => b - a)
        throw err
      }

      const groupId = nextGroup++
      const indices = []
      for (let i = 0; i < need; i++) {
        const localId = memberIds[i]
        const index = allocated[i]
        const prev = slots[index]
        slots[index] = {
          live: true,
          generation: prev.generation,
          scene,
          localId,
          group: groupId,
          template: name,
          components: cloneJson(expanded.members[localId]),
        }
        indices.push(index)
      }
      groups.set(groupId, { scene, template: name, memberIds: memberIds.slice(), indices })

      const byLocal = Object.create(null)
      for (let i = 0; i < need; i++) {
        byLocal[memberIds[i]] = handleOf(indices[i], slots[indices[i]].generation)
      }

      let nextLinks = links
      for (const l of expanded.links) {
        nextLinks = insertLink(nextLinks, {
          from: byLocal[l.from],
          relation: l.relation,
          to: byLocal[l.to],
        })
      }
      links = nextLinks

      const members = {}
      for (const id of memberIds) members[id] = publicHandle(byLocal[id])
      return { scene, template: name, group: groupId, members }
    },

    despawn(handle) {
      const { slot } = liveAt(handle, 'handle')
      const groupId = slot.group
      const group = groups.get(groupId)
      dropLinksForIndices(group.indices)
      releaseGroup(groupId)
    },

    get(handle) {
      const { index } = liveAt(handle, 'handle')
      return entityView(index)
    },

    record(handle) {
      const { slot } = liveAt(handle, 'handle')
      return cloneJson(slot.components)
    },

    link(fromHandle, relation, toHandle) {
      const from = liveAt(fromHandle, 'from')
      const rel = keyName(relation, 'relation')
      const to = liveAt(toHandle, 'to')
      if (from.index === to.index) throw new Error('Cannot link an entity to itself')
      links = insertLink(links, {
        from: handleOf(from.index, from.generation),
        relation: rel,
        to: handleOf(to.index, to.generation),
      })
      return {
        from: publicHandle(handleOf(from.index, from.generation)),
        relation: rel,
        to: publicHandle(handleOf(to.index, to.generation)),
      }
    },

    linksOf(handle) {
      const live = liveAt(handle, 'handle')
      const out = []
      const inn = []
      for (const l of links) {
        if (l.from.index === live.index && l.from.generation === live.generation) {
          out.push({ relation: l.relation, to: publicHandle(l.to) })
        }
        if (l.to.index === live.index && l.to.generation === live.generation) {
          inn.push({ relation: l.relation, from: publicHandle(l.from) })
        }
      }
      return { out, in: inn }
    },

    list(sceneId) {
      let filter = null
      if (sceneId !== undefined) filter = requireScene(sceneId, 'scene')
      const rows = []
      for (let i = 0; i < max; i++) {
        const slot = slots[i]
        if (!slot.live) continue
        if (filter !== null && slot.scene !== filter) continue
        rows.push(entityView(i))
      }
      rows.sort((a, b) => (a.scene < b.scene ? -1 : a.scene > b.scene ? 1 : 0)
        || (a.localId < b.localId ? -1 : a.localId > b.localId ? 1 : 0)
        || a.handle.index - b.handle.index)
      return rows
    },

    capacity() {
      return max
    },

    available() {
      return free.length
    },

    snapshot() {
      return {
        version: 1,
        max,
        nextGroup,
        scenes: [...scenes].sort(),
        generations: snapshotGens(),
        free: snapshotFree(),
        entities: snapshotEntities(),
        groups: snapshotGroups(),
        links: snapshotLinks(),
      }
    },

    restore(snap) {
      plain(snap, 'snapshot')
      if (snap.version !== 1) throw new Error('Unsupported snapshot version')
      const m = posInt(snap.max, 'snapshot.max')
      if (m !== max) throw new Error('Snapshot max mismatch')
      const ng = posInt(snap.nextGroup, 'snapshot.nextGroup')
      if (!Array.isArray(snap.scenes)) throw new TypeError('Expected snapshot.scenes array')
      if (!Array.isArray(snap.generations)) throw new TypeError('Expected snapshot.generations array')
      if (!Array.isArray(snap.free)) throw new TypeError('Expected snapshot.free array')
      if (!Array.isArray(snap.entities)) throw new TypeError('Expected snapshot.entities array')
      if (!Array.isArray(snap.groups)) throw new TypeError('Expected snapshot.groups array')
      if (!Array.isArray(snap.links)) throw new TypeError('Expected snapshot.links array')
      if (snap.generations.length !== max) throw new Error('Snapshot generations length mismatch')

      const nextScenes = new Set()
      for (let i = 0; i < snap.scenes.length; i++) {
        const id = keyName(snap.scenes[i], 'snapshot.scenes[' + i + ']')
        if (nextScenes.has(id)) throw new Error('Duplicate scene "' + id + '"')
        nextScenes.add(id)
      }

      const nextGens = []
      for (let i = 0; i < max; i++) {
        nextGens.push(nonNegInt(snap.generations[i], 'snapshot.generations[' + i + ']'))
      }

      const nextFree = []
      const freeSet = new Set()
      for (let i = 0; i < snap.free.length; i++) {
        const index = nonNegInt(snap.free[i], 'snapshot.free[' + i + ']')
        if (index >= max) throw new RangeError('Free index out of range')
        if (freeSet.has(index)) throw new Error('Duplicate free index')
        freeSet.add(index)
        nextFree.push(index)
      }

      const nextSlots = new Array(max)
      for (let i = 0; i < max; i++) {
        nextSlots[i] = { live: false, generation: nextGens[i] }
      }

      const liveSet = new Set()
      for (let i = 0; i < snap.entities.length; i++) {
        const row = plain(snap.entities[i], 'snapshot.entities[' + i + ']')
        const index = nonNegInt(row.index, 'entities[' + i + '].index')
        if (index >= max) throw new RangeError('Entity index out of range')
        if (liveSet.has(index) || freeSet.has(index)) {
          throw new Error('Entity index conflict at ' + index)
        }
        liveSet.add(index)
        const generation = nonNegInt(row.generation, 'entities[' + i + '].generation')
        if (generation !== nextGens[index]) {
          throw new Error('Entity generation mismatch at ' + index)
        }
        const scene = keyName(row.scene, 'entities[' + i + '].scene')
        if (!nextScenes.has(scene)) throw new Error('Entity scene not loaded: ' + scene)
        const localId = keyName(row.localId, 'entities[' + i + '].localId')
        const template = keyName(row.template, 'entities[' + i + '].template')
        const group = posInt(row.group, 'entities[' + i + '].group')
        nextSlots[index] = {
          live: true,
          generation,
          scene,
          localId,
          group,
          template,
          components: copyComponents(row.components, 'entities[' + i + '].components'),
        }
      }

      for (let i = 0; i < max; i++) {
        if (!liveSet.has(i) && !freeSet.has(i)) {
          throw new Error('Slot ' + i + ' missing from free and entities')
        }
      }

      const nextGroups = new Map()
      const usedGroupSlots = new Set()
      for (let i = 0; i < snap.groups.length; i++) {
        const row = plain(snap.groups[i], 'snapshot.groups[' + i + ']')
        const id = posInt(row.id, 'groups[' + i + '].id')
        if (nextGroups.has(id)) throw new Error('Duplicate group ' + id)
        if (id >= ng) throw new Error('Group id exceeds nextGroup')
        const scene = keyName(row.scene, 'groups[' + i + '].scene')
        if (!nextScenes.has(scene)) throw new Error('Group scene not loaded: ' + scene)
        const template = keyName(row.template, 'groups[' + i + '].template')
        if (!Array.isArray(row.members) || row.members.length === 0) {
          throw new TypeError('Expected groups[' + i + '].members array')
        }
        const memberIds = []
        const indices = []
        for (let j = 0; j < row.members.length; j++) {
          const mem = plain(row.members[j], 'groups[' + i + '].members[' + j + ']')
          const localId = keyName(mem.localId, 'localId')
          const index = nonNegInt(mem.index, 'index')
          if (!liveSet.has(index)) throw new Error('Group member missing entity ' + index)
          const slot = nextSlots[index]
          if (slot.localId !== localId || slot.group !== id || slot.scene !== scene) {
            throw new Error('Group member mismatch at ' + index)
          }
          if (usedGroupSlots.has(index)) throw new Error('Entity in multiple groups')
          usedGroupSlots.add(index)
          memberIds.push(localId)
          indices.push(index)
        }
        nextGroups.set(id, { scene, template, memberIds, indices })
      }
      for (const index of liveSet) {
        if (!usedGroupSlots.has(index)) throw new Error('Live entity without group: ' + index)
      }

      let nextLinks = []
      for (let i = 0; i < snap.links.length; i++) {
        const row = plain(snap.links[i], 'snapshot.links[' + i + ']')
        const from = plain(row.from, 'links[' + i + '].from')
        const to = plain(row.to, 'links[' + i + '].to')
        const fi = nonNegInt(from.index, 'from.index')
        const fg = nonNegInt(from.generation, 'from.generation')
        const ti = nonNegInt(to.index, 'to.index')
        const tg = nonNegInt(to.generation, 'to.generation')
        const relation = keyName(row.relation, 'links[' + i + '].relation')
        if (!liveSet.has(fi) || nextSlots[fi].generation !== fg) {
          throw new Error('Link from stale handle')
        }
        if (!liveSet.has(ti) || nextSlots[ti].generation !== tg) {
          throw new Error('Link to stale handle')
        }
        nextLinks = insertLink(nextLinks, {
          from: handleOf(fi, fg),
          relation,
          to: handleOf(ti, tg),
        })
      }

      for (let i = 0; i < max; i++) slots[i] = nextSlots[i]
      free.length = 0
      for (const index of nextFree.sort((a, b) => b - a)) free.push(index)
      groups.clear()
      for (const [id, group] of nextGroups) groups.set(id, group)
      links = nextLinks
      scenes.clear()
      for (const id of nextScenes) scenes.add(id)
      nextGroup = ng
      return this.snapshot()
    },
  }
}

export default createPrefabs
