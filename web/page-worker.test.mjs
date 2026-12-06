import test from 'node:test'
import assert from 'node:assert/strict'
import {pageWorker} from './page-worker.mjs'

test('cancel queued geometry, discard late results and recover after worker loss',async t=>{
  const previous=globalThis.Worker, sent=[]
  let instance
  globalThis.Worker=class {
    constructor(){instance=this}
    postMessage(data){sent.push(data)}
    terminate(){}
  }
  const worker=pageWorker('worker.js',{},bytes=>bytes)
  t.after(()=>{worker.dispose();globalThis.Worker=previous})
  const first=new AbortController(), second=new AbortController()
  const bytes=new Uint8Array([1])
  const a=worker.prepare(bytes,first.signal)
  const b=worker.prepare(bytes,second.signal)
  const c=worker.prepare(bytes)
  first.abort()
  second.abort()
  await Promise.all([assert.rejects(a),assert.rejects(b)])
  assert.equal(sent.length,2)
  instance.onmessage({data:{id:1,bytes}})
  assert.equal(sent[2].id,3)
  instance.onerror({message:'lost'})
  await assert.rejects(c,/lost/)
  assert.equal(await worker.prepare(bytes),bytes)
})

test('worker spans use page time and preserve frame and resource IDs',async t=>{
  const previous=globalThis.Worker,events=[]
  globalThis.Worker=class {
    postMessage({id,bytes,trace}){
      if (!id) return
      assert.equal(trace,true)
      queueMicrotask(()=>this.onmessage({data:{id,bytes,timing:{origin:performance.timeOrigin+50,start:3,end:7}}}))
    }
    terminate(){}
  }
  const timeline={begin:()=>()=>{},record:(...args)=>events.push(args)}
  const worker=pageWorker('worker.js',{},bytes=>bytes,30000,timeline)
  t.after(()=>{worker.dispose();globalThis.Worker=previous})
  await worker.prepare(new Uint8Array([1]),undefined,{frame:4,resource:9})
  assert.deepEqual(events,[["page.prepare",53,57,{frame:4,resource:9,request:1,lane:"worker"}]])
})
