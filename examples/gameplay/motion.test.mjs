import test from 'node:test'
import assert from 'node:assert/strict'
import { platformer, racing, cards, puzzle } from './motion.mjs'

function assertPlay(result) {
  assert.equal(typeof result.won, 'boolean')
  assert.ok(Number.isInteger(result.steps) && result.steps > 0)
  assert.ok(Array.isArray(result.events) && result.events.length > 0)
  assert.equal(typeof result.state, 'object')
  assert.ok(result.state)
  assert.equal(JSON.stringify(result), JSON.stringify(JSON.parse(JSON.stringify(result))))
}

test('platformer: character jumps gap to goal', () => {
  const a = platformer()
  const b = platformer()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.equal(a.state.support, 'goal')
  assert.ok(a.state.jumped)
  assert.ok(a.events.includes('reach goal'))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('racing: route brake checkpoints finish', () => {
  const a = racing()
  const b = racing()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.equal(a.state.route, 'outer')
  assert.deepEqual(a.state.checkpoints, ['A', 'B', 'C'])
  assert.equal(a.state.state, 'done')
  assert.ok(a.events.some((e) => e.startsWith('brake')))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('cards: private hands projected; p1 wins trick', () => {
  const a = cards()
  const b = cards()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.equal(a.state.winner, 'p1')
  assert.deepEqual(a.state.p1Cards, ['9'])
  const foe = a.state.projected.p1.find((e) => e.id === 'hand2')
  assert.ok(foe)
  assert.equal(foe.cards, undefined)
  assert.ok(!Object.prototype.hasOwnProperty.call(foe, 'private'))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('puzzle: planGoal unlocks treasure', () => {
  const a = puzzle()
  const b = puzzle()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.deepEqual(a.state.plan.steps, ['getKey', 'open', 'loot'])
  assert.equal(a.state.facts.treasure, true)
  assert.ok(a.events.includes('do loot'))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})
