import test from 'node:test'
import assert from 'node:assert/strict'
import camera, {
  follow,
  frameBox,
  thirdPerson,
  cut,
  blend,
} from './camera.mjs'

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`)

test('default export matches named helpers', () => {
  assert.equal(camera.follow, follow)
  assert.equal(camera.frameBox, frameBox)
  assert.equal(camera.thirdPerson, thirdPerson)
  assert.equal(camera.cut, cut)
  assert.equal(camera.blend, blend)
})

test('follow rejects invalid input', () => {
  assert.throws(() => follow(null), TypeError)
  assert.throws(() => follow({position: [0], target: [1, 0], dt: 0, damping: 1}), TypeError)
  assert.throws(
    () => follow({position: [0, 0], target: [1, 0, 0], dt: 0, damping: 1}),
    RangeError,
  )
  assert.throws(
    () => follow({position: [0, 0], target: [1, 0], dt: -1, damping: 1}),
    RangeError,
  )
  assert.throws(
    () => follow({position: [0, 0], target: [1, 0], dt: 0, damping: NaN}),
    TypeError,
  )
  assert.throws(
    () => follow({position: [0, 0], target: [1, 0], velocity: [1], dt: 0, damping: 1}),
    TypeError,
  )
})

test('follow damps with lookahead and does not mutate caller data', () => {
  const position = [0, 0]
  const target = [10, 0]
  const velocity = [2, 0]
  const snap = JSON.stringify({position, target, velocity})
  const a = follow({position, target, velocity, dt: 0, damping: 8, lookahead: 0.5})
  assert.deepEqual(a.position, [0, 0])
  assert.deepEqual(a.goal, [11, 0])
  const b = follow({position, target, velocity, dt: 1 / 60, damping: 0, lookahead: 0.5})
  assert.deepEqual(b.position, [11, 0])
  const c = follow({position: [0, 0, 0], target: [0, 0, 10], dt: 1, damping: 0, lookahead: 0})
  assert.deepEqual(c.position, [0, 0, 10])
  const d = follow({position: [0, 0], target: [10, 0], dt: 1, damping: 1, lookahead: 0})
  near(d.position[0], 10 * (1 - Math.exp(-1)))
  near(d.position[1], 0)
  assert.equal(JSON.stringify({position, target, velocity}), snap)
  position[0] = 99
  assert.equal(d.goal[0], 10)
})

test('frameBox fits targets, weights expand, empty/invalid throw', () => {
  assert.throws(() => frameBox(null), TypeError)
  assert.throws(() => frameBox({targets: [], width: 16, height: 9}), TypeError)
  assert.throws(() => frameBox({targets: [[0, 0]], width: 0, height: 9}), RangeError)
  assert.throws(
    () => frameBox({targets: [[0, 0], [1, 0, 0]], width: 16, height: 9}),
    RangeError,
  )
  assert.throws(
    () => frameBox({targets: [{position: [0, 0], weight: 0}], width: 16, height: 9}),
    RangeError,
  )

  const targets = [
    [0, 0],
    [8, 0],
    {position: [4, 4], weight: 1},
  ]
  const snap = JSON.stringify(targets)
  const fit = frameBox({targets, width: 16, height: 9, padding: 0})
  assert.equal(JSON.stringify(targets), snap)
  near(fit.position[0], 4)
  near(fit.position[1], 2)
  near(fit.bounds.min[0], 0)
  near(fit.bounds.max[0], 8)
  near(fit.zoom, Math.min(16 / 8, 9 / 4))

  const weighted = frameBox({
    targets: [
      {position: [0, 0], weight: 1},
      {position: [0, 0], weight: 2},
    ],
    width: 10,
    height: 10,
    padding: 1,
  })
  near(weighted.bounds.min[0], -2)
  near(weighted.bounds.max[0], 2)
  assert.equal(JSON.stringify(weighted), JSON.stringify(JSON.parse(JSON.stringify(weighted))))

  const one = frameBox({targets: [[3, 5, 1]], width: 8, height: 6})
  assert.deepEqual(one.position, [3, 5, 1])
  assert.equal(one.zoom, 1)
})

test('thirdPerson pulls to earliest hit with stable id ties', () => {
  assert.throws(() => thirdPerson(null), TypeError)
  assert.throws(
    () => thirdPerson({pivot: [0, 0], desired: [0, 0, 1]}),
    RangeError,
  )
  assert.throws(
    () => thirdPerson({pivot: [0, 0, 0], desired: [0, 0, 1], hits: [{t: 2, id: 'a'}]}),
    RangeError,
  )
  assert.throws(
    () => thirdPerson({pivot: [0, 0, 0], desired: [0, 0, 1], hits: [{t: 0.5, id: ''}]}),
    TypeError,
  )

  const hits = [
    {t: 0.5, id: 'b'},
    {t: 0.5, id: 'a'},
    {t: 0.8, id: 'c'},
  ]
  const snap = JSON.stringify(hits)
  const clear = thirdPerson({pivot: [0, 1, 0], desired: [0, 1, 10], hits: []})
  assert.deepEqual(clear.position, [0, 1, 10])
  assert.equal(clear.hit, null)
  assert.equal(clear.t, 1)

  const blocked = thirdPerson({
    pivot: [0, 1, 0],
    desired: [0, 1, 10],
    hits,
    skin: 1,
  })
  assert.equal(JSON.stringify(hits), snap)
  assert.deepEqual(blocked.hit, {id: 'a', t: 0.5})
  // len=10, skin=1 → pull 0.1 → t=0.4
  near(blocked.t, 0.4)
  near(blocked.position[2], 4)

  const zero = thirdPerson({pivot: [1, 2], desired: [1, 2]})
  assert.deepEqual(zero.position, [1, 2])
  assert.equal(zero.t, 0)
  assert.equal(zero.hit, null)
})

test('cut and blend copy poses without mutation; blend eases', () => {
  assert.throws(() => cut(null), TypeError)
  assert.throws(() => blend({position: [0, 0]}, {position: [1, 0, 0]}, 0.5), RangeError)
  assert.throws(() => blend({position: [0, 0]}, {position: [1, 0]}, 2), RangeError)
  assert.throws(() => blend({position: [0, 0]}, {position: [1, 0]}, 0.5, 'nope'), TypeError)

  const to = {position: [10, 0], zoom: 2}
  const snapped = cut(to)
  assert.deepEqual(snapped, {position: [10, 0], zoom: 2})
  to.position[0] = 99
  assert.equal(snapped.position[0], 10)

  const from = {position: [0, 0, 0], zoom: 1}
  const mid = blend(from, {position: [10, 0, 0], zoom: 3}, 0.5, 'linear')
  assert.deepEqual(mid.position, [5, 0, 0])
  near(mid.zoom, 2)
  from.position[0] = 7
  assert.equal(mid.position[0], 5)

  const smooth = blend({position: [0, 0]}, {position: [1, 0]}, 0.5, 'smoothstep')
  near(smooth.position[0], 0.5)
  const custom = blend({position: [0, 0]}, {position: [10, 0]}, 0.5, () => 0.25)
  near(custom.position[0], 2.5)
  assert.equal(JSON.stringify(mid), JSON.stringify(JSON.parse(JSON.stringify(mid))))
})
