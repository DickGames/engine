import test from 'node:test'
import assert from 'node:assert/strict'
import { patrol } from './patrol.mjs'

function assertPlay(result) {
  assert.equal(typeof result.won, 'boolean')
  assert.ok(Number.isInteger(result.steps) && result.steps > 0)
  assert.ok(Array.isArray(result.events) && result.events.length > 0)
  assert.equal(typeof result.state, 'object')
  assert.ok(result.state)
  assert.equal(JSON.stringify(result), JSON.stringify(JSON.parse(JSON.stringify(result))))
}

test('patrol: sound past wall, memory interrupt, guard becomes merchant', () => {
  const a = patrol()
  const b = patrol()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.equal(a.state.conflictAtomic, true)
  assert.deepEqual(a.state.senseKinds, ['sound'])
  assert.equal(a.state.interrupted, true)
  assert.equal(a.state.subscribers, 0)
  assert.equal(a.state.fsm, 'market')
  assert.equal(a.state.choice.choice, 'retire')
  assert.ok(a.state.roles.includes('merchant'))
  assert.ok(!a.state.roles.includes('guard'))
  assert.deepEqual(a.state.explain.components, ['hp', 'merchant'])
  assert.ok(a.events.includes('conflict held'))
  assert.ok(a.events.some((e) => e.startsWith('sense sound')))
  assert.ok(a.events.includes('interrupt forget'))
  assert.ok(a.events.includes('role hp+merchant'))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})
