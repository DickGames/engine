import test from 'node:test'
import assert from 'node:assert/strict'
import {createFrame} from './frame.mjs'
import {createParticles} from './particles.mjs'

test('createParticles rejects bad capacity and emit args', () => {
  assert.throws(() => createParticles(0), RangeError)
  assert.throws(() => createParticles(1.5), RangeError)
  assert.throws(() => createParticles(1, {gravityY: NaN}), TypeError)
  const p = createParticles(1)
  assert.throws(() => p.emit({x: 0, y: 0, life: 0}), RangeError)
  assert.throws(() => p.emit({x: NaN, y: 0, life: 1}), TypeError)
  assert.throws(() => p.update(NaN), TypeError)
})

test('emit fills dense pool; full emit returns false; reset clears', () => {
  const p = createParticles(2, {gravityX: 0, gravityY: 10})
  assert.equal(p.capacity, 2)
  assert.equal(p.count, 0)
  assert.equal(p.emit({x: 1, y: 2, vx: 3, vy: 4, life: 1.5, size: 8}), true)
  assert.equal(p.emit({x: 5, y: 6, vx: 0, vy: 0, life: 2, size: 4, r: 0.5}), true)
  assert.equal(p.emit({x: 0, y: 0, life: 1}), false)
  assert.equal(p.count, 2)
  assert.equal(p.data.x[0], 1)
  assert.equal(p.data.y[1], 6)
  assert.equal(p.data.r[1], 0.5)
  p.reset()
  assert.equal(p.count, 0)
  assert.equal(p.emit({x: 9, y: 9, life: 1}), true)
  assert.equal(p.count, 1)
  assert.equal(p.data.x[0], 9)
})

test('update applies gravity and velocity; expired particles recycle densely', () => {
  const p = createParticles(4, {gravityX: 0, gravityY: 10})
  p.emit({x: 0, y: 0, vx: 10, vy: 0, life: 1, size: 1})
  p.emit({x: 100, y: 0, vx: 0, vy: 0, life: 0.25, size: 1})
  p.emit({x: 200, y: 0, vx: 0, vy: 0, life: 2, size: 1})
  p.update(0.5)
  // particle0: vy=5, x=5, y=2.5, life=0.5
  assert.equal(p.data.x[0], 5)
  assert.equal(p.data.y[0], 2.5)
  assert.equal(p.data.vy[0], 5)
  assert.equal(p.data.life[0], 0.5)
  // particle1 expired and swapped out; live prefix is [0]=first, [1]=third
  assert.equal(p.count, 2)
  assert.equal(p.data.x[1], 200)
  assert.equal(p.data.life[1], 1.5)
  p.setGravity(2, 0)
  assert.equal(p.gravityX, 2)
  p.update(0.5)
  // first particle expires (life hit 0); survivor gains gravityX*dt on vx
  assert.equal(p.count, 1)
  assert.equal(p.data.vx[0], 1)
  assert.equal(p.data.x[0], 200.5)
  assert.equal(p.data.life[0], 1)
})

test('draw emits faded sprites into createFrame; deterministic across runs', () => {
  const p = createParticles(3, {gravityY: 0})
  p.emit({x: 10, y: 20, life: 1, size: 4, opacity: 1, r: 1, g: 0, b: 0})
  p.emit({x: 30, y: 40, life: 0.5, size: 2, opacity: 0.8})
  p.update(0.25)
  // life ratios: 0.75 and 0.25
  const frame = createFrame(8)
  p.draw(frame, {u: 0.1, v: 0.2, uw: 0.3, vh: 0.4, page: 1, pivotX: 0.5, pivotY: 0.5})
  assert.equal(frame.count, 2)
  assert.equal(frame.batches[0].page, 1)
  const a = [...frame.data.subarray(0, 16)]
  const b = [...frame.data.subarray(16, 32)]
  assert.deepEqual(a.slice(0, 4).map(Math.fround), [8, 18, 4, 4].map(Math.fround))
  assert.equal(Math.fround(a[8]), Math.fround(0.75))
  assert.deepEqual(a.slice(4, 8).map(Math.fround), [0.1, 0.2, 0.3, 0.4].map(Math.fround))
  assert.deepEqual(b.slice(0, 4).map(Math.fround), [29, 39, 2, 2].map(Math.fround))
  assert.equal(Math.fround(b[8]), Math.fround(0.8 * 0.5))

  const again = createFrame(8)
  const q = createParticles(3, {gravityY: 0})
  q.emit({x: 10, y: 20, life: 1, size: 4, opacity: 1, r: 1, g: 0, b: 0})
  q.emit({x: 30, y: 40, life: 0.5, size: 2, opacity: 0.8})
  q.update(0.25)
  q.draw(again, {u: 0.1, v: 0.2, uw: 0.3, vh: 0.4, page: 1, pivotX: 0.5, pivotY: 0.5})
  assert.deepEqual([...again.data.subarray(0, 32)], [...frame.data.subarray(0, 32)])

  frame.reset()
  p.draw(frame, {fade: false})
  assert.equal(Math.fround(frame.data[8]), Math.fround(1))
})

test('draw requires a frame; update ignores non-positive dt', () => {
  const p = createParticles(1)
  p.emit({x: 0, y: 0, life: 1})
  p.update(0)
  assert.equal(p.data.life[0], 1)
  assert.throws(() => p.draw({}), TypeError)
})
