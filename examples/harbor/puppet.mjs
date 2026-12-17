// Harbor waiter puppet — pure JS low-poly oriented-box rig. No DOM.

const REF = 2
const BIND = Object.freeze({
  shin: 0.42,
  thigh: 0.44,
  pelvis: 0.18,
  torso: 0.52,
  neck: 0.1,
  head: 0.22,
  hat: 0.1,
  upper: 0.3,
  lower: 0.28,
  hipW: 0.22,
  shW: 0.28,
})

const C = Object.freeze({
  skin: [0.91, 0.72, 0.55],
  shirt: [0.96, 0.94, 0.9],
  apron: [0.93, 0.9, 0.84],
  pants: [0.22, 0.28, 0.38],
  shoe: [0.14, 0.12, 0.1],
  hat: [0.18, 0.22, 0.28],
  hatBand: [0.75, 0.55, 0.28],
  eyeW: [0.95, 0.95, 0.97],
  pupil: [0.08, 0.1, 0.14],
  brow: [0.2, 0.14, 0.1],
  lip: [0.72, 0.38, 0.35],
  cup: [0.85, 0.88, 0.9],
  liquid: [0.45, 0.28, 0.18],
})

function clamp(n, a, b) {
  return n < a ? a : n > b ? b : n
}

function lerp(a, b, t) {
  return a + (b - a) * t
}

function v3(x, y, z) {
  return [x, y, z]
}

function add(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}

function sub(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s]
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function len(a) {
  return Math.hypot(a[0], a[1], a[2])
}

function norm(a) {
  const L = len(a)
  return L > 1e-12 ? scale(a, 1 / L) : [0, 1, 0]
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function perp(d) {
  const a = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]
  return norm(cross(d, a))
}

/** Analytic underdamped spring sample: x''+2ζωx'+ω²x=0, x(0)=1, x'(0)=0 → rest 0. */
function spring(t, omega = 9, zeta = 0.78) {
  const tt = Math.max(0, t)
  if (zeta >= 1) {
    const a = omega * (zeta - Math.sqrt(zeta * zeta - 1))
    return Math.exp(-a * tt)
  }
  const wd = omega * Math.sqrt(1 - zeta * zeta)
  return Math.exp(-zeta * omega * tt) * (Math.cos(wd * tt) + ((zeta * omega) / wd) * Math.sin(wd * tt))
}

/** Two-bone IK; preserves upper/lower lengths. Pole picks bend plane. */
function solveIK(root, goal, pole, upper, lower) {
  const to = sub(goal, root)
  let dist = len(to)
  const maxR = upper + lower
  const minR = Math.abs(upper - lower)
  let reached = true
  let g = goal
  if (dist < 1e-9) {
    const bend = norm(sub(pole, root))
    const elbow = add(root, scale(bend, upper))
    return {elbow, hand: add(elbow, scale(bend, -lower)), reached: minR < 1e-5}
  }
  if (dist >= maxR) {
    g = add(root, scale(norm(to), maxR))
    dist = maxR
    reached = false
  } else if (dist <= minR) {
    g = add(root, scale(norm(to), minR))
    dist = minR
    reached = false
  }
  const dir = norm(sub(g, root))
  const toPole = sub(pole, root)
  let bend = sub(toPole, scale(dir, dot(toPole, dir)))
  bend = len(bend) > 1e-9 ? norm(bend) : perp(dir)
  const along = (upper * upper + dist * dist - lower * lower) / (2 * dist)
  const perpAmt = Math.sqrt(Math.max(0, upper * upper - along * along))
  const elbow = add(add(root, scale(dir, along)), scale(bend, perpAmt))
  return {elbow, hand: g, reached}
}

function box(p, size, rot, color) {
  return {p: [...p], size: [...size], rot: [...rot], color: [...color]}
}

function limbBoxes(a, b, thick, color) {
  const mid = scale(add(a, b), 0.5)
  const d = sub(b, a)
  const L = Math.max(len(d), 1e-4)
  const dir = scale(d, 1 / L)
  const roll = -Math.asin(clamp(dir[0], -1, 1))
  const pitch = Math.atan2(dir[2], dir[1])
  return box(mid, [thick, L, thick], [pitch, 0, roll], color)
}

function faceBoxes(headC, hs, blink, smile, look) {
  const out = []
  const eyeY = headC[1] + hs * 0.12
  const eyeZ = headC[2] + hs * 0.48
  const ex = hs * 0.22
  const eyeH = lerp(hs * 0.14, hs * 0.02, blink)
  const eyeW = hs * 0.16
  for (const side of [-1, 1]) {
    const exx = headC[0] + side * ex
    out.push(box([exx, eyeY, eyeZ], [eyeW, eyeH, hs * 0.06], [0, 0, 0], C.eyeW))
    if (blink < 0.85) {
      out.push(
        box(
          [exx + look[0] * hs * 0.04, eyeY + look[1] * hs * 0.03, eyeZ + hs * 0.04],
          [eyeW * 0.45, eyeH * 0.7, hs * 0.05],
          [0, 0, 0],
          C.pupil,
        ),
      )
    }
    const browY = eyeY + hs * 0.16 + smile * hs * 0.02
    out.push(
      box(
        [exx, browY, eyeZ + hs * 0.02],
        [eyeW * 1.1, hs * 0.04, hs * 0.05],
        [0, 0, side * (-0.15 + smile * 0.25)],
        C.brow,
      ),
    )
  }
  const mouthW = hs * (0.22 + smile * 0.12)
  const mouthH = hs * (0.04 + smile * 0.06)
  out.push(
    box(
      [headC[0], headC[1] - hs * 0.22, headC[2] + hs * 0.46],
      [mouthW, mouthH, hs * 0.05],
      [smile * 0.2, 0, 0],
      C.lip,
    ),
  )
  return out
}

/**
 * @param {{t:number,height?:number,base?:number[],mode?:'walk'|'serve'|'crouch'}} opts
 * @returns {{boxes:object[],hand:number[],cup:number[],mouth:number}}
 */
export function puppet({t = 0, height = REF, base = [0, 0, 0], mode = 'walk', rightTarget, leftTarget, cupPosition, carry=true} = {}) {
  const h = Math.max(0.4, +height || REF)
  const s = h / REF
  const bx = +base[0] || 0
  const by = +base[1] || 0
  const bz = +base[2] || 0
  const origin = (p) => add(p, [bx, by, bz])

  const shin = BIND.shin * s
  const thigh = BIND.thigh * s
  const pelvisH = BIND.pelvis * s
  const torso = BIND.torso * s
  const neck = BIND.neck * s
  const head = BIND.head * s
  const hat = BIND.hat * s
  const upper = BIND.upper * s
  const lower = BIND.lower * s
  const hipW = BIND.hipW * s
  const shW = BIND.shW * s

  const phase = t * Math.PI * 2 * (mode === 'walk' ? 1.15 : 0.55)
  const walkAmt = mode === 'walk' ? 1 : mode === 'serve' ? 0.12 : 0.04
  // Crouch via damped spring: residual spring(t) starts at 1 → weight 0, settles to 1.
  const crouchW = mode === 'crouch' ? clamp(1 - spring(t), 0, 1) : mode === 'serve' ? 0.08 : 0

  const squat = crouchW * 0.17 * h
  const hipY = shin + thigh + pelvisH * 0.35 - squat
  const bob = Math.sin(phase * 2) * 0.02 * s * walkAmt - crouchW * 0.04 * s
  const lean = crouchW * 0.35 + (mode === 'serve' ? 0.08 : 0)
  const sway = Math.sin(phase) * 0.03 * s * walkAmt

  const pelvis = v3(sway, hipY + bob, 0)
  const chest = v3(sway * 0.6, hipY + pelvisH * 0.5 + torso * 0.55 + bob, lean * 0.15 * s)
  const headC = v3(sway * 0.3, chest[1] + torso * 0.45 + neck + head * 0.45, chest[2] + lean * 0.08 * s)

  // Legs — normalized walk clip retargeted by bind lengths.
  const stride = 0.55 * walkAmt
  const legs = []
  for (const side of [-1, 1]) {
    const swing = Math.sin(phase + (side < 0 ? 0 : Math.PI)) * stride
    const lift = Math.max(0, Math.sin(phase + (side < 0 ? 0 : Math.PI))) * 0.12 * s * walkAmt
    const hip = v3(pelvis[0]+side*hipW,pelvis[1],pelvis[2])
    const target=v3(hip[0],.06*s+lift,swing*.56*s)
    const {elbow:knee,hand:ankle}=solveIK(hip,target,add(hip,[0,0,s]),thigh,shin)
    const foot=v3(ankle[0],ankle[1]-.018*s,ankle[2]+.06*s)
    legs.push({hip, knee, ankle, foot, side})
  }

  // Shoulders
  const shY = chest[1] + torso * 0.35
  const rSh = v3(chest[0] + shW, shY, chest[2])
  const lSh = v3(chest[0] - shW, shY, chest[2])

  // Serving target in front of chest (reachable); hatch for left hand.
  const serveTarget = v3(chest[0] + 0.12 * s, chest[1] - 0.05 * s, chest[2] + (upper + lower) * 0.82)
  const hatch = v3(pelvis[0] - 0.2 * s, Math.max(0.15 * s, pelvis[1] * 0.35), pelvis[2] + 0.28 * s)

  const serveBlend = mode === 'serve' ? 1 : mode === 'crouch' ? 0.25 : 0
  const walkArm = Math.sin(phase + Math.PI) * 0.4 * walkAmt

  // Right arm — IK toward serving target when serving/crouch-assist; walk swing otherwise.
  const rPole = v3(rSh[0] + 0.35 * s, rSh[1] - 0.1 * s, rSh[2])
  const rGoalWalk = v3(rSh[0] + 0.05 * s, rSh[1] - upper * 0.7, rSh[2] + walkArm * 0.35 * s)
  const rGoal = [
    lerp(rGoalWalk[0], serveTarget[0], serveBlend),
    lerp(rGoalWalk[1], serveTarget[1], serveBlend),
    lerp(rGoalWalk[2], serveTarget[2], serveBlend),
  ]
  const rArm = solveIK(rSh, rightTarget ? sub(rightTarget,base) : rGoal, rPole, upper, lower)

  // Left arm — touches hatch in crouch/serve; opposite walk swing otherwise.
  const lPole = v3(lSh[0] - 0.35 * s, lSh[1] - 0.1 * s, lSh[2])
  const lGoalWalk = v3(lSh[0] - 0.05 * s, lSh[1] - upper * 0.7, lSh[2] - walkArm * 0.35 * s)
  const hatchBlend = mode === 'crouch' ? crouchW : mode === 'serve' ? 0.85 : 0
  const lGoal = [
    lerp(lGoalWalk[0], hatch[0], hatchBlend),
    lerp(lGoalWalk[1], hatch[1], hatchBlend),
    lerp(lGoalWalk[2], hatch[2], hatchBlend),
  ]
  const lArm = solveIK(lSh, leftTarget ? sub(leftTarget,base) : lGoal, lPole, upper, lower)

  const hand = origin(rArm.hand)
  const cup = cupPosition ?? origin(add(rArm.hand, [0.02 * s, 0.06 * s, 0.04 * s]))

  // Face expression
  const blinkCycle = (t * 0.7) % 3.4
  let blink = 0
  if (blinkCycle > 3.05 && blinkCycle < 3.17) blink = clamp((blinkCycle - 3.05) / 0.06, 0, 1)
  else if (blinkCycle >= 3.17 && blinkCycle < 3.28) blink = clamp(1 - (blinkCycle - 3.17) / 0.06, 0, 1)
  const smile = mode === 'serve' ? 0.85 : mode === 'walk' ? 0.35 + 0.1 * Math.sin(t * 1.7) : 0.2
  const mouth = smile
  const look = [Math.sin(t * 0.6) * 0.3, Math.sin(t * 0.45) * 0.15]

  const boxes = []
  const o = (p) => origin(p)

  // Shoes & legs
  for (const L of legs) {
    boxes.push(limbBoxes(o(L.hip), o(L.knee), 0.11 * s, C.pants))
    boxes.push(limbBoxes(o(L.knee), o(L.ankle), 0.1 * s, C.pants))
    boxes.push(box(o(L.foot), [0.14 * s, 0.07 * s, 0.22 * s], [0, 0, 0], C.shoe))
  }

  // Pelvis, torso, apron
  boxes.push(box(o(pelvis), [0.36 * s, pelvisH, 0.22 * s], [lean * 0.2, 0, 0], C.pants))
  boxes.push(box(o(chest), [0.4 * s, torso, 0.24 * s], [lean * 0.35, 0, sway * 0.5], C.shirt))
  boxes.push(
    box(
      o([chest[0], chest[1] - torso * 0.15, chest[2] + 0.02 * s]),
      [0.34 * s, torso * 0.72, 0.08 * s],
      [lean * 0.3, 0, 0],
      C.apron,
    ),
  )
  boxes.push(
    box(
      o([chest[0], chest[1] + torso * 0.05, chest[2] + 0.03 * s]),
      [0.28 * s, 0.04 * s, 0.06 * s],
      [0, 0, 0],
      [0.75, 0.7, 0.62],
    ),
  )

  // Arms
  boxes.push(limbBoxes(o(rSh), o(rArm.elbow), 0.09 * s, C.shirt))
  boxes.push(limbBoxes(o(rArm.elbow), o(rArm.hand), 0.08 * s, C.skin))
  boxes.push(limbBoxes(o(lSh), o(lArm.elbow), 0.09 * s, C.shirt))
  boxes.push(limbBoxes(o(lArm.elbow), o(lArm.hand), 0.08 * s, C.skin))
  boxes.push(box(o(rArm.hand), [0.08 * s, 0.08 * s, 0.1 * s], [0, 0, 0], C.skin))
  boxes.push(box(o(lArm.hand), [0.08 * s, 0.08 * s, 0.1 * s], [0, 0, 0], C.skin))

  // Cup in right hand
  if(carry) boxes.push(box(cup, [0.09 * s, 0.12 * s, 0.09 * s], [0.15, 0.2, 0], C.cup))
  if(carry) boxes.push(box(add(cup, [0, 0.04 * s, 0]), [0.07 * s, 0.05 * s, 0.07 * s], [0, 0, 0], C.liquid))

  // Neck & head
  boxes.push(box(o([headC[0], headC[1] - head * 0.55, headC[2]]), [0.1 * s, neck, 0.1 * s], [0, 0, 0], C.skin))
  boxes.push(box(o(headC), [head * 0.85, head, head * 0.9], [0.05, 0, 0], C.skin))
  for (const fb of faceBoxes(headC, head, blink, smile, look)) {
    boxes.push({...fb, p: o(fb.p)})
  }

  // Soft hat
  const hatC = v3(headC[0], headC[1] + head * 0.55, headC[2] - 0.02 * s)
  boxes.push(box(o(hatC), [head * 1.05, hat * 0.55, head * 1.05], [0.08, 0, 0], C.hat))
  boxes.push(box(o([hatC[0], hatC[1] - hat * 0.25, hatC[2]]), [head * 1.25, hat * 0.2, head * 1.25], [0, 0, 0], C.hat))
  boxes.push(box(o([hatC[0], hatC[1] - hat * 0.05, hatC[2] + head * 0.1]), [head * 0.9, hat * 0.12, head * 0.15], [0, 0, 0], C.hatBand))

  return {boxes, hand, leftHand:origin(lArm.hand), cup: [...cup], mouth}
}
