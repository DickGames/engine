import test from 'node:test'
import assert from 'node:assert/strict'
import {createCharacter, createPolygonMovingSupport} from './character.mjs'

test('rejects non-finite pose and move inputs', () => {
  assert.throws(() => createCharacter({x: NaN, y: 0, width: 1, height: 1}), RangeError)
  assert.throws(() => createCharacter({x: 0, y: 0, width: -1, height: 1}), RangeError)
  const c = createCharacter({x: 0, y: 0, width: 8, height: 10})
  assert.throws(() => c.move(Infinity, 0, []), RangeError)
  assert.throws(
    () => c.move(0, 1, [{id: 'b', x: 0, y: 0, w: 1, h: NaN}]),
    RangeError,
  )
})

test('high speed landing catches thin floor without tunneling', () => {
  const c = createCharacter({x: 10, y: 0, width: 8, height: 10})
  const floor = {id: 'thin', x: 0, y: 50, w: 100, h: 2}
  const r = c.move(0, 200, [floor])
  assert.equal(r.grounded, true)
  assert.equal(r.support, 'thin')
  assert.ok(Math.abs(r.y + 10 - 50) < 1e-4)
  assert.ok(r.y < 50)
})

test('repeat grounding parks exactly on surface', () => {
  const c = createCharacter({x: 10, y: 0, width: 8, height: 10})
  const floor = {id: 'pad', x: 0, y: 50, w: 100, h: 3}
  let r = c.move(0, 200, [floor])
  assert.equal(r.grounded, true)
  assert.ok(Math.abs(r.y + 10 - 50) < 1e-4)
  for (let i = 0; i < 12; i++) {
    r = c.move(0, 8, [floor])
    assert.equal(r.grounded, true)
    assert.equal(r.support, 'pad')
    assert.ok(Math.abs(r.y + 10 - 50) < 1e-4)
  }
  r = c.move(0, -18, [floor])
  r = c.move(0, 160, [floor])
  assert.equal(r.grounded, true)
  assert.equal(r.support, 'pad')
  assert.ok(Math.abs(r.y + 10 - 50) < 1e-4)
})

test('rides moving support using surface dx/dy', () => {
  const c = createCharacter({x: 12, y: 40, width: 8, height: 10})
  const land = c.move(0, 20, [{id: 'lift', x: 0, y: 50, w: 80, h: 6}])
  assert.equal(land.grounded, true)
  assert.equal(land.x, 12)

  const ride = c.move(0, 1, [{id: 'lift', x: 15, y: 48, w: 80, h: 6, dx: 15, dy: -2}])
  assert.equal(ride.grounded, true)
  assert.equal(ride.support, 'lift')
  assert.ok(Math.abs(ride.x - 27) < 1e-6)
  assert.ok(Math.abs(ride.y + 10 - 48) < 1e-3)
})

test('walks up and down ground slopes', () => {
  const up = {id: 'up', x: 0, y: 40, w: 100, h: 40, slope: 'up'}
  // Feet start above the low (left) side of /
  const c = createCharacter({x: 2, y: 50, width: 8, height: 10})
  let r = c.move(0, 40, [up])
  assert.equal(r.grounded, true)
  const y0 = r.y
  r = c.move(40, 0, [up])
  assert.equal(r.grounded, true)
  assert.ok(r.y < y0 - 5, 'moving right on up-slope raises the body')

  const down = {id: 'down', x: 0, y: 40, w: 100, h: 40, slope: 'down'}
  const d = createCharacter({x: 2, y: 20, width: 8, height: 10})
  r = d.move(0, 40, [down])
  assert.equal(r.grounded, true)
  const y1 = r.y
  r = d.move(40, 0, [down])
  assert.equal(r.grounded, true)
  assert.ok(r.y > y1 + 5, 'moving right on down-slope lowers the body')
})

test('one-way: land from above, jump through from below', () => {
  const plat = {id: 'ow', x: 0, y: 50, w: 100, h: 4, oneWay: true}
  const faller = createCharacter({x: 10, y: 20, width: 8, height: 10})
  const land = faller.move(0, 40, [plat])
  assert.equal(land.grounded, true)
  assert.ok(Math.abs(land.y + 10 - 50) < 1e-3)

  const jumper = createCharacter({x: 10, y: 60, width: 8, height: 10})
  const rise = jumper.move(0, -40, [plat])
  assert.equal(rise.grounded, false)
  assert.equal(rise.support, null)
  assert.ok(rise.y < 50)
})

test('side walls block; one-way does not', () => {
  const wall = {id: 'wall', x: 50, y: 0, w: 10, h: 100}
  const c = createCharacter({x: 10, y: 40, width: 8, height: 10})
  const hit = c.move(100, 0, [wall])
  assert.ok(hit.x + 8 <= 50 + 1e-4)

  const thin = {id: 'ledge', x: 40, y: 45, w: 40, h: 3, oneWay: true}
  const s = createCharacter({x: 10, y: 40, width: 8, height: 10})
  const side = s.move(80, 0, [thin])
  assert.ok(side.x > 40, 'horizontal move passes through one-way')
})

test('dropThrough falls through current one-way support', () => {
  const plat = {id: 'ow', x: 0, y: 50, w: 100, h: 4, oneWay: true}
  const c = createCharacter({x: 10, y: 20, width: 8, height: 10})
  assert.equal(c.move(0, 40, [plat]).grounded, true)
  c.dropThrough()
  const fall = c.move(0, 30, [plat])
  assert.equal(fall.grounded, false)
  assert.ok(fall.y + 10 > 54)
})

/** CCW quad, walkable top edge y=0 in local space (Y+ down: smaller y is higher). */
const floorHull = [[0, 0], [40, 0], [40, 20], [0, 20]]

function steppedFoot(support, rider, platform, contact, opts) {
  return support.step(rider, platform, contact, opts)
}

test('createPolygonMovingSupport rejects bad hull and options', () => {
  assert.throws(() => createPolygonMovingSupport({hull: []}), RangeError)
  assert.throws(() => createPolygonMovingSupport({hull: [[0, 0], [1, 0]]}), RangeError)
  assert.throws(
    () => createPolygonMovingSupport({hull: [[0, 0], [10, 0], [5, 5], [0, 10]]}),
    /convex/,
  )
  assert.throws(
    () => createPolygonMovingSupport({hull: floorHull, maxSlope: 2}),
    RangeError,
  )
  assert.throws(() => createPolygonMovingSupport({}), TypeError)
  assert.throws(
    () => createPolygonMovingSupport({hull: floorHull, hulls: [floorHull]}),
    TypeError,
  )
  assert.throws(() => createPolygonMovingSupport({hulls: []}), RangeError)
  assert.throws(
    () =>
      createPolygonMovingSupport({
        hulls: [floorHull, [[0, 0], [10, 0], [5, 5], [0, 10]]],
      }),
    /convex/,
  )
  const support = createPolygonMovingSupport({hull: floorHull})
  assert.throws(() => support.createRiderState(-1), RangeError)
  assert.throws(() => support.step(null, {prev: {x: 0, y: 0, angle: 0}, next: {x: 0, y: 0, angle: 0}}, {footX: 0, footY: 0}), TypeError)
  assert.throws(
    () => support.step(support.createRiderState(), {prev: {x: 0}, next: {x: 0, y: 0, angle: 0}}, {footX: 0, footY: 0}),
    TypeError,
  )
  assert.throws(
    () => support.step(support.createRiderState(), {prev: {x: 0, y: 0, angle: 0}, next: {x: 0, y: 0, angle: 0}}, {footX: 0}),
    RangeError,
  )
})

test('polygon support rides translation on irregular rotated hull', () => {
  const hull = [[0, 0], [30, 5], [28, 22], [-2, 18]]
  const support = createPolygonMovingSupport({hull, anchorX: 15, anchorY: 11})
  const rider = support.createRiderState(1)
  const a = {x: 100, y: 50, angle: 0}
  const b = {x: 118, y: 58, angle: Math.PI / 6}
  const c1 = {footX: 120, footY: 50 + 10 / 3}
  const r1 = steppedFoot(support, rider, {prev: a, next: a, revision: 1}, c1)
  assert.equal(r1.attached, true)
  const r2 = steppedFoot(support, rider, {prev: a, next: b, revision: 1}, c1)
  assert.equal(r2.attached, true)
  assert.ok(r2.footX > c1.footX - 0.5)
  assert.ok(r2.footY !== c1.footY)
})

test('polygon support holds boundary vertex and detaches on jump', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(0)
  const pose = {x: 0, y: 0, angle: 0}
  const corner = {footX: 40, footY: 0}
  const land = steppedFoot(support, rider, {prev: pose, next: pose}, corner)
  assert.equal(land.attached, true)
  const hop = steppedFoot(support, rider, {prev: pose, next: pose}, {...corner, jump: true})
  assert.equal(hop.jumped, true)
  assert.equal(hop.droppedThrough, false)
  assert.equal(hop.attached, false)
  assert.equal(rider.attached, false)
})

test('polygon contact.dropThrough detaches without snap or ride', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(0)
  const rest = {x: 0, y: 0, angle: 0}
  const land = steppedFoot(
    support,
    rider,
    {prev: rest, next: rest, revision: 0},
    {footX: 20, footY: 0},
    {snap: true},
  )
  assert.equal(land.attached, true)
  assert.equal(land.droppedThrough, false)

  const feet = {footX: land.footX, footY: land.footY}
  const drop = steppedFoot(
    support,
    rider,
    {prev: rest, next: {x: 12, y: -4, angle: 0.05}, revision: 0},
    {...feet, dropThrough: true},
    {snap: true},
  )
  assert.equal(drop.droppedThrough, true)
  assert.equal(drop.jumped, false)
  assert.equal(drop.teleported, false)
  assert.equal(drop.stale, false)
  assert.equal(drop.attached, false)
  assert.equal(rider.attached, false)
  assert.equal(drop.footX, feet.footX)
  assert.equal(drop.footY, feet.footY)

  // Signal cleared: still detached until snap; no stale ride from prior attach.
  const coast = steppedFoot(
    support,
    rider,
    {prev: {x: 12, y: -4, angle: 0.05}, next: {x: 30, y: -10, angle: 0.2}, revision: 0},
    feet,
  )
  assert.equal(coast.attached, false)
  assert.equal(coast.droppedThrough, false)
  assert.equal(coast.footX, feet.footX)
  assert.equal(coast.footY, feet.footY)

  const again = steppedFoot(
    support,
    rider,
    {prev: rest, next: rest, revision: 0},
    {footX: 18, footY: 0},
    {snap: true},
  )
  assert.equal(again.attached, true)
  assert.equal(again.droppedThrough, false)
})

test('polygon dropThrough skips bind while signal held; jump still wins', () => {
  const support = createPolygonMovingSupport({hull: floorHull})
  const pose = {x: 0, y: 0, angle: 0}
  const rider = support.createRiderState(0)
  const skipped = steppedFoot(
    support,
    rider,
    {prev: pose, next: pose, revision: 0},
    {footX: 20, footY: 0, dropThrough: true},
    {snap: true},
  )
  assert.equal(skipped.droppedThrough, true)
  assert.equal(skipped.attached, false)
  assert.equal(rider.attached, false)

  const jumper = support.createRiderState(0)
  steppedFoot(support, jumper, {prev: pose, next: pose}, {footX: 10, footY: 0}, {snap: true})
  const hop = steppedFoot(
    support,
    jumper,
    {prev: pose, next: pose},
    {footX: 10, footY: 0, jump: true, dropThrough: true},
  )
  assert.equal(hop.jumped, true)
  assert.equal(hop.droppedThrough, false)
  assert.equal(hop.attached, false)
})

test('polygon support marks stale revision and teleport', () => {
  const support = createPolygonMovingSupport({hull: floorHull, teleportDist: 10})
  const rider = support.createRiderState(1)
  const pose = {x: 0, y: 0, angle: 0}
  steppedFoot(support, rider, {prev: pose, next: pose, revision: 1}, {footX: 20, footY: 0})
  const stale = steppedFoot(
    support,
    rider,
    {prev: pose, next: pose, revision: 2},
    {footX: 20, footY: 0},
  )
  assert.equal(stale.stale, true)
  assert.equal(stale.attached, false)

  const rider2 = support.createRiderState(0)
  const contact = {footX: 20, footY: 0}
  const far = steppedFoot(
    support,
    rider2,
    {prev: pose, next: {x: 100, y: 0, angle: 0}, revision: 0},
    contact,
  )
  assert.equal(far.teleported, true)
  assert.equal(far.attached, false)
  assert.equal(far.footX, contact.footX)
  assert.equal(far.footY, contact.footY)
})

test('polygon teleport detaches without ride; next step snap reacquires', () => {
  const support = createPolygonMovingSupport({
    hull: floorHull,
    teleportDist: 8,
    teleportAngle: 0.2,
  })
  const rider = support.createRiderState(0)
  const rest = {x: 0, y: 0, angle: 0}
  const land = steppedFoot(
    support,
    rider,
    {prev: rest, next: rest, revision: 0},
    {footX: 20, footY: 0},
    {snap: true},
  )
  assert.equal(land.attached, true)
  const prior = {footX: land.footX, footY: land.footY}
  // Translation-only teleport so snap:true on this step cannot false-reattach.
  const far = {x: 40, y: 0, angle: 0}
  const jump = steppedFoot(
    support,
    rider,
    {prev: rest, next: far, revision: 0},
    prior,
    {snap: true},
  )
  assert.equal(jump.teleported, true)
  assert.equal(jump.attached, false)
  assert.equal(rider.attached, false)
  assert.equal(jump.footX, prior.footX)
  assert.equal(jump.footY, prior.footY)

  const again = steppedFoot(
    support,
    rider,
    {prev: far, next: far, revision: 0},
    {footX: far.x + 20, footY: far.y},
    {snap: true},
  )
  assert.equal(again.teleported, false)
  assert.equal(again.attached, true)
})

test('polygon support rejects foot on edges steeper than maxSlope', () => {
  const hull = [[0, 0], [10, 8], [10, 20], [0, 20]]
  const support = createPolygonMovingSupport({hull, maxSlope: 0.15})
  const pose = {x: 0, y: 0, angle: 0}
  const steep = steppedFoot(support, support.createRiderState(0), {prev: pose, next: pose}, {footX: 5, footY: 4})
  assert.equal(steep.attached, false)
  const gentle = createPolygonMovingSupport({hull: floorHull, maxSlope: 0.15})
  const ok = steppedFoot(gentle, gentle.createRiderState(0), {prev: pose, next: pose}, {footX: 10, footY: 0})
  assert.equal(ok.attached, true)
})

test('polygon hulls[] seam walk via world foot contact without rider local mutation', () => {
  const pad = [[0, 0], [40, 0], [40, 16], [0, 16]]
  const padR = [[40, 0], [80, 0], [80, 16], [40, 16]]
  const support = createPolygonMovingSupport({
    hulls: [pad, padR],
    anchorX: 20,
    anchorY: 8,
    contactTol: 1.25,
  })
  assert.equal(support.hulls.length, 2)
  const rider = support.createRiderState(0)
  const rest = {x: 0, y: 50, angle: 0}
  let step = support.step(
    rider,
    {prev: rest, next: rest, revision: 0},
    {footX: 36, footY: 50},
    {snap: true},
  )
  assert.equal(step.attached, true)
  assert.equal(rider.piece, 0)
  step = support.step(
    rider,
    {prev: rest, next: rest, revision: 0},
    {footX: 48, footY: 50},
  )
  assert.equal(step.attached, true)
  assert.ok(step.footX > 40)
  assert.equal(rider.piece, 1)
})

test('polygon support detaches when world foot leaves edge despite valid local projection', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(0)
  const pose = {x: 0, y: 0, angle: 0}
  steppedFoot(support, rider, {prev: pose, next: pose}, {footX: 20, footY: 0}, {snap: true})
  assert.equal(rider.attached, true)
  const off = steppedFoot(support, rider, {prev: pose, next: pose}, {footX: 55, footY: 0})
  assert.equal(off.attached, false)
  assert.equal(off.footX, 55)
  assert.equal(off.footY, 0)
  assert.equal(rider.attached, false)
})

test('polygon attached carry uses prev contact when foot unchanged on moving platform', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(0)
  const a = {x: 0, y: 0, angle: 0}
  const b = {x: 10, y: -4, angle: 0}
  const contact = {footX: 20, footY: 0}
  const land = steppedFoot(support, rider, {prev: a, next: a, revision: 0}, contact, {snap: true})
  assert.equal(land.attached, true)
  const ride = steppedFoot(support, rider, {prev: a, next: b, revision: 0}, contact)
  assert.equal(ride.attached, true)
  assert.ok(Math.abs(ride.footX - 30) < 1e-6)
  assert.ok(Math.abs(ride.footY - (-4)) < 1e-6)
})

test('polygon moving pad carries local foot when contact repeats prior world foot at x12', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(0)
  const prev = {x: 0, y: 0, angle: 0}
  const next = {x: 5, y: 0, angle: 0}
  const contact = {footX: 12, footY: 0}
  const land = steppedFoot(
    support,
    rider,
    {prev, next: prev, revision: 0},
    contact,
    {snap: true},
  )
  assert.equal(land.attached, true)
  const ride = steppedFoot(support, rider, {prev, next, revision: 0}, contact)
  assert.equal(ride.attached, true)
  assert.ok(Math.abs(ride.footX - 17) < 1e-6, `expected x17 got ${ride.footX}`)
  assert.ok(Math.abs(ride.footY - 0) < 1e-6)
})

test('polygon attached lateral walk below contactTol honors intentional world foot', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(0)
  const still = {x: 0, y: 0, angle: 0}
  steppedFoot(
    support,
    rider,
    {prev: still, next: still, revision: 0},
    {footX: 20, footY: 0},
    {snap: true},
  )
  const walk = steppedFoot(
    support,
    rider,
    {prev: still, next: still, revision: 0},
    {footX: 20.4, footY: 0},
  )
  assert.equal(walk.attached, true)
  assert.ok(Math.abs(walk.footX - 20.4) < 1e-6)
})

test('polygon hulls carry local foot when contact repeats prior foot on translation', () => {
  const pad = [[0, 0], [40, 0], [40, 16], [0, 16]]
  const padR = [[40, 0], [80, 0], [80, 16], [40, 16]]
  const support = createPolygonMovingSupport({
    hulls: [pad, padR],
    anchorX: 0,
    anchorY: 0,
    contactTol: 1.25,
  })
  const rider = support.createRiderState(0)
  const prev = {x: 0, y: 50, angle: 0}
  const next = {x: 5, y: 50, angle: 0}
  const contact = {footX: 12, footY: 50}
  steppedFoot(support, rider, {prev, next: prev, revision: 0}, contact, {snap: true})
  const ride = steppedFoot(support, rider, {prev, next, revision: 0}, contact)
  assert.equal(ride.attached, true)
  assert.ok(Math.abs(ride.footX - 17) < 1e-6)
  assert.ok(Math.abs(ride.footY - 50) < 1e-6)
})

test('polygon support step is deterministic for identical inputs', () => {
  const support = createPolygonMovingSupport({hull: floorHull})
  const platform = {
    prev: {x: 5, y: 2, angle: 0.1},
    next: {x: 7, y: 2, angle: 0.15},
    revision: 0,
  }
  const contact = {footX: 22, footY: 2}
  const a = support.createRiderState(0)
  const b = support.createRiderState(0)
  const ra = steppedFoot(support, a, platform, contact)
  const rb = steppedFoot(support, b, platform, contact)
  assert.deepEqual(ra, rb)
})
