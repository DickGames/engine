import test from 'node:test'
import assert from 'node:assert/strict'
import {createRig} from './rig.mjs'

const EPS = 1e-9

function near(a, b, eps = EPS) {
  assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`)
}

test('rejects bad bones, missing parent, duplicates, cycles', () => {
  assert.throws(() => createRig([]), TypeError)
  assert.throws(() => createRig([{id: 'a', x: 0, y: 0, angle: 0, length: -1}]), RangeError)
  assert.throws(
    () =>
      createRig([
        {id: 'a', x: 0, y: 0, angle: 0, length: 1},
        {id: 'a', x: 1, y: 0, angle: 0, length: 1},
      ]),
    RangeError,
  )
  assert.throws(
    () => createRig([{id: 'a', parent: 'missing', x: 0, y: 0, angle: 0, length: 1}]),
    RangeError,
  )
  assert.throws(
    () =>
      createRig([
        {id: 'a', parent: 'b', x: 0, y: 0, angle: 0, length: 1},
        {id: 'b', parent: 'a', x: 0, y: 0, angle: 0, length: 1},
      ]),
    /Cyclic/,
  )
})

test('joint FK: local origins compose; set patches transform', () => {
  const rig = createRig([
    {id: 'root', x: 10, y: 20, angle: 0, length: 40},
    {id: 'arm', parent: 'root', x: 40, y: 0, angle: Math.PI / 2, length: 30},
  ])
  const root = rig.joint('root')
  near(root.x, 10)
  near(root.y, 20)
  near(root.endX, 50)
  near(root.endY, 20)
  const arm = rig.joint('arm')
  near(arm.x, 50)
  near(arm.y, 20)
  near(arm.angle, Math.PI / 2)
  near(arm.endX, 50)
  near(arm.endY, 50)

  rig.set('root', {angle: Math.PI / 2})
  const a2 = rig.joint('arm')
  near(a2.x, 10)
  near(a2.y, 60)
  near(a2.endX, -20)
  near(a2.endY, 60)
})

test('attach maps bone-local point to world', () => {
  const rig = createRig([{id: 'b', x: 0, y: 0, angle: Math.PI / 2, length: 10}])
  const p = rig.attach('b', 2, 1)
  near(p.x, -1)
  near(p.y, 2)
})

test('solve two-link IK: reachable tip, bend sides, unreachable clamp', () => {
  const bones = () => [
    {id: 'u', x: 0, y: 0, angle: 0, length: 50},
    {id: 'l', parent: 'u', x: 50, y: 0, angle: 0, length: 50},
  ]
  const rig = createRig(bones())
  rig.solve('u', 'l', 50, 50, 1)
  const tip = rig.joint('l')
  near(tip.endX, 50, 1e-6)
  near(tip.endY, 50, 1e-6)
  const midPos = rig.joint('l')

  const rigNeg = createRig(bones())
  rigNeg.solve('u', 'l', 50, 50, -1)
  const midNeg = rigNeg.joint('l')
  near(rigNeg.joint('l').endX, 50, 1e-6)
  near(rigNeg.joint('l').endY, 50, 1e-6)
  // Opposite elbow sides of the shoulder→target line.
  assert.ok(Math.hypot(midPos.x - midNeg.x, midPos.y - midNeg.y) > 1)
  near(midPos.x + midNeg.x, 50, 1e-6)
  near(midPos.y + midNeg.y, 50, 1e-6)

  const far = createRig(bones())
  far.solve('u', 'l', 1000, 0, 1)
  const f = far.joint('l')
  near(f.endX, 100, 1e-6)
  near(f.endY, 0, 1e-6)

  const nearT = createRig(bones())
  nearT.solve('u', 'l', 0, 0, 1)
  const n = nearT.joint('l')
  near(Math.hypot(n.endX, n.endY), 0, 1e-6)

  assert.throws(() => rig.solve('l', 'u', 1, 1), RangeError)
})

test('skin: bind-local influences, weight normalize, rigid single bone', () => {
  const rig = createRig([
    {id: 'a', x: 0, y: 0, angle: 0, length: 10},
    {id: 'b', parent: 'a', x: 10, y: 0, angle: 0, length: 10},
  ])
  const rigid = rig.skin([[{bone: 'a', x: 5, y: 2, weight: 1}]])
  near(rigid[0].x, 5)
  near(rigid[0].y, 2)

  const blend = rig.skin([
    [
      {bone: 'a', x: 0, y: 0, weight: 1},
      {bone: 'b', x: 0, y: 0, weight: 1},
    ],
  ])
  near(blend[0].x, 5)
  near(blend[0].y, 0)

  rig.set('a', {angle: Math.PI / 2})
  const spun = rig.skin([[{bone: 'a', x: 4, y: 0, weight: 2}]])
  near(spun[0].x, 0)
  near(spun[0].y, 4)
})
