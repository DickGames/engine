/**
 * Lifecycle integration for convex moving platforms via web/2d public API.
 * Complements qa/2d-support.test.mjs: local invariance, walk-off, post-detach
 * carry refusal, and drop-through bridging. No custom solver.
 *
 * Public API notes:
 * - createPolygonMovingSupport accepts contact.dropThrough (detach + skip
 *   bind/snap for that step; feet stay at contact; no ride). jump, revision
 *   stale, and teleport remain separate signals.
 * - Attached ride preserves local foot when contact matches the prior returned
 *   world foot (EPS). Lateral walk: step with world foot from localToWorld on
 *   the next pose; do not mutate rider.localFoot*.
 * - character.move AABB pads are axis-aligned; do not use them as stand-ins
 *   for rotated polygon decks.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createCharacter,
  createPolygonMovingSupport,
} from '../web/2d/character.mjs'

const HULL = Object.freeze([
  Object.freeze([0, 0]),
  Object.freeze([48, 0]),
  Object.freeze([48, 16]),
  Object.freeze([0, 16]),
])

const CW = 8
const CH = 10
const AX = 24
const AY = 8
const U_TOL = 1e-9
const FOOT_TOL = 1e-9

function pose(x, y, angle = 0) {
  return {x, y, angle}
}

function localToWorld(lx, ly, p, ax = AX, ay = AY) {
  const cos = Math.cos(p.angle)
  const sin = Math.sin(p.angle)
  const rx = lx - ax
  const ry = ly - ay
  return [
    p.x + ax + cos * rx - sin * ry,
    p.y + ay + sin * rx + cos * ry,
  ]
}

function characterAtFoot(fx, fy) {
  return createCharacter({x: fx - CW * 0.5, y: fy - CH, width: CW, height: CH})
}

function approxEqual(a, b, tol, label) {
  assert.ok(
    Math.abs(a - b) <= tol,
    `${label}: ${a} vs ${b} (tol ${tol})`,
  )
}

function makeSupport(extra = {}) {
  return createPolygonMovingSupport({
    hull: HULL,
    anchorX: AX,
    anchorY: AY,
    maxSlope: Math.PI / 3,
    contactTol: 1.25,
    teleportDist: 64,
    teleportAngle: Math.PI / 2,
    ...extra,
  })
}

test('createPolygonMovingSupport step rejects non-finite pose and bad revision', () => {
  const support = makeSupport()
  const rider = support.createRiderState(0)
  const ok = pose(0, 0, 0)
  assert.throws(
    () =>
      support.step(rider, {prev: ok, next: {x: 0, y: 0, angle: Infinity}}, {
        footX: 24,
        footY: 0,
      }),
    RangeError,
  )
  assert.throws(
    () =>
      support.step(
        rider,
        {prev: ok, next: ok, revision: 1.5},
        {footX: 24, footY: 0},
      ),
    RangeError,
  )
  assert.throws(
    () => support.step(rider, {prev: ok, next: ok}, {footX: 24, footY: Infinity}),
    RangeError,
  )
})

test('attached local contact is invariant under translation and orientation', () => {
  const support = makeSupport()
  const schedules = [
    // Same rigid relative motion, two world origins.
    {
      origin: pose(10, 40, 0),
      ticks: [pose(18, 36, 0.12), pose(26, 32, 0.2), pose(34, 30, 0.08)],
    },
    {
      origin: pose(200, -20, -0.05),
      ticks: [
        pose(208, -24, 0.07),
        pose(216, -28, 0.15),
        pose(224, -30, 0.03),
      ],
    },
  ]

  const runs = schedules.map(({origin, ticks}) => {
    const rider = support.createRiderState(0)
    const [fx, fy] = localToWorld(24, 0, origin)
    let step = support.step(
      rider,
      {prev: origin, next: origin, revision: 0},
      {footX: fx, footY: fy},
      {snap: true},
    )
    assert.equal(step.attached, true)
    const local0 = {
      u: rider.u,
      edge: rider.edge,
      localFootX: rider.localFootX,
      localFootY: rider.localFootY,
    }
    const world0 = {footX: step.footX, footY: step.footY}
    const frames = []
    let prev = origin
    for (let i = 0; i < ticks.length; i++) {
      const next = ticks[i]
      step = support.step(
        rider,
        {prev, next, revision: 0},
        {footX: step.footX, footY: step.footY},
      )
      assert.equal(step.attached, true, `stay attached tick ${i}`)
      assert.equal(step.teleported, false)
      approxEqual(rider.u, local0.u, U_TOL, `u tick ${i}`)
      assert.equal(rider.edge, local0.edge)
      approxEqual(rider.localFootX, local0.localFootX, FOOT_TOL, `localFootX tick ${i}`)
      approxEqual(rider.localFootY, local0.localFootY, FOOT_TOL, `localFootY tick ${i}`)
      const [ex, ey] = localToWorld(
        local0.localFootX,
        local0.localFootY,
        next,
      )
      approxEqual(step.footX, ex, FOOT_TOL, `footX tick ${i}`)
      approxEqual(step.footY, ey, FOOT_TOL, `footY tick ${i}`)
      frames.push({
        dFootX: step.footX - world0.footX,
        dFootY: step.footY - world0.footY,
        u: rider.u,
        localFootX: rider.localFootX,
        localFootY: rider.localFootY,
      })
      prev = next
    }
    return {local0, frames}
  })

  // Local parameterization matches across translated/rotated placements.
  approxEqual(runs[0].local0.u, runs[1].local0.u, U_TOL, 'cross-origin u')
  approxEqual(
    runs[0].local0.localFootX,
    runs[1].local0.localFootX,
    FOOT_TOL,
    'cross-origin localFootX',
  )
  approxEqual(
    runs[0].local0.localFootY,
    runs[1].local0.localFootY,
    FOOT_TOL,
    'cross-origin localFootY',
  )
  for (let i = 0; i < runs[0].frames.length; i++) {
    approxEqual(runs[0].frames[i].u, runs[1].frames[i].u, U_TOL, `frame u ${i}`)
    approxEqual(
      runs[0].frames[i].localFootX,
      runs[1].frames[i].localFootX,
      FOOT_TOL,
      `frame localFootX ${i}`,
    )
    approxEqual(
      runs[0].frames[i].localFootY,
      runs[1].frames[i].localFootY,
      FOOT_TOL,
      `frame localFootY ${i}`,
    )
  }

  // Deterministic replay of the first schedule (local + world feet).
  {
    const {origin, ticks} = schedules[0]
    const riderB = support.createRiderState(0)
    const [fx, fy] = localToWorld(24, 0, origin)
    let stepB = support.step(
      riderB,
      {prev: origin, next: origin, revision: 0},
      {footX: fx, footY: fy},
      {snap: true},
    )
    const world0 = {footX: stepB.footX, footY: stepB.footY}
    let prev = origin
    for (let i = 0; i < ticks.length; i++) {
      const next = ticks[i]
      stepB = support.step(
        riderB,
        {prev, next, revision: 0},
        {footX: stepB.footX, footY: stepB.footY},
      )
      approxEqual(riderB.u, runs[0].frames[i].u, U_TOL, `replay u ${i}`)
      approxEqual(
        riderB.localFootX,
        runs[0].frames[i].localFootX,
        FOOT_TOL,
        `replay localFootX ${i}`,
      )
      approxEqual(
        riderB.localFootY,
        runs[0].frames[i].localFootY,
        FOOT_TOL,
        `replay localFootY ${i}`,
      )
      approxEqual(
        stepB.footX - world0.footX,
        runs[0].frames[i].dFootX,
        FOOT_TOL,
        `replay dFootX ${i}`,
      )
      approxEqual(
        stepB.footY - world0.footY,
        runs[0].frames[i].dFootY,
        FOOT_TOL,
        `replay dFootY ${i}`,
      )
      prev = next
    }
  }
})

test('horizontal carry and sub-contactTol walk on single and compound hulls', () => {
  const prev = pose(0, 50, 0)
  const next = pose(5, 50, 0)
  const staleContact = {footX: 12, footY: 50}

  const single = makeSupport({contactTol: 1.25})
  const riderS = single.createRiderState(0)
  single.step(
    riderS,
    {prev, next: prev, revision: 0},
    staleContact,
    {snap: true},
  )
  let step = single.step(riderS, {prev, next, revision: 0}, staleContact)
  assert.equal(step.attached, true)
  approxEqual(step.footX, 17, FOOT_TOL, 'single hull carry')
  approxEqual(step.footY, 50, FOOT_TOL, 'single hull carry y')

  const still = pose(0, 50, 0)
  const riderWalk = single.createRiderState(0)
  const [wx0, wy0] = localToWorld(20, 0, still)
  single.step(
    riderWalk,
    {prev: still, next: still, revision: 0},
    {footX: wx0, footY: wy0},
    {snap: true},
  )
  const [wx1, wy1] = localToWorld(20.35, 0, still)
  step = single.step(riderWalk, {prev: still, next: still, revision: 0}, {footX: wx1, footY: wy1})
  assert.equal(step.attached, true)
  approxEqual(step.footX, wx1, FOOT_TOL, 'walk below contactTol')
  approxEqual(step.footY, wy1, FOOT_TOL, 'walk below contactTol y')

  const padL = HULL
  const padR = Object.freeze([
    Object.freeze([48, 0]),
    Object.freeze([96, 0]),
    Object.freeze([96, 16]),
    Object.freeze([48, 16]),
  ])
  const compound = createPolygonMovingSupport({
    hulls: [padL, padR],
    anchorX: AX,
    anchorY: AY,
    contactTol: 1.25,
  })
  const riderC = compound.createRiderState(0)
  const [fx, fy] = localToWorld(12, 0, prev)
  compound.step(
    riderC,
    {prev, next: prev, revision: 0},
    {footX: fx, footY: fy},
    {snap: true},
  )
  step = compound.step(riderC, {prev, next, revision: 0}, staleContact)
  assert.equal(step.attached, true)
  const [ex, ey] = localToWorld(12, 0, next)
  approxEqual(step.footX, ex, FOOT_TOL, 'compound hull carry')
  approxEqual(step.footY, ey, FOOT_TOL, 'compound hull carry y')
})

test('walk off moving rotated edge then platform motion does not carry rider', () => {
  const support = makeSupport({contactTol: 1})
  const rider = support.createRiderState(2)
  let prev = pose(50, 70, 0.18)
  let next = prev
  // Start near the right tip of the top edge (local x→48).
  const [startX, startY] = localToWorld(40, 0, next)
  let step = support.step(
    rider,
    {prev, next, revision: 2},
    {footX: startX, footY: startY},
    {snap: true},
  )
  assert.equal(step.attached, true)
  assert.ok(rider.u > 0.7, 'parked toward trailing tip')

  // Walk along local top via public rider fields while the pad translates/tilts.
  // Polygon contact alone — no axis-aligned character pads for a rotated deck.
  const walkLocalX = [42, 44, 46, 47.5, 49.5]
  const motion = [
    pose(54, 68, 0.22),
    pose(58, 66, 0.26),
    pose(62, 64, 0.3),
    pose(66, 63, 0.32),
    pose(70, 62, 0.34),
  ]
  for (let i = 0; i < walkLocalX.length; i++) {
    prev = next
    next = motion[i]
    const [wx, wy] = localToWorld(walkLocalX[i], 0, next)
    step = support.step(
      rider,
      {prev, next, revision: 2},
      {footX: wx, footY: wy},
    )
    if (walkLocalX[i] <= 48) {
      assert.equal(step.attached, true, `still on deck at localX=${walkLocalX[i]}`)
      assert.equal(step.teleported, false)
      const [ex, ey] = localToWorld(walkLocalX[i], 0, next)
      approxEqual(step.footX, ex, FOOT_TOL, `walk footX ${i}`)
      approxEqual(step.footY, ey, FOOT_TOL, `walk footY ${i}`)
    } else {
      assert.equal(
        step.attached,
        false,
        'past tip + contactTol detaches on moving rotated edge',
      )
      assert.equal(rider.attached, false)
      assert.equal(step.teleported, false)
    }
  }
  assert.equal(step.attached, false)
  assert.equal(rider.attached, false)

  // Feet past the tip (outside contactTol): no auto-bind, no ride carry.
  const [offX, offY] = localToWorld(56, 0, next)
  const stranded = {footX: offX, footY: offY}
  prev = next
  next = pose(82, 54, 0.42)
  step = support.step(rider, {prev, next, revision: 2}, stranded)
  assert.equal(step.attached, false)
  assert.equal(rider.attached, false)
  assert.equal(step.footX, stranded.footX)
  assert.equal(step.footY, stranded.footY)
  assert.equal(step.teleported, false)

  // Free-fall with empty surfaces (AABB mover alone — no fake rotated pad).
  const hero = characterAtFoot(stranded.footX, stranded.footY)
  const move = hero.move(0, 20, [])
  assert.equal(move.grounded, false)
  assert.equal(move.support, null)
  assert.ok(move.y > stranded.footY - CH)
})

test('dropThrough clears one-way AABB and polygon rider via contact signal', () => {
  const support = makeSupport()
  const rider = support.createRiderState(0)
  const rest = pose(12, 60, 0)
  const [fx, fy] = localToWorld(24, 0, rest)
  let step = support.step(
    rider,
    {prev: rest, next: rest, revision: 0},
    {footX: fx, footY: fy},
    {snap: true},
  )
  assert.equal(step.attached, true)

  const oneWay = {
    id: 'pad',
    x: rest.x,
    y: rest.y,
    w: 48,
    h: 16,
    oneWay: true,
  }
  let hero = characterAtFoot(step.footX, step.footY)
  let move = hero.move(0, 1, [oneWay])
  assert.equal(move.grounded, true)
  assert.equal(move.support, 'pad')

  // Character dropThrough: falls through oneWay AABB.
  hero.dropThrough()
  move = hero.move(0, 24, [oneWay])
  assert.equal(move.grounded, false)
  assert.equal(move.support, null)
  assert.ok(move.y + CH > rest.y + 16)

  // Polygon contact.dropThrough: detach + skip snap; feet stay, no ride.
  const freeFoot = {
    footX: move.x + CW * 0.5,
    footY: move.y + CH,
    dropThrough: true,
  }
  const lifted = pose(rest.x + 8, rest.y - 10, 0.05)
  step = support.step(
    rider,
    {prev: rest, next: lifted, revision: 0},
    freeFoot,
    {snap: true},
  )
  assert.equal(step.droppedThrough, true)
  assert.equal(step.jumped, false)
  assert.equal(step.attached, false)
  assert.equal(rider.attached, false)
  assert.equal(step.footX, freeFoot.footX)
  assert.equal(step.footY, freeFoot.footY)

  // Signal cleared: platform motion must not carry a detached rider.
  const after = {footX: freeFoot.footX, footY: freeFoot.footY}
  step = support.step(
    rider,
    {prev: lifted, next: pose(lifted.x + 40, lifted.y - 20, 0.4), revision: 0},
    after,
  )
  assert.equal(step.attached, false)
  assert.equal(step.droppedThrough, false)
  assert.equal(step.footX, after.footX)
  assert.equal(step.footY, after.footY)

  // jump still available as a separate detach path.
  const rider2 = support.createRiderState(0)
  step = support.step(
    rider2,
    {prev: rest, next: rest, revision: 0},
    {footX: fx, footY: fy},
    {snap: true},
  )
  assert.equal(step.attached, true)
  step = support.step(
    rider2,
    {prev: rest, next: rest, revision: 0},
    {footX: fx, footY: fy, jump: true},
  )
  assert.equal(step.jumped, true)
  assert.equal(step.droppedThrough, false)
  assert.equal(step.attached, false)
})
