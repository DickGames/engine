import test from 'node:test'
import assert from 'node:assert/strict'
import {partition,emitTiers,simplifyProxy,repeatedModels} from './scenery.mjs'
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
test('repeated local models share a source across cells while preserving placement and seams',()=>{
  const g={position:[0,0,0,1,0,0,0,1,0],normal:[0,0,1,0,0,1,0,0,1],index:[0,1,2]}
  const rows=[0,1,20,21,42,1,1,1].map((x,i)=>({
    id:{},x,z:0,tint:i,geometry:i<2?g:structuredClone(g)
  }))
  rows[5].geometry.normal[0]=1
  rows[6].geometry.index.reverse()
  rows[7].geometry.attributes=[[1,0,0]]
  const selected=repeatedModels(rows,{minTriangles:1,minCellTriangles:2})
  for(const row of rows.slice(0,4)){
    assert.equal(selected.get(row.id).source,rows[0])
    assert.equal(selected.get(row.id).placement,row)
  }
  for(const row of rows.slice(4))assert(!selected.has(row.id))
})
