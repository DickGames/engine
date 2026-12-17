import test from 'node:test'
import assert from 'node:assert/strict'
import level from './islands.tilemap.json' with {type: 'json'}
import {
  initial,
  currentRow,
  flooded,
  reachable,
  forecast,
  journal,
  hash,
} from './rules.mjs'

const REEFS = [9, 10, 18, 26, 29, 38, 45, 51, 53]

function findWin(limit = 12) {
  const start = initial()
  const queue = [{state: start, actions: []}]
  const seen = new Set([hash(start)])
  while (queue.length) {
    const {state, actions} = queue.shift()
    if (state.status === 'won') return actions
    if (state.status !== 'playing' || actions.length >= limit) continue
    for (const to of reachable(state)) {
      const step = forecast(state, to)
      if (!step) continue
      const h = hash(step.next)
      if (seen.has(h)) continue
      seen.add(h)
      queue.push({state: step.next, actions: actions.concat(to)})
    }
  }
  return null
}

test('tilemap reefs and initial state', () => {
  assert.equal(level.width, 8)
  assert.equal(level.layers[0].name, 'sea')
  const data = level.layers[0].data
  assert.equal(data.length, 64)
  for (let i = 0; i < 64; i++) {
    assert.equal(data[i], REEFS.includes(i) ? 1 : 0)
  }
  const s = initial()
  assert.deepEqual(s, {
    turn: 0,
    boat: 57,
    people: [42, 20, 14],
    crates: [35, 36],
    status: 'playing',
  })
  assert.equal(currentRow(s), 5)
  assert.equal(flooded(s, 57), false)
})

test('winning action sequence', () => {
  const actions = findWin()
  assert.ok(actions, 'expected a winning line')
  const end = journal(actions)
  assert.equal(end.status, 'won')
  assert.ok(end.people.every(p => p === -1))
  assert.equal(hash(end), hash(journal(actions)))
})

test('loss by flood on boat row', () => {
  let s = initial()
  // Stay on bottom row until turn becomes 2 → row 7 floods.
  const step1 = forecast(s, 56)
  assert.ok(step1)
  s = step1.next
  assert.equal(s.turn, 1)
  assert.equal(s.status, 'playing')
  const step2 = forecast(s, 58)
  assert.ok(step2)
  assert.equal(step2.next.status, 'lost')
  assert.equal(step2.next.turn, 2)
  assert.ok(flooded(step2.next, 58))
})

test('crate over right edge removed', () => {
  const s = {
    turn: 0,
    boat: 54,
    people: [-1, -1, -1],
    crates: [47, -1],
    status: 'playing',
  }
  // Active row 5; move onto 46 beside crate at 47, then push drops crate.
  const before = structuredClone(s)
  const step = forecast(s, 46)
  assert.ok(step)
  assert.deepEqual(s, before)
  assert.equal(step.next.boat, 47)
  assert.equal(step.next.crates[0], -1)
  assert.ok(step.events.some(e => e.type === 'push' && e.from === 47 && e.to === -1))
  assert.equal(step.next.status, 'won')
})

test('chain push of contiguous crates', () => {
  const s = {
    turn: 0,
    boat: 32,
    people: [-1, -1, -1],
    crates: [41, 42],
    status: 'playing',
  }
  const step = forecast(s, 40)
  assert.ok(step)
  assert.equal(step.next.boat, 41)
  assert.deepEqual(step.next.crates, [42, 43])
  const pushes = step.events.filter(e => e.type === 'push')
  assert.deepEqual(
    pushes.map(e => [e.from, e.to]),
    [
      [42, 43],
      [41, 42],
      [40, 41],
    ],
  )
})

test('crate into person cancels push entirely', () => {
  const s = {
    turn: 0,
    boat: 32,
    people: [42, -1, -1],
    crates: [41, -1],
    status: 'playing',
  }
  const step = forecast(s, 40)
  assert.ok(step)
  assert.equal(step.next.boat, 40)
  assert.equal(step.next.crates[0], 41)
  assert.equal(step.next.people[0], 42)
  assert.ok(!step.events.some(e => e.type === 'push'))
})

test('boat over edge is loss when people remain', () => {
  const s = {
    turn: 0,
    boat: 46,
    people: [0, -1, -1],
    crates: [-1, -1],
    status: 'playing',
  }
  const step = forecast(s, 47)
  assert.ok(step)
  assert.equal(step.next.boat, -1)
  assert.equal(step.next.status, 'lost')
  assert.ok(step.events.some(e => e.type === 'push' && e.from === 47 && e.to === -1))
})

test('immutability of input state and hash bytes', () => {
  const s = initial()
  const snap = {
    turn: s.turn,
    boat: s.boat,
    people: s.people.slice(),
    crates: s.crates.slice(),
    status: s.status,
  }
  const h0 = hash(s)
  const targets = reachable(s)
  assert.ok(targets.length > 0)
  const step = forecast(s, targets[0])
  assert.ok(step)
  assert.deepEqual(s, snap)
  assert.equal(hash(s), h0)
  assert.notEqual(hash(step.next), h0)
  assert.deepEqual(s.people, snap.people)
  assert.deepEqual(s.crates, snap.crates)
})

test('invalid commands return null', () => {
  const s = initial()
  assert.equal(forecast(s, s.boat), null)
  assert.equal(forecast(s, -1), null)
  assert.equal(forecast(s, 64), null)
  assert.equal(forecast(s, 9), null) // reef
  assert.equal(forecast(s, 35), null) // crate
  const won = {
    turn: 3,
    boat: 10,
    people: [-1, -1, -1],
    crates: [-1, -1],
    status: 'won',
  }
  assert.equal(forecast(won, 11), null)
  assert.deepEqual(reachable(won), [])
})

test('path includes start and target; rescue on landing', () => {
  const s = {
    turn: 0,
    boat: 41,
    people: [43, -1, -1],
    crates: [-1, -1],
    status: 'playing',
  }
  const step = forecast(s, 43)
  assert.ok(step)
  assert.equal(step.path[0], 41)
  assert.equal(step.path[step.path.length - 1], 43)
  assert.ok(step.events.some(e => e.type === 'move' && e.from === 41 && e.to === 43))
  assert.ok(step.events.some(e => e.type === 'rescue' && e.from === 43 && e.to === -1))
  assert.equal(step.next.people[0], -1)
})
