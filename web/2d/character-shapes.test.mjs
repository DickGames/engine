import test from 'node:test'
import assert from 'node:assert/strict'
import {createPolygonMovingSupport} from './character.mjs'

/** CCW quad; walkable top edge at local y=0. */
const floorHull = [
  [0, 0],
  [40, 0],
  [40, 20],
  [0, 20],
]

test('dropThrough with revision change reports drop, not stale', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(1)
  const rest = {x: 0, y: 0, angle: 0}
  const land = support.step(
    rider,
    {prev: rest, next: rest, revision: 1},
    {footX: 20, footY: 0},
    {snap: true},
  )
  assert.equal(land.attached, true)
  assert.equal(rider.revision, 1)
  const priorEdge = rider.edge
  assert.ok(priorEdge >= 0)

  const drop = support.step(
    rider,
    {prev: rest, next: rest, revision: 2},
    {footX: 20, footY: 0, dropThrough: true},
    {snap: true},
  )
  assert.equal(drop.droppedThrough, true)
  assert.equal(drop.stale, false)
  assert.equal(drop.teleported, false)
  assert.equal(drop.jumped, false)
  assert.equal(drop.attached, false)
  assert.equal(rider.attached, false)
  assert.equal(rider.edge, -1)
  assert.equal(rider.revision, 1)
  assert.equal(drop.footX, 20)
  assert.equal(drop.footY, 0)
})

test('dropThrough with teleport-sized pose jump reports drop, not teleport', () => {
  const support = createPolygonMovingSupport({
    hull: floorHull,
    teleportDist: 8,
    contactTol: 1,
  })
  const rider = support.createRiderState(0)
  const rest = {x: 0, y: 0, angle: 0}
  support.step(
    rider,
    {prev: rest, next: rest, revision: 0},
    {footX: 20, footY: 0},
    {snap: true},
  )
  assert.equal(rider.attached, true)

  const far = {x: 80, y: -20, angle: 0.5}
  const drop = support.step(
    rider,
    {prev: rest, next: far, revision: 0},
    {footX: 20, footY: 0, dropThrough: true},
    {snap: true},
  )
  assert.equal(drop.droppedThrough, true)
  assert.equal(drop.teleported, false)
  assert.equal(drop.stale, false)
  assert.equal(drop.attached, false)
  assert.equal(rider.attached, false)
  assert.equal(rider.edge, -1)
  assert.equal(drop.footX, 20)
  assert.equal(drop.footY, 0)
})

test('ongoing dropThrough never snaps while signal held', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(0)
  const pose = {x: 0, y: 0, angle: 0}
  const feet = {footX: 20, footY: 0, dropThrough: true}

  for (let i = 0; i < 3; i++) {
    const r = support.step(
      rider,
      {prev: pose, next: pose, revision: 0},
      feet,
      {snap: true},
    )
    assert.equal(r.droppedThrough, true)
    assert.equal(r.attached, false)
    assert.equal(rider.attached, false)
    assert.equal(rider.edge, -1)
    assert.equal(r.footX, feet.footX)
    assert.equal(r.footY, feet.footY)
  }
})

test('after dropThrough, cleared signal does not ride stale local foot', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(0)
  const a = {x: 0, y: 0, angle: 0}
  const b = {x: 16, y: -6, angle: 0.1}
  const land = support.step(
    rider,
    {prev: a, next: a, revision: 0},
    {footX: 20, footY: 0},
    {snap: true},
  )
  assert.equal(land.attached, true)
  const staleLocalX = rider.localFootX
  const staleLocalY = rider.localFootY
  assert.ok(Number.isFinite(staleLocalX))
  assert.ok(Number.isFinite(staleLocalY))

  const feet = {footX: land.footX, footY: land.footY}
  support.step(
    rider,
    {prev: a, next: b, revision: 0},
    {...feet, dropThrough: true},
  )
  assert.equal(rider.attached, false)
  assert.equal(rider.edge, -1)
  // localFoot coords may linger; must not drive ride while detached.
  assert.equal(rider.localFootX, staleLocalX)
  assert.equal(rider.localFootY, staleLocalY)

  // Off-hull feet: bind cannot reattach; leftover localFoot must not ride.
  const off = {footX: feet.footX, footY: feet.footY + 40}
  const coast = support.step(
    rider,
    {prev: b, next: {x: 40, y: -18, angle: 0.25}, revision: 0},
    off,
  )
  assert.equal(coast.droppedThrough, false)
  assert.equal(coast.attached, false)
  assert.equal(rider.attached, false)
  assert.equal(coast.footX, off.footX)
  assert.equal(coast.footY, off.footY)
})

test('reacquire after dropThrough clear and return updates revision', () => {
  const support = createPolygonMovingSupport({hull: floorHull, contactTol: 1})
  const rider = support.createRiderState(3)
  const rest = {x: 0, y: 0, angle: 0}
  support.step(
    rider,
    {prev: rest, next: rest, revision: 3},
    {footX: 18, footY: 0},
    {snap: true},
  )
  assert.equal(rider.attached, true)

  support.step(
    rider,
    {prev: rest, next: rest, revision: 4},
    {footX: 18, footY: 0, dropThrough: true},
    {snap: true},
  )
  assert.equal(rider.attached, false)
  assert.equal(rider.revision, 3)

  const away = support.step(
    rider,
    {prev: rest, next: rest, revision: 4},
    {footX: 18, footY: 40},
  )
  assert.equal(away.attached, false)

  const again = support.step(
    rider,
    {prev: rest, next: rest, revision: 4},
    {footX: 22, footY: 0},
    {snap: true},
  )
  assert.equal(again.droppedThrough, false)
  assert.equal(again.stale, false)
  assert.equal(again.attached, true)
  assert.equal(rider.attached, true)
  assert.equal(rider.revision, 4)
  assert.ok(rider.edge >= 0)
})

test('dropThrough still validates inputs before applying', () => {
  const support = createPolygonMovingSupport({hull: floorHull})
  const rider = support.createRiderState(0)
  const pose = {x: 0, y: 0, angle: 0}
  assert.throws(
    () =>
      support.step(
        rider,
        {prev: pose, next: pose},
        {footX: NaN, footY: 0, dropThrough: true},
      ),
    RangeError,
  )
  assert.throws(
    () =>
      support.step(
        rider,
        {prev: pose, next: pose, revision: -1},
        {footX: 0, footY: 0, dropThrough: true},
      ),
    RangeError,
  )
})
