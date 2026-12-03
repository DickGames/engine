import test from 'node:test'
import assert from 'node:assert/strict'
import {generateTree} from './vegetation.mjs'

for(const species of ['broadleaf','palm'])test(species,()=>{
  const make=(seed,height)=>generateTree({species,seed,height})
  for(const seed of [0,1,17,999,0xffffffff]){
    const tree=make(seed,6)
    assert.notDeepEqual(make((seed^1)>>>0,6),tree)
    assert.deepEqual(make(seed,6),tree)
    const large=make(seed,12)
    assert.deepEqual(large.stems[0].to,tree.stems[0].to.map(x=>2*x))
    assert.equal(tree.blades.length>0,species==='palm')
    assert.equal(tree.clusters.length>0,species==='broadleaf')
    const connected=new Set(['0,0,0'])
    for(const s of tree.stems){
      assert(connected.has(String(s.from)) && s.base>=s.tip && s.tip>0)
      assert(s.to.every(Number.isFinite))
      connected.add(String(s.to))
    }
    for(const c of tree.clusters)assert(c.center.every(Number.isFinite)&&c.radius>0)
    for(const b of tree.blades){
      assert(b.positions.flat().every(Number.isFinite))
      assert(b.indices.length>0&&b.indices.length%3===0)
      assert(b.indices.every(i=>Number.isInteger(i)&&i>=0&&i<b.positions.length))
    }
  }
})
test('reject invalid recipes',()=>{
  for(const input of [{species:'unknown'},{height:NaN},{height:0},{seed:-1},{seed:.5}]){
    assert.throws(()=>generateTree({species:'palm',...input}),RangeError)
  }
})
