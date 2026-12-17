import test from 'node:test'
import assert from 'node:assert/strict'
import { bridge } from './bridge.mjs'
import { projectIso, depthSort } from '../../web/gameplay/isometric.mjs'

function assertPlay(result) {
  assert.equal(typeof result.won, 'boolean')
  assert.ok(Number.isInteger(result.steps) && result.steps > 0)
  assert.ok(Array.isArray(result.events) && result.events.length > 0)
  assert.equal(typeof result.state, 'object')
  assert.ok(result.state)
  assert.equal(JSON.stringify(result), JSON.stringify(JSON.parse(JSON.stringify(result))))
}

test('bridge: floor change, re-route after build/demolish, stable draw', () => {
  const a = bridge()
  const b = bridge()
  assertPlay(a)
  assert.equal(a.won, true)
  assert.deepEqual(a.state.routes.open, [0, 1, 2, 3])
  assert.ok(a.state.routes.built.length > a.state.routes.open.length)
  assert.ok(!a.state.routes.built.includes(1))
  assert.deepEqual(a.state.routes.clear, a.state.routes.open)
  assert.deepEqual(a.state.blocked, [])
  assert.equal(a.state.floor.from, 0)
  assert.equal(a.state.floor.to, 1)
  assert.ok(Math.abs(a.state.floor.carried.x - 1) < 1e-9)
  assert.ok(Math.abs(a.state.floor.carried.y - 0.5) < 1e-9)
  assert.ok(a.events.some((e) => e.startsWith('route built')))
  assert.ok(a.events.some((e) => e.startsWith('floor')))
  assert.ok(a.events.some((e) => e.startsWith('draw')))
  assert.equal(JSON.stringify(a), JSON.stringify(b))
})

test('bridge: geometry matches projectIso and depthSort', () => {
  const { state } = bridge()
  const worlds = [
    { id: 'deck0', x: 0, y: 0, z: 0 },
    { id: 'pier', x: 1, y: 0, z: 0 },
    { id: 'deck1', x: 2, y: 0, z: 1 },
    { id: 'hero', x: state.floor.carried.x, y: state.floor.carried.y, z: 1 },
    { id: 'goal', x: 3, y: 0, z: 0 },
  ]
  assert.equal(state.geometry.length, worlds.length)
  for (const w of worlds) {
    const p = projectIso(w.x, w.y, w.z, 32, 16, 8)
    const g = state.geometry.find((row) => row.id === w.id)
    assert.ok(g)
    assert.ok(Math.abs(g.x - p.x) < 1e-9)
    assert.ok(Math.abs(g.y - p.y) < 1e-9)
    assert.equal(g.z, w.z)
  }
  assert.deepEqual(state.draw, depthSort(worlds).map((o) => o.id))
})
