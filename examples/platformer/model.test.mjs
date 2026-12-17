import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createModel,
  replay,
  hashWords,
  buildVictoryScript,
  WIDTH,
  HEIGHT,
  HZ,
  START,
} from './model.mjs'

test('exports fixed playfield and 60 Hz constants', () => {
  assert.equal(WIDTH, 320)
  assert.equal(HEIGHT, 180)
  assert.equal(HZ, 60)
  assert.equal(START.x, 12)
})

test('hashWords is stable FNV-1a over int32 words', () => {
  assert.equal(hashWords([1, 2, 3]), hashWords([1, 2, 3]))
  assert.notEqual(hashWords([1, 2, 3]), hashWords([1, 2, 4]))
})

test('identical input journals produce identical hashes', () => {
  const frames = Array.from({length: 120}, (_, t) => ({
    right: t < 100,
    jump: t === 40,
  }))
  const a = replay(frames, {seed: 1, ticks: 120})
  const b = replay(frames, {seed: 1, ticks: 120})
  assert.equal(a.hash(), b.hash())
  assert.deepEqual(a.state(), b.state())
})

test('restart clears outcome and restores spawn', () => {
  const m = createModel({seed: 3})
  for (let i = 0; i < 400; i++) m.step({right: true})
  m.restart({seed: 3})
  const s = m.state()
  assert.equal(s.tick, 0)
  assert.equal(s.won, false)
  assert.equal(s.lost, false)
  assert.equal(s.player.x, START.x)
  assert.equal(s.player.y, START.y)
})

test('hazard in pit sets lost', () => {
  const frames = Array.from({length: 200}, () => ({right: true}))
  const m = replay(frames, {seed: 2, ticks: 200})
  const s = m.state()
  assert.equal(s.lost, true)
  assert.equal(s.won, false)
})

test('swept landing on thin one-way platform (no tunnel)', () => {
  const frames = []
  for (let t = 0; t < 90; t++) {
    frames.push({
      right: t < 38,
      jump: t === 6,
    })
  }
  const m = replay(frames, {seed: 5, ticks: 90})
  const s = m.state()
  assert.equal(s.lost, false)
  assert.equal(s.won, false)
  assert.ok(s.player.grounded, 'sweep contact should ground on thin floor')
  assert.ok(s.contacts >= 1, 'expected floor contact hits')
  const land = replay(frames, {seed: 5, ticks: 90})
  assert.equal(land.hash(), m.hash())
  assert.ok(
    s.player.y >= 105 && s.player.y <= 122,
    `expected on thin ledge, y=${s.player.y}`,
  )
})

test('frozen sim after win or loss', () => {
  const mid = createModel({seed: 1})
  for (let t = 0; t < 200; t++) mid.step({right: true})
  assert.equal(mid.state().lost, true)
  const h = mid.hash()
  const tick = mid.state().tick
  mid.step({right: true, jump: true})
  assert.equal(mid.hash(), h)
  assert.equal(mid.state().tick, tick)
})

test('headless replay matches live pilot to goal', () => {
  const script = buildVictoryScript()
  const pilot = () => {
    const m = createModel({seed: 7})
    const journal = []
    let lastJump = -99
    for (let t = 0; t < 600; t++) {
      const s = m.state()
      if (s.won || s.lost) break
      let jump = false
      const gap = s.player.x > 95 && s.player.x < 205
      const low = s.player.y > 145
      const need = s.player.grounded && (low || gap)
      if (need && t - lastJump > 28) {
        jump = true
        lastJump = t
      }
      const frame = {right: !s.won && s.player.x < 300, jump}
      journal.push(frame)
      m.step(frame)
    }
    return {m, journal}
  }
  const {m: live, journal} = pilot()
  const end = live.state()
  if (!end.won) {
    const scripted = replay(script, {seed: 7, ticks: script.length})
    assert.equal(scripted.state().won, true, 'victory script must reach goal')
    assert.equal(scripted.state().lost, false)
    const journaled = replay(journal, {seed: 7, ticks: end.tick + 1})
    assert.equal(journaled.hash(), live.hash())
    return
  }
  const journaled = replay(journal, {seed: 7, ticks: end.tick})
  assert.equal(journaled.hash(), live.hash())
  assert.deepEqual(journaled.state(), end)
})

test('contact signature stable across replay', () => {
  const frames = buildVictoryScript()
  const a = replay(frames, {seed: 9, ticks: 200})
  const b = replay(frames, {seed: 9, ticks: 200})
  assert.equal(a.contactSignature(), b.contactSignature())
})