// Authoritative seat substitution + hidden-info choice aggregation. No imports.
// Usage:
//   const s = createSubstitution({seats:[{id:'0',owner:'alice'},{id:'1',owner:'bob'}]})
//   s.submit({seatId:'0',owner:'alice',generation:1,seq:1,type:'move',data:{x:1}})
//   s.disconnect({seatId:'0'}); s.rejoin({seatId:'0',owner:'alice'})
//   aggregateLegalChoices(view,{samples:32,seed:1,enumeratePlausibleStates,legalChoices})

const UNSAFE = new Set(['__proto__', 'constructor', 'prototype'])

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

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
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

function intAny(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n)) throw new TypeError('Expected integer ' + label)
  return n
}

function fn(name, value) {
  if (typeof value !== 'function') throw new TypeError('Expected ' + name + ' function')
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

function defaultChoiceKey(choice) {
  return JSON.stringify(cloneJson(choice, 'choice'))
}

function makeRng(seed) {
  let a = seed >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function seatRow(row) {
  return {
    id: row.id,
    owner: row.owner,
    generation: row.generation,
    actor: row.actor,
    lastSeq: row.lastSeq,
  }
}

function parseSeatDef(raw, label) {
  plain(raw, label)
  return {
    id: keyName(raw.id, label + '.id'),
    owner: keyName(raw.owner, label + '.owner'),
  }
}

function parseConfig(input) {
  const opts = plain(input, 'options')
  if (!Array.isArray(opts.seats) || opts.seats.length === 0) {
    throw new TypeError('seats must be a non-empty array')
  }
  const defs = []
  const seen = new Set()
  for (let i = 0; i < opts.seats.length; i++) {
    const def = parseSeatDef(opts.seats[i], 'seats[' + i + ']')
    if (seen.has(def.id)) throw new RangeError('duplicate seat id "' + def.id + '"')
    seen.add(def.id)
    defs.push(def)
  }
  defs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return defs
}

function parseSubmit(raw) {
  plain(raw, 'command')
  const seatId = keyName(raw.seatId, 'command.seatId')
  const generation = posInt(raw.generation, 'command.generation')
  const seq = posInt(raw.seq, 'command.seq')
  let actor = raw.actor === undefined ? 'human' : raw.actor
  if (actor !== 'human' && actor !== 'bot') throw new TypeError('command.actor must be human or bot')
  let owner = null
  if (actor === 'human') {
    owner = keyName(raw.owner, 'command.owner')
  } else if (raw.owner !== undefined && raw.owner !== null) {
    owner = keyName(raw.owner, 'command.owner')
  }
  let type = null
  if (raw.type !== undefined && raw.type !== null) {
    type = keyName(raw.type, 'command.type')
  }
  let data = null
  if (raw.data !== undefined && raw.data !== null) {
    data = cloneJson(raw.data, 'command.data')
  }
  return {seatId, owner, generation, seq, actor, type, data}
}

function parseDisconnect(raw) {
  const opts = raw === undefined ? {} : plain(raw, 'options')
  return {seatId: keyName(opts.seatId, 'seatId')}
}

function parseRejoin(raw) {
  plain(raw, 'options')
  return {
    seatId: keyName(raw.seatId, 'seatId'),
    owner: keyName(raw.owner, 'owner'),
  }
}

export function aggregateLegalChoices(projectedView, options) {
  plain(options, 'options')
  fn('enumeratePlausibleStates', options.enumeratePlausibleStates)
  fn('legalChoices', options.legalChoices)
  const samples = posInt(options.samples, 'samples')
  const seed = intAny(options.seed, 'seed')
  const view = cloneJson(projectedView, 'projectedView')
  const enumerate = options.enumeratePlausibleStates
  const legal = options.legalChoices
  const choiceKey =
    options.choiceKey === undefined ? defaultChoiceKey : options.choiceKey
  if (typeof choiceKey !== 'function') throw new TypeError('choiceKey must be a function')

  const rng = makeRng(seed)
  const totals = new Map()
  let stateCount = 0

  for (let s = 0; s < samples; s++) {
    const list = enumerate(view, rng)
    if (!Array.isArray(list)) throw new TypeError('enumeratePlausibleStates must return an array')
    for (let i = 0; i < list.length; i++) {
      stateCount++
      const state = list[i]
      const choices = legal(view, state)
      if (!Array.isArray(choices)) throw new TypeError('legalChoices must return an array')
      for (let j = 0; j < choices.length; j++) {
        const choice = cloneJson(choices[j], 'choice[' + j + ']')
        const key = choiceKey(choice)
        if (typeof key !== 'string' || key === '') {
          throw new TypeError('choiceKey must return a non-empty string')
        }
        const prev = totals.get(key)
        if (prev) {
          prev.count++
        } else {
          totals.set(key, {key, count: 1, choice})
        }
      }
    }
  }

  const rows = [...totals.values()].sort((a, b) =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0,
  )
  return {choices: rows, samples, stateCount}
}

export function createSubstitution(config) {
  const defs = parseConfig(config)
  const seatOrder = defs.map((d) => d.id)
  const seats = new Map()
  for (let i = 0; i < defs.length; i++) {
    const d = defs[i]
    seats.set(d.id, {id: d.id, owner: d.owner, generation: 1, actor: 'human', lastSeq: 0})
  }

  function listSeats() {
    const rows = []
    for (let i = 0; i < seatOrder.length; i++) {
      rows.push(seatRow(seats.get(seatOrder[i])))
    }
    return rows
  }

  function findSeat(seatId) {
    const row = seats.get(seatId)
    if (!row) return null
    return row
  }

  function disconnect(input) {
    const {seatId} = parseDisconnect(input)
    const row = findSeat(seatId)
    if (!row) throw new RangeError('Unknown seat "' + seatId + '"')
    if (row.actor === 'bot') {
      return {changed: false, seat: seatRow(row), seats: listSeats()}
    }
    row.actor = 'bot'
    row.generation++
    return {changed: true, seat: seatRow(row), seats: listSeats()}
  }

  function rejoin(input) {
    const {seatId, owner} = parseRejoin(input)
    const row = findSeat(seatId)
    if (!row) throw new RangeError('Unknown seat "' + seatId + '"')
    if (row.owner !== owner) {
      return {ok: false, reason: 'wrong_owner', seat: seatRow(row), seats: listSeats()}
    }
    if (row.actor === 'human') {
      return {ok: true, reason: null, seat: seatRow(row), seats: listSeats()}
    }
    row.actor = 'human'
    row.generation++
    return {ok: true, reason: null, seat: seatRow(row), seats: listSeats()}
  }

  function submit(commandInput) {
    const cmd = parseSubmit(commandInput)
    const row = findSeat(cmd.seatId)
    if (!row) {
      return {ok: false, reason: 'unknown_seat', ack: null, command: null, seats: listSeats()}
    }
    if (cmd.generation !== row.generation) {
      return {
        ok: false,
        reason: 'stale_generation',
        ack: row.lastSeq,
        command: null,
        seats: listSeats(),
      }
    }
    if (cmd.seq <= row.lastSeq) {
      return {
        ok: false,
        reason: 'duplicate_seq',
        ack: row.lastSeq,
        command: null,
        seats: listSeats(),
      }
    }
    if (cmd.seq !== row.lastSeq + 1) {
      return {
        ok: false,
        reason: 'gap_seq',
        ack: row.lastSeq,
        command: null,
        seats: listSeats(),
      }
    }
    if (cmd.actor === 'human') {
      if (row.actor !== 'human') {
        return {
          ok: false,
          reason: 'wrong_actor',
          ack: row.lastSeq,
          command: null,
          seats: listSeats(),
        }
      }
      if (cmd.owner !== row.owner) {
        return {
          ok: false,
          reason: 'wrong_owner',
          ack: row.lastSeq,
          command: null,
          seats: listSeats(),
        }
      }
    } else if (row.actor !== 'bot') {
      return {
        ok: false,
        reason: 'wrong_actor',
        ack: row.lastSeq,
        command: null,
        seats: listSeats(),
      }
    }

    row.lastSeq = cmd.seq
    const accepted = {
      seatId: cmd.seatId,
      owner: cmd.owner,
      generation: cmd.generation,
      seq: cmd.seq,
      actor: cmd.actor,
      type: cmd.type,
      data: cmd.data,
    }
    return {
      ok: true,
      reason: null,
      ack: cmd.seq,
      command: accepted,
      seats: listSeats(),
    }
  }

  function snapshot() {
    return {
      seatOrder: seatOrder.slice(),
      seats: listSeats(),
    }
  }

  function restore(raw) {
    plain(raw, 'snapshot')
    if (!Array.isArray(raw.seatOrder)) throw new TypeError('snapshot.seatOrder must be an array')
    if (raw.seatOrder.length !== seatOrder.length) throw new RangeError('snapshot seat set mismatch')
    for (let i = 0; i < seatOrder.length; i++) {
      keyName(raw.seatOrder[i], 'snapshot.seatOrder[' + i + ']')
      if (raw.seatOrder[i] !== seatOrder[i]) throw new RangeError('snapshot seat set mismatch')
    }
    if (!Array.isArray(raw.seats)) throw new TypeError('snapshot.seats must be an array')
    if (raw.seats.length !== seatOrder.length) throw new RangeError('snapshot seats length mismatch')

    const next = new Map()
    const seen = new Set()
    for (let i = 0; i < raw.seats.length; i++) {
      const label = 'snapshot.seats[' + i + ']'
      const row = plain(raw.seats[i], label)
      const id = keyName(row.id, label + '.id')
      if (seen.has(id)) throw new RangeError('duplicate seat id in snapshot')
      seen.add(id)
      if (!seatOrder.includes(id)) throw new RangeError('unknown seat id in snapshot')
      const owner = keyName(row.owner, label + '.owner')
      const generation = posInt(row.generation, label + '.generation')
      const actor = row.actor
      if (actor !== 'human' && actor !== 'bot') throw new TypeError(label + '.actor must be human or bot')
      const lastSeq = nonNegInt(row.lastSeq, label + '.lastSeq')
      next.set(id, {id, owner, generation, actor, lastSeq})
    }
    for (let i = 0; i < seatOrder.length; i++) {
      if (!next.has(seatOrder[i])) throw new RangeError('snapshot missing seat "' + seatOrder[i] + '"')
    }
    for (const [id, row] of next) seats.set(id, row)
    return snapshot()
  }

  return {
    seats: listSeats,
    seat(seatId) {
      const id = keyName(seatId, 'seatId')
      const row = findSeat(id)
      if (!row) throw new RangeError('Unknown seat "' + id + '"')
      return seatRow(row)
    },
    disconnect,
    rejoin,
    submit,
    snapshot,
    restore,
  }
}

export default createSubstitution