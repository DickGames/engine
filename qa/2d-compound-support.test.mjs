/**
 * Compound platforms via createCharacter + createPolygonMovingSupport({hulls}).
 * Walk with support.step world feet; do not mutate rider.localFoot*.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {createCharacter, createPolygonMovingSupport} from '../web/2d/character.mjs'

const CW = 8
const CH = 10
const PAD = Object.freeze([[0, 0], [40, 0], [40, 16], [0, 16]].map(p => Object.freeze(p)))
/** Same pad +40 local X — shared hulls[] coords, anchor 0. */
const PAD_R = Object.freeze([[40, 0], [80, 0], [80, 16], [40, 16]].map(p => Object.freeze(p)))
const pose = (x, y, angle = 0) => ({x, y, angle})
const hullsOf = (hulls, extra = {}) =>
  createPolygonMovingSupport({hulls, anchorX: 0, anchorY: 0, contactTol: 1.25, ...extra})

test('rejects concave / empty / hull⊕hulls / bad contact', () => {
  const u = [[0, 0], [60, 0], [60, 20], [40, 20], [40, 8], [20, 8], [20, 20], [0, 20]]
  assert.throws(() => createPolygonMovingSupport({hull: u}), /convex/)
  assert.throws(() => createPolygonMovingSupport({hull: []}), RangeError)
  assert.throws(() => createPolygonMovingSupport({hulls: []}), RangeError)
  assert.throws(() => createPolygonMovingSupport({hull: PAD, hulls: [PAD]}), TypeError)
  assert.throws(() => createPolygonMovingSupport({hulls: [PAD, u]}), /convex/)
  assert.throws(() => createPolygonMovingSupport({hull: PAD, contactTol: -0.5}), RangeError)
  const s = createPolygonMovingSupport({hull: PAD})
  assert.throws(() => s.createRiderState(-1), RangeError)
  assert.throws(
    () => s.step(s.createRiderState(), {prev: pose(0, 0), next: pose(0, 0)}, {footX: 0, footY: NaN}),
    RangeError,
  )
})

test('AABB oneWay compound: seam progress, gap drop, under-deck', () => {
  // Solid equal-height neighbors side-block at the seam (horizontal sweep while
  // feet sit on the top). Walkable compound pads must be oneWay.
  const L = {id: 'L', x: 0, y: 50, w: 40, h: 8, oneWay: true}
  const R = {id: 'R', x: 40, y: 50, w: 40, h: 8, oneWay: true}
  const body = createCharacter({x: 12, y: 20, width: CW, height: CH})
  let m = body.move(0, 80, [L, R])
  assert.equal(m.grounded, true)
  assert.equal(m.support, 'L')
  const seen = new Set([m.support])
  let prevX = m.x
  for (let i = 0; i < 16; i++) {
    m = body.move(3, 1, [L, R])
    assert.equal(m.grounded, true, `seam ${i}`)
    assert.ok(m.support === 'L' || m.support === 'R')
    seen.add(m.support)
    assert.ok(m.x > prevX - 1e-9, `progress ${i}`)
    assert.ok(Math.abs(m.y + CH - 50) < 1e-3)
    prevX = m.x
  }
  assert.ok(seen.has('R'))
  assert.ok(m.x + CW * 0.5 > 40)

  const gL = {id: 'L', x: 0, y: 50, w: 32, h: 8, oneWay: true}
  const gR = {id: 'R', x: 48, y: 50, w: 32, h: 8, oneWay: true}
  const w = createCharacter({x: 20, y: 20, width: CW, height: CH})
  m = w.move(0, 80, [gL, gR])
  for (let i = 0; i < 20 && m.grounded; i++) m = w.move(4, 2, [gL, gR])
  assert.equal(m.grounded, false)
  assert.equal(m.support, null)
  const yDetached = m.y
  m = w.move(0, 6, [gL, gR])
  m = w.move(0, 6, [gL, gR])
  assert.ok(m.y > yDetached + 4, 'continued fall after gap detach')
  assert.ok(m.y + CH > 50 + 4)

  const deck = {id: 'deck', x: 10, y: 24, w: 80, h: 8, oneWay: true}
  const postL = {id: 'postL', x: 10, y: 24, w: 10, h: 66}
  const postR = {id: 'postR', x: 80, y: 24, w: 10, h: 66}
  const floor = {id: 'floor', x: 0, y: 90, w: 120, h: 8}
  const under = createCharacter({x: 40, y: 60, width: CW, height: CH})
  m = under.move(0, 40, [deck, postL, postR, floor])
  assert.equal(m.support, 'floor')
  assert.ok(m.y + CH > deck.y + deck.h)
  const x0 = m.x
  m = under.move(18, 0, [deck, postL, postR, floor])
  assert.ok(m.x > x0)
  m = under.move(100, 0, [deck, postL, postR, floor])
  assert.ok(m.x + CW <= postR.x + 1e-4)
  const rise = createCharacter({x: 40, y: 50, width: CW, height: CH}).move(
    0, -40, [deck, postL, postR, floor],
  )
  assert.equal(rise.grounded, false)
  assert.ok(rise.y < deck.y)
})

test('hulls[] seam, gap, rotated compound via world feet', () => {
  const support = hullsOf([PAD, PAD_R])
  const rider = support.createRiderState(0)
  const rest = pose(0, 50, 0)
  let step = support.step(rider, {prev: rest, next: rest, revision: 0}, {footX: 20, footY: 50}, {snap: true})
  assert.equal(step.attached, true)
  for (const fx of [32, 40, 48, 56]) {
    step = support.step(rider, {prev: rest, next: rest, revision: 0}, {footX: fx, footY: 50})
    assert.equal(step.attached, true, `x=${fx}`)
  }
  assert.ok(step.footX > 40)

  const gap = hullsOf(
    [[[0, 0], [32, 0], [32, 16], [0, 16]], [[48, 0], [80, 0], [80, 16], [48, 16]]],
    {contactTol: 1},
  )
  const gr = gap.createRiderState(0)
  step = gap.step(gr, {prev: rest, next: rest, revision: 0}, {footX: 16, footY: 50}, {snap: true})
  assert.equal(step.attached, true)
  step = gap.step(gr, {prev: rest, next: rest, revision: 0}, {footX: 40, footY: 50})
  assert.equal(step.attached, false, 'gap drops')

  const ang = 0.15
  const tilt = pose(0, 50, ang)
  const c = Math.cos(ang)
  const s = Math.sin(ang)
  const rr = support.createRiderState(0)
  step = support.step(rr, {prev: rest, next: rest, revision: 0}, {footX: 24, footY: 50}, {snap: true})
  const footBefore = {footX: step.footX, footY: step.footY}
  step = support.step(rr, {prev: rest, next: tilt, revision: 0}, footBefore)
  assert.equal(step.attached, true)
  assert.ok(Math.abs(step.footY - footBefore.footY) > 0.05, 'ride follows platform rotation')
  const world56x = c * 56 - s * 0
  const world56y = 50 + s * 56 + c * 0
  step = support.step(rr, {prev: tilt, next: tilt, revision: 0}, {footX: world56x, footY: world56y})
  assert.equal(step.attached, true, 'rotated onto second hull')
  assert.ok(step.footX > c * 40 - 0.5)
  const flatFootY = 50
  const rotatedFootY = step.footY
  assert.notEqual(rotatedFootY, flatFootY, 'foot height follows rotated hull, not axis-aligned Y')
})
