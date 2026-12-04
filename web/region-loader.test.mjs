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
