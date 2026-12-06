import test from 'node:test'
import assert from 'node:assert/strict'
import {createAppearancePool} from './appearance-pool.mjs'
test('shared leases, exhaustion and full roster replacement',async()=>{
 const removed=[]
 const pool=createAppearancePool({capacity:64,load:(_,i)=>i,release:i=>removed.push(i)})
 const leases=Array.from({length:64},(_,i)=>pool.acquire(i))
 const duplicate=pool.acquire(0)
 assert.equal(duplicate.ready,leases[0].ready)
 assert.throws(()=>pool.acquire(65),RangeError)
 assert.deepEqual(await Promise.all(leases.map(l=>l.ready)),leases.map((_,i)=>i))
 leases.forEach(l=>{l.release();l.release()})
 assert.equal(removed.length,63)
 duplicate.release()
 assert.equal(removed.length,64)
})
test('stale completion cannot install after same key and slot reuse',async()=>{
 let resume
 const gate=new Promise(resolve=>resume=resolve)
 const installed=[]
 const pool=createAppearancePool({capacity:1,release(){},async load(_,slot,active){
   await gate
   if(active()) installed.push(slot)
   return slot
 }})
 const old=pool.acquire('a')
 await Promise.resolve()
 old.release()
 const next=pool.acquire('a')
 resume()
 await assert.rejects(old.ready,{name:'AbortError'})
 assert.equal(await next.ready,0)
 assert.deepEqual(installed,[0])
})

test('compound costs count shared parts once, retain missing keys and separate passes',async()=>{
 const {appearanceCosts}=await import('./appearance-pool.mjs')
 const forward={entities:2,draws:1,instances:4,triangles:80}
 const shadow={entities:1,draws:1,instances:2,triangles:40}
 const part={vertexBytes:20,indexBytes:10,materialTextureBytes:30,skinJoints:5,
   frame:{forward,shadow,palettes:2,paletteUploadBytes:128}}
 const resources={models:{coat:part,shirt:part,unused:part}}
 const r=appearanceCosts(resources,[['coat','coat','shirt'],['shirt','constructor']])
 assert.equal(r.actors,2)
 assert.equal(r.total.models,2)
 assert.equal(r.total.residentBytes,120)
 assert.equal(r.shared.residentBytes,60)
 assert.equal(r.shared.paletteUploadBytes,128)
 assert.equal(r.total.forward.draws,2)
 assert.equal(r.total.shadow.triangles,80)
 assert.deepEqual(r.missing,['constructor'])
 assert.equal(r.complete,false)
 assert.equal(appearanceCosts(resources,[]).complete,true)
 assert.throws(()=>appearanceCosts({models:{coat:{}}},[['coat']]),/counter/)
})
