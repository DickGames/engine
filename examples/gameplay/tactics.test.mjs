import test from 'node:test'
import assert from 'node:assert/strict'
import { tactical, rts, defense, board } from './tactics.mjs'

function assertPlay(result) {
  assert.equal(typeof result.won, 'boolean')
  assert.ok(Number.isInteger(result.steps) && result.steps > 0)
  assert.ok(Array.isArray(result.events) && result.events.length > 0)
  assert.equal(typeof result.state, 'object')
  assert.ok(result.state)
  assert.equal(JSON.stringify(result), JSON.stringify(JSON.parse(JSON.stringify(result))))
}

test('tactical: forecast picks cover and defeats foe', () => {
  const a = tactical()
  const b = tactical()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.equal(a.state.choice, 'cover')
  assert.equal(a.state.foeHp, 0)
  assert.ok(a.state.heroHp > 0)
  assert.ok(a.state.forecasts.cover < a.state.forecasts.open)
  assert.ok(a.events.some((e) => e.startsWith('forecast')))
  assert.ok(a.events.some((e) => e.includes('defeated') || e.includes('damage')))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('rts: roles path and stockpile meet goal', () => {
  const a = rts()
  const b = rts()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.ok(a.state.stock >= a.state.goal)
  assert.equal(a.state.roles.find((r) => r.job === 'mine')?.agent, 'w1')
  assert.equal(a.state.roles.find((r) => r.job === 'cart')?.agent, 'w2')
  assert.ok(a.events.some((e) => e.startsWith('roles')))
  assert.ok(a.events.some((e) => e.startsWith('gather')))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('defense: utility targeting clears waves', () => {
  const a = defense()
  const b = defense()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.ok(a.state.towerHp > 0)
  assert.deepEqual(a.state.defeated, ['e1', 'e2', 'e3'])
  assert.ok(a.events.some((e) => e.startsWith('wave')))
  assert.ok(a.events.some((e) => e.startsWith('target')))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('board: forced capture via alpha-beta', () => {
  const a = board()
  const b = board()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.equal(a.state.forced, 1)
  assert.equal(a.state.captured, true)
  assert.equal(a.state.foeAlive, false)
  assert.equal(a.state.openerAlive, true)
  assert.ok(a.events.some((e) => e.startsWith('capture')))
  assert.ok(a.events.some((e) => e.startsWith('search')))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})
