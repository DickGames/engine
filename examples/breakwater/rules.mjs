import level from './islands.tilemap.json' with {type: 'json'}
import {createGrid} from '../../web/2d/path.mjs'

const W = 8
const CELLS = 64
const MAX_STEP = 3
const TURN_LIMIT = 12
const grid = createGrid(W, W)
const sea = level.layers[0].data

const STATUS = {playing: 0, won: 1, lost: 2}

function clone(state) {
  return {
    turn: state.turn,
    boat: state.boat,
    people: state.people.slice(),
    crates: state.crates.slice(),
    status: state.status,
  }
}

export function initial() {
  return {
    turn: 0,
    boat: 57,
    people: [42, 20, 14],
    crates: [35, 36],
    status: 'playing',
  }
}

export function currentRow(state) {
  return (5 + 3 * state.turn) % W
}

export function flooded(state, index) {
  const n = (state.turn / 2) | 0
  if (n <= 0) return false
  return ((index / W) | 0) >= W - n
}

function reef(i) {
  return sea[i] === 1
}

function costsOf(state) {
  const costs = new Uint8Array(CELLS)
  for (let i = 0; i < CELLS; i++) {
    if (reef(i) || flooded(state, i)) costs[i] = 0
    else costs[i] = 1
  }
  for (const c of state.crates) if (c >= 0) costs[c] = 0
  if (state.boat >= 0) costs[state.boat] = 1
  return costs
}

function rescueAt(state, cell, events) {
  if (cell < 0) return
  for (let i = 0; i < state.people.length; i++) {
    if (state.people[i] === cell) {
      events.push({type: 'rescue', from: cell, to: -1})
      state.people[i] = -1
    }
  }
}

function allRescued(state) {
  return state.people.every(p => p < 0)
}

function applyPush(state, events) {
  const boat = state.boat
  if (boat < 0) return
  if (((boat / W) | 0) !== currentRow(state)) return

  const movers = [{kind: 'boat', from: boat, slot: -1}]
  let tip = boat
  while (tip % W < W - 1) {
    const next = tip + 1
    const slot = state.crates.findIndex(c => c === next)
    if (slot < 0) break
    movers.push({kind: 'crate', from: next, slot})
    tip = next
  }

  const last = movers[movers.length - 1]
  if (last.from % W < W - 1) {
    const dest = last.from + 1
    if (reef(dest)) return
    if (last.kind === 'crate' && state.people.some(p => p === dest)) return
  }

  const crates = state.crates.slice()
  let nextBoat = boat
  for (let i = movers.length - 1; i >= 0; i--) {
    const m = movers[i]
    if (m.from % W === W - 1) {
      events.push({type: 'push', from: m.from, to: -1})
      if (m.kind === 'boat') nextBoat = -1
      else crates[m.slot] = -1
    } else {
      const to = m.from + 1
      events.push({type: 'push', from: m.from, to})
      if (m.kind === 'boat') nextBoat = to
      else crates[m.slot] = to
    }
  }
  state.boat = nextBoat
  state.crates = crates
}

function settle(state) {
  state.turn += 1
  if (allRescued(state)) {
    state.status = 'won'
    return
  }
  if (state.boat < 0 || state.turn >= TURN_LIMIT) {
    state.status = 'lost'
    return
  }
  if (flooded(state, state.boat)) {
    state.status = 'lost'
    return
  }
  for (const p of state.people) {
    if (p >= 0 && flooded(state, p)) {
      state.status = 'lost'
      return
    }
  }
}

export function reachable(state) {
  if (state.status !== 'playing' || state.boat < 0) return []
  const costs = costsOf(state)
  return grid.range(state.boat, MAX_STEP, costs).filter(i => i !== state.boat)
}

export function forecast(state, to) {
  if (state.status !== 'playing' || state.boat < 0) return null
  if (!Number.isInteger(to) || to < 0 || to >= CELLS || to === state.boat) return null
  const costs = costsOf(state)
  const path = grid.path(state.boat, to, costs)
  if (path.length < 2) return null
  const dist = path.length - 1
  if (dist > MAX_STEP) return null
  if (costs[to] === 0) return null

  const next = clone(state)
  const events = []
  const from = next.boat
  events.push({type: 'move', from, to})
  next.boat = to
  rescueAt(next, to, events)
  applyPush(next, events)
  rescueAt(next, next.boat, events)
  settle(next)
  return {next, path, events}
}

export function journal(actions) {
  let state = initial()
  for (const to of actions) {
    const step = forecast(state, to)
    if (!step) break
    state = step.next
  }
  return state
}

export function hash(state) {
  let h = 2166136261 >>> 0
  const enc = v => (v < 0 ? 255 : v)
  const bytes = [state.turn, enc(state.boat)]
  for (const p of state.people) bytes.push(enc(p))
  for (const c of state.crates) bytes.push(enc(c))
  bytes.push(STATUS[state.status] ?? 0)
  for (const b of bytes) {
    h = Math.imul(h ^ (b & 255), 16777619) >>> 0
  }
  return h >>> 0
}
