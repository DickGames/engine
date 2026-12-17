import test from 'node:test'
import assert from 'node:assert/strict'
import {createQuarry, TILE, CHUNK_W} from './quarry.mjs'

function reachGoal() {
  const q = createQuarry()
  const frames = []
  for (let t = 0; t < 900; t++) {
    const s = q.state()
    if (s.won) break
    const px = s.hero.x
    const needBreak = px > TILE * 5 && px < TILE * 10
    const jump = s.grounded && (px > 282 && px < 330)
    const frame = {
      right: !s.won,
      left: false,
      jump,
      breakBlock: needBreak && t % 3 === 0,
    }
    frames.push(frame)
    q.step(frame)
  }
  return {q, frames}
}

test('createQuarry: API, stream, break persists, restore, win', () => {
  const a = createQuarry()
  assert.equal(typeof a.step, 'function')
  assert.equal(typeof a.state, 'function')
  assert.equal(typeof a.snapshot, 'function')
  assert.equal(typeof a.restore, 'function')

  const s0 = a.state()
  assert.ok(s0.hero.x >= 0 && s0.hero.y >= 0)
  assert.ok(Array.isArray(s0.tiles) && s0.tiles.length > 0)
  assert.ok(s0.tiles.every((t) => typeof t.x === 'number' && typeof t.kind === 'string'))
  assert.equal(s0.won, false)
  assert.deepEqual(s0.bodies, ['aabb', 'circle'])
  assert.ok(s0.hand)

  for (let i = 0; i < 40; i++) a.step({right: true})
  const mid = a.state()
  assert.ok(mid.chunks.includes(0))

  const snapBreak = a.snapshot()
  assert.equal(snapBreak.broken.length,0)
  let brokeTile = false
  for (let i = 0; i < 30; i++) {
    a.step({right: true, breakBlock: i % 2 === 0})
    if (a.snapshot().broken.length > snapBreak.broken.length) brokeTile = true
  }
  assert.ok(brokeTile, 'breakBlock should remove breakable tiles')
  const brokenList = [...a.snapshot().broken]

  for (let n=0; n<200 && a.state().hero.x < CHUNK_W * TILE * 1.2; n++) a.step({right: true, jump: a.state().grounded})
  assert.ok(a.state().hero.x >= CHUNK_W*TILE*1.2)
  assert.ok(a.state().chunks.includes(1), 'chunk 1 streams in')

  const stillBroken = brokenList.every((k) => !a.state().tiles.some((t) => `${t.x / TILE},${t.y / TILE}` === k))
  assert.ok(stillBroken, 'destroyed tiles stay gone after streaming')

  const snap = a.snapshot()
  const b = createQuarry()
  b.restore(snap)
  assert.deepEqual(b.state().hero, {x: snap.x, y: snap.y})
  assert.deepEqual(b.snapshot().broken, snap.broken)

  for (let i = 0; i < 50; i++) {
    a.step({right: true, jump: a.state().grounded})
    b.step({right: true, jump: b.state().grounded})
  }
  assert.deepEqual(a.state().hero, b.state().hero)
  assert.equal(a.state().won, b.state().won)

  const {q, frames} = reachGoal()
  const end = q.state()
  assert.deepEqual(end.chunks,[1,2])
  assert.equal(end.won, true, `expected win, hero x=${end.hero.x}`)

  const replay = createQuarry()
  for (const f of frames) replay.step(f)
  assert.equal(replay.state().won, true)
  assert.equal(JSON.stringify(replay.state().tiles), JSON.stringify(q.state().tiles))
})

test('deterministic replay from same seed start', () => {
  const script = []
  const m1 = createQuarry()
  for (let t = 0; t < 120; t++) {
    const f = {right: true, breakBlock: t === 18}
    script.push(f)
    m1.step(f)
  }
  const m2 = createQuarry()
  for (const f of script) m2.step(f)
  assert.deepEqual(m1.state().hero, m2.state().hero)
  assert.deepEqual(m1.snapshot().broken, m2.snapshot().broken)
})