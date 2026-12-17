import test from 'node:test'
import assert from 'node:assert/strict'
import {visibility, createLights} from './lights.mjs'

test('visibility free disk reaches radius with no segments', () => {
  const poly = visibility(0, 0, 10, [])
  assert.ok(poly.length >= 3)
  for (const [x, y] of poly) {
    assert.ok(Math.abs(Math.hypot(x, y) - 10) < 1e-6)
  }
})

test('visibility polygon blocked behind a wall vs free opposite side', () => {
  // Finite wall must span past |x|<0.2 so forward probes (incl. endpoint ±eps) hit.
  const wall = [[-4, 5, 4, 5]]
  const blocked = visibility(0, 0, 10, wall)
  const forward = blocked.filter(p => Math.abs(p[0]) < 0.2 && p[1] > 0)
  assert.ok(forward.length >= 1)
  assert.ok(Math.max(...forward.map(p => p[1])) < 5.1, 'wall clips forward rays')
  const rear = blocked.filter(p => Math.abs(p[0]) < 0.5 && p[1] < 0)
  assert.ok(rear.length >= 1)
  assert.ok(Math.min(...rear.map(p => p[1])) < -9.5, 'rear stays free to radius')

  const free = visibility(0, 0, 10, [])
  const freeForward = free.filter(p => Math.abs(p[0]) < 0.5 && p[1] > 0)
  assert.ok(Math.max(...freeForward.map(p => p[1])) > 9.5)
})

test('visibility directly behind wall vs clear and wall off-axis', () => {
  const wall = [[-3, 4, 3, 4]]
  const behind = visibility(0, 0, 10, wall)
  const onAxis = behind.filter(p => Math.abs(p[0]) < 0.05 && p[1] > 0)
  assert.ok(onAxis.length >= 1)
  assert.ok(Math.max(...onAxis.map(p => p[1])) < 4.1, 'directly behind wall is clipped')

  const clear = visibility(0, 0, 10, [])
  const clearOnAxis = clear.filter(p => Math.abs(p[0]) < 0.05 && p[1] > 0)
  assert.ok(clearOnAxis.length >= 1)
  assert.ok(Math.max(...clearOnAxis.map(p => p[1])) > 9.5, 'clear forward reaches radius')

  // Segment endpoints (5,2)-(8,2) lie off +Y; forward axis must stay open.
  const offAxis = [[5, 2, 8, 2]]
  const skewed = visibility(0, 0, 10, offAxis)
  const forward = skewed.filter(p => Math.abs(p[0]) < 0.2 && p[1] > 0)
  assert.ok(forward.length >= 1)
  assert.ok(Math.max(...forward.map(p => p[1])) > 9.5, 'off-axis wall leaves forward clear')
  const onWall = skewed.filter(
    p => p[0] >= 4.95 && p[0] <= 8.05 && Math.abs(p[1] - 2) < 0.15,
  )
  assert.ok(onWall.length >= 1, 'off-axis wall still casts shadow')
})

test('createLights composites darkness, cuts glow, resizes, disposes', () => {
  const scratchCalls = []
  const prev = globalThis.OffscreenCanvas
  class FakeOffscreen {
    constructor(w, h) {
      this.width = w
      this.height = h
      this._ctx = {
        setTransform() {},
        clearRect(...a) {
          scratchCalls.push(['clearRect', ...a])
        },
        fillRect(...a) {
          scratchCalls.push(['fillRect', ...a])
        },
        save() {
          scratchCalls.push(['save'])
        },
        restore() {
          scratchCalls.push(['restore'])
        },
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        rect() {},
        clip() {
          scratchCalls.push(['clip'])
        },
        createRadialGradient(...a) {
          scratchCalls.push(['createRadialGradient', ...a])
          return {addColorStop() {}}
        },
        drawImage() {},
        set globalCompositeOperation(v) {
          scratchCalls.push(['op', v])
        },
        get globalCompositeOperation() {
          return 'source-over'
        },
        set globalAlpha(v) {},
        get globalAlpha() {
          return 1
        },
        set fillStyle(v) {
          scratchCalls.push(['fillStyle', v])
        },
        get fillStyle() {
          return ''
        },
      }
    }
    getContext() {
      return this._ctx
    }
  }
  globalThis.OffscreenCanvas = FakeOffscreen

  try {
    const host = {width: 40, height: 30}
    const lights = createLights(host)
    const draws = []
    const ctx = {
      drawImage(img, x, y) {
        draws.push([img.width, img.height, x, y])
      },
    }
    lights.draw(ctx, {
      darkness: 0.7,
      lights: [{x: 10, y: 10, radius: 8, intensity: 1}],
      segments: [[0, 14, 20, 14]],
    })
    assert.deepEqual(draws[0], [40, 30, 0, 0])
    assert.ok(scratchCalls.some(c => c[0] === 'fillStyle' && String(c[1]).includes('0.7')))
    assert.ok(scratchCalls.some(c => c[0] === 'op' && c[1] === 'destination-out'))
    assert.ok(scratchCalls.some(c => c[0] === 'clip'))

    host.width = 50
    host.height = 40
    lights.draw(ctx, {darkness: 0.5, lights: [], segments: []})
    assert.deepEqual(draws[1], [50, 40, 0, 0])

    lights.dispose()
    assert.throws(() => lights.draw(ctx, {}), /disposed/)
  } finally {
    if (prev === undefined) delete globalThis.OffscreenCanvas
    else globalThis.OffscreenCanvas = prev
  }
})
