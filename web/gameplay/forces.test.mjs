import test from 'node:test'
import assert from 'node:assert/strict'
import forces, {
  wrapAngle,
  submergedBoxForces,
  angleServoTorque,
  ropeInitial,
  ropeStep,
  ropeTension,
} from './forces.mjs'

test('default export bundles named exports', () => {
  assert.equal(forces.wrapAngle, wrapAngle)
  assert.equal(forces.submergedBoxForces, submergedBoxForces)
  assert.equal(forces.ropeStep, ropeStep)
})

test('rejects invalid inputs', () => {
  assert.throws(() => submergedBoxForces(null, {}), TypeError)
  assert.throws(() => submergedBoxForces({surfaceY: 0, density: -1, gravity: 1, linearDrag: 0}, {
    cx: 0, cy: 0, halfW: 1, halfH: 1, vx: 0, vy: 0,
  }), RangeError)
  assert.throws(() => submergedBoxForces({surfaceY: 0, density: 1, gravity: 1, linearDrag: -1}, {
    cx: 0, cy: 0, halfW: 1, halfH: 1, vx: 0, vy: 0,
  }), RangeError)
  assert.throws(() => submergedBoxForces({surfaceY: 0, density: 1, gravity: 1, linearDrag: 0}, {
    cx: 0, cy: 0, halfW: 0, halfH: 1, vx: 0, vy: 0,
  }), RangeError)
  assert.throws(() => angleServoTorque({angle: 0, angularVelocity: 0}, {
    target: 0, stiffness: 1, maxTorque: 1, damping: -1,
  }), RangeError)
  assert.throws(() => angleServoTorque({angle: 0, angularVelocity: 0}, {
    target: 0, stiffness: -1, maxTorque: 1,
  }), RangeError)
  assert.throws(() => ropeInitial({anchorA: {x: 0, y: 0}, anchorB: {x: 1, y: 0}, segments: 0, gravity: 1}), RangeError)
  assert.throws(() => ropeInitial({anchorA: {x: 0, y: 0}, anchorB: {x: 1, y: 0}, segments: 2, gravity: 1, restitution: 1.1}), RangeError)
  assert.throws(() => ropeInitial({
    anchorA: {x: 0, y: 0}, anchorB: {x: 4, y: 0}, segments: 2, gravity: 1, length: 3,
  }), RangeError)
  assert.throws(() => ropeStep(null, 0.1), TypeError)
  assert.throws(() => ropeStep(ropeInitial({
    anchorA: {x: 0, y: 0}, anchorB: {x: 4, y: 0}, segments: 2, gravity: 1,
  }), 0), RangeError)
  assert.throws(() => ropeTension({particles: [{x: 0, y: 0}], restLen: 1}), TypeError)
  assert.throws(() => wrapAngle(NaN), TypeError)
})

test('does not mutate caller data; results are JSON-safe', () => {
  const fluid = {surfaceY: 10, density: 2, gravity: 9.8, linearDrag: 0.3}
  const box = {cx: 12, cy: 14, halfW: 2, halfH: 3, vx: 1, vy: 2}
  const spec = {anchorA: {x: 0, y: 0}, anchorB: {x: 8, y: 0}, segments: 3, gravity: 10, restitution: 0.2, length: 10}
  const before = JSON.stringify({fluid, box, spec})
  const f = submergedBoxForces(fluid, box)
  let rope = ropeInitial(spec)
  rope = ropeStep(rope, 0.05)
  assert.equal(JSON.stringify({fluid, box, spec}), before)
  fluid.density = 0
  assert.ok(f.submerged > 0)
  assert.equal(JSON.stringify(f), JSON.stringify(JSON.parse(JSON.stringify(f))))
  assert.equal(JSON.stringify(rope), JSON.stringify(JSON.parse(JSON.stringify(rope))))
})

test('submerged box buoyancy and linear drag', () => {
  const dry = submergedBoxForces(
    {surfaceY: 0, density: 1, gravity: 10, linearDrag: 1},
    {cx: 0, cy: -5, halfW: 2, halfH: 2, vx: 0, vy: 0},
  )
  assert.equal(dry.submerged, 0)
  assert.equal(dry.fy, 0)

  const full = submergedBoxForces(
    {surfaceY: 0, density: 1, gravity: 10, linearDrag: 0},
    {cx: 0, cy: 10, halfW: 1, halfH: 2, vx: 0, vy: 0},
  )
  assert.equal(full.submerged, 1)
  assert.equal(full.fy, -80)
  assert.equal(full.fx, 0)

  const drag2 = submergedBoxForces(
    {surfaceY: 0, density: 1, gravity: 10, linearDrag: 2},
    {cx: 0, cy: 10, halfW: 1, halfH: 2, vx: 3, vy: 4},
  )
  assert.equal(drag2.fx, -6)
  assert.equal(drag2.fy, -88)
})

test('angle servo clamps torque; wrapAngle stable', () => {
  const w = wrapAngle(Math.PI + 0.1)
  assert.ok(Math.abs(w - (-Math.PI + 0.1)) < 1e-12)
  const low = angleServoTorque(
    {angle: 0, angularVelocity: 0},
    {target: 10, stiffness: 100, maxTorque: 1},
  )
  assert.equal(low.torque, -1) // shortest arc for 10 radians
  const high = angleServoTorque(
    {angle: 0, angularVelocity: 0},
    {target: -10, stiffness: 100, maxTorque: 1},
  )
  assert.equal(high.torque, 1)
  const damp = angleServoTorque(
    {angle: 0, angularVelocity: 5},
    {target: 0, stiffness: 0, damping: 2, maxTorque: 10},
  )
  assert.equal(damp.torque, -10)
})

test('rope slack, taut stretch, convergence, restitution', () => {
  const span = 12
  const base = {
    anchorA: {x: 0, y: 0},
    anchorB: {x: span, y: 0},
    segments: 6,
    gravity: 20,
    restitution: 0,
  }

  let taut = ropeInitial({...base, iterations: 16})
  const mid0 = taut.particles[3].y
  for (let i = 0; i < 80; i++) taut = ropeStep(taut, 0.05)
  const tautSag = taut.particles[3].y - mid0
  assert.ok(tautSag <= 1e-3 || ropeTension(taut) > 1e-6, 'taut span cannot sag without stretch')
  assert.equal(taut.particles[0].x, 0)
  assert.equal(taut.particles[6].x, span)

  let slack = ropeInitial({...base, length: 15, iterations: 16})
  const slackMid0 = slack.particles[3].y
  for (let i = 0; i < 80; i++) slack = ropeStep(slack, 0.05)
  assert.ok(slack.particles[3].y > slackMid0 + 0.5, 'length > span allows sag')
  assert.ok(ropeTension(slack) < 0.05, 'settled slack rope is not stretched')

  const settle = (iterations) => {
    let s = ropeInitial({...base, length: span, iterations})
    for (let i = 0; i < 60; i++) s = ropeStep(s, 0.05)
    return ropeTension(s)
  }
  const stretchLow = settle(4)
  const stretchHigh = settle(24)
  assert.ok(stretchHigh < stretchLow, 'more iterations reduce residual stretch')
  const rel = stretchHigh / span
  assert.ok(Number.isFinite(rel) && rel >= 0 && rel < 0.02, 'finite relative stretch under gravity')

  let soft = ropeInitial({...base, length: 15, restitution: 0, iterations: 10})
  let bouncy = ropeInitial({...base, length: 15, restitution: 0.85, iterations: 10})
  for (let i = 0; i < 40; i++) {
    soft = ropeStep(soft, 0.05)
    bouncy = ropeStep(bouncy, 0.05)
  }
  const kick = (state) => {
    const p = state.particles[3]
    return {
      ...state,
      particles: state.particles.map((q, i) => (
        i === 3 ? {...q, py: p.y - 2} : {...q}
      )),
    }
  }
  soft = kick(soft)
  bouncy = kick(bouncy)
  let ampSoft = 0
  let ampBounce = 0
  let energySoft = 0
  let energyBounce = 0
  for (let i = 0; i < 30; i++) {
    soft = ropeStep(soft, 0.05)
    bouncy = ropeStep(bouncy, 0.05)
    const vs = Math.hypot(soft.particles[3].x - soft.particles[3].px, soft.particles[3].y - soft.particles[3].py)
    const vb = Math.hypot(bouncy.particles[3].x - bouncy.particles[3].px, bouncy.particles[3].y - bouncy.particles[3].py)
    ampSoft = Math.max(ampSoft, vs)
    ampBounce = Math.max(ampBounce, vb)
    energySoft += vs * vs
    energyBounce += vb * vb
  }
  assert.ok(Number.isFinite(energySoft) && Number.isFinite(energyBounce))
  assert.ok(ampBounce >= ampSoft, 'higher restitution retains more motion')
  assert.ok(energyBounce >= energySoft * 0.5, 'restitution preserves energy order of magnitude')
})
