import test from 'node:test'
import assert from 'node:assert/strict'
import {pageLoader,uploadTurns} from './page-loader.mjs'

const pages = [0,10,100,110].map(x => ({bounds:[x,0,x+10,10]}))
const flush = () => new Promise(resolve => setImmediate(resolve))

test('limits decoded and downloading pages together and installs at most one per frame', async () => {
  const loads = [], installed = [], samples = []
  let time = 100
  const loader = pageLoader({pages,limit:2,clock:()=>time,
    load:(_,signal,id)=>{loads.push(id);return id},
    install:(id,bytes)=>{assert.equal(bytes,id);installed.push(id);time+=id===1?21:2},
    onInstall:(...args)=>samples.push(args)
  })
  loader.frame(15,5)
  await flush()
  assert.deepEqual(loads,[1,0])
  assert.equal(loader.stats.pending,2)
  assert.deepEqual(installed,[])
  loader.frame(15,5)
  await flush()
  assert.deepEqual(installed,[1])
  assert.deepEqual(samples,[[1,100,21]])
  assert.deepEqual(loads,[1,0,2])
  loader.frame(15,5)
  loader.frame(15,5)
  assert.deepEqual(installed,[1])
  for(let i=0;i<8;i++){loader.frame(15,5);await flush()}
  assert.deepEqual(installed,[1,0,2,3])
  assert.deepEqual(loader.stats,{total:4,resident:4,pending:0,failed:0,maxInstallMs:21})
})

test('teleport reorders ready pages and cancels distant network work without exceeding the cap', async () => {
  const requests = [], installed = []
  const loader = pageLoader({pages,limit:2,
    load:(_,signal,id)=>new Promise(resolve=>requests.push({id,signal,resolve})),
    install:id=>installed.push(id)
  })
  loader.frame(1,1)
  assert.deepEqual(requests.map(r=>r.id),[0,1])
  loader.frame(119,1)
  assert(requests[0].signal.aborted)
  loader.frame(119,1)
  assert.equal(requests.length,2)
  requests[0].resolve('late')
  await flush()
  loader.frame(119,1)
  assert.equal(requests[2].id,3)
  requests[1].resolve('ready')
  requests[2].resolve('near')
  await flush()
  loader.frame(119,1)
  assert.deepEqual(installed,[3])
  assert.equal(loader.stats.failed,0)
  assert.equal(loader.stats.pending,2)
  loader.dispose()
  requests[3].resolve('disposed')
  await flush()
  loader.frame(119,1)
  assert.deepEqual(installed,[3])
})

test('network and install failures back off independently, reconnect wakes retries', async () => {
  let time=0
  const loads=[], installed=[], errors=[]
  const loader=pageLoader({pages:pages.slice(0,2),limit:1,clock:()=>time,
    load:(_,signal,id)=>{loads.push(id);if(loads.length===1)throw Error('network');return id},
    install:id=>{if(loads.length===3)throw Error('decode');installed.push(id)},
    onError:(id,error,n)=>errors.push([id,error.message,n])
  })
  const tick=async()=>{loader.frame(1,1);await flush()}
  await tick();await tick();await tick()
  assert.deepEqual(installed,[1])
  assert.equal(loader.stats.failed,1)
  time=500
  await tick();await tick();await tick()
  assert.deepEqual(errors,[[0,'network',1],[0,'decode',2]])
  assert.deepEqual(loads,[0,1,0])
  loader.retry()
  await tick();await tick()
  assert.deepEqual(installed,[1,0])
  assert.equal(loader.stats.failed,0)
  assert.equal(loader.stats.resident,2)
})

test('timeout frees a slot for other pages, without counting cancellation as residency', async () => {
  const loader=pageLoader({pages:pages.slice(0,2),limit:1,timeout:5,
    load:(_,signal,id)=>id?1:new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('timeout')))),
    install:()=>{}
  })
  loader.frame(0,0)
  await new Promise(resolve=>setTimeout(resolve,20))
  assert.equal(loader.stats.failed,1)
  loader.frame(0,0)
  await flush()
  loader.frame(0,0)
  assert.equal(loader.stats.resident,1)
})

test('empty manifests finish immediately and malformed bounds are rejected',()=>{
  assert.equal(pageLoader({pages:[]}).stats.total,0)
  assert.throws(()=>pageLoader({pages:[{bounds:[1,0,0,0]}]}),/bounds/)
  assert.throws(()=>pageLoader({pages,limit:0}),/concurrency/)
})

test('dispose and cancellation drop bytes and ignore late worker-style completions', async () => {
  const installed = []
  let resolveLate, signalLate, latePayload
  const pages = [{bounds: [0, 0, 10, 10]}, {bounds: [20, 0, 30, 10]}]
  const loader = pageLoader({
    pages, limit: 2,
    load: (page, signal, id) => {
      if (id === 1) {
        return new Promise((resolve, reject) => {
          signalLate = signal
          resolveLate = value => { latePayload = value; resolve(value) }
          signal.addEventListener('abort', () => reject(Error('aborted')), { once: true })
        })
      }
      return id
    },
    install: (id, bytes) => installed.push([id, bytes])
  })
  loader.frame(5, 5)
  await flush()
  assert.equal(loader.stats.pending, 2)
  loader.dispose()
  assert.equal(signalLate.aborted, true)
  resolveLate({ id: 1, buf: new Uint8Array([9]) })
  await flush()
  loader.frame(5, 5)
  assert.equal(loader.stats.pending, 0)
  assert.deepEqual(installed, [])
  assert.ok(latePayload)
})

test('shared uploads rotate and a cancelled lane cannot block later frames',()=>{
  const turns=uploadTurns(),base=turns.lane(),region=turns.lane(),detail=turns.lane()
  turns.begin()
  assert(base())
  assert(!region())
  assert(!detail())
  turns.begin()
  assert(!base())
  assert(region())
  assert(!detail())
  turns.begin()
  assert(!base())
  turns.begin()
  assert(base())
})
