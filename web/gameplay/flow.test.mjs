import test from 'node:test'
import assert from 'node:assert/strict'
import advance, {advance as named, interrupt} from './flow.mjs'

test('named and default exports match', () => {
  assert.equal(advance, named)
})

test('rejects invalid program, facts, and snapshot', () => {
  assert.throws(() => advance(null, null, {}), TypeError)
  assert.throws(() => advance({type: 'action'}, null, {}), TypeError)
  assert.throws(() => advance({type: 'action', id: ''}, null, {}), TypeError)
  assert.throws(() => advance({type: 'action', id: '__proto__'}, null, {}), /Unsafe/)
  assert.throws(() => advance({type: 'wait', until: 'x', timeout: -1}, null, {}), RangeError)
  assert.throws(() => advance({type: 'wait', until: 'x', timeout: 1.5}, null, {}), RangeError)
  assert.throws(() => advance({type: 'sequence', steps: []}, null, {}), TypeError)
  assert.throws(() => advance({type: 'branch', when: 'a', then: null}, null, {}), TypeError)
  assert.throws(
    () => advance({type: 'loop', while: 'a', max: 0, body: {type: 'action', id: 'x'}}, null, {}),
    RangeError,
  )
  assert.throws(() => advance({type: 'nope'}, null, {}), TypeError)
  assert.throws(() => advance({type: 'action', id: 'x', budget: 0}, null, {}), RangeError)
  assert.throws(() => advance({type: 'action', id: 'x'}, null, null), TypeError)
  assert.throws(() => advance({type: 'action', id: 'x'}, null, {a: 1}), TypeError)
  assert.throws(() => advance({type: 'action', id: 'x'}, {status: 'nope'}, {}), TypeError)
  assert.throws(
    () => advance({type: 'action', id: 'x'}, {status: 'waiting', ip: 0, steps: 0, loops: {}}, {}),
    TypeError,
  )
  const cyclic = {type: 'sequence', steps: []}
  cyclic.steps.push(cyclic)
  assert.throws(() => advance(cyclic, null, {}), RangeError)
})

test('does not mutate caller data; results are JSON-safe', () => {
  const program = {
    type: 'sequence',
    steps: [
      {type: 'action', id: 'a'},
      {type: 'wait', until: 'go', timeout: 2},
      {type: 'action', id: 'b'},
    ],
  }
  const facts = {go: false}
  const before = JSON.stringify({program, facts})
  const r = advance(program, null, facts)
  assert.equal(JSON.stringify({program, facts}), before)
  program.steps.push({type: 'action', id: 'hack'})
  facts.go = true
  assert.equal(r.status, 'waiting')
  assert.deepEqual(r.actions, ['a'])
  assert.equal(JSON.stringify(r), JSON.stringify(JSON.parse(JSON.stringify(r))))
})

test('sequence emits actions then completes', () => {
  const p = {
    type: 'sequence',
    steps: [
      {type: 'action', id: 'one'},
      {type: 'action', id: 'two'},
    ],
  }
  const r = advance(p, null, {})
  assert.equal(r.status, 'done')
  assert.deepEqual(r.actions, ['one', 'two'])
  assert.equal(r.snapshot.reason, null)
  const again = advance(p, r.snapshot, {})
  assert.equal(again.status, 'done')
  assert.deepEqual(again.actions, [])
})

test('wait blocks until fact; timeout fails deterministically', () => {
  const p = {
    type: 'sequence',
    steps: [
      {type: 'wait', until: 'ready', timeout: 2},
      {type: 'action', id: 'go'},
    ],
  }
  let r = advance(p, null, {})
  assert.equal(r.status, 'waiting')
  assert.equal(r.snapshot.waitLeft, 2)
  assert.deepEqual(r.actions, [])

  r = advance(p, r.snapshot, {})
  assert.equal(r.status, 'waiting')
  assert.equal(r.snapshot.waitLeft, 1)

  r = advance(p, r.snapshot, {ready: true})
  assert.equal(r.status, 'done')
  assert.deepEqual(r.actions, ['go'])

  const timed = advance(
    {type: 'sequence', steps: [{type: 'wait', until: 'x', timeout: 1}, {type: 'action', id: 'late'}]},
    null,
    {},
  )
  assert.equal(timed.status, 'waiting')
  const fail = advance(
    {type: 'sequence', steps: [{type: 'wait', until: 'x', timeout: 1}, {type: 'action', id: 'late'}]},
    timed.snapshot,
    {},
  )
  assert.equal(fail.status, 'failed')
  assert.equal(fail.snapshot.reason, 'timeout')
  assert.deepEqual(fail.actions, [])

  const zero = advance({type: 'wait', until: 'never', timeout: 0}, null, {})
  assert.equal(zero.status, 'failed')
  assert.equal(zero.snapshot.reason, 'timeout')
})

test('branch chooses then/else with stable false ties', () => {
  const p = {
    type: 'branch',
    when: 'alarm',
    then: {type: 'action', id: 'flee'},
    else: {type: 'action', id: 'loot'},
  }
  assert.deepEqual(advance(p, null, {alarm: true}).actions, ['flee'])
  assert.deepEqual(advance(p, null, {alarm: false}).actions, ['loot'])
  assert.deepEqual(advance(p, null, {}).actions, ['loot'])
  assert.deepEqual(
    advance({type: 'branch', when: 'ok', then: {type: 'action', id: 'yes'}}, null, {}).actions,
    [],
  )
  assert.equal(
    advance({type: 'branch', when: 'ok', then: {type: 'action', id: 'yes'}}, null, {}).status,
    'done',
  )
})

test('loop repeats while fact holds up to max', () => {
  const p = {
    type: 'loop',
    while: 'patrol',
    max: 3,
    body: {type: 'action', id: 'walk'},
  }
  const r = advance(p, null, {patrol: true})
  assert.equal(r.status, 'done')
  assert.deepEqual(r.actions, ['walk', 'walk', 'walk'])

  const once = advance(p, null, {patrol: false})
  assert.equal(once.status, 'done')
  assert.deepEqual(once.actions, [])
})

test('hard budget stops runaway steps and preserves snapshot', () => {
  const p = {
    budget: 3,
    type: 'sequence',
    steps: [
      {type: 'action', id: 'a'},
      {type: 'action', id: 'b'},
      {type: 'action', id: 'c'},
      {type: 'action', id: 'd'},
    ],
  }
  const r = advance(p, null, {})
  assert.equal(r.status, 'budget')
  assert.equal(r.snapshot.reason, 'budget')
  assert.deepEqual(r.actions, ['a', 'b', 'c'])
  assert.equal(r.snapshot.steps, 3)
  const stuck = advance(p, r.snapshot, {})
  assert.equal(stuck.status, 'budget')
  assert.deepEqual(stuck.actions, [])
})

test('interrupt freezes running or waiting flow', () => {
  const p = {
    type: 'sequence',
    steps: [
      {type: 'action', id: 'start'},
      {type: 'wait', until: 'done', timeout: 5},
      {type: 'action', id: 'finish'},
    ],
  }
  const r = advance(p, null, {})
  assert.equal(r.status, 'waiting')
  const stopped = interrupt(r.snapshot)
  assert.equal(stopped.status, 'interrupted')
  assert.equal(stopped.reason, 'interrupt')
  assert.equal(JSON.stringify(r.snapshot.status), JSON.stringify('waiting'))
  const after = advance(p, stopped, {done: true})
  assert.equal(after.status, 'interrupted')
  assert.deepEqual(after.actions, [])
  assert.throws(() => interrupt(advance({type: 'action', id: 'x'}, null, {}).snapshot), RangeError)
})

test('composite program: loop, branch, then wait resume', () => {
  const p = {
    type: 'sequence',
    steps: [
      {type: 'action', id: 'begin'},
      {
        type: 'loop',
        while: 'more',
        max: 2,
        body: {
          type: 'branch',
          when: 'high',
          then: {type: 'action', id: 'hi'},
          else: {type: 'action', id: 'lo'},
        },
      },
      {type: 'wait', until: 'finish', timeout: 3},
      {type: 'action', id: 'end'},
    ],
  }
  let r = advance(p, null, {more: true, high: false})
  assert.equal(r.status, 'waiting')
  assert.deepEqual(r.actions, ['begin', 'lo', 'lo'])

  r = advance(p, r.snapshot, {finish: true})
  assert.equal(r.status, 'done')
  assert.deepEqual(r.actions, ['end'])
})
