import test from 'node:test'
import assert from 'node:assert/strict'
import {createCustody} from './custody.mjs'
function ok(r){assert.ok(r.ok,r.message);return r}
const ground={kind:'ground',locationId:'mine'}
function world(){
  const w=createCustody()
  for(const id of ['mine','pier'])ok(w.registerLocation({id}))
  for(const id of ['a','b'])ok(w.registerActor({id,locationId:'mine'}))
  ok(w.spawnItem({instanceId:'ore',defId:'iron',holder:ground,quantity:5,unitWeight:2}))
  ok(w.spawnItem({instanceId:'pack',defId:'bag',holder:ground,bag:{maxWeight:6},unitWeight:1}))
  return w
}
test('world to hand to bag to ground with split, reservation, rollback and merge',()=>{
  const w=world(),actorId='a',itemId='ore',to={kind:'bag',bagId:'pack'}
  ok(w.pickup({actorId,itemId:'pack',hand:'off'}))
  const {reservation:{token}}=ok(w.reserve({actorId,itemId}))
  const before=w.snapshot()
  assert.equal(w.pickup({actorId:'b',itemId,hand:'main'}).ok,false)
  assert.equal(w.transfer({actorId,itemId,to,reservationToken:token}).ok,false)
  assert.deepEqual(w.snapshot(),before)
  ok(w.pickup({actorId,itemId,hand:'main',quantity:3,splitInstanceId:'carried',reservationToken:token}))
  ok(w.transfer({actorId,itemId:'carried',to,requestId:'stow'}))
  assert.equal(w.getItemTotalWeight('pack'),7)
  const saved=w.snapshot(),copy=createCustody(saved)
  assert.deepEqual(copy.snapshot(),saved)
  assert.equal(copy.transfer({actorId,itemId:'carried',to,requestId:'stow'}).ok,false)
  assert.equal(copy.drop({actorId:'b',itemId:'carried'}).ok,false)
  assert.equal(copy.drop({actorId,itemId:'carried',expectedRevision:20}).ok,false)
  assert.deepEqual(copy.snapshot(),saved)
  ok(copy.drop({actorId,itemId:'carried',mergeIntoId:'ore'}))
  assert.equal(copy.getItem('ore').quantity,5)
  assert.equal(copy.getItem('carried'),null)
})
test('holder overrides cannot bypass distance or create a containment cycle',()=>{
  const w=world(),actorId='a',itemId='ore'
  ok(w.setActorLocation({actorId,locationId:'pier'}))
  const saved=w.snapshot()
  assert.equal(w.pickup({actorId,itemId,hand:'main',locationId:'mine'}).ok,false)
  assert.equal(w.reserve({actorId,itemId}).ok,false)
  assert.equal(w.transfer({actorId,itemId,to:{kind:'hand',actorId,hand:'main'}}).ok,false)
  assert.equal(w.transfer({actorId:'b',itemId:'pack',to:{kind:'bag',bagId:'pack'}}).ok,false)
  assert.deepEqual(w.snapshot(),saved)
})
