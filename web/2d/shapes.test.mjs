import test from 'node:test'
import assert from 'node:assert/strict'
import {createShapes, orderSprites} from './shapes.mjs'

function makeCtx(calls) {
  const state = {
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
  }
  return {
    canvas: {width: 32, height: 32},
    beginPath() {
      calls.push(['beginPath'])
    },
    moveTo(...args) {
      calls.push(['moveTo', ...args])
    },
    lineTo(...args) {
      calls.push(['lineTo', ...args])
    },
    closePath() {
      calls.push(['closePath'])
    },
    quadraticCurveTo(...args) {
      calls.push(['quadraticCurveTo', ...args])
    },
    arc(...args) {
      calls.push(['arc', ...args])
    },
    fill() {
      calls.push(['fill', state.fillStyle])
    },
    stroke() {
      calls.push(['stroke', state.strokeStyle, state.lineWidth])
    },
    clip() {
      calls.push(['clip'])
    },
    save() {
      calls.push(['save'])
    },
    restore() {
      calls.push(['restore'])
    },
    createLinearGradient(...args) {
      calls.push(['createLinearGradient', ...args])
      return {
        addColorStop(offset, color) {
          calls.push(['addColorStop', offset, color])
        },
      }
    },
    get fillStyle() {
      return state.fillStyle
    },
    set fillStyle(v) {
      state.fillStyle = v
      calls.push(['fillStyle', v])
    },
    get strokeStyle() {
      return state.strokeStyle
    },
    set strokeStyle(v) {
      state.strokeStyle = v
      calls.push(['strokeStyle', v])
    },
    get lineWidth() {
      return state.lineWidth
    },
    set lineWidth(v) {
      state.lineWidth = v
      calls.push(['lineWidth', v])
    },
  }
}

test('rejects invalid targets and draws line/polygon/curve/circle', () => {
  assert.throws(() => createShapes(null), TypeError)
  assert.throws(() => createShapes({}), TypeError)

  const calls = []
  const ctx = makeCtx(calls)
  const s = createShapes(ctx)

  s.line(
    [
      [0, 0],
      [10, 5],
    ],
    {stroke: '#f00', width: 2},
  )
  assert.ok(calls.some(c => c[0] === 'moveTo' && c[1] === 0 && c[2] === 0))
  assert.ok(calls.some(c => c[0] === 'lineTo' && c[1] === 10 && c[2] === 5))
  assert.ok(calls.some(c => c[0] === 'strokeStyle' && c[1] === '#f00'))
  assert.ok(calls.some(c => c[0] === 'lineWidth' && c[1] === 2))

  calls.length = 0
  s.polygon(
    [
      [0, 0],
      [4, 0],
      [2, 3],
    ],
    {fill: '#0f0', stroke: '#00f', width: 1},
  )
  assert.ok(calls.some(c => c[0] === 'closePath'))
  assert.ok(calls.some(c => c[0] === 'fillStyle' && c[1] === '#0f0'))
  assert.ok(calls.some(c => c[0] === 'stroke'))

  calls.length = 0
  s.curve(
    [
      [0, 0],
      [2, 4],
      [4, 0],
      [6, 2],
    ],
    {stroke: '#abc'},
  )
  assert.ok(calls.some(c => c[0] === 'quadraticCurveTo'))

  calls.length = 0
  s.circle(8, 9, 3, {fill: '#fff'})
  assert.deepEqual(
    calls.find(c => c[0] === 'arc'),
    ['arc', 8, 9, 3, 0, Math.PI * 2],
  )
})

test('accepts canvas-like target without touching globals', () => {
  const calls = []
  const ctx = makeCtx(calls)
  const canvas = {
    width: 16,
    height: 16,
    getContext(type) {
      assert.equal(type, '2d')
      return ctx
    },
  }
  const s = createShapes(canvas)
  s.line(
    [
      [1, 1],
      [2, 2],
    ],
    {stroke: '#111'},
  )
  assert.ok(calls.some(c => c[0] === 'beginPath'))
})

test('mask clips then draws; restores after draw error', () => {
  const calls = []
  const ctx = makeCtx(calls)
  const s = createShapes(ctx)
  let ran = false
  s.mask(
    [
      [0, 0],
      [4, 0],
      [0, 4],
    ],
    () => {
      ran = true
    },
  )
  assert.equal(ran, true)
  assert.ok(calls.some(c => c[0] === 'clip'))
  const saveAt = calls.findIndex(c => c[0] === 'save')
  const restoreAt = calls.findIndex(c => c[0] === 'restore')
  assert.ok(saveAt >= 0 && restoreAt > saveAt)

  calls.length = 0
  assert.throws(
    () =>
      s.mask(
        [
          [0, 0],
          [1, 0],
          [0, 1],
        ],
        () => {
          throw new Error('boom')
        },
      ),
    /boom/,
  )
  assert.equal(calls.filter(c => c[0] === 'save').length, 1)
  assert.equal(calls.filter(c => c[0] === 'restore').length, 1)
})

test('gradient builds linear stops', () => {
  const calls = []
  const ctx = makeCtx(calls)
  const s = createShapes(ctx)
  const g = s.gradient(0, 0, 10, 0, [
    [0, '#000'],
    [1, '#fff'],
  ])
  assert.ok(g)
  assert.deepEqual(calls[0], ['createLinearGradient', 0, 0, 10, 0])
  assert.deepEqual(calls[1], ['addColorStop', 0, '#000'])
  assert.deepEqual(calls[2], ['addColorStop', 1, '#fff'])
  assert.throws(() => s.gradient(0, 0, 1, 1, 'nope'), TypeError)
})

test('validates points, style width, circle radius, mask draw', () => {
  const s = createShapes(makeCtx([]))
  assert.throws(() => s.line([[0, 0]], {stroke: '#0'}), RangeError)
  assert.throws(() => s.line([[0, NaN], [1, 1]], {stroke: '#0'}), TypeError)
  assert.throws(() => s.polygon([[0, 0], [1, 0]], {fill: '#0'}), RangeError)
  assert.throws(() => s.circle(0, 0, -1, {fill: '#0'}), RangeError)
  assert.throws(() => s.circle(0, Infinity, 1, {fill: '#0'}), TypeError)
  assert.throws(
    () =>
      s.line(
        [
          [0, 0],
          [1, 1],
        ],
        {stroke: '#0', width: NaN},
      ),
    TypeError,
  )
  assert.throws(
    () =>
      s.mask(
        [
          [0, 0],
          [1, 0],
          [0, 1],
        ],
        null,
      ),
    TypeError,
  )
})

test('orderSprites stable-sorts by layer, z, y+pivotY and copies', () => {
  const a = {id: 'a', layer: 1, z: 0, y: 10, pivotY: 0}
  const b = {id: 'b', layer: 0, z: 2, y: 0, pivotY: 0}
  const c = {id: 'c', layer: 1, z: 0, y: 5, pivotY: 6}
  const d = {id: 'd', layer: 1, z: 0, y: 10, pivotY: 0}
  const src = [a, b, c, d]
  const out = orderSprites(src)
  assert.notEqual(out, src)
  assert.deepEqual(
    out.map(s => s.id),
    ['b', 'a', 'd', 'c'],
  )
  assert.deepEqual(
    src.map(s => s.id),
    ['a', 'b', 'c', 'd'],
  )

  assert.throws(() => orderSprites(null), TypeError)
  assert.throws(() => orderSprites([{layer: NaN}]), TypeError)
  assert.throws(() => orderSprites([{y: Infinity}]), TypeError)
  assert.throws(() => orderSprites([null]), TypeError)
})
