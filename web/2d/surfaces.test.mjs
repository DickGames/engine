import test from 'node:test'
import assert from 'node:assert/strict'
import {createSurface, drawView} from './surfaces.mjs'

function makeCtx(calls, label = 'ctx') {
  const state = {
    filter: 'none',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
  }
  return {
    label,
    save() {
      calls.push([label, 'save'])
    },
    restore() {
      calls.push([label, 'restore'])
    },
    setTransform(...a) {
      calls.push([label, 'setTransform', ...a])
    },
    clearRect(...a) {
      calls.push([label, 'clearRect', ...a])
    },
    beginPath() {
      calls.push([label, 'beginPath'])
    },
    rect(...a) {
      calls.push([label, 'rect', ...a])
    },
    clip() {
      calls.push([label, 'clip'])
    },
    translate(...a) {
      calls.push([label, 'translate', ...a])
    },
    drawImage(...a) {
      calls.push([label, 'drawImage', a[0]?.id ?? a[0], ...a.slice(1)])
    },
    get filter() {
      return state.filter
    },
    set filter(v) {
      state.filter = v
      calls.push([label, 'filter', v])
    },
    get globalAlpha() {
      return state.globalAlpha
    },
    set globalAlpha(v) {
      state.globalAlpha = v
      calls.push([label, 'globalAlpha', v])
    },
    get globalCompositeOperation() {
      return state.globalCompositeOperation
    },
    set globalCompositeOperation(v) {
      state.globalCompositeOperation = v
      calls.push([label, 'blend', v])
    },
  }
}

function makeFactory(calls, canvases) {
  let n = 0
  return (w, h) => {
    const id = 'c' + n++
    const ctx = makeCtx(calls, id)
    const canvas = {
      id,
      width: w,
      height: h,
      getContext(type) {
        calls.push([id, 'getContext', type])
        assert.equal(type, '2d')
        return ctx
      },
    }
    canvases.push(canvas)
    return canvas
  }
}

test('createSurface uses injected create and defaults document.createElement', () => {
  const calls = []
  const canvases = []
  const create = makeFactory(calls, canvases)
  const s = createSurface({width: 16, height: 8, create})
  assert.equal(canvases.length, 2)
  assert.equal(canvases[0].width, 16)
  assert.equal(canvases[0].height, 8)
  assert.equal(s.image, canvases[0])

  const prev = globalThis.document
  const made = []
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas')
      const c = makeFactory(made, [])(32, 24)
      return c
    },
  }
  try {
    const d = createSurface({width: 32, height: 24})
    assert.ok(d.image)
    assert.equal(d.image.width, 32)
  } finally {
    if (prev === undefined) delete globalThis.document
    else globalThis.document = prev
  }
})

test('pass draws to scratch with previous canvas; filter blend opacity; restores on error', () => {
  const calls = []
  const canvases = []
  const s = createSurface({width: 10, height: 6, create: makeFactory(calls, canvases)})
  const front0 = s.image

  let seenPrev = null
  let seenCtx = null
  s.pass(
    (ctx, prev) => {
      seenCtx = ctx
      seenPrev = prev
      ctx.drawImage(prev, 0, 0)
    },
    {filter: 'blur(2px)', blend: 'lighter', opacity: 0.5},
  )

  const scratch0 = canvases[1]
  assert.equal(seenPrev, front0)
  assert.notEqual(s.image, front0)
  assert.equal(seenCtx.label, scratch0.id)
  assert.notEqual(seenCtx.label, front0.id)
  assert.ok(calls.some(c => c[0] === scratch0.id && c[1] === 'filter' && c[2] === 'blur(2px)'))
  assert.ok(calls.some(c => c[0] === scratch0.id && c[1] === 'blend' && c[2] === 'lighter'))
  assert.ok(calls.some(c => c[0] === scratch0.id && c[1] === 'globalAlpha' && c[2] === 0.5))
  assert.ok(calls.some(c => c[0] === scratch0.id && c[1] === 'save'))
  assert.ok(calls.some(c => c[0] === scratch0.id && c[1] === 'restore'))

  const mid = s.image
  s.pass((ctx, prev) => {
    assert.equal(prev, mid)
    assert.equal(ctx.label, front0.id)
    assert.notEqual(ctx.label, mid.id)
    ctx.drawImage(prev, 1, 1)
  })
  assert.equal(s.image, front0)

  const active = s.image
  const scratch = canvases.find(c => c !== active)
  assert.ok(scratch)
  assert.notEqual(scratch.id, active.id)
  const before = calls.filter(c => c[0] === scratch.id && c[1] === 'restore').length
  assert.throws(
    () =>
      s.pass(() => {
        throw new Error('boom')
      }),
    /boom/,
  )
  const after = calls.filter(c => c[0] === scratch.id && c[1] === 'restore').length
  assert.equal(after, before + 1)
  assert.equal(s.image, active)
})

test('resize present dispose and drawView clip+translate with restore on error', () => {
  const calls = []
  const canvases = []
  const s = createSurface({width: 4, height: 4, create: makeFactory(calls, canvases)})
  s.resize(20, 12)
  assert.equal(s.image.width, 20)
  assert.equal(s.image.height, 12)

  const out = []
  const viewCtx = makeCtx(out, 'view')
  s.present(viewCtx, {x: 2, y: 3, width: 8, height: 5})
  assert.ok(
    out.some(
      c =>
        c[0] === 'view' &&
        c[1] === 'drawImage' &&
        c[2] === s.image.id &&
        c[3] === 2 &&
        c[4] === 3 &&
        c[5] === 8 &&
        c[6] === 5,
    ),
  )

  const clipCalls = []
  const ctx = makeCtx(clipCalls, 'v')
  let local = false
  drawView(ctx, {x: 5, y: 7, width: 30, height: 10}, c => {
    local = true
    assert.equal(c, ctx)
  })
  assert.equal(local, true)
  assert.deepEqual(
    clipCalls.filter(c => ['save', 'rect', 'clip', 'translate', 'restore'].includes(c[1])),
    [
      ['v', 'save'],
      ['v', 'rect', 5, 7, 30, 10],
      ['v', 'clip'],
      ['v', 'translate', 5, 7],
      ['v', 'restore'],
    ],
  )

  assert.throws(
    () =>
      drawView(ctx, [1, 2, 3, 4], () => {
        throw new Error('view fail')
      }),
    /view fail/,
  )
  assert.ok(clipCalls.filter(c => c[1] === 'restore').length >= 2)

  s.dispose()
  assert.throws(() => s.pass(() => {}), /disposed/)
  assert.throws(() => s.present(viewCtx, {x: 0, y: 0, width: 1, height: 1}), /disposed/)
})
