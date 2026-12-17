import test from 'node:test'
import assert from 'node:assert/strict'
import createCooperation, {createCooperation as named} from './cooperation.mjs'

test('default and named createCooperation export match', () => {
  assert.equal(createCooperation, named)
})

test('createCooperation rejects invalid balances', () => {
  assert.throws(() => createCooperation(null), TypeError)
  assert.throws(() => createCooperation({wood: -1}), RangeError)
  assert.throws(() => createCooperation({wood: 1.5}), RangeError)
  assert.throws(() => createCooperation({['__proto__']: 1}), Error)
})

test('begin join launch complete with cost spend on finish', () => {
  const c = createCooperation({wood: 5, iron: 2})
  const began = c.begin({
    id: 'lift',
    actors: ['a', 'b'],
    resources: ['crate'],
    ticks: 2,
    costs: {wood: 3},
  })
  assert.equal(began.type, 'begin')
  assert.equal(began.tick, 0)
  assert.deepEqual(c.join('lift', 'b'), [{type: 'join', id: 'lift', actor: 'b', tick: 0}])
  const last = c.join('lift', 'a')
  assert.deepEqual(last, [
    {type: 'join', id: 'lift', actor: 'a', tick: 0},
    {type: 'launch', id: 'lift', tick: 0},
  ])
  assert.equal(c.snapshot().balances.wood, 5)
  assert.deepEqual(c.advance(1), [])
  assert.deepEqual(c.advance(1), [{type: 'complete', id: 'lift', tick: 2}])
  assert.equal(c.snapshot().balances.wood, 2)
  assert.equal(c.snapshot().sessions.length, 0)
})

test('same-tick launch only after all actors joined', () => {
  const c = createCooperation({ore: 1})
  c.begin({id: 'craft', actors: ['x', 'y'], ticks: 1, costs: {ore: 1}})
  assert.equal(c.snapshot().sessions[0].status, 'pending')
  c.join('craft', 'x')
  assert.equal(c.snapshot().sessions[0].status, 'pending')
  c.join('craft', 'y')
  assert.equal(c.snapshot().sessions[0].status, 'running')
  assert.equal(c.snapshot().sessions[0].remaining, 1)
})

test('resource overlap rejected; failed launch rolls back join', () => {
  const c = createCooperation({mana: 10})
  c.begin({id: 'one', actors: ['a'], resources: ['altar'], ticks: 3, costs: {mana: 1}})
  c.join('one', 'a')
  c.begin({id: 'two', actors: ['b', 'c'], resources: ['altar'], ticks: 1, costs: {mana: 1}})
  c.join('two', 'b')
  assert.throws(() => c.join('two', 'c'), /held by/)
  const snap = c.snapshot()
  const two = snap.sessions.find((s) => s.id === 'two')
  assert.equal(two.status, 'pending')
  assert.deepEqual(two.joined, ['b'])
})

test('insufficient cost hold rolls back the joining participant', () => {
  const c = createCooperation({wood: 1})
  c.begin({id: 'big', actors: ['a', 'b'], ticks: 1, costs: {wood: 2}})
  c.join('big', 'a')
  assert.throws(() => c.join('big', 'b'), /Insufficient/)
  assert.deepEqual(c.snapshot().sessions[0].joined, ['a'])
  assert.equal(c.snapshot().sessions[0].status, 'pending')
})

test('actor overlap rejected on begin', () => {
  const c = createCooperation({})
  c.begin({id: 'p1', actors: ['hero'], ticks: 1})
  assert.throws(() => c.begin({id: 'p2', actors: ['hero'], ticks: 1}), /already in cooperation/)
})

test('cancel pending and running releases holds without spending', () => {
  const c = createCooperation({gold: 4})
  c.begin({id: 'wait', actors: ['a'], ticks: 2, costs: {gold: 2}, resources: ['gate']})
  assert.deepEqual(c.cancel('wait'), [{type: 'cancel', id: 'wait', tick: 0}])
  c.begin({id: 'run', actors: ['a'], ticks: 4, costs: {gold: 2}, resources: ['gate']})
  c.join('run', 'a')
  assert.equal(c.snapshot().sessions[0].status, 'running')
  c.cancel('run')
  assert.equal(c.snapshot().balances.gold, 4)
  c.begin({id: 'ok', actors: ['a'], ticks: 1, resources: ['gate']})
  c.join('ok', 'a')
  assert.equal(c.snapshot().sessions[0].status, 'running')
})

test('does not mutate caller begin input', () => {
  const c = createCooperation({stone: 2})
  const actors = ['a', 'b']
  const resources = ['slab']
  const costs = {stone: 1}
  const input = {id: 'build', actors, resources, ticks: 1, costs}
  c.begin(input)
  actors.push('c')
  resources.push('other')
  costs.stone = 9
  input.ticks = 99
  const row = c.snapshot().sessions[0]
  assert.deepEqual(row.actors, ['a', 'b'])
  assert.deepEqual(row.resources, ['slab'])
  assert.deepEqual(row.costs, {stone: 1})
  assert.equal(row.ticks, 1)
})

test('snapshot JSON round-trip is stable and restore is atomic', () => {
  const c = createCooperation({wood: 8, iron: 3})
  c.begin({id: 'a', actors: ['u', 'v'], resources: ['saw'], ticks: 3, costs: {wood: 2}})
  c.join('a', 'u')
  c.join('a', 'v')
  c.begin({id: 'b', actors: ['w'], ticks: 1})
  c.join('b', 'w')
  const snap = c.snapshot()
  const json = JSON.parse(JSON.stringify(snap))
  assert.deepEqual(
    Object.keys(json.balances),
    [...Object.keys(json.balances)].sort(),
  )
  assert.deepEqual(
    json.sessions.map((s) => s.id),
    [...json.sessions].map((s) => s.id).sort(),
  )

  const live = createCooperation({wood: 1})
  live.begin({id: 'tmp', actors: ['z'], ticks: 1})
  const before = live.snapshot()
  assert.throws(
    () =>
      live.restore({
        version: 1,
        tick: 0,
        balances: {wood: 1},
        sessions: [
          {
            id: 'bad',
            actors: ['z'],
            joined: ['z'],
            resources: [],
            costs: {wood: 9},
            ticks: 1,
            remaining: 1,
            status: 'running',
          },
        ],
      }),
    /over-holds/,
  )
  assert.deepEqual(live.snapshot(), before)

  const restored = live.restore(json)
  assert.deepEqual(restored, snap)
  assert.notEqual(restored.sessions, snap.sessions)
  const done = live.advance(3).map((e) => e.type + ':' + e.id + '@' + e.tick)
  assert.deepEqual(done, ['complete:b@1', 'complete:a@3'])
})

test('restore rejects forged snapshots', () => {
  const c = createCooperation({x: 1})
  assert.throws(() => c.restore(null), TypeError)
  assert.throws(() => c.restore({version: 2, tick: 0, balances: {}, sessions: []}), RangeError)
  assert.throws(
    () =>
      c.restore({
        version: 1,
        tick: 0,
        balances: {x: 1},
        sessions: [
          {
            id: 'r',
            actors: ['a', 'b'],
            joined: ['a'],
            resources: [],
            costs: {},
            ticks: 1,
            remaining: 1,
            status: 'running',
          },
        ],
      }),
    /all actors joined/,
  )
  assert.throws(
    () =>
      c.restore({
        version: 1,
        tick: 0,
        balances: {x: 2},
        sessions: [
          {
            id: 'r1',
            actors: ['a'],
            joined: ['a'],
            resources: ['door'],
            costs: {},
            ticks: 1,
            remaining: 1,
            status: 'running',
          },
          {
            id: 'r2',
            actors: ['b'],
            joined: ['b'],
            resources: ['door'],
            costs: {},
            ticks: 1,
            remaining: 1,
            status: 'running',
          },
        ],
      }),
    /resource overlap/,
  )
  assert.throws(
    () =>
      c.restore({
        version: 1,
        tick: 0,
        balances: {x: 2},
        sessions: [
          {
            id: 'r1',
            actors: ['a'],
            joined: ['a'],
            resources: [],
            costs: {},
            ticks: 1,
            remaining: 1,
            status: 'running',
          },
          {
            id: 'r2',
            actors: ['a'],
            joined: ['a'],
            resources: [],
            costs: {},
            ticks: 1,
            remaining: 1,
            status: 'running',
          },
        ],
      }),
    /actor overlap/,
  )
})

test('preview matches advance and does not mutate live state', () => {
  const c = createCooperation({fuel: 2})
  c.begin({id: 'trip', actors: ['p'], ticks: 2, costs: {fuel: 1}})
  c.join('trip', 'p')
  const before = c.snapshot()
  const preview = c.preview(2)
  assert.deepEqual(preview, [{type: 'complete', id: 'trip', tick: 2}])
  assert.deepEqual(c.snapshot(), before)
  assert.deepEqual(c.advance(2), preview)
  assert.equal(c.snapshot().balances.fuel, 1)
})

test('begin and join validation errors', () => {
  const c = createCooperation({a: 1})
  assert.throws(() => c.begin(null), TypeError)
  assert.throws(() => c.begin({id: '', actors: ['a'], ticks: 1}), TypeError)
  assert.throws(() => c.begin({id: 'x', actors: [], ticks: 1}), RangeError)
  assert.throws(() => c.begin({id: 'x', actors: ['a', 'a'], ticks: 1}), RangeError)
  assert.throws(() => c.begin({id: 'x', actors: ['a'], ticks: 0}), RangeError)
  assert.throws(() => c.begin({id: 'x', actors: ['a'], ticks: 1, costs: {a: 0}}), RangeError)
  assert.throws(() => c.begin({id: 'x', actors: ['a'], ticks: 1, resources: ['r', 'r']}), RangeError)
  c.begin({id: 'x', actors: ['a'], ticks: 1})
  assert.throws(() => c.begin({id: 'x', actors: ['b'], ticks: 1}), /Duplicate/)
  assert.throws(() => c.join('x', 'b'), /not required/)
  assert.throws(() => c.join('missing', 'a'), /Unknown/)
  assert.throws(() => c.advance(0), RangeError)
  assert.throws(() => c.preview(-1), RangeError)
  assert.throws(() => c.cancel('nope'), RangeError)
})
