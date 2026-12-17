import test from 'node:test'
import assert from 'node:assert/strict'
import {createPaint} from './paint.mjs'

function makeImageData(w, h, fill = [255, 128, 64, 255]) {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fill[0]
    data[i + 1] = fill[1]
    data[i + 2] = fill[2]
    data[i + 3] = fill[3]
  }
  return {width: w, height: h, data}
}

function makeCtx(calls, extras = {}) {
  const state = {
    imageSmoothingEnabled: true,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
  }
  return {
    ...state,
    setTransform(...args) {
      calls.push(['setTransform', ...args])
    },
    clearRect(...args) {
      calls.push(['clearRect', ...args])
    },
    drawImage(...args) {
      calls.push(['drawImage', ...args])
    },
    save() {
      calls.push(['save'])
    },
    restore() {
      calls.push(['restore'])
    },
    beginPath() {
      calls.push(['beginPath'])
    },
    rect(...args) {
      calls.push(['rect', ...args])
    },
    clip() {
      calls.push(['clip'])
    },
    translate(...args) {
      calls.push(['translate', ...args])
    },
    rotate(...args) {
      calls.push(['rotate', ...args])
    },
    scale(...args) {
      calls.push(['scale', ...args])
    },
    getImageData(x, y, w, h) {
      calls.push(['getImageData', x, y, w, h])
      return makeImageData(w, h)
    },
    putImageData(img, x, y) {
      calls.push(['putImageData', img.width, img.height, x, y, [...img.data.slice(0, 4)]])
    },
    isContextLost() {
      return false
    },
    ...extras,
    get imageSmoothingEnabled() {
      return state.imageSmoothingEnabled
    },
    set imageSmoothingEnabled(v) {
      state.imageSmoothingEnabled = v
      calls.push(['imageSmoothingEnabled', v])
    },
    get globalAlpha() {
      return state.globalAlpha
    },
    set globalAlpha(v) {
      state.globalAlpha = v
      calls.push(['globalAlpha', v])
    },
    get globalCompositeOperation() {
      return state.globalCompositeOperation
    },
    set globalCompositeOperation(v) {
      state.globalCompositeOperation = v
      calls.push(['globalCompositeOperation', v])
    },
  }
}

function installOffscreen(calls) {
  const prev = globalThis.OffscreenCanvas
  class FakeOffscreen {
    constructor(w, h) {
      this.width = w
      this.height = h
      this._ctx = makeCtx(calls)
    }
    getContext() {
      return this._ctx
    }
  }
  globalThis.OffscreenCanvas = FakeOffscreen
  return () => {
    if (prev === undefined) delete globalThis.OffscreenCanvas
    else globalThis.OffscreenCanvas = prev
  }
}

function makeCanvas(calls, {width = 64, height = 32, ctxExtras = {}} = {}) {
  const listeners = new Map()
  const ctx = makeCtx(calls, ctxExtras)
  return {
    width,
    height,
    getContext(type, opts) {
      calls.push(['getContext', type, opts])
      assert.equal(type, '2d')
      return ctx
    },
    addEventListener(type, fn) {
      listeners.set(type, fn)
      calls.push(['addEventListener', type])
    },
    removeEventListener(type, fn) {
      if (listeners.get(type) === fn) listeners.delete(type)
      calls.push(['removeEventListener', type])
    },
    _emit(type, event) {
      listeners.get(type)?.(event)
    },
  }
}

function makePage(w = 100, h = 50) {
  return {width: w, height: h}
}

function frameOf(sprites, batches) {
  const data = new Float32Array(sprites.length * 16)
  for (let i = 0; i < sprites.length; i++) data.set(sprites[i], i * 16)
  return {version: 1, data, count: sprites.length, batches}
}

const WHITE = [0, 0, 8, 8, 0, 0, 0.1, 0.2, 1, 0, 0, 0, 1, 1, 1, 0]

test('createPaint draws nearest source-over sprites and clears transparently', () => {
  const calls = []
  const restore = installOffscreen(calls)
  try {
    const page = makePage()
    const canvas = makeCanvas(calls)
    const paint = createPaint(canvas, [page])
    const sprite = [2, 4, 8, 16, 0.1, 0.2, 0.3, 0.4, 0.75, 0, 0, 0, 1, 1, 1, 0]
    paint.draw(
      frameOf([sprite], [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}]),
    )
    assert.ok(calls.some(c => c[0] === 'clearRect' && c[1] === 0 && c[2] === 0 && c[3] === 64 && c[4] === 32))
    const draw = calls.find(
      c => c[0] === 'drawImage' && c[1] === page,
    )
    assert.ok(draw)
    assert.deepEqual(draw.slice(2, 6), [
      Math.fround(0.1) * 100,
      Math.fround(0.2) * 50,
      Math.fround(0.3) * 100,
      Math.fround(0.4) * 50,
    ])
    assert.deepEqual(draw.slice(6), [-0, -0, 8, 16])
    assert.ok(calls.some(c => c[0] === 'globalAlpha' && c[1] === Math.fround(0.75)))
    assert.ok(calls.some(c => c[0] === 'translate' && c[1] === 2 && c[2] === 4))
    paint.dispose()
    assert.throws(() => paint.draw(frameOf([], [])), /disposed/)
  } finally {
    restore()
  }
})

test('createPaint applies exact RGB multiply through cached getImageData', () => {
  const calls = []
  const restore = installOffscreen(calls)
  try {
    const page = makePage(10, 10)
    const canvas = makeCanvas(calls)
    const paint = createPaint(canvas, [page])
    const sprite = [0, 0, 4, 4, 0, 0, 0.4, 0.4, 1, 0, 0, 0, 0.5, 0.25, 1, 0]
    paint.draw(
      frameOf([sprite], [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}]),
    )
    assert.ok(calls.some(c => c[0] === 'getImageData'))
    const put = calls.find(c => c[0] === 'putImageData')
    assert.ok(put)
    // fill [255,128,64,255] * (0.5,0.25,1) with Uint8ClampedArray store
    assert.deepEqual(put[5], [128, 32, 64, 255])
    const tintedDraw = calls.filter(c => c[0] === 'drawImage' && c[1] !== page)
    assert.ok(tintedDraw.length >= 1)
    // second draw hits cache (no new getImageData for same key beyond first tint build)
    const before = calls.filter(c => c[0] === 'getImageData').length
    paint.draw(
      frameOf([sprite], [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}]),
    )
    assert.equal(calls.filter(c => c[0] === 'getImageData').length, before)
  } finally {
    restore()
  }
})

test('createPaint clips, filters, rotates around pivot, and flips negative UVs', () => {
  const calls = []
  const restore = installOffscreen(calls)
  try {
    const page = makePage(100, 100)
    const canvas = makeCanvas(calls)
    const paint = createPaint(canvas, [page])
    // flipX packed: u=0.5, uw=-0.25 → source at 0.25..0.5
    const sprite = [
      10,
      20,
      8,
      6,
      0.5,
      0.25,
      -0.25,
      0.25,
      1,
      0.5,
      0.5,
      Math.PI / 2,
      1,
      1,
      1,
      0,
    ]
    paint.draw(
      frameOf(
        [sprite],
        [{start: 0, count: 1, page: 0, filter: 'linear', clip: [1, 2, 30, 40]}],
      ),
    )
    assert.ok(calls.some(c => c[0] === 'rect' && c[1] === 1 && c[2] === 2 && c[3] === 30 && c[4] === 40))
    assert.ok(calls.some(c => c[0] === 'clip'))
    assert.ok(calls.some(c => c[0] === 'imageSmoothingEnabled' && c[1] === true))
    assert.ok(calls.some(c => c[0] === 'rotate' && c[1] === Math.fround(Math.PI / 2)))
    assert.ok(calls.some(c => c[0] === 'scale' && c[1] === -1 && c[2] === 1))
    assert.ok(calls.some(c => c[0] === 'translate' && c[1] === 10 + 4 && c[2] === 20 + 3))
    const draw = calls.find(c => c[0] === 'drawImage' && c[1] === page)
    assert.ok(draw)
    assert.deepEqual(draw.slice(2, 6).map(v => Math.fround(v)), [
      Math.fround(0.25 * 100),
      Math.fround(0.25 * 100),
      Math.fround(0.25 * 100),
      Math.fround(0.25 * 100),
    ])
  } finally {
    restore()
  }
})

test('createPaint validates frames, pages, replace, resize skip, and loss recovery', () => {
  const calls = []
  const restore = installOffscreen(calls)
  try {
    const page0 = makePage()
    const page1 = makePage(20, 20)
    const canvas = makeCanvas(calls)
    assert.throws(() => createPaint({}, [page0]), TypeError)
    assert.throws(() => createPaint(canvas, []), TypeError)
    assert.throws(() => createPaint(canvas, [{width: 0, height: 1}]), RangeError)

    const paint = createPaint(canvas, [page0, page1])
    assert.equal(paint.lost, false)

    assert.throws(
      () => paint.draw({version: 2, data: new Float32Array(16), count: 1, batches: []}),
      RangeError,
    )
    assert.throws(
      () =>
        paint.draw({
          version: 1,
          data: new Float32Array(16),
          count: 1,
          batches: [{start: 0, count: 1, page: 2, filter: 'nearest', clip: null}],
        }),
      /page/,
    )
    assert.throws(
      () =>
        paint.draw({
          version: 1,
          data: new Float32Array(32),
          count: 2,
          batches: [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}],
        }),
      /cover/,
    )
    assert.throws(
      () =>
        paint.draw({
          version: 1,
          data: new Float32Array(16),
          count: 1,
          batches: [{start: 0, count: 1, page: 0, filter: 'cubic', clip: null}],
        }),
      /filter/,
    )

    paint.draw(frameOf([], []))
    assert.ok(calls.some(c => c[0] === 'clearRect'))

    canvas.width = 0
    calls.length = 0
    paint.draw(frameOf([WHITE], [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}]))
    assert.equal(calls.length, 0)
    canvas.width = 64

    const next = makePage(40, 40)
    paint.replace(0, next)
    assert.throws(() => paint.replace(3, next), RangeError)
    paint.draw(
      frameOf(
        [[0, 0, 2, 2, 0, 0, 1, 1, 1, 0, 0, 0, 1, 1, 1, 0]],
        [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}],
      ),
    )
    assert.ok(calls.some(c => c[0] === 'drawImage' && c[1] === next))

    canvas._emit('contextlost', {preventDefault() {}})
    assert.equal(paint.lost, true)
    calls.length = 0
    paint.draw(frameOf([WHITE], [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}]))
    assert.equal(calls.length, 0)
    canvas._emit('contextrestored')
    assert.equal(paint.lost, false)

    paint.dispose()
    paint.dispose()
    assert.ok(calls.some(c => c[0] === 'removeEventListener' && c[1] === 'contextlost'))
  } finally {
    restore()
  }
})

test('createPaint skips zero opacity and limits tint cache growth', () => {
  const calls = []
  const restore = installOffscreen(calls)
  try {
    const page = makePage(64, 64)
    const canvas = makeCanvas(calls)
    const paint = createPaint(canvas, [page])
    paint.draw(
      frameOf(
        [[0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1, 0]],
        [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}],
      ),
    )
    assert.equal(calls.filter(c => c[0] === 'drawImage').length, 0)

    // 70 distinct tints → cache capped at 64 (evicts oldest)
    const sprites = []
    const batches = [{start: 0, count: 70, page: 0, filter: 'nearest', clip: null}]
    for (let i = 0; i < 70; i++) {
      const t = (i + 1) / 255
      sprites.push([0, 0, 2, 2, 0, 0, 2 / 64, 2 / 64, 1, 0, 0, 0, t, 1, 1, 0])
    }
    paint.draw(frameOf(sprites, batches))
    const gets = calls.filter(c => c[0] === 'getImageData').length
    assert.equal(gets, 70)
    // drawing the oldest tint again should miss and recreate
    const before = gets
    const old = sprites[0]
    paint.draw(
      frameOf([old], [{start: 0, count: 1, page: 0, filter: 'nearest', clip: null}]),
    )
    assert.equal(calls.filter(c => c[0] === 'getImageData').length, before + 1)
  } finally {
    restore()
  }
})
