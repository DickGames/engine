import test from 'node:test'
import assert from 'node:assert/strict'
import {createModel, replay, hashWords, THEMES, WIDTH, HEIGHT, HZ} from './model.mjs'

test('exports fixed playfield and 60 Hz constants', () => {
  assert.equal(WIDTH, 320)
  assert.equal(HEIGHT, 180)
  assert.equal(HZ, 60)
  assert.deepEqual([...THEMES], ['sunset', 'night'])
})

test('hashWords is stable FNV-1a over int32 words', () => {
  assert.equal(hashWords([1, 2, 3]), hashWords([1, 2, 3]))
  assert.notEqual(hashWords([1, 2, 3]), hashWords([1, 2, 4]))
})

test('identical flap journals produce identical hashes', () => {
  const flaps = [0, 28, 56, 84, 112, 140, 168]
  const a = replay(flaps, {seed: 42, ticks: 200})
  const b = replay(flaps, {seed: 42, ticks: 200})
  assert.equal(a.hash(), b.hash())
  assert.deepEqual(a.state(), b.state())
})

test('different seeds diverge', () => {
  const flaps = [0, 30, 60, 90]
  const a = replay(flaps, {seed: 1, ticks: 120})
  const b = replay(flaps, {seed: 2, ticks: 120})
  assert.notEqual(a.hash(), b.hash())
})

test('missing a flap changes the replay hash', () => {
  const full = replay([0, 28, 56, 84], {seed: 7, ticks: 100})
  const miss = replay([0, 28, 56], {seed: 7, ticks: 100})
  assert.equal(full.state().lost, false)
  assert.equal(miss.state().lost, false)
  assert.notEqual(full.hash(), miss.hash())
})

test('collision sets lost and freezes simulation', () => {
  const m = createModel({seed: 3})
  m.flap()
  for (let i = 0; i < 400; i++) m.step()
  const s = m.state()
  assert.equal(s.lost, true)
  assert.ok(s.tick >= 1)
  const score = s.score
  const h = m.hash()
  for (let i = 0; i < 30; i++) m.step()
  assert.equal(m.state().score, score)
  assert.equal(m.state().lost, true)
  assert.equal(m.hash(), h)
  assert.equal(m.state().tick, s.tick)
})

test('waits for first flap; idle after start lasts over one second', () => {
  const waiting = createModel({seed: 9})
  for (let i = 0; i < 120; i++) waiting.step()
  assert.equal(waiting.state().tick, 0)
  assert.equal(waiting.state().lost, false)
  assert.equal(waiting.state().plane.y, 80)

  const idle = createModel({seed: 9})
  idle.flap()
  let frames = 0
  while (!idle.state().lost && frames < 600) {
    idle.step()
    frames++
  }
  assert.equal(idle.state().lost, true)
  assert.ok(frames > HZ, `expected >${HZ} frames before crash, got ${frames}`)
})

test('flap raises the plane versus idle fall', () => {
  const idle = createModel({seed: 9})
  const flown = createModel({seed: 9})
  idle.flap()
  flown.flap()
  for (let i = 0; i < 40; i++) {
    if (i > 0 && i % 30 === 0) flown.flap()
    idle.step()
    flown.step()
  }
  assert.ok(flown.state().plane.y < idle.state().plane.y)
})

test('obstacles are pooled and recycled without growing alive count', () => {
  const m = createModel({seed: 11})
  let peak = 0
  let lastFlap = -999
  for (let t = 0; t < 500; t++) {
    const s = m.state()
    if (s.lost) break
    const mid = s.plane.y + s.plane.h / 2
    const next = s.obstacles.find(o => o.x + 18 >= s.plane.x)
    const target = next ? next.gapY + next.gapH / 2 : 88
    if (
      (s.tick === 0 || mid > target + 5 || (s.plane.vy > 0 && mid > target - 3)) &&
      t - lastFlap >= 28
    ) {
      m.flap()
      lastFlap = t
    }
    m.step()
    const n = m.state().obstacles.length
    peak = Math.max(peak, n)
    assert.ok(n <= 8)
  }
  assert.ok(peak >= 2)
})

test('state is serializable with tick, score, lost, theme', () => {
  const m = createModel({seed: 5, theme: 'night'})
  m.flap()
  m.step()
  const s = m.state()
  const json = JSON.parse(JSON.stringify(s))
  assert.equal(json.tick, 1)
  assert.equal(typeof json.score, 'number')
  assert.equal(typeof json.lost, 'boolean')
  assert.equal(json.theme, 'night')
  assert.ok(json.plane)
  assert.equal(typeof json.plane.y, 'number')
  assert.ok(Array.isArray(json.obstacles))
})

test('theme switch is independent of simulation hash body', () => {
  const a = replay([0, 30, 60], {seed: 4, theme: 'sunset', ticks: 90})
  const b = replay([0, 30, 60], {seed: 4, theme: 'night', ticks: 90})
  const sa = a.state()
  const sb = b.state()
  assert.equal(sa.plane.y, sb.plane.y)
  assert.equal(sa.score, sb.score)
  assert.equal(sa.lost, sb.lost)
  assert.notEqual(sa.theme, sb.theme)
  assert.notEqual(a.hash(), b.hash())
  b.setTheme('sunset')
  assert.equal(b.hash(), a.hash())
})

test('restart restores a playable run', () => {
  const m = createModel({seed: 15})
  m.flap()
  for (let i = 0; i < 400; i++) m.step()
  assert.equal(m.state().lost, true)
  m.restart({seed: 15})
  const s = m.state()
  assert.equal(s.tick, 0)
  assert.equal(s.score, 0)
  assert.equal(s.lost, false)
  assert.equal(s.obstacles.length, 0)
  assert.equal(s.plane.y, 80)
  m.flap()
  m.step()
  assert.equal(m.state().lost, false)
  assert.equal(m.state().tick, 1)
})

test('deterministic pilot scores and replay matches', () => {
  const seed = 42
  const flaps = []
  const live = createModel({seed})
  let lastFlap = -999
  for (let t = 0; t < 600; t++) {
    const s = live.state()
    if (s.lost) break
    const mid = s.plane.y + s.plane.h / 2
    const next = s.obstacles.find(o => o.x + 18 >= s.plane.x)
    const target = next ? next.gapY + next.gapH / 2 : 88
    const want =
      s.tick === 0 ||
      mid > target + 5 ||
      (s.plane.vy > 0 && mid > target - 3)
    if (want && t - lastFlap >= 28) {
      live.flap()
      flaps.push(t)
      lastFlap = t
    }
    live.step()
    if (live.state().score >= 1 && live.state().tick > 160) break
  }
  const end = live.state()
  assert.equal(end.lost, false)
  assert.ok(end.score >= 1, `expected score >= 1, got ${end.score}`)
  assert.ok(flaps.length >= 2)

  const journaled = replay(flaps, {seed, ticks: end.tick})
  assert.equal(journaled.hash(), live.hash())
  assert.deepEqual(journaled.state(), end)
})
