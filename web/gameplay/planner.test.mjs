import test from 'node:test'
import assert from 'node:assert/strict'
import { planGoal, expandTasks } from './planner.mjs'

const open = { id: 'open', requires: { hasKey: true, doorOpen: false }, effects: { doorOpen: true }, cost: 1 }
const getKey = { id: 'getKey', requires: { hasKey: false }, effects: { hasKey: true }, cost: 2 }
const pick = { id: 'pick', requires: { hasKey: false }, effects: { hasKey: true }, cost: 2, risk: 1 }
const force = { id: 'force', requires: { doorOpen: false }, effects: { doorOpen: true }, cost: 5, risk: 2 }

test('planGoal validates inputs and rejects duplicate ids', () => {
  assert.throws(() => planGoal(null, {}, []), TypeError)
  assert.throws(() => planGoal({}, null, []), TypeError)
  assert.throws(() => planGoal({ a: 1 }, {}, []), TypeError)
  assert.throws(() => planGoal({}, {}, null), TypeError)
  assert.throws(() => planGoal({}, {}, [{ id: '', effects: { a: true } }]), TypeError)
  assert.throws(
    () =>
      planGoal({}, {}, [
        { id: 'a', effects: { x: true } },
        { id: 'a', effects: { y: true } },
      ]),
    /duplicate/,
  )
  assert.throws(() => planGoal({}, {}, [{ id: 'a', effects: {} }]), TypeError)
  assert.throws(() => planGoal({}, {}, [], { maxNodes: -1 }), TypeError)
  assert.throws(() => planGoal({}, {}, [], { maxNodes: 1.5 }), TypeError)
  assert.throws(() => planGoal({}, {}, [], null), TypeError)
})

test('planGoal: already satisfied, unreachable, and budget', () => {
  assert.deepEqual(planGoal({ doorOpen: true }, { doorOpen: true }, [open]), {
    status: 'found',
    steps: [],
    cost: 0,
    visited: 0,
  })
  const miss = planGoal({}, { doorOpen: true }, [getKey])
  assert.equal(miss.status, 'unreachable')
  assert.equal(miss.cost, null)
  assert.deepEqual(miss.steps, [])
  const tight = planGoal({}, { doorOpen: true }, [getKey, open], { maxNodes: 1 })
  assert.equal(tight.status, 'budget')
  assert.equal(tight.cost, null)
  assert.ok(tight.visited >= 1)
})

test('planGoal: Dijkstra cost+risk, stable lex ties, no caller mutation', () => {
  const initial = { hasKey: false }
  const goal = { doorOpen: true }
  const actions = [force, open, getKey, pick]
  const before = JSON.stringify({ initial, goal, actions })
  const r = planGoal(initial, goal, actions)
  assert.equal(JSON.stringify({ initial, goal, actions }), before)
  assert.equal(r.status, 'found')
  assert.deepEqual(r.steps, ['getKey', 'open'])
  assert.equal(r.cost, 3)
  assert.equal(JSON.parse(JSON.stringify(r)).status, 'found')

  const tied = planGoal(
    {},
    { a: true },
    [
      { id: 'b', effects: { a: true }, cost: 1 },
      { id: 'a', effects: { a: true }, cost: 1 },
    ],
  )
  assert.deepEqual(tied.steps, ['a'])
  assert.equal(tied.cost, 1)
})

test('expandTasks: branch by preconditions, primitives, blocked, cycle', () => {
  const methods = [
    { task: 'meal', requires: { hasFood: true }, steps: ['eat'] },
    { task: 'meal', requires: { hasCoin: true }, steps: ['buy', 'eat'] },
    { task: 'loop', steps: ['loop'] },
  ]
  const facts = { hasFood: true, hasCoin: true }
  const before = JSON.stringify({ methods, facts })
  const ok = expandTasks(['meal', 'rest'], methods, facts)
  assert.equal(JSON.stringify({ methods, facts }), before)
  assert.equal(ok.status, 'ok')
  assert.deepEqual(ok.steps, ['buy', 'eat', 'rest'])

  const foodOnly = expandTasks(['meal'], methods, { hasFood: true })
  assert.deepEqual(foodOnly.steps, ['eat'])

  const blocked = expandTasks(['meal'], methods, {})
  assert.equal(blocked.status, 'blocked')
  assert.deepEqual(blocked.trace, ['meal'])

  const cycle = expandTasks(['loop'], methods, {})
  assert.equal(cycle.status, 'cycle')
  assert.ok(cycle.trace.includes('loop'))
})

test('expandTasks validates tasks, methods, facts', () => {
  assert.throws(() => expandTasks(null, [], {}), TypeError)
  assert.throws(() => expandTasks([''], [], {}), TypeError)
  assert.throws(() => expandTasks(['a'], null, {}), TypeError)
  assert.throws(() => expandTasks(['a'], [{ task: 'a', steps: [1] }], {}), TypeError)
  assert.throws(() => expandTasks(['a'], [{ task: '', steps: [] }], {}), TypeError)
  assert.throws(() => expandTasks(['a'], [], null), TypeError)
  assert.throws(() => expandTasks(['a'], [], { x: 1 }), TypeError)
})
