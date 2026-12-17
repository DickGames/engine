// Local deterministic in-memory replica (no wire). Usage:
//   const r = createReplica({id:'p1', interest:['a','b']})
//   r.apply({seq:1,epoch:1,full:true,upserts:[{id:'a',owner:'p1',revision:1,data:{hp:3}}],removed:[]})
//   r.snapshot(); projectView({entities:{a:{owner:'p1',hp:3,private:{secret:1}}}}, viewer)

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function requireId(value, label) {
  if (typeof value !== 'string' || value === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  if (UNSAFE.has(value)) throw new Error('Unsafe ' + label + ' "' + value + '"')
  return value
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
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

function parseViewer(raw) {
  plain(raw, 'viewer')
  const id = requireId(raw.id, 'viewer.id')
  if (!Array.isArray(raw.interest)) throw new TypeError('Expected viewer.interest array')
  const interest = []
  const seen = new Set()
  for (let i = 0; i < raw.interest.length; i++) {
    const eid = requireId(raw.interest[i], 'viewer.interest[' + i + ']')
    if (seen.has(eid)) continue
    seen.add(eid)
    interest.push(eid)
  }
  interest.sort()
  return {id, interest, interestSet: new Set(interest)}
}

function parseUpsert(raw, label) {
  plain(raw, label)
  return {
    id: requireId(raw.id, label + '.id'),
    owner: requireId(raw.owner, label + '.owner'),
    revision: nonNegInt(raw.revision, label + '.revision'),
    data: cloneJson(raw.data, label + '.data'),
  }
}

function parsePatch(raw) {
  plain(raw, 'patch')
  const seq = nonNegInt(raw.seq, 'patch.seq')
  const epoch = nonNegInt(raw.epoch, 'patch.epoch')
  const full = raw.full === undefined ? false : raw.full
  if (typeof full !== 'boolean') throw new TypeError('Expected boolean patch.full')
  if (!Array.isArray(raw.upserts)) throw new TypeError('Expected patch.upserts array')
  if (!Array.isArray(raw.removed)) throw new TypeError('Expected patch.removed array')
  const upserts = []
  for (let i = 0; i < raw.upserts.length; i++) {
    upserts.push(parseUpsert(raw.upserts[i], 'patch.upserts[' + i + ']'))
  }
  const removed = []
  const seenRm = new Set()
  for (let i = 0; i < raw.removed.length; i++) {
    const id = requireId(raw.removed[i], 'patch.removed[' + i + ']')
    if (seenRm.has(id)) continue
    seenRm.add(id)
    removed.push(id)
  }
  removed.sort()
  return {seq, epoch, full, upserts, removed}
}

function entityRow(ent) {
  return {
    id: ent.id,
    owner: ent.owner,
    revision: ent.revision,
    data: cloneJson(ent.data, 'data'),
  }
}

function snapshotOf(viewerId, epoch, seq, entities) {
  const rows = []
  for (const id of [...entities.keys()].sort()) rows.push(entityRow(entities.get(id)))
  return {viewer: viewerId, epoch, seq, entities: rows}
}

/** Host-side projection: keep interest entities, strip `private`, always keep owner. */
export function projectView(world, viewerInput) {
  plain(world, 'world')
  const viewer = parseViewer(viewerInput)
  plain(world.entities, 'world.entities')
  const out = []
  for (const id of Object.keys(world.entities).sort()) {
    if (!viewer.interestSet.has(id)) continue
    requireId(id, 'entity id')
    const raw = plain(world.entities[id], 'world.entities.' + id)
    const owner = requireId(raw.owner, 'world.entities.' + id + '.owner')
    const row = {id, owner}
    for (const key of Object.keys(raw).sort()) {
      if (key === 'id' || key === 'owner' || key === 'private') continue
      if (UNSAFE.has(key)) throw new TypeError('world.entities.' + id + ' has unsafe key "' + key + '"')
      row[key] = cloneJson(raw[key], 'world.entities.' + id + '.' + key)
    }
    out.push(row)
  }
  return {viewer: viewer.id, entities: out}
}

export function createReplica(viewerInput) {
  const viewer = parseViewer(viewerInput)
  const entities = new Map()
  let epoch = -1
  let seq = -1

  return {
    apply(patchInput) {
      const patch = parsePatch(patchInput)
      if (epoch < 0) {
        if (!patch.full) throw new Error('Replica gap requires full snapshot')
      } else if (patch.epoch !== epoch) {
        if (!patch.full) throw new Error('Replica gap requires full snapshot')
      } else if (!patch.full) {
        if (patch.seq <= seq) return snapshotOf(viewer.id, epoch, seq, entities)
        if (patch.seq !== seq + 1) throw new Error('Replica gap requires full snapshot')
      } else if (patch.seq < seq) {
        return snapshotOf(viewer.id, epoch, seq, entities)
      }

      if (patch.full) entities.clear()

      for (const up of patch.upserts) {
        if (!viewer.interestSet.has(up.id)) continue
        const prev = entities.get(up.id)
        if (prev && up.revision <= prev.revision) continue
        entities.set(up.id, {
          id: up.id,
          owner: up.owner,
          revision: up.revision,
          data: up.data,
        })
      }
      for (const id of patch.removed) entities.delete(id)

      epoch = patch.epoch
      seq = patch.seq
      return snapshotOf(viewer.id, epoch, seq, entities)
    },

    snapshot() {
      if (epoch < 0) {
        return {viewer: viewer.id, epoch: 0, seq: 0, entities: []}
      }
      return snapshotOf(viewer.id, epoch, seq, entities)
    },
  }
}

export default createReplica
