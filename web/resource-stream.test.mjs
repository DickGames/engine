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

test('forget dispose and eviction release decoded values and drop pending handles', async () => {
  const live = new Set(), discarded = [], released = new Set()
  const cache = resourceStream({
    timeoutMs: 0, budget: 2,
    load: async key => ({ key }),
    install: (key, value) => { live.add(value); return key !== 'reject' },
    discard: (key, value) => {
      assert.ok(!released.has(key), 'discard once: ' + key)
      released.add(key)
      live.delete(value)
      discarded.push(key)
    },
    unload: key => {
      assert.ok(!released.has(key), 'unload once: ' + key)
      released.add(key)
      for (const value of [...live]) if (value.key === key) live.delete(value)
      discarded.push('unload:' + key)
    }
  })
  cache.update(['hold', 'drop'])
  await Promise.resolve()
  cache.update(['hold', 'drop'])
  cache.update(['hold'])
  cache.update(['reject'])
  await Promise.resolve()
  cache.update(['reject'])
  cache.update(['ghost'])
  await Promise.resolve()
  cache.dispose()
  // hold is unloaded when reject takes the budget, before reject/ghost settle.
  assert.deepEqual(discarded, ['drop', 'unload:hold', 'reject', 'ghost'])
  assert.equal(live.size, 0)
  assert.equal(cache.stats.pending, 0)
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

test('swap keeps old resources until the entire replacement fits and installs',async()=>{
 const {resourceSwap}=await import('./resource-stream.mjs')
 const held=new Set(),events=[]
 const swap=resourceSwap({budget:3,installs:1,load:async k=>k,
  install(k){held.add(k);events.push('+'+k)},unload(k){held.delete(k);events.push('-'+k)}})
 swap.request(['a','b','a'])
 assert.deepEqual(swap.advance(),[])
 await Promise.resolve()
 assert.deepEqual(swap.advance(),[])
 assert.deepEqual(swap.advance(),['a','b'])
 assert.deepEqual(swap.request(['c','d']),{accepted:false,required:4})
 assert.deepEqual(swap.advance(),['a','b'])
 assert.equal(swap.request(['b','c']).required,3)
 assert.deepEqual(swap.advance(),['a','b'])
 await Promise.resolve()
 assert.deepEqual(swap.advance(),['b','c'])
 assert.deepEqual(events,['+a','+b','+c','-a'])
 swap.request([])
 assert.deepEqual(swap.advance(),[])
 assert.equal(held.size,0)
 swap.dispose()
 assert.throws(()=>swap.advance(),/disposed/)
})

test('late cancelled results are discarded and a failed install leaves the active set intact',async()=>{
 const {resourceSwap}=await import('./resource-stream.mjs')
 let late,signal;const discarded=[],errors=[]
 const swap=resourceSwap({load:(k,s)=>k==='late'?new Promise(resolve=>{late=resolve;signal=s}):k,
  install(k){if(k==='bad')throw Error('bad')},discard:(k)=>discarded.push(k),onError:k=>errors.push(k)})
 swap.request(['old']);swap.advance();await Promise.resolve();swap.advance()
 swap.request(['late']);swap.advance()
 swap.request(['bad']);swap.advance()
 assert.ok(signal.aborted)
 late('stale');await Promise.resolve()
 assert.deepEqual(swap.advance(),['old'])
 assert.deepEqual(errors,['bad'])
 assert.ok(discarded.includes('late'))
 swap.request(['old'])
 assert.deepEqual(swap.advance(),['old'])
 assert.equal(swap.pending,false)
 swap.dispose()
})

test('a replacement requested during installation cannot publish an unrelated resident set',async()=>{
 const {resourceSwap}=await import('./resource-stream.mjs')
 const released=[]
 const swap=resourceSwap({load:async k=>k,install(k){if(k==='a')swap.request(['b'])},unload:k=>released.push(k)})
 swap.request(['a']);swap.advance();await Promise.resolve()
 assert.deepEqual(swap.advance(),[])
 assert.deepEqual(swap.advance(),[])
 await Promise.resolve()
 assert.deepEqual(swap.advance(),['b'])
 assert.deepEqual(released,['a'])
 swap.dispose()
})

test('over-budget supersession drops staged replacements, preserving the previous frame',async()=>{
 const {resourceSwap}=await import('./resource-stream.mjs')
 const released=[]
 const swap=resourceSwap({budget:3,load:async k=>k,install(){},unload:k=>released.push(k)})
 swap.request(['a']);swap.advance();await Promise.resolve();swap.advance()
 swap.request(['b','c']);swap.advance();await Promise.resolve()
 assert.deepEqual(swap.advance(),['a'])
 assert.equal(swap.stats.resident,2)
 assert.deepEqual(swap.request(['b','c','d']),{accepted:false,required:4})
 assert.deepEqual(swap.advance(),['a'])
 assert.equal(swap.stats.resident,1)
 assert.deepEqual(released,['b'])
 swap.dispose()
})

import {outfitStream} from './resource-stream.mjs'
test('outfits commit independently, share parts and release departed actors',async()=>{
  let finish
  const held=new Promise(resolve=>{finish=resolve}),live=new Set(),loads=[]
  const s=outfitStream({limit:4,installs:4,load:k=>{loads.push(k);return k==='slow'?held:k},
    install:k=>live.add(k),unload:k=>live.delete(k)})
  const old=[['a',['body']],['b',['body']]]
  s.advance(old);await Promise.resolve()
  assert.equal(s.advance(old).active.size,2)
  const next=[['a',['coat','slow']],['b',['coat']]]
  s.advance(next);await Promise.resolve()
  const shown=s.advance(next).active
  assert.deepEqual([...shown],[['a',['body']],['b',['coat']]])
  shown.clear()
  finish('slow');await Promise.resolve()
  assert.deepEqual([...s.advance(next).active],next)
  assert.deepEqual(loads,['body','coat','slow'])
  assert.deepEqual([...live],['coat','slow'])
  s.advance([next[1]])
  assert.deepEqual([...live],['coat'])
  s.dispose()
  assert.equal(live.size,0)
})
test('budget retains old outfit, retries blocked actors and cancels superseded requests',async()=>{
  const abandoned=[],discarded=[]
  let finish
  const s=outfitStream({budget:2,load:(k,signal)=>{
    signal.onabort=()=>abandoned.push(k)
    return k==='late'?new Promise(resolve=>{finish=resolve}):k
  },install:()=>true,discard:k=>discarded.push(k)})
  const step=(a,b)=>s.advance([['a',[a]],...b?[['b',[b]]]:[]])
  step('old','other');await Promise.resolve();step('old','other');step('old','other')
  const denied=step('late','other')
  assert.equal(denied.blocked.get('a'),3)
  assert.deepEqual(denied.active.get('a'),['old'])
  step('late')
  assert.deepEqual(step('new').active.get('a'),['old'])
  finish('late');await Promise.resolve()
  assert.deepEqual(step('new').active.get('a'),['new'])
  assert.deepEqual(abandoned,['late'])
  assert.deepEqual(discarded,['late'])
  s.dispose()
})
