import test from 'node:test'
import assert from 'node:assert/strict'
import {resourceStream} from './resource-stream.mjs'

test('priority, deduplication, bounded installs, reservation and idle expiry', async () => {
  const events = []
  const cache = resourceStream({
    cost: key => key, budget: 4, idleMs: 30, timeoutMs: 0,
    load: async key => { events.push('load'+key); return key },
    install: key => events.push('add'+key),
    unload: key => events.push('drop'+key)
  })
  cache.update([1,1,2,3], 0)
  await Promise.resolve()
  cache.update([2,1], 1)
  assert.deepEqual(events, ['load1','load2','add2'])
  cache.update([2,1], 2)
  cache.update([1], 3)
  assert.equal(cache.stats.cost, 3)
  cache.update([3,1], 4)
  assert.deepEqual(events.slice(-2), ['drop2','load3'])
  await Promise.resolve()
  cache.update([3,1], 5)
  cache.update([], 36)
  assert.deepEqual(cache.stats, {cost:0, pending:0, resident:0})
})

test('cancel, re-request and dispose reject late completions', async () => {
  const requests = [], installed = []
  const cache = resourceStream({
    timeoutMs:0,
    load: (key,signal) => new Promise(resolve => requests.push({resolve,signal})),
    install: (_, value) => installed.push(value)
  })
  cache.update(['a'])
  cache.update([])
  cache.update(['a'])
  assert.equal(requests[0].signal.aborted,true)
  requests[0].resolve('old')
  requests[1].resolve('new')
  await Promise.resolve()
  cache.update(['a','b'])
  cache.dispose()
  requests[2].resolve('late')
  await Promise.resolve()
  cache.update(['b'])
  assert.deepEqual(installed,['new'])
})

test('failed installs retry only after cooldown', async () => {
  let attempts = 0, now = 0
  const cache = resourceStream({
    clock: () => now, timeoutMs:0, retryMs:10,
    load: async () => 1,
    install() { if (!attempts++) throw Error('transient') }
  })
  cache.update([1])
  await Promise.resolve()
  cache.update([1])
  assert.equal(cache.stats.pending,0)
  now = 10
  cache.update([1])
  await Promise.resolve()
  cache.update([1])
  assert.equal(cache.stats.resident,1)
})

test('external pager can request the same key immediately after eviction', async () => {
  let installed = 0
  const cache = resourceStream({
    externalResidency:true, timeoutMs:0,
    load: async () => 1,
    install: () => { installed++ }
  })
  cache.update([1])
  await Promise.resolve()
  cache.update([1])
  cache.update([1])
  await Promise.resolve()
  cache.update([1])
  assert.equal(installed,2)
})

test('urgent keys win a tight budget and uninstalled decoded values are released once',async()=>{
  const discarded=[],unloaded=[]
  const cache=resourceStream({budget:1,limit:1,timeoutMs:0,retryMs:1000,clock:()=>0,
    load:async key=>({key}),install:key=>key!=='rejected',
    discard:(key,value)=>{assert.equal(key,value.key);discarded.push(key)},
    unload:key=>unloaded.push(key)})
  cache.update(['optional','floor'],0,new Set(['floor']))
  await Promise.resolve()
  cache.update(['optional','floor'],1,new Set(['floor']))
  cache.update(['rejected'],2)
  await Promise.resolve()
  cache.update(['rejected'],3)
  cache.update(['cancelled'],4)
  await Promise.resolve()
  cache.dispose()
  assert.deepEqual(unloaded,['floor'])
  assert.deepEqual(discarded,['rejected','cancelled'])
})

test('cancelled transfers retain their byte reservation until settled, oversized support runs alone',async()=>{
  const jobs=[],discarded=[],installed=[]
  const q=resourceStream({limit:4,timeoutMs:0,transferBudget:10,transferSize:k=>k,
    cost:k=>2*k,load:(k,signal)=>new Promise(resolve=>jobs.push({k,signal,resolve})),
    install:k=>installed.push(k),discard:k=>discarded.push(k)})
  q.update([6,4,1])
  assert.equal(q.pressure.inFlight,10)
  assert.equal(q.pressure.blockedTransfer,1)
  q.update([12,1],0,new Set([12]))
  assert.ok(jobs.every(j=>j.signal.aborted))
  assert.equal(q.pressure.inFlight,10)
  jobs.forEach(j=>j.resolve(j.k))
  await Promise.resolve()
  q.update([12,1])
  assert.deepEqual(discarded,[6,4])
  assert.equal(q.pressure.oversizedTransfer,12)
  assert.equal(q.pressure.transfers,1)
  jobs[2].resolve(12)
  await Promise.resolve()
  assert.equal(q.pressure.stagedCost,24)
  assert.equal(q.pressure.inFlight,0)
  q.update([12,1])
  assert.deepEqual(installed,[12])
  assert.equal(q.pressure.inFlight,1)
  q.dispose()
  jobs[3].resolve(1)
})

test('one expensive synchronous install reports its overrun and defers remaining work',async()=>{
  let now=0
  const q=resourceStream({clock:()=>now,installMs:2,installs:5,load:async k=>k,
    install:()=>{now+=3}})
  q.update(['a','b'])
  await Promise.resolve()
  q.update(['a','b'])
  assert.equal(q.pressure.installOverrun,1)
  assert.equal(q.pressure.staged,1)
  q.update(['a','b'])
  assert.equal(q.stats.resident,2)
  q.dispose()
})

test('urgent floor reclaims only the necessary speculative bytes even with free slots',async()=>{
  const jobs=new Map()
  const q=resourceStream({limit:5,timeoutMs:0,transferBudget:10,transferSize:()=>5,
    load:(k,signal)=>new Promise(resolve=>jobs.set(k,{resolve,signal})),install:()=>true})
  q.update(['near','far'])
  const tick=()=>q.update(['near','far','floor'],0,new Set(['floor']))
  tick()
  tick()
  assert.ok(jobs.get('far').signal.aborted)
  assert.ok(!jobs.get('near').signal.aborted)
  assert.ok(!jobs.has('floor'))
  jobs.get('far').resolve()
  await Promise.resolve()
  tick()
  assert.ok(jobs.has('floor'))
  assert.equal(q.pressure.inFlight,10)
  q.dispose()
  for(const j of jobs.values())j.resolve()
})
