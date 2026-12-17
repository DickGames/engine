import test from 'node:test'
import assert from 'node:assert/strict'
import {puppet} from './puppet.mjs'

function assertVec3(v, label = 'vec3') {
  assert.ok(Array.isArray(v) && v.length === 3, `${label} length`)
  for (let i = 0; i < 3; i++) assert.equal(typeof v[i], 'number', `${label}[${i}]`)
  assert.ok(v.every(Number.isFinite), `${label} finite`)
}

function assertBox(b, i) {
  assert.ok(b && typeof b === 'object', `box[${i}]`)
  assertVec3(b.p, `box[${i}].p`)
  assertVec3(b.size, `box[${i}].size`)
  assertVec3(b.rot, `box[${i}].rot`)
  assertVec3(b.color, `box[${i}].color`)
  assert.ok(b.size.every((x) => x > 0), `box[${i}] positive size`)
  assert.ok(b.color.every((c) => c >= 0 && c <= 1), `box[${i}] color range`)
}

function assertPose(p) {
  assert.ok(Array.isArray(p.boxes) && p.boxes.length >= 12, 'boxes')
  for (let i = 0; i < p.boxes.length; i++) assertBox(p.boxes[i], i)
  assertVec3(p.hand, 'hand')
  assertVec3(p.cup, 'cup')
  assert.equal(typeof p.mouth, 'number')
  assert.ok(Number.isFinite(p.mouth))
}

function crownY(p) {
  let m = -Infinity
  for (const b of p.boxes) m = Math.max(m, b.p[1] + b.size[1] * 0.5)
  return m
}

test('puppet returns boxes, hand, cup, mouth', () => {
  const p = puppet({t: 0.5, height: 2, base: [0, 0, 0], mode: 'walk'})
  assertPose(p)
})

test('retarget: bind lengths scale with height', () => {
  const short = puppet({t: 0.25, height: 1.2, base: [0, 0, 0], mode: 'walk'})
  const tall = puppet({t: 0.25, height: 2.4, base: [0, 0, 0], mode: 'walk'})
  assertPose(short)
  assertPose(tall)
  const cs = crownY(short)
  const ct = crownY(tall)
  assert.ok(ct > cs * 1.5, `tall crown ${ct} vs short ${cs}`)
  assert.ok(Math.abs(ct / cs - 2) < 0.35, `scale ratio ${ct / cs}`)
  // Same normalized clip phase → foot contact near base y for both.
  const footS = Math.min(...short.boxes.map((b) => b.p[1] - b.size[1] * 0.5))
  const footT = Math.min(...tall.boxes.map((b) => b.p[1] - b.size[1] * 0.5))
  assert.ok(Math.abs(footS) < 0.15, `short feet ${footS}`)
  assert.ok(Math.abs(footT) < 0.2, `tall feet ${footT}`)
})

test('transforms: base offset and facing +Z serve reach', () => {
  const base = [3, -1, 5]
  const p = puppet({t: 1.1, height: 2, base, mode: 'serve'})
  assertPose(p)
  for (const b of p.boxes) {
    assert.ok(b.p[0] > base[0] - 2 && b.p[0] < base[0] + 2)
    assert.ok(b.p[2] > base[2] - 1.5 && b.p[2] < base[2] + 2.5)
  }
  assert.ok(Math.abs(p.hand[0] - base[0]) < 1.2)
  assert.ok(Math.abs(p.hand[1] - (base[1] + 1.2)) < 0.9)
  // Serving: cup/hand ahead of feet along +Z.
  assert.ok(p.hand[2] > base[2] + 0.15, `hand z ${p.hand[2]} base ${base[2]}`)
  assert.ok(p.cup[2] > base[2] + 0.15)
  assert.ok(Math.hypot(p.cup[0] - p.hand[0], p.cup[1] - p.hand[1], p.cup[2] - p.hand[2]) < 0.35)
})

test('pose transitions: walk, serve, crouch differ; spring settles', () => {
  const base = [0, 0, 0]
  const walk = puppet({t: 0.8, height: 2, base, mode: 'walk'})
  const serve = puppet({t: 0.8, height: 2, base, mode: 'serve'})
  const crouchEarly = puppet({t: 0.02, height: 2, base, mode: 'crouch'})
  const crouchLate = puppet({t: 2.5, height: 2, base, mode: 'crouch'})
  assertPose(walk)
  assertPose(serve)
  assertPose(crouchEarly)
  assertPose(crouchLate)

  assert.ok(serve.hand[2] > walk.hand[2], 'serve reaches forward')
  assert.ok(serve.mouth >= walk.mouth - 0.05, 'serve smile')

  const cyEarly = crownY(crouchEarly)
  const cyLate = crownY(crouchLate)
  assert.ok(cyLate < cyEarly - 0.08, `crouch spring ${cyEarly} → ${cyLate}`)
  assert.ok(cyLate < crownY(walk) - 0.12, 'settled crouch below walk')

  // Cup stays gripped in the right hand across modes.
  for (const p of [walk, serve, crouchLate]) {
    assert.ok(Math.hypot(p.cup[0] - p.hand[0], p.cup[1] - p.hand[1], p.cup[2] - p.hand[2]) < 0.4)
  }
})

test('deterministic for same inputs', () => {
  const a = puppet({t: 1.234, height: 1.8, base: [1, 2, 3], mode: 'serve'})
  const b = puppet({t: 1.234, height: 1.8, base: [1, 2, 3], mode: 'serve'})
  assert.deepEqual(a, b)
})

import {serve} from './serve.mjs'
test('gate contact, cup carried and released continuously on table',()=>{
  const distance=(a,b)=>Math.hypot(...a.map((v,i)=>v-b[i]))
  for(let frame=365;frame<=448;frame++){
    const s=serve(frame/100,frame/100)
    assert.ok(distance(s.leftHand,s.knob)<.001)
    assert.equal(s.owner,'hand')
    assert.ok(distance(s.cup,s.hand)<.08)
  }
  const before=serve(4.999,5),after=serve(5,5),idle=serve(6,6)
  assert.equal(after.owner,'table')
  assert.ok(distance(before.cup,after.cup)<.001)
  assert.deepEqual(idle.cup,after.cup)
  assert.ok(distance(idle.hand,idle.cup)>.15)
})
