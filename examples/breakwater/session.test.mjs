import test from 'node:test'
import assert from 'node:assert/strict'
import {createSession} from './session.mjs'
import {forecast, hash, initial, journal, reachable} from './rules.mjs'

function play(session, to) {
  const boat = session.state.boat
  session.pick(boat)
  assert.equal(session.selected, true)
  session.pick(to)
  assert.ok(session.preview)
  const turn = session.state.turn
  assert.equal(session.confirm(turn), true)
}

function firstTarget(state = initial()) {
  const list = reachable(state).filter(i => i !== state.boat)
  assert.ok(list.length > 0, 'expected a reachable target')
  return list[0]
}

test('fresh session mirrors initial rules state', () => {
  const s = createSession()
  assert.deepEqual(s.state, initial())
  assert.equal(s.selected, false)
  assert.deepEqual(s.targets, [])
  assert.equal(s.preview, null)
  assert.deepEqual(s.actions, [])
})

test('pick boat then target sets selection, targets, and preview', () => {
  const s = createSession()
  const boat = s.state.boat
  s.pick(boat)
  assert.equal(s.selected, true)
  assert.deepEqual(s.targets, reachable(s.state))
  const to = firstTarget(s.state)
  s.pick(to)
  const fc = forecast(s.state, to)
  assert.deepEqual(s.preview, fc)
  assert.equal(s.state.turn, 0)
})

test('cancel clears selection and preview', () => {
  const s = createSession()
  s.pick(s.state.boat)
  s.pick(firstTarget(s.state))
  assert.ok(s.preview)
  s.cancel()
  assert.equal(s.selected, false)
  assert.equal(s.preview, null)
  assert.deepEqual(s.targets, [])
  assert.deepEqual(s.actions, [])
  assert.deepEqual(s.state, initial())
})

test('confirm commits once; second confirm fails without new preview', () => {
  const s = createSession()
  const to = firstTarget()
  s.pick(s.state.boat)
  s.pick(to)
  assert.equal(s.confirm(0), true)
  assert.equal(s.selected, false)
  assert.equal(s.preview, null)
  assert.deepEqual(s.actions, [to])
  assert.deepEqual(s.state, journal([to]))
  assert.equal(s.confirm(0), false)
  assert.equal(s.confirm(1), false)
})

test('stale expectedTurn rejects confirm and leaves preview', () => {
  const s = createSession()
  const to = firstTarget()
  s.pick(s.state.boat)
  s.pick(to)
  const preview = s.preview
  assert.equal(s.confirm(1), false)
  assert.equal(s.confirm(-1), false)
  assert.equal(s.selected, true)
  assert.equal(s.preview, preview)
  assert.deepEqual(s.actions, [])
  assert.deepEqual(s.state, initial())
})

test('replay via actions matches live play and journal hash', () => {
  const live = createSession()
  const a = firstTarget(live.state)
  play(live, a)
  const b = firstTarget(live.state)
  play(live, b)
  const actions = live.actions
  assert.deepEqual(actions, [a, b])

  const restored = createSession(actions)
  assert.deepEqual(restored.state, live.state)
  assert.deepEqual(restored.actions, actions)
  assert.equal(restored.selected, false)
  assert.equal(restored.preview, null)
  assert.equal(hash(restored.state), hash(journal(actions)))
  assert.equal(hash(restored.state), hash(live.state))
})

test('restoration during animation drops uncommitted preview', () => {
  const live = createSession()
  const a = firstTarget(live.state)
  play(live, a)
  live.pick(live.state.boat)
  const pending = firstTarget(live.state)
  live.pick(pending)
  assert.ok(live.preview)
  assert.equal(live.selected, true)
  assert.deepEqual(live.actions, [a])

  const mid = createSession(live.actions)
  assert.deepEqual(mid.actions, [a])
  assert.deepEqual(mid.state, journal([a]))
  assert.equal(mid.selected, false)
  assert.equal(mid.preview, null)
  assert.notEqual(hash(mid.state), hash(live.preview.next))
})

test('restart clears actions and intent', () => {
  const s = createSession()
  play(s, firstTarget())
  s.pick(s.state.boat)
  s.pick(firstTarget(s.state))
  s.restart()
  assert.deepEqual(s.state, initial())
  assert.deepEqual(s.actions, [])
  assert.equal(s.selected, false)
  assert.equal(s.preview, null)
})

test('invalid actions rejected on restore', () => {
  assert.throws(() => createSession([57]), /illegal/)
  assert.throws(() => createSession([999]), /illegal/)
  assert.throws(() => createSession('nope'), TypeError)
})

test('actions getter returns a copy', () => {
  const s = createSession()
  const to = firstTarget()
  play(s, to)
  const copy = s.actions
  copy.push(0)
  assert.deepEqual(s.actions, [to])
})
