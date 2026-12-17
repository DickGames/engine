// Persistent multi-scene campaign: actor transfer + transactional quest rewards.
// Usage:
//   const c = createCampaign({
//     scenes: ['dock', 'cave'],
//     actors: { hero: { scene: 'dock', inventory: [] } },
//     capacity: 2,
//     rewards: { key: { item: 'key', flags: ['has_key'], reputation: 1 } },
//   })
//   c.transferActor('hero', 'cave')
//   c.resolveQuest('hero', quest.snapshot()) // rewardsClaimed is authoritative
//   c.facts('hero') // ['has_key', 'scene:cave'] for quest.choices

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

function finite(n, label) {
  if (typeof n !== 'number' || !Number.isFinite(n)) {
    throw new TypeError('Expected finite ' + label)
  }
  return n === 0 ? 0 : n
}

function copyStringList(raw, label) {
  if (!Array.isArray(raw)) throw new TypeError(label + ' must be an array')
  const out = []
  const seen = new Set()
  for (let i = 0; i < raw.length; i++) {
    const id = keyName(raw[i], label + '[' + i + ']')
    if (seen.has(id)) throw new RangeError(label + ' duplicate "' + id + '"')
    seen.add(id)
    out.push(id)
  }
  return out
}

function copyScenes(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new TypeError('scenes must be a non-empty array')
  }
  const list = copyStringList(raw, 'scenes')
  const set = Object.create(null)
  for (const id of list) set[id] = true
  return { list: list.slice().sort(), set }
}

function copyReward(raw, label) {
  const row = plain(raw, label)
  const out = Object.create(null)
  if (row.item !== undefined) out.item = keyName(row.item, label + '.item')
  if (row.flags !== undefined) out.flags = copyStringList(row.flags, label + '.flags').slice().sort()
  if (row.reputation !== undefined) out.reputation = finite(row.reputation, label + '.reputation')
  if (out.item === undefined && out.flags === undefined && out.reputation === undefined) {
    throw new TypeError(label + ' must define item, flags, and/or reputation')
  }
  return out
}

function copyRewards(raw) {
  plain(raw, 'rewards')
  const out = Object.create(null)
  for (const id of Object.keys(raw).sort()) {
    keyName(id, 'reward id')
    out[id] = copyReward(raw[id], 'rewards.' + id)
  }
  return out
}

function copyActors(raw, scenes) {
  plain(raw, 'actors')
  const ids = Object.keys(raw)
  if (ids.length === 0) throw new TypeError('actors must be a non-empty record')
  const out = Object.create(null)
  for (const id of ids.sort()) {
    keyName(id, 'actor id')
    const row = plain(raw[id], 'actors.' + id)
    const scene = keyName(row.scene, 'actors.' + id + '.scene')
    if (!scenes.set[scene]) throw new RangeError('actors.' + id + ' scene "' + scene + '" unknown')
    const inventory = row.inventory === undefined ? [] : copyStringList(row.inventory, 'actors.' + id + '.inventory')
    out[id] = { scene, inventory: inventory.slice().sort() }
  }
  return out
}

function actorView(row) {
  return { scene: row.scene, inventory: row.inventory.slice() }
}

function cloneActors(actors) {
  const out = Object.create(null)
  for (const id of Object.keys(actors).sort()) {
    out[id] = { scene: actors[id].scene, inventory: actors[id].inventory.slice() }
  }
  return out
}

function parseQuestSnapshot(raw) {
  const snap = plain(raw, 'quest snapshot')
  const claimed = plain(snap.rewardsClaimed, 'quest snapshot.rewardsClaimed')
  const keys = Object.keys(claimed)
  const out = Object.create(null)
  for (const id of keys.sort()) {
    keyName(id, 'rewardsClaimed key')
    if (claimed[id] !== true) {
      throw new TypeError('rewardsClaimed.' + id + ' must be true')
    }
    out[id] = true
  }
  return out
}

export function createCampaign(configInput) {
  const config = plain(configInput, 'config')
  const scenes = copyScenes(config.scenes)
  const capacity = nonNegInt(config.capacity, 'capacity')
  const rewards = config.rewards === undefined ? Object.create(null) : copyRewards(config.rewards)
  let actors = copyActors(config.actors, scenes)
  for (const id of Object.keys(actors)) {
    if (actors[id].inventory.length > capacity) {
      throw new RangeError('actors.' + id + ' inventory exceeds capacity')
    }
  }
  let flags = Object.create(null)
  let reputation = 0
  let claimed = Object.create(null)

  function requireActor(id, label) {
    const key = keyName(id, label)
    if (!Object.prototype.hasOwnProperty.call(actors, key)) {
      throw new RangeError('Unknown actor "' + key + '"')
    }
    return key
  }

  function snapshotActors() {
    const out = {}
    for (const id of Object.keys(actors).sort()) out[id] = actorView(actors[id])
    return out
  }

  function snapshot() {
    return {
      version: VERSION,
      capacity,
      scenes: scenes.list.slice(),
      actors: snapshotActors(),
      flags: Object.keys(flags).sort(),
      reputation,
      claimed: Object.keys(claimed).sort(),
    }
  }

  function transferActor(actorId, sceneId) {
    const id = requireActor(actorId, 'actorId')
    const scene = keyName(sceneId, 'sceneId')
    if (!scenes.set[scene]) throw new RangeError('Unknown scene "' + scene + '"')
    actors[id] = { scene, inventory: actors[id].inventory.slice() }
    return snapshot()
  }

  function facts(actorId) {
    const id = requireActor(actorId, 'actorId')
    const out = ['scene:' + actors[id].scene]
    for (const f of Object.keys(flags).sort()) out.push(f)
    return out.sort()
  }

  function getActor(actorId) {
    const id = requireActor(actorId, 'actorId')
    return actorView(actors[id])
  }

  function resolveQuest(actorId, questSnapshot) {
    const id = requireActor(actorId, 'actorId')
    const rewardsClaimed = parseQuestSnapshot(questSnapshot)
    const pending = []
    for (const rewardId of Object.keys(rewardsClaimed).sort()) {
      if (claimed[rewardId]) continue
      if (!Object.prototype.hasOwnProperty.call(rewards, rewardId)) {
        throw new RangeError('Unknown reward "' + rewardId + '"')
      }
      pending.push(rewardId)
    }
    if (pending.length === 0) return snapshot()

    const nextInv = actors[id].inventory.slice()
    const owned = Object.create(null)
    for (const item of nextInv) owned[item] = true
    const nextFlags = Object.create(null)
    for (const f of Object.keys(flags)) nextFlags[f] = true
    let nextRep = reputation

    for (const rewardId of pending) {
      const def = rewards[rewardId]
      if (def.item !== undefined && !owned[def.item]) {
        owned[def.item] = true
        nextInv.push(def.item)
      }
      if (def.flags) {
        for (const f of def.flags) nextFlags[f] = true
      }
      if (def.reputation !== undefined) nextRep = finite(nextRep + def.reputation, 'reputation')
    }

    if (nextInv.length > capacity) {
      throw new RangeError('Inventory capacity exceeded')
    }

    nextInv.sort()
    const nextClaimed = Object.create(null)
    for (const k of Object.keys(claimed)) nextClaimed[k] = true
    for (const rewardId of pending) nextClaimed[rewardId] = true

    actors = cloneActors(actors)
    actors[id] = { scene: actors[id].scene, inventory: nextInv }
    flags = nextFlags
    reputation = nextRep
    claimed = nextClaimed
    return snapshot()
  }

  function restore(raw) {
    const snap = plain(raw, 'snapshot')
    if (snap.version !== VERSION) throw new RangeError('Unsupported snapshot version')
    if (snap.capacity !== capacity) throw new RangeError('snapshot capacity mismatch')
    if (!Array.isArray(snap.scenes)) throw new TypeError('snapshot.scenes must be an array')
    const sceneList = copyStringList(snap.scenes, 'snapshot.scenes').slice().sort()
    if (sceneList.length !== scenes.list.length) throw new RangeError('snapshot scenes mismatch')
    for (let i = 0; i < sceneList.length; i++) {
      if (sceneList[i] !== scenes.list[i]) throw new RangeError('snapshot scenes mismatch')
    }

    const nextActors = copyActors(snap.actors, scenes)
    for (const id of Object.keys(actors).sort()) {
      if (!Object.prototype.hasOwnProperty.call(nextActors, id)) {
        throw new RangeError('snapshot missing actor "' + id + '"')
      }
    }
    for (const id of Object.keys(nextActors).sort()) {
      if (!Object.prototype.hasOwnProperty.call(actors, id)) {
        throw new RangeError('snapshot unknown actor "' + id + '"')
      }
      if (nextActors[id].inventory.length > capacity) {
        throw new RangeError('snapshot inventory exceeds capacity')
      }
    }

    const flagList = copyStringList(snap.flags, 'snapshot.flags')
    const nextFlags = Object.create(null)
    for (const f of flagList) nextFlags[f] = true
    const nextRep = finite(snap.reputation, 'snapshot.reputation')
    const claimList = copyStringList(snap.claimed, 'snapshot.claimed')
    const nextClaimed = Object.create(null)
    for (const id of claimList) {
      if (!Object.prototype.hasOwnProperty.call(rewards, id)) {
        throw new RangeError('snapshot claimed unknown reward "' + id + '"')
      }
      nextClaimed[id] = true
    }

    actors = nextActors
    flags = nextFlags
    reputation = nextRep
    claimed = nextClaimed
    return snapshot()
  }

  function rewardsView() {
    const out = {}
    for (const id of Object.keys(rewards).sort()) {
      const def = rewards[id]
      const row = {}
      if (def.item !== undefined) row.item = def.item
      if (def.flags) row.flags = def.flags.slice()
      if (def.reputation !== undefined) row.reputation = def.reputation
      out[id] = row
    }
    return out
  }

  return {
    transferActor,
    resolveQuest,
    facts,
    getActor,
    snapshot,
    restore,
    rewards: rewardsView,
  }
}

export default createCampaign
