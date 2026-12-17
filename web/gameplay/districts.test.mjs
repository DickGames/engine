import test from 'node:test'
import assert from 'node:assert/strict'
import createDistricts, {createDistricts as named} from './districts.mjs'

function matter(snap) {
  const totals = Object.create(null)
  for (const ent of snap.entities) {
    for (const [item, n] of Object.entries(ent.stock)) {
      totals[item] = (totals[item] || 0) + n
    }
  }
  // In-flight workshop input (total - done); delivered output already sits in stock.
  for (const job of snap.jobs) {
    const left = job.total - job.done
    if (left) totals[job.from] = (totals[job.from] || 0) + left
  }
  return {...totals}
}

test('named and default exports are the same factory', () => {
  assert.equal(createDistricts, named)
})

test('rejects invalid create, spawn, handoff, schedule, and restore', () => {
  assert.throws(() => createDistricts(null), TypeError)
  assert.throws(() => createDistricts({time: -1}), RangeError)
  assert.throws(() => createDistricts({time: 1.5}), RangeError)
  assert.throws(() => createDistricts({active: ''}), TypeError)
  const d = createDistricts()
  assert.throws(() => d.spawn(null), TypeError)
  assert.throws(() => d.spawn({id: '', region: 'a', owner: 'o'}), TypeError)
  assert.throws(() => d.spawn({id: '__proto__', region: 'a', owner: 'o'}), /Unsafe/)
  assert.throws(() => d.spawn({id: 'x', region: 'a', owner: 'o', stock: {ore: 0}}), RangeError)
  assert.throws(() => d.spawn({id: 'x', region: 'a', owner: 'o', stock: {ore: 1.5}}), RangeError)
  d.spawn({id: 'x', region: 'dock', owner: 'a', stock: {ore: 1}})
  assert.throws(() => d.spawn({id: 'x', region: 'dock', owner: 'a'}), /Duplicate/)
  assert.throws(() => d.handoff('x', {revision: 0}), TypeError)
  assert.throws(() => d.handoff('missing', {revision: 0, owner: 'b'}), /Unknown/)
  assert.throws(() => d.schedule(null), TypeError)
  assert.throws(() => d.schedule({id: 'j', entity: 'x', from: 'ore', to: 'bar', rate: 0, total: 1}), RangeError)
  assert.throws(() => d.schedule({id: 'j', entity: 'x', from: 'wood', to: 'bar', rate: 1, total: 2}), /Insufficient/)
  assert.throws(() => d.advanceTo(-1), RangeError)
  assert.throws(() => d.restore(null), TypeError)
  assert.throws(() => d.restore({version: 2, time: 0, active: null, entities: [], jobs: []}), RangeError)
})

test('does not mutate caller data; results are JSON-safe', () => {
  const stock = {ore: 3, wood: 1}
  const d = createDistricts({time: 0, active: 'dock'})
  const spawned = d.spawn({id: 'forge', region: 'dock', owner: 'a', stock})
  stock.ore = 99
  assert.deepEqual(spawned.stock, {ore: 3, wood: 1})
  const jobIn = {id: 'job', entity: 'forge', from: 'ore', to: 'bar', rate: 1, total: 2}
  const job = d.schedule(jobIn)
  jobIn.total = 9
  assert.equal(job.total, 2)
  assert.equal(JSON.stringify(spawned), JSON.stringify(JSON.parse(JSON.stringify(spawned))))
  assert.equal(JSON.stringify(job), JSON.stringify(JSON.parse(JSON.stringify(job))))
  const snap = d.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  snap.entities[0].stock.ore = 0
  assert.equal(d.get('forge').stock.ore, 1)
})

test('handoff CAS transfers region/owner; stale and duplicate claims conserve matter', () => {
  const d = createDistricts()
  d.spawn({id: 'crate', region: 'dock', owner: 'alice', stock: {ore: 5, gem: 1}})
  const before = matter(d.snapshot())
  const ok = d.handoff('crate', {revision: 0, region: 'yard', owner: 'bob'})
  assert.deepEqual(ok, {
    id: 'crate',
    region: 'yard',
    owner: 'bob',
    revision: 1,
    stock: {gem: 1, ore: 5},
  })
  assert.throws(() => d.handoff('crate', {revision: 0, owner: 'carol'}), /Stale/)
  assert.throws(() => d.handoff('crate', {revision: 0, region: 'pier'}), /Stale/)
  assert.deepEqual(matter(d.snapshot()), before)
  assert.deepEqual(d.get('crate').owner, 'bob')
  assert.deepEqual(d.get('crate').stock, {gem: 1, ore: 5})
  const again = d.handoff('crate', {revision: 1, owner: 'carol'})
  assert.equal(again.revision, 2)
  assert.equal(again.owner, 'carol')
  assert.equal(again.region, 'yard')
  assert.deepEqual(matter(d.snapshot()), before)
})

test('snapshot restore is atomic and conserves matter after later edits', () => {
  const d = createDistricts({time: 2, active: 'dock'})
  d.spawn({id: 'forge', region: 'dock', owner: 'a', stock: {ore: 4}})
  d.schedule({id: 'smelt', entity: 'forge', from: 'ore', to: 'bar', rate: 1, total: 3})
  const snap = d.snapshot()
  const conserved = matter(snap)
  assert.deepEqual(conserved, {ore: 4})
  d.advanceTo(4)
  d.handoff('forge', {revision: 0, owner: 'b'})
  d.enter('yard')
  assert.notDeepEqual(d.snapshot(), snap)
  d.restore(snap)
  assert.deepEqual(d.snapshot(), snap)
  assert.deepEqual(matter(d.snapshot()), conserved)
  snap.entities[0].owner = 'hack'
  assert.equal(d.get('forge').owner, 'a')
  assert.throws(
    () => d.restore({version: 1, time: 1.5, active: null, entities: [], jobs: []}),
    RangeError,
  )
  assert.deepEqual(d.snapshot().time, 2)
})

test('workshop progress is bounded by stock and advances offline of active region', () => {
  const d = createDistricts({time: 0, active: 'dock'})
  d.spawn({id: 'forge', region: 'dock', owner: 'a', stock: {ore: 3, wood: 2}})
  const job = d.schedule({id: 'smelt', entity: 'forge', from: 'ore', to: 'bar', rate: 1, total: 10})
  assert.equal(job.total, 3)
  assert.deepEqual(d.get('forge').stock, {wood: 2})
  d.enter('plaza')
  assert.equal(d.snapshot().active, 'plaza')
  assert.equal(d.advanceTo(2), 2)
  assert.deepEqual(d.get('forge').stock, {bar: 2, wood: 2})
  assert.equal(d.snapshot().jobs[0].done, 2)
  d.advanceTo(10)
  assert.deepEqual(d.get('forge').stock, {bar: 3, wood: 2})
  assert.equal(d.snapshot().jobs[0].done, 3)
  assert.deepEqual(matter(d.snapshot()), {bar: 3, wood: 2})
  assert.throws(() => d.advanceTo(9), RangeError)
  assert.throws(
    () => d.schedule({id: 'smelt', entity: 'forge', from: 'wood', to: 'plank', rate: 1, total: 1}),
    /Duplicate/,
  )
  d.schedule({id: 'saw', entity: 'forge', from: 'wood', to: 'plank', rate: 2, total: 2})
  d.advanceTo(11)
  assert.deepEqual(d.get('forge').stock, {bar: 3, plank: 2})
})

test('rejects unsafe integer counts at boundaries', () => {
  const over = Number.MAX_SAFE_INTEGER + 1
  assert.throws(() => createDistricts({time: over}), RangeError)
  const d = createDistricts()
  assert.throws(
    () => d.spawn({id: 'x', region: 'a', owner: 'o', stock: {ore: over}}),
    RangeError,
  )
  d.spawn({id: 'y', region: 'a', owner: 'o', stock: {ore: 1}})
  assert.throws(
    () =>
      d.schedule({
        id: 'j',
        entity: 'y',
        from: 'ore',
        to: 'bar',
        rate: over,
        total: 1,
      }),
    RangeError,
  )
})

test('restore rejects stale save when job.done exceeds time-capped progress', () => {
  const d = createDistricts({time: 0})
  d.spawn({id: 'forge', region: 'dock', owner: 'a', stock: {ore: 10}})
  d.schedule({id: 'smelt', entity: 'forge', from: 'ore', to: 'bar', rate: 1, total: 10})
  d.advanceTo(3)
  const tampered = d.snapshot()
  tampered.jobs[0].done = 10
  d.advanceTo(100)
  assert.throws(() => d.restore(tampered), /done exceeds workshop progress/)
  assert.equal(d.snapshot().time, 100)
  assert.equal(d.snapshot().jobs[0].done, 10)
  assert.deepEqual(d.get('forge').stock, {bar: 10})
})

test('advanceTo is atomic on stock overflow and does not mutate state', () => {
  const max = Number.MAX_SAFE_INTEGER
  const d = createDistricts({time: 0})
  d.spawn({id: 'bin', region: 'dock', owner: 'a', stock: {gem: max, ore: 1}})
  d.schedule({id: 'j', entity: 'bin', from: 'ore', to: 'gem', rate: 1, total: 1})
  const before = d.snapshot()
  assert.throws(() => d.advanceTo(1), /overflow/)
  assert.deepEqual(d.snapshot(), before)
})

test('workshop progress avoids overflow when elapsed dwarfs total', () => {
  const d = createDistricts({time: 0})
  d.spawn({id: 'forge', region: 'dock', owner: 'a', stock: {ore: 5}})
  d.schedule({id: 'smelt', entity: 'forge', from: 'ore', to: 'bar', rate: 1, total: 3})
  const huge = Number.MAX_SAFE_INTEGER - 1
  d.advanceTo(huge)
  assert.equal(d.snapshot().jobs[0].done, 3)
  assert.deepEqual(d.get('forge').stock, {bar: 3, ore: 2})
})

test('stable sorted snapshot keys and enter switching', () => {
  const d = createDistricts()
  d.spawn({id: 'b', region: 'east', owner: 'z', stock: {z: 1, a: 2}})
  d.spawn({id: 'a', region: 'west', owner: 'y', stock: {m: 1}})
  const snap = d.snapshot()
  assert.deepEqual(snap.entities.map((e) => e.id), ['a', 'b'])
  assert.deepEqual(Object.keys(snap.entities[1].stock), ['a', 'z'])
  assert.equal(d.enter('east'), 'east')
  assert.equal(d.snapshot().active, 'east')
  assert.throws(() => d.enter(''), TypeError)
})

test('offline catch-up and individual ticks are equivalent across reloads',()=>{
  const d=createDistricts({time:7})
  d.spawn({id:'shop',region:'port',owner:'ada',stock:{fish:20}})
  d.schedule({id:'stew',entity:'shop',from:'fish',to:'soup',rate:2,total:16})
  const offline=createDistricts()
  offline.restore(d.snapshot())
  for(const t of [8,9,9,10,11])d.advanceTo(t)
  offline.advanceTo(11)
  assert.deepEqual(d.snapshot(),offline.snapshot())
  assert.deepEqual(d.get('shop').stock,{fish:4,soup:8})
  const bad=d.snapshot()
  bad.jobs[0].done=2
  assert.throws(()=>d.restore(bad),/behind/)
  assert.deepEqual(d.snapshot(),offline.snapshot())
})
