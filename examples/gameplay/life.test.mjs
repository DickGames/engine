import test from 'node:test'
import assert from 'node:assert/strict'
import { rpg, tycoon, city, roguelike } from './life.mjs'

function assertPlay(result) {
  assert.equal(typeof result.won, 'boolean')
  assert.ok(Number.isInteger(result.steps) && result.steps > 0)
  assert.ok(Array.isArray(result.events) && result.events.length > 0)
  assert.equal(typeof result.state, 'object')
  assert.ok(result.state)
  assert.equal(JSON.stringify(result), JSON.stringify(JSON.parse(JSON.stringify(result))))
}

test('rpg: potion and combat defeat enemy', () => {
  const a = rpg()
  const b = rpg()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.equal(a.state.enemyHp, 0)
  assert.ok(a.state.heroHp > 0)
  assert.ok(a.events.some((e) => e.includes('potion') || e.includes('drink')))
  assert.ok(a.events.some((e) => e.includes('defeated') || e.includes('damage')))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('tycoon: trade craft sell profit', () => {
  const a = tycoon()
  const b = tycoon()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.ok(a.state.profit > 0)
  assert.equal(a.state.market.accounts.buyer.items.gear, 1)
  assert.ok(a.events.some((e) => e.startsWith('craft')))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('city: place demolish keeps bypass', () => {
  const a = city()
  const b = city()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.deepEqual(a.state.grid.blocked, [5])
  assert.ok(a.events.includes('demolish scaffold'))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('roguelike: worldgen + sense finds cache', () => {
  const a = roguelike()
  const b = roguelike()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.equal(a.state.seed, 11)
  assert.ok(a.state.hits.some((h) => h.id === 'cache' && h.kind === 'sight'))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})
