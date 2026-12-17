import test from 'node:test'
import assert from 'node:assert/strict'
import {createWorldgen} from '../../web/2d/worldgen.mjs'
import {createCoast} from './coast.mjs'

const SEED = 0x6c616e74
const CHUNK = 16

async function walkRight(coast, steps) {
  for (let i = 0; i < steps; i++) {
    assert.ok(await coast.move(1, 0), `step ${i} at ${coast.state().x},${coast.state().y}`)
  }
}

function bridgeTileFromEdits(edits) {
  const w = createWorldgen({seed: SEED, size: CHUNK})
  w.restore(edits ?? [])
  return w.tile(16, 8)
}

test('createCoast API, corridor quest, deterministic save', async () => {
  const coast = await createCoast()
  for (const k of ['move', 'target', 'state', 'save', 'draw', 'dispose']) {
    assert.equal(typeof coast[k], 'function')
  }
  const s0 = coast.state()
  assert.equal(s0.x, 14)
  assert.equal(s0.y, 8)
  assert.equal(s0.gathered, false)
  assert.equal(s0.bridge, false)
  assert.equal(s0.won, false)
  assert.ok(s0.loaded >= 1)
  assert.ok(s0.goal.length > 0)
  assert.match(s0.hash, /^[0-9a-f]+$/)
  assert.ok(await coast.move(1, 0))
  assert.equal(coast.state().gathered, true)
  assert.ok(await coast.move(1, 0))
  assert.equal(coast.state().bridge, true)
  await walkRight(coast, 50 - 16)
  assert.equal(coast.state().won, true)
  const snap = coast.save()
  const replay = await createCoast(snap)
  assert.deepEqual(replay.state(), coast.state())
  replay.dispose()
  coast.dispose()
})

test('target autowalk on viewport coords', async () => {
  const coast = await createCoast()
  const vx = 15 - (14 - 10)
  const vy = 8 - (8 - 6)
  assert.ok(await coast.target(vx, vy))
  assert.equal(coast.state().gathered, true)
  coast.dispose()
})

test('auto play reload after eviction preserves overlays', async () => {
  const run = await createCoast(null, {loadDelay: 12})
  await walkRight(run, 2)
  const snap = run.save()
  assert.equal(bridgeTileFromEdits(snap.edits), 5)
  await walkRight(run, 26)
  assert.ok(run.state().x >= 42)
  assert.ok(run.state().loaded <= 9)

  const fresh = await createCoast(snap)
  assert.equal(fresh.state().x, 16)
  assert.equal(fresh.state().bridge, true)
  assert.equal(bridgeTileFromEdits(fresh.save().edits), 5)
  await walkRight(fresh, 34)
  assert.equal(fresh.state().won, true)

  const roundtrip = await createCoast(fresh.save())
  assert.equal(roundtrip.state().hash, fresh.state().hash)
  roundtrip.dispose()
  fresh.dispose()
  run.dispose()
})

test('delayed loads settle without losing progress', async () => {
  const coast = await createCoast(null, {loadDelay: 30})
  await walkRight(coast, 6)
  assert.equal(coast.state().x, 20)
  assert.ok(coast.state().loaded >= 1)
  coast.dispose()
})
test('repeated evictions retain the repaired crossing without growing the region cache',async()=>{
  const c=await createCoast()
  try{
    await walkRight(c,2)
    const first=c.state().hash
    for(let i=0;i<32;i++){
      await walkRight(c,33)
      for(let j=0;j<33;j++)assert.ok(await c.move(-1,0))
      assert.equal(c.state().hash,first)
      assert.ok(c.state().loaded<=9)
    }
  }finally{c.dispose()}
})
