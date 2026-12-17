import test from 'node:test'
import assert from 'node:assert/strict'
import {
  heightfieldToNormals,
  normalLight,
  colorMatrix,
} from './normal-light.mjs'

const IDENTITY = Float32Array.of(
  1, 0, 0, 0, 0,
  0, 1, 0, 0, 0,
  0, 0, 1, 0, 0,
  0, 0, 0, 1, 0,
)

test('heightfieldToNormals flat field is unit +Z', () => {
  const heights = new Float32Array(9).fill(0.5)
  const n = heightfieldToNormals(heights, 3, 3)
  assert.equal(n.length, 36)
  assert.equal(n[0], 128)
  assert.equal(n[1], 128)
  assert.equal(n[2], 255)
  assert.equal(n[3], 255)
})

test('heightfieldToNormals slope tilts X; reuses out', () => {
  const heights = Float32Array.of(0, 1, 2, 0, 1, 2, 0, 1, 2)
  const out = new Uint8ClampedArray(36)
  const n = heightfieldToNormals(heights, 3, 3, {strength: 1, out})
  assert.equal(n, out)
  // Rising to +X → normal faces −X. Center: normalize(-2,0,1) → (13,128,185).
  assert.ok(n[4 * 4] < 120, 'center R leans left')
  assert.ok(Math.abs(n[4 * 4 + 1] - 128) < 8, 'center G near flat')
  assert.equal(n[4 * 4 + 2], 185)
})

test('heightfieldToNormals validates sizes', () => {
  assert.throws(() => heightfieldToNormals(null, 1, 1), TypeError)
  assert.throws(() => heightfieldToNormals(new Float32Array(2), 2, 2), RangeError)
  assert.throws(() => heightfieldToNormals(new Float32Array(1), 0, 1), RangeError)
  assert.throws(
    () => heightfieldToNormals(new Float32Array(1), 1, 1, {strength: NaN}),
    TypeError,
  )
  assert.throws(
    () => heightfieldToNormals(new Float32Array(1), 1, 1, {out: new Uint8Array(3)}),
    RangeError,
  )
})

test('normalLight brightens toward light, keeps alpha, reuses out', () => {
  const w = 3
  const h = 3
  const color = new Uint8ClampedArray(w * h * 4)
  for (let i = 0; i < w * h; i++) {
    color[i * 4] = 200
    color[i * 4 + 1] = 200
    color[i * 4 + 2] = 200
    color[i * 4 + 3] = 180
  }
  const normals = heightfieldToNormals(new Float32Array(w * h).fill(0), w, h)
  const out = new Uint8Array(color.length)
  // z=8 → plane dists ≈8–9; radius must exceed that or attenuation is 0 everywhere.
  const lit = normalLight(color, normals, w, h, {
    x: 2,
    y: 1,
    z: 8,
    radius: 20,
    intensity: 1.2,
    ambient: 0.1,
    color: [1, 0.5, 0.25],
  }, {out})
  assert.equal(lit, out)
  const near = 2 * 4
  const far = 0
  assert.ok(lit[near] > lit[far], 'closer pixel brighter in R')
  assert.ok(lit[near + 1] >= lit[far + 1])
  assert.equal(lit[near + 3], 180)
  assert.equal(lit[far + 3], 180)
})

test('normalLight rejects bad inputs', () => {
  const rgba = new Uint8Array(4).fill(128)
  rgba[3] = 255
  const n = heightfieldToNormals(Float32Array.of(0), 1, 1)
  assert.throws(() => normalLight([], n, 1, 1, {x: 0, y: 0}), TypeError)
  assert.throws(() => normalLight(rgba, n, 1, 1, null), TypeError)
  assert.throws(() => normalLight(rgba, n, 1, 1, {x: 0, y: Infinity}), TypeError)
  assert.throws(
    () => normalLight(rgba, n, 1, 1, {x: 0, y: 0, radius: -1}),
    RangeError,
  )
})

test('colorMatrix identity and grayscale; in-place ok', () => {
  const rgba = Uint8ClampedArray.of(40, 80, 120, 200, 10, 20, 30, 255)
  const same = colorMatrix(rgba, 2, 1, IDENTITY, {out: rgba})
  assert.equal(same, rgba)
  assert.deepEqual([...rgba], [40, 80, 120, 200, 10, 20, 30, 255])

  const gray = [
    0.2126, 0.7152, 0.0722, 0, 0,
    0.2126, 0.7152, 0.0722, 0, 0,
    0.2126, 0.7152, 0.0722, 0, 0,
    0, 0, 0, 1, 0,
  ]
  const src = Uint8Array.of(255, 0, 0, 255)
  const out = colorMatrix(src, 1, 1, gray)
  assert.equal(out[0], out[1])
  assert.equal(out[1], out[2])
  assert.ok(out[0] > 40 && out[0] < 70)
  assert.equal(out[3], 255)
})

test('colorMatrix validates matrix', () => {
  const rgba = new Uint8Array(4)
  assert.throws(() => colorMatrix(rgba, 1, 1, null), TypeError)
  assert.throws(() => colorMatrix(rgba, 1, 1, new Float32Array(19)), RangeError)
  assert.throws(() => colorMatrix(rgba, 1, 1, [...IDENTITY.slice(0, 19), NaN]), TypeError)
})
