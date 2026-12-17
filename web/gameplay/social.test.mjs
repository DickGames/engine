import test from 'node:test'
import assert from 'node:assert/strict'
import { assignRoles, scheduleAt, createRelations } from './social.mjs'

test('assignRoles validates agents and jobs', () => {
  assert.throws(() => assignRoles(null, []), TypeError)
  assert.throws(() => assignRoles([], null), TypeError)
  assert.throws(() => assignRoles([{ id: '', skills: {} }], []), TypeError)
  assert.throws(() => assignRoles([{ id: 'a', skills: { cook: NaN } }], []), TypeError)
  assert.throws(() => assignRoles([{ id: 'a', skills: {}, available: 1 }], []), TypeError)
  assert.throws(
    () => assignRoles([{ id: 'a', skills: {} }, { id: 'a', skills: {} }], []),
    /duplicate agent/,
  )
  assert.throws(() => assignRoles([], [{ id: 'j', role: '' }]), TypeError)
  assert.throws(() => assignRoles([], [{ id: 'j', role: 'x', priority: Infinity }]), TypeError)
})

test('assignRoles: priority then skill, stable ties, unique, no mutation', () => {
  const agents = [
    { id: 'b', skills: { guard: 5, cook: 1 } },
    { id: 'a', skills: { guard: 5, cook: 9 } },
    { id: 'c', skills: { cook: 2 }, available: false },
    { id: 'd', skills: { scout: 3 } },
  ]
  const jobs = [
    { id: 'j2', role: 'cook', priority: 1 },
    { id: 'j1', role: 'guard', priority: 10 },
    { id: 'j3', role: 'scout', priority: 1 },
    { id: 'j4', role: 'mage', priority: 99 },
  ]
  const before = JSON.stringify({ agents, jobs })
  const out = assignRoles(agents, jobs)
  assert.equal(JSON.stringify({ agents, jobs }), before)
  assert.deepEqual(out, [
    { agent: 'a', job: 'j1' },
    { agent: 'b', job: 'j2' },
    { agent: 'd', job: 'j3' },
  ])
  assert.equal(JSON.stringify(out), JSON.stringify(JSON.parse(JSON.stringify(out))))
  assert.deepEqual(assignRoles(agents, jobs), out)
})

test('scheduleAt validates and wraps midnight windows', () => {
  assert.throws(() => scheduleAt(null, 0), TypeError)
  assert.throws(() => scheduleAt([{ id: 'x', start: 1.5, end: 2 }], 0), RangeError)
  assert.throws(() => scheduleAt([{ id: 'x', start: 0, end: 1 }], 1.2), RangeError)
  assert.throws(
    () => scheduleAt([{ id: 'a', start: 0, end: 1 }, { id: 'a', start: 2, end: 3 }], 0),
    /duplicate schedule/,
  )

  const schedule = [
    { id: 'day', start: 480, end: 1080 },
    { id: 'sleep', start: 1320, end: 420 },
    { id: 'all', start: 100, end: 100 },
  ]
  const copy = JSON.stringify(schedule)
  assert.deepEqual(
    scheduleAt(schedule, 100).map((e) => e.id),
    ['all', 'sleep'],
  )
  assert.deepEqual(
    scheduleAt(schedule, 500).map((e) => e.id),
    ['all', 'day'],
  )
  assert.deepEqual(
    scheduleAt(schedule, 1400).map((e) => e.id),
    ['all', 'sleep'],
  )
  assert.deepEqual(
    scheduleAt(schedule, -40).map((e) => e.id),
    ['all', 'sleep'],
  )
  assert.equal(JSON.stringify(schedule), copy)
})

test('createRelations: bounds, directed pairs, snapshot restore, errors', () => {
  assert.throws(() => createRelations({ min: 1, max: 0 }), RangeError)
  const r = createRelations({ min: -1, max: 1 })
  assert.throws(() => r.changeTrust('', 'b', 1), TypeError)
  assert.throws(() => r.changeTrust('a', 'a', 1), /differ/)
  assert.throws(() => r.changeReputation('a', 'b', NaN), TypeError)

  assert.equal(r.trust('a', 'b'), 0)
  assert.equal(r.changeTrust('a', 'b', 0.4), 0.4)
  assert.equal(r.changeTrust('a', 'b', 2), 1)
  assert.equal(r.changeReputation('a', 'b', -0.5), -0.5)
  assert.equal(r.reputation('b', 'a'), 0)
  assert.equal(r.changeReputation('b', 'a', 0.25), 0.25)

  const snap = r.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  assert.deepEqual(
    snap.entries.map((e) => [e.from, e.to]),
    [
      ['a', 'b'],
      ['b', 'a'],
    ],
  )
  snap.entries[0].trust = 0

  const r2 = createRelations({ min: 0, max: 10 })
  r2.restore(r.snapshot())
  assert.equal(r2.trust('a', 'b'), 1)
  assert.equal(r2.reputation('b', 'a'), 0.25)
  assert.throws(() => r2.restore({ min: 0, max: 1, entries: null }), TypeError)
  assert.throws(
    () =>
      r2.restore({
        min: 0,
        max: 1,
        entries: [
          { from: 'a', to: 'b', trust: 0, reputation: 0 },
          { from: 'a', to: 'b', trust: 1, reputation: 0 },
        ],
      }),
    /duplicate snapshot/,
  )
})
