import test from 'node:test'
import assert from 'node:assert/strict'
import {zones} from './zones.mjs'
import {createAdventure, validateZones} from './model.mjs'
import {route} from './route.mjs'

function visit(game,...ids){
  for(const id of ids){
    const s=game.state(), object=s.objects.find(o=>o.id===id)
    assert.ok(object,id)
    const moves=route(s,object.x,object.y)
    assert.ok(moves.length,'unreachable '+id)
    for(const action of moves) game.step(action)
  }
}

test('All four zones and return trips, victory survives replay',()=>{
  const game=createAdventure()
  visit(game,'keeper','port-gate-hut','chest','hut-gate-port','port-gate-pine','herb','pine-gate-cave','crystal')
  assert.deepEqual(game.state().inventory,['sword'])
  const resumed=createAdventure(game.save())
  assert.deepEqual(resumed.state(),game.state())
  visit(resumed,'cave-crab','cave-crab','crystal','cave-gate-pine','pine-gate-port','lamp')
  assert.ok(resumed.state().won)
  assert.deepEqual(createAdventure(resumed.save()).state(),resumed.state())
})

test('Night combat can end in defeat, fresh game is independent',()=>{
  const g=createAdventure()
  visit(g,'port-gate-pine','pine-crab','pine-gate-cave')
  while(!g.state().night || g.state().turn%4===3) g.step('up')
  visit(g,'cave-crab')
  if (!g.state().lost) visit(g,'cave-crab')
  assert.equal(g.state().hp,0)
  assert.equal(g.state().lost,true)
  assert.equal(createAdventure().state().turn,0)
})

test('Bad data, blocked and out-of-map targets',()=>{
  validateZones(zones)
  assert.throws(()=>createAdventure({v:1,actions:['warp']}))
  assert.throws(()=>createAdventure({v:2,actions:[]}))
  const s=createAdventure().state()
  assert.deepEqual(route(s,0,0),[])
  assert.deepEqual(route(s,-1,0),[])
})
