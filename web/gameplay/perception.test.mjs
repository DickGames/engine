import test from 'node:test'
import assert from 'node:assert/strict'
import { sense, createMemory } from './perception.mjs'

const obs = { id: 'o', position: [0, 0], direction: [1, 0] }
const quiet = { id: 'q', position: [10, 0], light: 1 }
const noisy = { id: 'n', position: [10, 0], noise: 1, light: 1 }
const behind = { id: 'b', position: [-10, 0], noise: 1, light: 1 }

test('sense validates observer, targets, and options', () => {
  assert.throws(() => sense(null, []), TypeError)
  assert.throws(() => sense({ id: '', position: [0, 0] }, []), TypeError)
  assert.throws(() => sense({ id: 'o', position: [0] }, []), TypeError)
  assert.throws(() => sense({ id: 'o', position: [NaN, 0] }, []), TypeError)
  assert.throws(() => sense(obs, 'x'), TypeError)
  assert.throws(() => sense(obs, [{ id: 't', position: [0, 0, 0, 0] }]), TypeError)
  assert.throws(() => sense(obs, [], { range: -1 }), TypeError)
  assert.throws(() => sense(obs, [], { blocked: 1 }), TypeError)
  assert.throws(
    () => sense({ id: 'o', position: [0, 0], direction: [1, 0, 0] }, []),
    TypeError,
  )
})

test('sense: occlusion applies to sight only; sound uses distance fade', () => {
  const blocked = (from, to) => from[0] <= 0 && to[0] > 0
  const hits = sense(obs, [noisy], {
    range: 20,
    hearing: 20,
    fov: Math.PI / 2,
    blocked,
  })
  assert.deepEqual(
    hits.map((h) => [h.id, h.kind]),
    [['n', 'sound']],
  )
  const open = sense(obs, [noisy], { range: 20, fov: Math.PI / 2 })
  assert.ok(open.some((h) => h.kind === 'sight'))
  assert.ok(open.every((h) => Array.isArray(h.position) && h.position[0] === 10))
})

test('sense: fov excludes targets outside cone; results sorted stably', () => {
  const hits = sense(obs, [behind, quiet], { range: 50, fov: Math.PI / 2, hearing: 0 })
  assert.deepEqual(hits.map(h=>h.id), ['q'])
  const side = { id: 's', position: [0, 10], light: 1 }
  assert.deepEqual(sense(obs,[side],{range:50,fov:Math.PI/2}),[])
  const h2 = sense(obs, [side, quiet], { range: 50, fov: Math.PI * 2 })
  assert.deepEqual(
    h2.map((x) => x.id),
    ['q', 's'],
  )
  assert.ok(h2[0].confidence >= h2[1].confidence || h2[0].id < h2[1].id)
})

test('sense does not mutate caller entities', () => {
  const target = { id: 't', position: [5, 0], noise: 0.8, light: 0.9 }
  const before = JSON.stringify(target)
  sense(obs, [target], { range: 30 })
  assert.equal(JSON.stringify(target), before)
})

test('createMemory: observe, decay, ttl forget, snapshot restore', () => {
  const mem = createMemory({ ttl: 10 })
  assert.throws(() => createMemory({ ttl: -1 }), TypeError)
  assert.throws(() => mem.observe('x', []), TypeError)
  assert.throws(() => mem.observe(0, null), TypeError)
  assert.throws(() => mem.observe(0, [{ id: 'a', kind: 'sight', position: [1, 2], confidence: 2 }]), TypeError)
  assert.throws(() => mem.observe(0, [{ id: 'a', kind: 'other', position: [1, 2], confidence: 0.5 }]), TypeError)

  mem.observe(0, [{ id: 'a', kind: 'sight', position: [1, 2], confidence: 1 }])
  let row = mem.recall(0)[0]
  assert.equal(row.confidence, 1)
  assert.deepEqual(row.position, [1, 2])
  assert.equal(row.lastSeen, 0)

  row = mem.recall(5)[0]
  assert.ok(row.confidence < 1 && row.confidence > 0)
  assert.equal(mem.recall(10).length, 0)

  mem.observe(0, [{ id: 'b', kind: 'sound', position: [3, 4], confidence: 0.5 }])
  const snap = mem.snapshot()
  assert.equal(snap.ttl, 10)
  assert.equal(snap.entries.length, 1)

  const mem2 = createMemory({ ttl: 1 })
  mem2.restore(snap)
  assert.deepEqual(mem2.recall(0), mem.recall(0))
  assert.throws(() => mem2.restore({ ttl: 0, entries: 'x' }), TypeError)
})

test('memory has no omniscience without observe', () => {
  const mem = createMemory({ ttl: 100 })
  assert.deepEqual(mem.recall(0), [])
  mem.observe(1, [{ id: 'z', kind: 'sight', position: [0, 0], confidence: 0.25 }])
  const only = mem.recall(1)
  assert.equal(only.length, 1)
  assert.equal(only[0].id, 'z')
})