import test from 'node:test'
import assert from 'node:assert/strict'
import {partition,emitTiers,simplifyProxy} from './scenery.mjs'
test('negative coordinates share exact region edges',()=>{
  assert.deepEqual(partition(-.1,20),{x:-1,z:2,key:'-1,1',bounds:[-20,20,0,40]})
  assert.throws(()=>partition(0,0,0))
})
test('shared surfaces are stored once and a missing silhouette is legal',()=>{
  const out=[],add=k=>out.push(k),a=[],b=[]
  emitTiers(add,a,a,a);emitTiers(add,a,b,null);emitTiers(add,a,b,b)
  assert.deepEqual(out,['permanent','detail','intermediate','detail','intermediate','silhouette'])
  assert.throws(()=>emitTiers(add,a,null,b))
})
test('a failed simplification cannot erase geometry',()=>{
  const indices=Array(90).fill(0)
  assert.equal(simplifyProxy({simplify:()=>[[]]},[0,0,0],indices,1,.2,.1),indices)
})
