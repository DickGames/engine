// Atomic simulator state. The owner passes a synchronous world store and
// controls its lifetime, so multiple simulations can share a connection.
import createDistricts from './districts.mjs'
import createSimulation from './clock.mjs'
import createMind from './mind.mjs'
import { createMemory } from './perception.mjs'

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
  return key
}

function jsonSafe(value, label) {
  return JSON.parse(JSON.stringify(value, (k, v) => {
    if (typeof v === 'function' || typeof v === 'symbol' || typeof v === 'bigint') {
      throw new TypeError(label + ' must be JSON-safe')
    }
    return v
  }))
}

function matter(snap) {
  const totals = Object.create(null)
  for (const ent of snap.entities) {
    for (const [item, n] of Object.entries(ent.stock)) {
      totals[item] = (totals[item] || 0) + n
    }
  }
  for (const job of snap.jobs) {
    const left = job.total - job.done
    if (left) totals[job.from] = (totals[job.from] || 0) + left
  }
  return { ...totals }
}

function applyReward(districts, payload) {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) return
  const reward = payload.reward
  if (reward == null) return
  plain(reward, 'reward')
  const entity = keyName(reward.entity, 'reward.entity')
  const item = keyName(reward.item, 'reward.item')
  const n = reward.n
  if (!Number.isInteger(n) || n <= 0) throw new RangeError('reward.n must be a positive integer')
  districts.get(entity) // throws if missing
  const snap = districts.snapshot()
  const entities = snap.entities.map((e) => {
    if (e.id !== entity) return e
    const nextStock = { ...e.stock }
    nextStock[item] = (nextStock[item] || 0) + n
    return { ...e, stock: nextStock }
  })
  districts.restore({ ...snap, entities })
}

export function createDistrictStore({store, world = 'main', requestId = () => globalThis.crypto.randomUUID()} = {}) {
  if (!store || typeof store.load !== 'function' || typeof store.commit !== 'function')
    throw new TypeError('Expected a world store with load and commit')
  keyName(world, 'world')
  let districts, simulation, npcs, revision

  function reload() {
    const row = store.load(world)
    const saved = row && JSON.parse(row.body)
    if (row && saved?.version !== 1) throw Error('Unsupported district state')
    const nextDistricts = createDistricts()
    const nextSimulation = createSimulation()
    const nextNpcs = new Map()
    if (saved) {
      nextDistricts.restore(saved.district)
      nextSimulation.restore(saved.simulation)
    }
    for (const row of saved?.npcs ?? []) {
      let mind = null
      let memory = null
      if (row.mind) {
        const mindSnap = row.mind
        mind = createMind({
          id: mindSnap.id,
          historyLimit: mindSnap.historyLimit,
          context: {},
          fsm: mindSnap.fsm
            ? {
                initial: mindSnap.fsm.initial,
                transitions: mindSnap.fsm.transitions,
              }
            : undefined,
          tree: mindSnap.tree || undefined,
        })
        mind.restore(mindSnap)
      }
      if (row.memory) {
        const memSnap = row.memory
        memory = createMemory({ ttl: memSnap.ttl })
        memory.restore(memSnap)
      }
      nextNpcs.set(row.id, { mind, memory })
    }
    districts = nextDistricts
    simulation = nextSimulation
    npcs = nextNpcs
    revision = row?.revision ?? 0
  }

  // A concurrent edit between load and commit must reject the whole change.
  // No implicit retry of commands that may have external effects.
  function update(change) {
    reload()
    try {
      const result = change()
      const body = JSON.stringify({
        version: 1,
        district: districts.snapshot(),
        simulation: simulation.snapshot(),
        npcs: [...npcs.keys()].sort().map(id => {
          const {mind, memory} = npcs.get(id)
          return {id, mind: mind?.snapshot() ?? null, memory: memory?.snapshot() ?? null}
        }),
      })
      revision = store.commit(world, revision, requestId(), body)
      return result
    } catch (error) {
      reload()
      if (error.code === 'WouldBlock' || /stale revision/i.test(error.message))
        throw new RangeError('Stale revision', {cause: error})
      throw error
    }
  }
  reload()

  function spawn(input) { return update(() => districts.spawn(input)) }
  function schedule(input) { return update(() => districts.schedule(input)) }
  function get(id) { return districts.get(id) }
  function enter(region) { return update(() => districts.enter(region)) }

  function putNpc(input) {
    const raw = plain(input, 'npc')
    const id = keyName(raw.id, 'npc.id')
    let mind = null
    let memory = null
    if (raw.mind != null) {
      const spec = plain(raw.mind, 'npc.mind')
      if (spec.id !== undefined && spec.id !== id) {
        throw new RangeError('npc.mind.id must match npc.id')
      }
      const mindOpts = { id }
      if (spec.context !== undefined) mindOpts.context = spec.context
      if (spec.historyLimit !== undefined) mindOpts.historyLimit = spec.historyLimit
      if (spec.fsm !== undefined) mindOpts.fsm = spec.fsm
      if (spec.tree !== undefined) mindOpts.tree = spec.tree
      mind = createMind(mindOpts)
      if (raw.mindSnapshot) mind.restore(jsonSafe(raw.mindSnapshot, 'mindSnapshot'))
    }
    if (raw.memory != null) {
      memory = createMemory(plain(raw.memory, 'npc.memory'))
      if (raw.memorySnapshot) memory.restore(jsonSafe(raw.memorySnapshot, 'memorySnapshot'))
    }
    if (raw.observe) {
      if (!memory) memory = createMemory({ ttl: 120 })
      const obs = plain(raw.observe, 'npc.observe')
      memory.observe(obs.tick, obs.hits)
    }
    return update(() => {
      npcs.set(id, { mind, memory })
      return npcView(id)
    })
  }

  function npcView(id) {
    const key = keyName(id, 'id')
    const row = npcs.get(key)
    if (!row) throw new RangeError('Unknown npc "' + key + '"')
    const mindSnap = row.mind ? row.mind.snapshot() : null
    const memSnap = row.memory ? row.memory.snapshot() : null
    return jsonSafe(
      {
        id: key,
        entity: districts.snapshot().entities.find(e=>e.id===key) ?? null,
        mind: mindSnap,
        memory: memSnap,
        knowledge: mindSnap ? mindSnap.context : null,
        recall: row.memory ? row.memory.recall(Math.max(districts.snapshot().time,mindSnap?.tick ?? 0)) : [],
      },
      'npc',
    )
  }

  function scheduleEvent(input) {
    return update(() => simulation.schedule(input))
  }

  function advanceTo(toInput) {
    return update(() => {
      districts.advanceTo(toInput)
      const due = simulation.advance(toInput)
      for (const ev of due) applyReward(districts, ev.payload)
      return { time: districts.snapshot().time, events: due }
    })
  }

  function handoff(id, patch) {
    return update(() => districts.handoff(keyName(id, 'id'), plain(patch, 'handoff')))
  }

  function snapshot() {
    const district = districts.snapshot()
    const sim = simulation.snapshot()
    const npcList = []
    for (const id of [...npcs.keys()].sort()) {
      npcList.push(npcView(id))
    }
    return jsonSafe(
      {
        version: 1,
        world,
        district,
        simulation: sim,
        npcs: npcList,
        matter: matter(district),
      },
      'snapshot',
    )
  }

  return {
    revision: () => revision,
    spawn,
    schedule,
    get,
    enter,
    putNpc,
    npc: npcView,
    scheduleEvent,
    advanceTo,
    handoff,
    snapshot,
    matter: () => matter(districts.snapshot()),
    reload,
  }
}

export default createDistrictStore
