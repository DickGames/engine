// Pure 2D forces: fluid on a box, angle servo torque, Verlet rope. No imports.
// Usage:
//   submergedBoxForces({surfaceY:0,density:1,gravity:10,linearDrag:0.5},{cx:0,cy:8,halfW:2,halfH:3,vx:1,vy:0})
//   angleServoTorque({angle:0,angularVelocity:0},{target:1.2,stiffness:4,damping:1,maxTorque:2})
//   let s = ropeInitial({anchorA:{x:0,y:0},anchorB:{x:10,y:0},segments:4,gravity:9,length:12}); s = ropeStep(s,0.05)

const TAU = Math.PI * 2
const EPS = 1e-9

function fin(v, label) {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError('Expected finite ' + label)
  return v === 0 ? 0 : v
}

function pos(v, label) {
  const n = fin(v, label)
  if (n <= 0) throw new RangeError('Expected positive ' + label)
  return n
}

function nonNeg(v, label) {
  const n = fin(v, label)
  if (n < 0) throw new RangeError('Expected non-negative ' + label)
  return n === 0 ? 0 : n
}

function plain(o, label) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return o
}

function pt(raw, label) {
  plain(raw, label)
  return {x: fin(raw.x, label + '.x'), y: fin(raw.y, label + '.y')}
}

function clonePt(p) {
  return {x: p.x === 0 ? 0 : p.x, y: p.y === 0 ? 0 : p.y}
}

/** @param {number} angle */
export function wrapAngle(angle) {
  const a = fin(angle, 'angle')
  let w = a % TAU
  if (w <= -Math.PI) w += TAU
  if (w > Math.PI) w -= TAU
  return w === 0 ? 0 : w
}

/**
 * Buoyancy (up, negative fy) and linear drag on submerged fraction of an AABB.
 * Y+ down; fluid fills y >= surfaceY.
 */
export function submergedBoxForces(fluid, box) {
  plain(fluid, 'fluid')
  plain(box, 'box')
  const surfaceY = fin(fluid.surfaceY, 'fluid.surfaceY')
  const density = pos(fluid.density, 'fluid.density')
  const gravity = pos(fluid.gravity, 'fluid.gravity')
  const linearDrag = nonNeg(fluid.linearDrag, 'fluid.linearDrag')
  const cx = fin(box.cx, 'box.cx')
  const cy = fin(box.cy, 'box.cy')
  const halfW = pos(box.halfW, 'box.halfW')
  const halfH = pos(box.halfH, 'box.halfH')
  const vx = fin(box.vx, 'box.vx')
  const vy = fin(box.vy, 'box.vy')

  const fullH = halfH * 2
  const top = cy - halfH
  const bottom = cy + halfH
  let submergedH = 0
  if (bottom > surfaceY) {
    if (top >= surfaceY) submergedH = fullH
    else submergedH = bottom - surfaceY
  }
  const frac = submergedH / fullH
  const area = submergedH * (halfW * 2)
  const buoy = density * gravity * area
  const fx = -linearDrag * vx * frac
  const fy = -buoy - linearDrag * vy * frac
  return {fx: fx === 0 ? 0 : fx, fy: fy === 0 ? 0 : fy, submerged: frac}
}

/** PD angle servo; torque clamped to ±maxTorque. stiffness may be 0. */
export function angleServoTorque(state, params) {
  plain(state, 'state')
  plain(params, 'params')
  const angle = fin(state.angle, 'state.angle')
  const angularVelocity = fin(state.angularVelocity, 'state.angularVelocity')
  const target = fin(params.target, 'params.target')
  const stiffness = nonNeg(params.stiffness, 'params.stiffness')
  const damping = nonNeg(params.damping === undefined ? 0 : params.damping, 'params.damping')
  const maxTorque = pos(params.maxTorque, 'params.maxTorque')
  const err = wrapAngle(target - angle)
  let torque = stiffness * err - damping * angularVelocity
  if (torque > maxTorque) torque = maxTorque
  else if (torque < -maxTorque) torque = -maxTorque
  return {torque: torque === 0 ? 0 : torque, error: err === 0 ? 0 : err}
}

function copyParticle(p) {
  return {x: p.x, y: p.y, px: p.px, py: p.py}
}

function ropeDist(ax, ay, bx, by) {
  const d = Math.hypot(bx - ax, by - ay)
  return d < EPS ? EPS : d
}

/** Tension-only distance constraint; slack (dist < restLen) is a no-op. */
function solveSegment(p0, p1, restLen, restitution, pin0, pin1) {
  const dx = p1.x - p0.x
  const dy = p1.y - p0.y
  const dist = ropeDist(0, 0, dx, dy)
  const stretch = dist - restLen
  if (stretch <= 0) return

  const nx = dx / dist
  const ny = dy / dist
  let w0 = pin0 ? 0 : 0.5
  let w1 = pin1 ? 0 : 0.5
  const wsum = w0 + w1
  if (wsum === 0) return
  w0 /= wsum
  w1 /= wsum

  const sep =
    ((p1.x - p1.px) - (p0.x - p0.px)) * nx +
    ((p1.y - p1.py) - (p0.y - p0.py)) * ny

  const ox = nx * stretch
  const oy = ny * stretch
  if (!pin0) {
    p0.x += ox * w0
    p0.y += oy * w0
  }
  if (!pin1) {
    p1.x -= ox * w1
    p1.y -= oy * w1
  }

  // Position projection already removes "stretch" from the relative
  // displacement. Correct the previous positions to give a rebound of
  // -e * sep, leaving the tangential component unchanged.
  if (sep > 0) {
    const kill = sep * (1 + restitution) - stretch
    if (!pin0) {
      p0.px -= nx * kill * w0
      p0.py -= ny * kill * w0
    }
    if (!pin1) {
      p1.px += nx * kill * w1
      p1.py += ny * kill * w1
    }
  }
}

/**
 * Evenly spaced particles between anchors; ends at rest.
 * Optional length (>= span) sets total rest length for slack; default is span (taut).
 */
export function ropeInitial(spec) {
  plain(spec, 'spec')
  const anchorA = pt(spec.anchorA, 'spec.anchorA')
  const anchorB = pt(spec.anchorB, 'spec.anchorB')
  const segments = spec.segments
  if (typeof segments !== 'number' || !Number.isInteger(segments) || segments < 1) {
    throw new RangeError('spec.segments must be a positive integer')
  }
  const gravity = pos(spec.gravity, 'spec.gravity')
  const restitution = nonNeg(spec.restitution === undefined ? 0 : spec.restitution, 'spec.restitution')
  if (restitution > 1) throw new RangeError('spec.restitution must be in [0, 1]')
  const iterations = spec.iterations === undefined ? 8 : spec.iterations
  if (typeof iterations !== 'number' || !Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError('spec.iterations must be a positive integer')
  }
  const span = ropeDist(anchorA.x, anchorA.y, anchorB.x, anchorB.y)
  let totalLen = span
  if (spec.length !== undefined) {
    totalLen = pos(spec.length, 'spec.length')
    if (totalLen + EPS < span) {
      throw new RangeError('spec.length must be >= endpoint span')
    }
  }
  const restLen = totalLen / segments
  const n = segments + 1
  const particles = new Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / segments
    const x = anchorA.x + (anchorB.x - anchorA.x) * t
    const y = anchorA.y + (anchorB.y - anchorA.y) * t
    particles[i] = {x, y, px: x, py: y}
  }
  return {
    anchorA: clonePt(anchorA),
    anchorB: clonePt(anchorB),
    restLen: restLen === 0 ? 0 : restLen,
    gravity: gravity === 0 ? 0 : gravity,
    restitution: restitution === 0 ? 0 : restitution,
    iterations,
    particles: particles.map(copyParticle),
  }
}

/** Max excess stretch over rest length across segments (0 when not stretched). */
export function ropeTension(state) {
  plain(state, 'state')
  if (!Array.isArray(state.particles) || state.particles.length < 2) {
    throw new TypeError('state.particles must be a rope particle array')
  }
  const restLen = pos(state.restLen, 'state.restLen')
  let max = 0
  for (let i = 0; i < state.particles.length - 1; i++) {
    const a = state.particles[i]
    const b = state.particles[i + 1]
    fin(a.x, 'particle.x')
    fin(a.y, 'particle.y')
    fin(b.x, 'particle.x')
    fin(b.y, 'particle.y')
    const excess = ropeDist(a.x, a.y, b.x, b.y) - restLen
    if (excess > max) max = excess
  }
  return max === 0 ? 0 : max
}

/** One Verlet substep with pinned anchors; tension-only constraints. */
export function ropeStep(state, dt) {
  plain(state, 'state')
  const h = pos(dt, 'dt')
  if (!Array.isArray(state.particles) || state.particles.length < 2) {
    throw new TypeError('state.particles must be a rope particle array')
  }
  const anchorA = pt(state.anchorA, 'state.anchorA')
  const anchorB = pt(state.anchorB, 'state.anchorB')
  const restLen = pos(state.restLen, 'state.restLen')
  const gravity = pos(state.gravity, 'state.gravity')
  const restitution = nonNeg(state.restitution, 'state.restitution')
  if (restitution > 1) throw new RangeError('state.restitution must be in [0, 1]')
  const iterations = state.iterations
  if (typeof iterations !== 'number' || !Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError('state.iterations must be a positive integer')
  }
  const n = state.particles.length
  const particles = state.particles.map(copyParticle)
  const h2 = h * h

  for (let i = 1; i < n - 1; i++) {
    const p = particles[i]
    const nx = p.x
    const ny = p.y
    p.x = p.x + (p.x - p.px)
    p.y = p.y + (p.y - p.py) + gravity * h2
    p.px = nx
    p.py = ny
  }

  const last = n - 1
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < last; i++) {
      solveSegment(
        particles[i],
        particles[i + 1],
        restLen,
        restitution,
        i === 0,
        i + 1 === last,
      )
    }
    particles[0].x = anchorA.x
    particles[0].y = anchorA.y
    particles[0].px = anchorA.x
    particles[0].py = anchorA.y
    particles[last].x = anchorB.x
    particles[last].y = anchorB.y
    particles[last].px = anchorB.x
    particles[last].py = anchorB.y
  }

  return {
    anchorA: clonePt(anchorA),
    anchorB: clonePt(anchorB),
    restLen: restLen === 0 ? 0 : restLen,
    gravity: gravity === 0 ? 0 : gravity,
    restitution: restitution === 0 ? 0 : restitution,
    iterations,
    particles,
  }
}

const forces = {
  wrapAngle,
  submergedBoxForces,
  angleServoTorque,
  ropeInitial,
  ropeStep,
  ropeTension,
}

export default forces
