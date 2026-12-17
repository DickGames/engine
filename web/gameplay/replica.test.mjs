import test from 'node:test'
import assert from 'node:assert/strict'
import createReplica, {createReplica as named, projectView} from './replica.mjs'

test('named and default exports are the same factory', () => {
  assert.equal(createReplica, named)
})

test('rejects invalid viewer, patch, and world inputs', () => {
  assert.throws(() => createReplica(null), TypeError)
  assert.throws(() => createReplica({id: '', interest: []}), TypeError)
  assert.throws(() => createReplica({id: 'p', interest: 'a'}), TypeError)
  assert.throws(() => createReplica({id: 'p', interest: ['']}), TypeError)
  const r = createReplica({id: 'p', interest: ['a']})
  assert.throws(() => r.apply(null), TypeError)
  assert.throws(() => r.apply({seq: 1.5, epoch: 0, upserts: [], removed: []}), RangeError)
  assert.throws(() => r.apply({seq: 0, epoch: 0, upserts: {}, removed: []}), TypeError)
  assert.throws(() => r.apply({seq: 0, epoch: 0, upserts: [], removed: {}}), TypeError)
  assert.throws(
    () => r.apply({seq: 0, epoch: 0, full: true, upserts: [{id: 'a', owner: 'p', revision: 1, data: undefined}], removed: []}),
    TypeError,
  )
  assert.throws(() => projectView(null, {id: 'p', interest: []}), TypeError)
  assert.throws(() => projectView({entities: null}, {id: 'p', interest: []}), TypeError)
})

test('first apply and seq gaps require full snapshot; stale batches ignored', () => {
  const r = createReplica({id: 'p1', interest: ['a', 'b']})
  assert.throws(
    () => r.apply({seq: 1, epoch: 1, upserts: [], removed: []}),
    /full snapshot/,
  )
  r.apply({
    seq: 1,
    epoch: 1,
    full: true,
    upserts: [{id: 'a', owner: 'p1', revision: 1, data: {hp: 1}}],
    removed: [],
  })
  assert.throws(
    () => r.apply({
      seq: 3,
      epoch: 1,
      upserts: [{id: 'a', owner: 'p1', revision: 2, data: {hp: 2}}],
      removed: [],
    }),
    /full snapshot/,
  )
  assert.deepEqual(r.snapshot().entities[0].data, {hp: 1})
  const stale = r.apply({
    seq: 1,
    epoch: 1,
    upserts: [{id: 'a', owner: 'p1', revision: 9, data: {hp: 9}}],
    removed: [],
  })
  assert.deepEqual(stale.entities[0].data, {hp: 1})
  assert.throws(
    () => r.apply({seq: 1, epoch: 2, upserts: [], removed: []}),
    /full snapshot/,
  )
})

test('two viewers: projectView interest filter strips private, keeps owner', () => {
  const world = {
    entities: {
      b: {owner: 'p2', hp: 2, private: {secret: 9}},
      a: {owner: 'p1', hp: 1, private: {secret: 1}, tag: 'x'},
      c: {owner: 'p1', hp: 3, private: {secret: 3}},
    },
  }
  const v1 = {id: 'p1', interest: ['c', 'a']}
  const v2 = {id: 'p2', interest: ['b']}
  const left = projectView(world, v1)
  const right = projectView(world, v2)
  assert.deepEqual(left, {
    viewer: 'p1',
    entities: [
      {id: 'a', owner: 'p1', hp: 1, tag: 'x'},
      {id: 'c', owner: 'p1', hp: 3},
    ],
  })
  assert.deepEqual(right, {
    viewer: 'p2',
    entities: [{id: 'b', owner: 'p2', hp: 2}],
  })
  assert.equal(JSON.stringify(left), JSON.stringify(JSON.parse(JSON.stringify(left))))
  world.entities.a.hp = 99
  world.entities.a.private.secret = 0
  assert.equal(left.entities[0].hp, 1)
})

test('reconnect full snapshot and revision ordering', () => {
  const r = createReplica({id: 'p1', interest: ['a', 'b', 'z']})
  const seed = {
    id: 'a',
    owner: 'p1',
    revision: 2,
    data: {n: 2, nest: {v: 1}},
  }
  r.apply({seq: 5, epoch: 1, full: true, upserts: [seed, {id: 'b', owner: 'p2', revision: 1, data: {n: 1}}], removed: []})
  seed.data.n = 99
  seed.data.nest.v = 99
  r.apply({
    seq: 6,
    epoch: 1,
    upserts: [
      {id: 'a', owner: 'p1', revision: 1, data: {n: 0}},
      {id: 'a', owner: 'p1', revision: 2, data: {n: 22}},
      {id: 'a', owner: 'p1', revision: 3, data: {n: 3}},
      {id: 'z', owner: 'p1', revision: 1, data: {n: 7}},
    ],
    removed: ['b'],
  })
  let snap = r.snapshot()
  assert.deepEqual(
    snap.entities.map((e) => [e.id, e.revision, e.data.n]),
    [
      ['a', 3, 3],
      ['z', 1, 7],
    ],
  )
  snap.entities[0].data.n = 0
  assert.equal(r.snapshot().entities[0].data.n, 3)

  r.apply({
    seq: 1,
    epoch: 2,
    full: true,
    upserts: [{id: 'a', owner: 'p1', revision: 1, data: {n: 10}}],
    removed: [],
  })
  snap = r.snapshot()
  assert.deepEqual(snap, {
    viewer: 'p1',
    epoch: 2,
    seq: 1,
    entities: [{id: 'a', owner: 'p1', revision: 1, data: {n: 10}}],
  })
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
})

test('apply ignores entities outside interest; empty snapshot before first full', () => {
  const r = createReplica({id: 'p1', interest: ['a']})
  assert.deepEqual(r.snapshot(), {viewer: 'p1', epoch: 0, seq: 0, entities: []})
  r.apply({
    seq: 0,
    epoch: 0,
    full: true,
    upserts: [
      {id: 'a', owner: 'p1', revision: 1, data: {ok: true}},
      {id: 'b', owner: 'p2', revision: 1, data: {ok: false}},
    ],
    removed: [],
  })
  assert.deepEqual(r.snapshot().entities.map((e) => e.id), ['a'])
})
