import test from 'node:test'
import assert from 'node:assert/strict'
import {stepParticles} from './particle-step.mjs'

const f32 = Math.fround

function fract(x) {
  return f32(x - Math.floor(x))
}

test('rejects bad data and dt', () => {
  assert.throws(() => stepParticles([], 0), TypeError)
  assert.throws(() => stepParticles(new Float32Array(3), 0), RangeError)
  assert.throws(() => stepParticles(new Float32Array(4), NaN), TypeError)
  assert.throws(() => stepParticles(new Float32Array(4), Infinity), TypeError)
  assert.throws(() => stepParticles(new Float32Array(4), '0'), TypeError)
})

test('empty buffer is a no-op; returns same reference', () => {
  const data = new Float32Array(0)
  assert.equal(stepParticles(data, 1), data)
})

test('integrates and wraps past 1 into [0,1)', () => {
  const data = new Float32Array([0.75, 0.1, 0.5, 0])
  stepParticles(data, 1)
  assert.equal(data[0], fract(f32(0.75 + f32(1 * 0.5))))
  assert.equal(data[1], f32(0.1))
  assert.equal(data[2], f32(0.5))
  assert.equal(data[3], f32(0))
  assert.ok(data[0] >= 0 && data[0] < 1)
})

test('negative velocity wraps with WGSL fract (not JS %)', () => {
  const data = new Float32Array([0.1, 0.2, -0.4, -1.5])
  stepParticles(data, 1)
  assert.equal(data[0], fract(f32(0.1 + f32(1 * -0.4))))
  assert.equal(data[1], fract(f32(0.2 + f32(1 * -1.5))))
  assert.ok(data[0] >= 0 && data[0] < 1)
  assert.ok(data[1] >= 0 && data[1] < 1)
  // JS remainder would be negative here; WGSL fract is not.
  assert.notEqual(data[0], f32(0.1 + -0.4) % 1)
})

test('already-negative positions normalize via fract', () => {
  const data = new Float32Array([-0.25, -1.75, 0, 0])
  stepParticles(data, 0)
  assert.equal(data[0], fract(f32(-0.25)))
  assert.equal(data[1], fract(f32(-1.75)))
  assert.equal(data[0], f32(0.75))
  assert.equal(data[1], f32(0.25))
})

test('integer boundary lands on 0; multi-particle; velocity untouched', () => {
  const data = new Float32Array([
    0.5, 0, 0.5, 0,
    0.9, 0.9, 0.2, -0.1,
  ])
  stepParticles(data, 1)
  assert.equal(data[0], 0)
  assert.equal(data[1], 0)
  assert.equal(data[2], f32(0.5))
  assert.equal(data[3], 0)
  assert.equal(data[4], fract(f32(f32(0.9) + f32(1 * 0.2))))
  assert.equal(data[5], fract(f32(f32(0.9) + f32(1 * -0.1))))
  assert.equal(data[6], f32(0.2))
  assert.equal(data[7], f32(-0.1))
})

test('f32 rounding matches Math.fround chain', () => {
  const dt = 1 / 3
  const vx = 1 / 7
  const x = 0.1
  const data = new Float32Array([x, 0, vx, 0])
  stepParticles(data, dt)
  assert.equal(data[0], fract(f32(f32(x) + f32(f32(dt) * f32(vx)))))
})
