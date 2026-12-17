/**
 * Public consumer integration: createCharacter + createPolygonMovingSupport.
 * Bridges AABB controller feet with polygon rider.step across fixed ticks.
 * No custom solver — only public move/step results. Flags wiring gaps below.
 *
 * Integration gaps (actual):
 * - No shared surface type: CharacterSurface is AABB (+dx/dy); polygon rider
 *   needs RigidPose2 + convex hull. Consumer must author both.
 * - No automatic foot sync: character returns top-left AABB; support expects
 *   world footX/footY. Mid-foot (x+w/2, y+h) is a consumer convention.
 * - Jump is dual-signal: character uses upward dy; polygon detach needs
 *   contact.jump === true. One call does not imply the other.
 * - createCharacter ride via surface dx/dy ignores polygon rotation/tilt;
 *   rotated platforms require createPolygonMovingSupport.step.
 * - docs/2d-modules.md documents createCharacter only; polygon support is
 *   export-verified in character.d.mts / character.test.mjs, not the module guide.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createCharacter,
  createPolygonMovingSupport,
} from '../web/2d/character.mjs'

/** CCW convex pad; walkable top edge y=0 local (Y+ down). */
const PAD_HULL = Object.freeze([
  Object.freeze([0, 0]),
  Object.freeze([48, 0]),
  Object.freeze([48, 16]),
  Object.freeze([0, 16]),
])

const CW = 8
const CH = 10

function footOf(pose) {
  return {footX: pose.x + CW * 0.5, footY: pose.y + CH}
}

/** Park character so mid-foot matches world (fx, fy). */
function characterAtFoot(fx, fy) {
  return createCharacter({x: fx - CW * 0.5, y: fy - CH, width: CW, height: CH})
}

function pose(x, y, angle = 0) {
  return {x, y, angle}
}

/** Local hull point → world (rotate about anchor). Matches character.mjs. */
function hullLocalToWorld(lx, ly, p, ax, ay) {
  const cos = Math.cos(p.angle)
  const sin = Math.sin(p.angle)
  const rx = lx - ax
  const ry = ly - ay
  return [
    p.x + ax + cos * rx - sin * ry,
    p.y + ay + sin * rx + cos * ry,
  ]
}

test('createPolygonMovingSupport rejects invalid hull and option ranges', () => {
  assert.throws(() => createPolygonMovingSupport({hull: []}), RangeError)
  assert.throws(
    () => createPolygonMovingSupport({hull: [[0, 0], [1, 0], [0.5, 0]]}),
    /convex/,
  )
  assert.throws(
    () => createPolygonMovingSupport({hull: PAD_HULL, maxSlope: -0.1}),
    RangeError,
  )
  assert.throws(
    () => createPolygonMovingSupport({hull: PAD_HULL, contactTol: -1}),
    RangeError,
  )
  assert.throws(
    () => createPolygonMovingSupport({hull: PAD_HULL, teleportDist: -1}),
    RangeError,
  )
  const support = createPolygonMovingSupport({hull: PAD_HULL})
  assert.throws(() => support.createRiderState(1.5), RangeError)
  assert.throws(
    () =>
      support.step(
        support.createRiderState(),
        {prev: pose(0, 0), next: pose(0, 0)},
        {footX: NaN, footY: 0},
      ),
    RangeError,
  )
})

test('character AABB land then polygon ride, tilt reverse, jump — repeatable ticks', () => {
  const floor = {id: 'floor', x: 0, y: 80, w: 200, h: 8}
  const body = createCharacter({x: 20, y: 40, width: CW, height: CH})

  // Tick 0: fall onto static AABB floor (character only).
  let move = body.move(0, 60, [floor])
  assert.equal(move.grounded, true)
  assert.equal(move.support, 'floor')
  assert.ok(Math.abs(move.y + CH - 80) < 1e-4)

  const support = createPolygonMovingSupport({
    hull: PAD_HULL,
    anchorX: 24,
    anchorY: 8,
    maxSlope: Math.PI / 4,
    contactTol: 1.25,
    teleportDist: 40,
    teleportAngle: Math.PI / 2,
  })
  const rider = support.createRiderState(0)

  // Platform rests flush with floor top; mid pad under character feet.
  let prev = pose(4, 80, 0)
  let next = pose(4, 80, 0)
  const contact0 = footOf(move)
  let step = support.step(
    rider,
    {prev, next, revision: 0},
    contact0,
    {snap: true},
  )
  assert.equal(step.attached, true, 'snap binds feet to walkable top edge')
  assert.equal(step.teleported, false)
  assert.equal(step.jumped, false)

  // Sync character AABB to polygon foot (consumer bridge).
  let hero = characterAtFoot(step.footX, step.footY)
  move = hero.move(0, 1, [
    {id: 'pad', x: next.x, y: next.y, w: 48, h: 16},
  ])
  assert.equal(move.grounded, true)

  const ticks = []
  // Ticks 1–4: translate + gentle tilt while attached; record poses.
  const schedule = [
    pose(10, 78, 0.05),
    pose(16, 76, 0.1),
    pose(22, 74, 0.12),
    pose(28, 72, 0.08),
  ]
  for (let i = 0; i < schedule.length; i++) {
    prev = next
    next = schedule[i]
    // The previous polygon contact is authoritative during a ride. The
    // AABB probe below includes gravity and cannot represent a rotated top.
    const contact = {footX: step.footX, footY: step.footY}
    step = support.step(rider, {prev, next, revision: 0}, contact)
    assert.equal(step.attached, true, `attached on ride tick ${i + 1}`)
    assert.equal(step.teleported, false)
    assert.equal(step.jumped, false)
    hero = characterAtFoot(step.footX, step.footY)
    // Character still resolves vs AABB proxy of the pad (dx/dy unused — rotation
    // carried only by polygon support; gap flagged in file header).
    const dx = next.x - prev.x
    const dy = next.y - prev.y
    move = hero.move(0, 0.5, [
      {id: 'pad', x: next.x, y: next.y, w: 48, h: 16, dx, dy},
    ])
    ticks.push({
      i: i + 1,
      footX: step.footX,
      footY: step.footY,
      x: move.x,
      y: move.y,
      grounded: move.grounded,
      attached: step.attached,
    })
  }

  assert.equal(ticks.length, 4)
  assert.ok(ticks[3].footX > ticks[0].footX, 'rider translates with platform')
  assert.ok(ticks[3].footY < ticks[0].footY, 'platform rise lifts feet (Y+ down)')

  // Identical schedule replay must match (deterministic public APIs).
  {
    const supportB = createPolygonMovingSupport({
      hull: PAD_HULL,
      anchorX: 24,
      anchorY: 8,
      maxSlope: Math.PI / 4,
      contactTol: 1.25,
      teleportDist: 40,
      teleportAngle: Math.PI / 2,
    })
    const riderB = supportB.createRiderState(0)
    let prevB = pose(4, 80, 0)
    let nextB = pose(4, 80, 0)
    let land = createCharacter({x: 20, y: 40, width: CW, height: CH}).move(0, 60, [
      floor,
    ])
    let stepB = supportB.step(
      riderB,
      {prev: prevB, next: nextB, revision: 0},
      footOf(land),
      {snap: true},
    )
    let heroB = characterAtFoot(stepB.footX, stepB.footY)
    let moveB = heroB.move(0, 1, [{id: 'pad', x: nextB.x, y: nextB.y, w: 48, h: 16}])
    const replay = []
    for (let i = 0; i < schedule.length; i++) {
      prevB = nextB
      nextB = schedule[i]
      stepB = supportB.step(riderB, {prev: prevB, next: nextB, revision: 0}, {footX: stepB.footX, footY: stepB.footY})
      heroB = characterAtFoot(stepB.footX, stepB.footY)
      moveB = heroB.move(0, 0.5, [
        {
          id: 'pad',
          x: nextB.x,
          y: nextB.y,
          w: 48,
          h: 16,
          dx: nextB.x - prevB.x,
          dy: nextB.y - prevB.y,
        },
      ])
      replay.push({
        footX: stepB.footX,
        footY: stepB.footY,
        x: moveB.x,
        y: moveB.y,
        attached: stepB.attached,
      })
    }
    for (let i = 0; i < ticks.length; i++) {
      assert.equal(replay[i].footX, ticks[i].footX)
      assert.equal(replay[i].footY, ticks[i].footY)
      assert.equal(replay[i].x, ticks[i].x)
      assert.equal(replay[i].y, ticks[i].y)
      assert.equal(replay[i].attached, ticks[i].attached)
    }
  }

  // Tilt reversal: rotate past maxSlope so outward top normal rejects walk.
  // Keep |Δangle| under teleportAngle so this is slope reject, not teleport.
  prev = next
  next = pose(next.x, next.y, -1.05)
  step = support.step(rider, {prev, next, revision: 0}, {footX: step.footX, footY: step.footY})
  assert.equal(step.teleported, false, 'angle under teleportAngle')
  assert.equal(
    step.attached,
    false,
    'tilt past maxSlope detaches polygon rider',
  )

  // Re-attach on restored tilt, then jump: dual signals (gap: both required).
  prev = next
  next = pose(30, 70, 0.05)
  step = support.step(
    rider,
    {prev, next, revision: 0},
    {footX: next.x + 24, footY: next.y},
    {snap: true},
  )
  assert.equal(step.attached, true)
  hero = characterAtFoot(step.footX, step.footY)
  move = hero.move(0, 1, [{id: 'pad', x: next.x, y: next.y, w: 48, h: 16}])
  assert.equal(move.grounded, true)

  const jumpContact = {...footOf(move), jump: true}
  step = support.step(rider, {prev: next, next, revision: 0}, jumpContact)
  assert.equal(step.jumped, true)
  assert.equal(step.attached, false)
  assert.equal(rider.attached, false)

  move = hero.move(0, -18, [{id: 'pad', x: next.x, y: next.y, w: 48, h: 16}])
  assert.equal(move.grounded, false)
  assert.equal(move.support, null)
  assert.ok(move.y < step.footY - CH)
})

test('tilted platform teleport flag with character mid-air after detach', () => {
  const support = createPolygonMovingSupport({
    hull: PAD_HULL,
    anchorX: 24,
    anchorY: 8,
    teleportDist: 20,
    teleportAngle: 0.4,
  })
  const rider = support.createRiderState(3)
  const rest = pose(40, 60, 0.15)
  // Authored mid-top local contact [24,0]; must rotate about anchor (not [64,60]).
  const [startFootX, startFootY] = hullLocalToWorld(24, 0, rest, 24, 8)
  let step = support.step(
    rider,
    {prev: rest, next: rest, revision: 3},
    {footX: startFootX, footY: startFootY},
    {snap: true},
  )
  assert.equal(step.attached, true)

  const priorFoot = {footX: step.footX, footY: step.footY}
  const far = pose(40 + 80, 60 - 30, 0.15 + 0.6)
  step = support.step(
    rider,
    {prev: rest, next: far, revision: 3},
    priorFoot,
  )
  assert.equal(step.teleported, true)
  assert.equal(step.attached, false)
  assert.equal(rider.attached, false)
  // No ride displacement onto the teleported pose this step.
  assert.equal(step.footX, priorFoot.footX)
  assert.equal(step.footY, priorFoot.footY)

  const body = characterAtFoot(step.footX, step.footY)
  const air = body.move(0, -12, [])
  assert.equal(air.grounded, false)
  assert.equal(air.support, null)

  // Distinct next-frame reacquisition (same-step snap was skipped on teleport).
  const [farFootX, farFootY] = hullLocalToWorld(24, 0, far, 24, 8)
  step = support.step(
    rider,
    {prev: far, next: far, revision: 3},
    {footX: farFootX, footY: farFootY},
    {snap: true},
  )
  assert.equal(step.attached, true)
  assert.equal(step.teleported, false)

  // Stale revision after teleport-style respawn: character remains free, rider clears.
  step = support.step(
    rider,
    {prev: far, next: far, revision: 4},
    footOf(air),
  )
  assert.equal(step.stale, true)
  assert.equal(step.attached, false)
  assert.equal(rider.attached, false)
})
