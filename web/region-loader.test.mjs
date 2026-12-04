import test from 'node:test'
import assert from 'node:assert/strict'
import {regionLoader} from './region-loader.mjs'
test('equal hashes, cancellation during decode, stale errors and bounded uploads',async()=>{
  const scripts=[],ops=[1,2],done=[]
  globalThis.document={createElement:()=>({dataset:{},remove(){}}),head:{append:s=>scripts.push(s)}}
  const loader=regionLoader({regions:[{sha:'a'},{sha:'a'}],url:r=>r.sha,
    decode:async x=>x,next:()=>ops.shift(),retry:()=>assert.fail(),
    install:(id,data)=>{done.push([id,data]);return true}})
  loader.pump()
  document.currentScript=scripts[0]
  const stale=loader.receive('a',0)
  ops.push(-1,1);loader.pump()
  await stale
  scripts[0].onerror()
  for(const i of [1,2]){document.currentScript=scripts[i];await loader.receive('a',i)}
  loader.pump();assert.deepEqual(done,[[1,1]])
  loader.pump();assert.deepEqual(done,[[1,1],[0,2]])
  assert.equal(loader.pending.size,0)
  delete globalThis.document
})
test('preview stays visible through failed refinement and is removed on eviction',async t=>{
  const scripts=[],ops=[1],installed=[],retry=[]
  globalThis.document={createElement:()=>({dataset:{},remove(){}}),head:{append:s=>scripts.push(s)}}
  t.after(()=>delete globalThis.document)
  const loader=regionLoader({regions:[{sha:'full',coarse:{sha:'small'}}],url:r=>r.sha,
    decode:async x=>x,next:()=>ops.shift(),retry:id=>retry.push(id),
    preview:()=>!loader.loaded.size,installPreview:(id,x)=>installed.push(x),install:(id,x)=>installed.push(x)})
  async function deliver(hash){
    document.currentScript=scripts.at(-1)
    assert.equal(document.currentScript.src,hash)
    await loader.receive(hash,hash)
    loader.pump()
  }
  loader.pump()
  await deliver('small')
  assert(loader.previews.has(0))
  ops.push(1);loader.pump()
  scripts.at(-1).onerror()
  assert.deepEqual(retry,[0])
  assert(loader.loaded.has(0)&&loader.previews.has(0))
  ops.push(1);loader.pump()
  await deliver('full')
  assert.deepEqual(installed,['small','full'])
  assert.equal(loader.previews.size+loader.failed.size,0)
  ops.push(-1);loader.pump()
  assert.equal(loader.loaded.size,0)
})

test('binary regions abort on eviction and reject stale completion after reuse',async()=>{
  const ops=[1], jobs=[], installed=[]
  const loader=regionLoader({
    regions:[{url:'page.bin'}],next:()=>ops.shift(),retry:()=>assert.fail(),
    load:(_,signal)=>new Promise(resolve=>jobs.push({resolve,signal})),
    install:(_,bytes)=>{installed.push(bytes);return true}
  })
  loader.pump()
  await Promise.resolve()
  ops.push(-1,1)
  loader.pump()
  await Promise.resolve()
  assert(jobs[0].signal.aborted)
  jobs[0].resolve('old')
  jobs[1].resolve('current')
  await new Promise(resolve=>setImmediate(resolve))
  loader.pump()
  assert.deepEqual(installed,['current'])
})
test('settled planning sleeps but completed uploads wake it in the same pump',async()=>{
  let dirty=true,calls=0,installed=false
  const loader=regionLoader({regions:[{url:'asset'}],load:async()=>42,
    needsUpdate:()=>dirty,next:()=>{calls++;if(calls===1)return 1;dirty=false;return 0},
    install:(_,bytes)=>{installed=bytes===42;dirty=true;return true}})
  loader.pump()
  loader.pump()
  assert.equal(calls,2)
  await new Promise(resolve=>setImmediate(resolve))
  loader.pump()
  assert.ok(installed)
  assert.equal(calls,3)
})
