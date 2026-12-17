import test from 'node:test'
import assert from 'node:assert/strict'
import {createAnimationGraph} from './animation-graph.mjs'

const clips = {
  idle: {
    duration: 100,
    loop: true,
    keys: [
      {time: 0, values: {x: 0}},
      {time: 100, values: {x: 10}},
    ],
    events: [],
  },
  attack: {
    duration: 100,
    loop: false,
    keys: [
      {time: 0, values: {x: 0}},
      {time: 100, values: {x: 20}},
    ],
    events: [{time: 40, name: 'hit'}],
  },
  walk: {
    duration: 80,
    loop: true,
    keys: [
      {time: 0, values: {x: 0}},
      {time: 80, values: {x: 8}},
    ],
    events: [{time: 70, name: 'step'}],
  },
  run: {
    duration: 60,
    loop: true,
    keys: [
      {time: 0, values: {x: 100}},
      {time: 60, values: {x: 160}},
    ],
    events: [],
  },
}

function near(a, b, eps = 1e-9) {
  assert.ok(Math.abs(a - b) <= eps, `${a} !≈ ${b}`)
}

test('attack event fires once on crossing; ended holds last pose', () => {
  const g = createAnimationGraph(clips, 'idle')
  g.play('attack')
  assert.deepEqual(g.advance(30).events, [])
  const mid = g.advance(20)
  assert.deepEqual(mid.events, ['hit'])
  assert.equal(mid.state, 'attack')
  assert.equal(mid.ended, false)
  near(mid.pose.x, 10)
  const done = g.advance(60)
  assert.deepEqual(done.events, [])
  assert.equal(done.ended, true)
  near(done.pose.x, 20)
  assert.deepEqual(g.advance(100).events, [])
  near(g.sample().x, 20)
})

test('loop boundary emits wrapped events exactly once per crossing', () => {
  const g = createAnimationGraph(clips, 'walk')
  assert.deepEqual(g.advance(65).events, [])
  assert.deepEqual(g.advance(20).events, ['step'])
  assert.equal(g.state, 'walk')
  assert.equal(g.ended, false)
  assert.deepEqual(g.advance(60).events, [])
  assert.deepEqual(g.advance(20).events, ['step'])
})

test('interrupted blend keeps outgoing weights and excludes their events', () => {
  const g = createAnimationGraph(clips, 'idle')
  g.play('walk', 100)
  const half = g.advance(50)
  near(half.pose.x, 5)
  g.play('attack', 100)
  const mid = g.advance(30)
  // walk 50→80 crosses step but is outgoing; attack 0→30 has not hit yet
  assert.deepEqual(mid.events, [])
  near(mid.pose.x, 8 * 0.35 + 0 * 0.35 + 6 * 0.3, 1e-6)
  const hit = g.advance(20)
  assert.deepEqual(hit.events, ['hit'])
  const fin = g.advance(50)
  near(fin.pose.x, 20)
  assert.ok(!fin.events.includes('step'))
})

test('pause freezes clock; seek repositions without emitting', () => {
  const g = createAnimationGraph(clips, 'attack')
  g.advance(30)
  g.pause()
  const frozen = g.advance(50)
  assert.deepEqual(frozen.events, [])
  near(frozen.pose.x, 6)
  g.resume()
  g.seek(10)
  const afterSeek = g.advance(0)
  assert.deepEqual(afterSeek.events, [])
  near(afterSeek.pose.x, 2)
  assert.deepEqual(g.advance(35).events, ['hit'])
})
