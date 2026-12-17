import test from 'node:test'
import assert from 'node:assert/strict'
import {
  aabb,
  circle,
  overlapAabb,
  overlapCircle,
  overlapAabbCircle,
  overlapShapes,
  masksPass,
  bodiesMasked,
  boundsOf,
  raycastAabb,
  sweepAabb,
  createSpatialIndex,
  createContacts,
} from './contacts.mjs'

test('aabb/circle constructors reject bad sizes', () => {
  assert.throws(() => aabb(0, 0, -1, 1), RangeError)
  assert.throws(() => circle(0, 0, -0.1), RangeError)
  assert.throws(() => aabb(NaN, 0, 1, 1), RangeError)
})

test('overlap: aabb, circle, mixed, edges and miss', () => {
  assert.equal(overlapAabb(aabb(0, 0, 10, 10), aabb(9, 9, 2, 2)), true)
  assert.equal(overlapAabb(aabb(0, 0, 10, 10), aabb(10, 0, 1, 1)), false)
  assert.equal(overlapCircle(circle(0, 0, 5), circle(8, 0, 3)), true)
  assert.equal(overlapCircle(circle(0, 0, 5), circle(9, 0, 3)), false)
  assert.equal(overlapAabbCircle(aabb(0, 0, 10, 10), circle(12, 5, 2)), true)
  assert.equal(overlapAabbCircle(aabb(0, 0, 10, 10), circle(13, 5, 2)), false)
  assert.equal(overlapShapes(aabb(0, 0, 2, 2), circle(3, 1, 1.1)), true)
  assert.equal(overlapShapes(circle(0, 0, 1), circle(2, 0, 0.9)), false)
})

test('masks: both sides must allow; default full bits', () => {
  assert.equal(masksPass(0b001, 0b111, 0b010, 0b001), true)
  assert.equal(masksPass(0b001, 0b111, 0b010, 0b010), false)
  assert.equal(masksPass(0b100, 0b001, 0b001, 0b100), true)
  assert.equal(
    bodiesMasked({layers: 1, mask: 2}, {layers: 2, mask: 1}),
    true,
  )
  assert.equal(
    bodiesMasked({layers: 1, mask: 2}, {layers: 4, mask: 1}),
    false,
  )
})

test('spatial index: insert query remove and multi-cell span', () => {
  const grid = createSpatialIndex(10)
  assert.throws(() => createSpatialIndex(0), RangeError)
  grid.insert('a', aabb(0, 0, 5, 5))
  grid.insert('b', aabb(25, 25, 5, 5))
  grid.insert('wide', aabb(0, 0, 35, 5))
  const near = grid.query(aabb(0, 0, 10, 10))
  assert.ok(near.includes('a'))
  assert.ok(near.includes('wide'))
  assert.equal(near.includes('b'), false)
  assert.equal(grid.remove('a'), true)
  assert.equal(grid.query(aabb(0, 0, 10, 10)).includes('a'), false)
  assert.equal(grid.remove('missing'), false)
  grid.clear()
  assert.equal(grid.size, 0)
})

test('raycastAabb: hit normal time, miss, grazing, interior origin', () => {
  const box = aabb(10, 0, 10, 10)
  const hit = raycastAabb(0, 5, 20, 0, 1, box)
  assert.ok(hit)
  assert.ok(Math.abs(hit.t - 0.5) < 1e-9)
  assert.equal(hit.nx, -1)
  assert.equal(hit.ny, 0)
  assert.equal(raycastAabb(0, 5, 5, 0, 1, box), null)
  assert.equal(raycastAabb(15, 5, 1, 0, 1, box), null) // inside
  const up = raycastAabb(15, 20, 0, -20, 1, box)
  assert.ok(up)
  assert.equal(up.ny, 1)
})

test('sweepAabb: earliest time, normal, tunneling thin wall', () => {
  const mover = aabb(0, 0, 4, 4)
  const wall = aabb(20, -10, 2, 40)
  const hit = sweepAabb(mover, 40, 0, wall)
  assert.ok(hit)
  assert.ok(Math.abs(hit.t - 16 / 40) < 1e-9)
  assert.equal(hit.nx, -1)
  // Tunneling: discrete end pose misses thin wall, sweep still hits
  const fast = aabb(0, 8, 2, 2)
  const thin = aabb(50, 0, 1, 20)
  assert.equal(overlapAabb({x: 0 + 100, y: 8, w: 2, h: 2}, thin), false)
  const tunneled = sweepAabb(fast, 100, 0, thin)
  assert.ok(tunneled)
  assert.ok(tunneled.t > 0 && tunneled.t < 1)
  assert.equal(tunneled.nx, -1)
})

test('sweepAabb: already overlapping reports t=0 push normal', () => {
  const hit = sweepAabb(aabb(5, 5, 4, 4), 1, 0, aabb(0, 0, 10, 10))
  assert.ok(hit)
  assert.equal(hit.t, 0)
  assert.ok(hit.nx !== 0 || hit.ny !== 0)
})

test('contacts: sensors pair but sweep skips; masks filter', () => {
  const world = createContacts({cellSize: 32})
  world.set({id: 'hero', x: 0, y: 0, w: 8, h: 8, layers: 1, mask: 0xffffffff})
  world.set({
    id: 'zone',
    x: 4,
    y: 4,
    w: 8,
    h: 8,
    layers: 2,
    mask: 0xffffffff,
    sensor: true,
  })
  world.set({
    id: 'ghost',
    x: 4,
    y: 4,
    w: 8,
    h: 8,
    layers: 4,
    mask: 4,
  })
  const pairs = world.pairs()
  assert.ok(pairs.some(p => p.sensor && (p.a === 'hero' || p.b === 'hero')))
  assert.equal(
    pairs.some(p => p.a === 'ghost' || p.b === 'ghost'),
    false,
  )
  const sweep = world.sweep('hero', 0, 0)
  // Already overlapping sensor should not block sweep of solids
  assert.equal(sweep, null)
  const ov = world.overlaps('hero')
  assert.ok(ov.some(o => o.b === 'zone' && o.sensor))
})

test('contacts raycast earliest among several', () => {
  const world = createContacts({cellSize: 16})
  world.set({id: 'near', x: 20, y: 0, w: 10, h: 10})
  world.set({id: 'far', x: 40, y: 0, w: 10, h: 10})
  world.set({id: 'ball', kind: 'circle', x: 15, y: 5, r: 3})
  const hit = world.raycast(0, 5, 1, 0, 100)
  assert.ok(hit)
  assert.equal(hit.id, 'ball')
  assert.ok(hit.t < 20)
})

test('platform slide along wall and bounce', () => {
  const world = createContacts({cellSize: 32})
  world.set({id: 'floor', x: 0, y: 100, w: 200, h: 20})
  world.set({id: 'wall', x: 80, y: 0, w: 20, h: 100})
  world.set({id: 'p', x: 0, y: 90, w: 10, h: 10})
  const slid = world.move('p', 100, 20, {response: 'slide'})
  assert.ok(slid.grounded)
  assert.ok(slid.x + 10 <= 80 + 1e-6)
  assert.ok(slid.hits.length >= 1)

  world.set({id: 'ball', x: 50, y: 50, w: 8, h: 8})
  world.set({id: 'right', x: 70, y: 40, w: 10, h: 40})
  const bounced = world.move('ball', 40, 0, {response: 'bounce', restitution: 1})
  assert.ok(bounced.hits.length >= 1)
  assert.ok(bounced.dx < 0)
})

test('one-way floor: land from above, pass from below', () => {
  const world = createContacts({cellSize: 32})
  world.set({id: 'plat', x: 0, y: 50, w: 100, h: 8, oneWay: true})
  world.set({id: 'p', x: 10, y: 20, w: 10, h: 10})
  const land = world.move('p', 0, 40, {response: 'slide'})
  assert.ok(land.grounded)
  assert.ok(Math.abs(land.y + 10 - 50) < 1e-3)

  world.delete('p')
  world.set({id: 'q', x: 10, y: 60, w: 10, h: 10})
  const rise = world.move('q', 0, -40, {response: 'slide'})
  assert.equal(rise.hits.length, 0)
  assert.ok(rise.y < 50)
})

test('tunneling through thin one-cell wall via sweep/move', () => {
  const world = createContacts({cellSize: 64})
  world.set({id: 'thin', x: 50, y: 0, w: 1, h: 40})
  world.set({id: 'bolt', x: 0, y: 10, w: 4, h: 4})
  // End pose is past the wall with no discrete overlap along a naive teleport
  assert.equal(overlapAabb(aabb(100, 10, 4, 4), aabb(50, 0, 1, 40)), false)
  const hit = world.sweep('bolt', 100, 0)
  assert.ok(hit)
  assert.equal(hit.id, 'thin')
  const moved = world.move('bolt', 100, 0, {response: 'stop'})
  assert.ok(moved.x + 4 <= 50 + 1e-4)
  assert.ok(moved.hits.length === 1)
})

test('edge failures: missing body, bad sweep circle, empty ray', () => {
  const world = createContacts()
  assert.equal(world.sweep('nope', 1, 0), null)
  assert.equal(world.overlaps('nope').length, 0)
  assert.throws(() => world.set({x: 0, y: 0, w: 1, h: 1}), TypeError)
  world.set({id: 'c', kind: 'circle', x: 0, y: 0, r: 2})
  assert.throws(() => world.sweep('c', 1, 0), TypeError)
  assert.equal(world.raycast(0, 0, 0, 0, 10), null)
  assert.deepEqual(boundsOf(circle(3, 4, 2)), {x: 1, y: 2, w: 4, h: 4})
})
