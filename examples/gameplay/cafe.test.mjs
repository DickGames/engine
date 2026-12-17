import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createShift} from './cafe.mjs'
function run(game,n){for(let i=0;i<n;i++)game.step()}
test('weather forces replan, cook replaces runner, resume produces identical events',()=>{
  const g=createShift()
  g.command('order')
  assert.deepEqual(g.state().plan,['pantry','cook','serve'])
  run(g,8)
  g.command('storm')
  assert.deepEqual(g.state().plan,['market','cook','serve'])
  run(g,2)
  g.command('shift')
  assert.equal(g.state().actor,'Лея')
  run(g,76)
  const copy=createShift(JSON.parse(JSON.stringify(g.save())))
  assert.deepEqual(g.state(),copy.state())
  for(const s of [g,copy]){
    run(s,160)
    assert.equal(s.state().phase,'won')
    assert.equal(s.state().accounts.cafe.coins,9)
    assert.equal(s.state().accounts.guest.items.soup,1)
    assert.equal(s.command('order'),false)
    assert.deepEqual(s.state().locks,{})
  }
  assert.deepEqual(g.state(),copy.state())
})
test('interrupting cooking preserves paid ingredients and releases the station',()=>{
  const g=createShift()
  g.command('order')
  run(g,40)
  g.command('cancel')
  assert.deepEqual(g.state().locks,{})
  g.command('order')
  assert.equal(g.state().phase,'cook')
  run(g,100)
  assert.equal(g.state().accounts.cafe.coins,11)
  assert.throws(()=>createShift({...g.save(),tick:9999}),/idle/)
})
