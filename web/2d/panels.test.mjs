import test from 'node:test'
import assert from 'node:assert/strict'
import {createFrame} from './frame.mjs'
import {nineSlice, wrapText, drawText} from './panels.mjs'

function spriteAt(frame, i) {
  return [...frame.data.subarray(i * 16, i * 16 + 16)]
}

test('nineSlice emits nine patches with matching UV and dest edges', () => {
  const frame = createFrame(16)
  nineSlice(
    frame,
    {x: 10, y: 20, w: 100, h: 80},
    {u: 0, v: 0, uw: 40, vh: 40},
    {left: 8, right: 12, top: 4, bottom: 6},
  )
  assert.equal(frame.count, 9)
  // TL
  assert.deepEqual(spriteAt(frame, 0).slice(0, 8).map(Math.fround), [
    10, 20, 8, 4, 0, 0, 8, 4,
  ].map(Math.fround))
  // top mid
  assert.deepEqual(spriteAt(frame, 1).slice(0, 8).map(Math.fround), [
    18, 20, 80, 4, 8, 0, 20, 4,
  ].map(Math.fround))
  // center
  assert.deepEqual(spriteAt(frame, 4).slice(0, 8).map(Math.fround), [
    18, 24, 80, 70, 8, 4, 20, 30,
  ].map(Math.fround))
  // BR
  assert.deepEqual(spriteAt(frame, 8).slice(0, 8).map(Math.fround), [
    98, 94, 12, 6, 28, 34, 12, 6,
  ].map(Math.fround))
})

test('nineSlice fits opposing borders when dest is too small', () => {
  const frame = createFrame(16)
  // left+right=40 > w=20 → scale 0.5 → dl=dr=10, midW=0 (center column skipped)
  nineSlice(
    frame,
    [0, 0, 20, 100],
    [0, 0, 40, 40],
    {left: 20, right: 20, top: 10, bottom: 10},
  )
  assert.equal(frame.count, 6)
  const cols = []
  for (let i = 0; i < frame.count; i++) {
    const s = spriteAt(frame, i)
    cols.push([Math.fround(s[0]), Math.fround(s[2])])
  }
  assert.deepEqual(
    cols,
    [
      [0, 10],
      [10, 10],
      [0, 10],
      [10, 10],
      [0, 10],
      [10, 10],
    ].map(p => p.map(Math.fround)),
  )
  // UV borders remain unscaled
  assert.equal(Math.fround(spriteAt(frame, 0)[6]), Math.fround(20))
  assert.equal(Math.fround(spriteAt(frame, 1)[6]), Math.fround(20))
})

test('nineSlice passes sprite opts and skips zero UV mid strips', () => {
  const frame = createFrame(16)
  nineSlice(
    frame,
    {x: 0, y: 0, w: 40, h: 40},
    {u: 0.1, v: 0.2, uw: 0.5, vh: 0.5},
    {left: 0.25, right: 0.25, top: 0.25, bottom: 0.25},
    {page: 2, filter: 'linear', opacity: 0.5, r: 0.25, g: 0.5, b: 0.75},
  )
  // uMid=vMid=0 → only four corners
  assert.equal(frame.count, 4)
  assert.equal(frame.batches[0].page, 2)
  assert.equal(frame.batches[0].filter, 'linear')
  assert.equal(Math.fround(spriteAt(frame, 0)[8]), Math.fround(0.5))
  assert.deepEqual(
    spriteAt(frame, 0).slice(12, 15).map(Math.fround),
    [0.25, 0.5, 0.75].map(Math.fround),
  )
})

test('nineSlice validates inputs', () => {
  const frame = createFrame(4)
  assert.throws(
    () =>
      nineSlice(
        {},
        {x: 0, y: 0, w: 1, h: 1},
        {u: 0, v: 0, uw: 1, vh: 1},
        {left: 0, right: 0, top: 0, bottom: 0},
      ),
    TypeError,
  )
  assert.throws(
    () =>
      nineSlice(frame, {x: 0, y: 0, w: 10, h: 10}, {u: 0, v: 0, uw: 1, vh: 1}, {
        left: 0.6,
        right: 0.6,
        top: 0,
        bottom: 0,
      }),
    RangeError,
  )
  assert.throws(
    () =>
      nineSlice(
        frame,
        {x: 0, y: 0, w: 1, h: 1},
        {u: 0, v: 0, uw: 1, vh: 1},
        {left: -1, right: 0, top: 0, bottom: 0},
      ),
    RangeError,
  )
})

function monoCtx(charW = 10) {
  return {
    font: '16px monospace',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    fills: [],
    measureText(s) {
      return {width: String(s).length * charW}
    },
    fillText(s, x, y) {
      this.fills.push([s, x, y])
    },
  }
}

test('wrapText wraps on width and preserves explicit newlines', () => {
  const ctx = monoCtx(10)
  assert.deepEqual(wrapText(ctx, 'aa bb cc', 20), ['aa', 'bb', 'cc'])
  assert.deepEqual(wrapText(ctx, 'hello\nworld', 100), ['hello', 'world'])
  assert.deepEqual(wrapText(w => w.length * 10, 'abcd', 20), ['ab', 'cd'])
  assert.deepEqual(wrapText(ctx, '', 50), [''])
  assert.throws(() => wrapText(ctx, 'x', -1), RangeError)
})

test('drawText aligns wrapped lines in a box', () => {
  const ctx = monoCtx(10)
  const lines = drawText(ctx, 'aa bb', {x: 100, y: 50, w: 20, h: 40}, {
    align: 'right',
    valign: 'top',
    lineHeight: 12,
  })
  assert.deepEqual(lines, ['aa', 'bb'])
  assert.deepEqual(ctx.fills, [
    ['aa', 100, 50],
    ['bb', 100, 62],
  ])

  ctx.fills = []
  drawText(ctx, 'aa', {x: 0, y: 0, w: 40, h: 30}, {
    align: 'center',
    valign: 'middle',
    lineHeight: 10,
  })
  assert.deepEqual(ctx.fills[0], ['aa', 10, 10])

  ctx.fills = []
  drawText(ctx, 'aa', {x: 0, y: 0, w: 40, h: 30}, {
    align: 'left',
    valign: 'bottom',
    lineHeight: 10,
  })
  assert.deepEqual(ctx.fills[0], ['aa', 0, 20])
})
