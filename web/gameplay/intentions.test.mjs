import test from 'node:test'
import assert from 'node:assert/strict'
import { createIntentions } from './intentions.mjs'
import intentionsDefault from './intentions.mjs'

const baseConfig = {
  now: 0,
  needs: [
    { id: 'hunger', level: 100, decay: 10, critical: 30 },
    { id: 'duty', level: 80, decay: 2, deadlineAt: 18 },
  ],
  tasks: [
    { id: 'eat', duration: 5, priority: 50, satisfies: 'hunger', resources: ['kitchen'], risk: 0 },
    {
      id: 'work',
      duration: 15,
      priority: 40,
      satisfies: 'duty',
      resources: ['bench'],
      risk: 2,
      qualifications: ['smith'],
    },
  ],
  agents: [
    { id: 'alice', qualifications: ['smith'] },
    { id: 'bob', qualifications: [] },
  ],
  maxPlanNodes: 200,
  horizon: 60,
}

test('default export exposes createIntentions', () => {
  assert.equal(intentionsDefault.createIntentions, createIntentions)
})

test('createIntentions validates config and rejects invalid input', () => {
  assert.throws(() => createIntentions(null), TypeError)
  assert.throws(() => createIntentions({ needs: [], tasks: [], agents: [] }), RangeError)
  assert.throws(
    () =>
      createIntentions({
        needs: [{ id: 'n', level: 1 }],
        tasks: [{ id: 't', duration: 1, satisfies: 'missing' }],
        agents: [{ id: 'a' }],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      createIntentions({
        needs: [{ id: 'n', level: 1 }],
        tasks: [{ id: 't', duration: 0 }],
        agents: [{ id: 'a' }],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      createIntentions({
        needs: [{ id: '__proto__', level: 1 }],
        tasks: [{ id: 't', duration: 1 }],
        agents: [{ id: 'a' }],
      }),
    TypeError,
  )
  assert.throws(() => createIntentions({ ...baseConfig, maxPlanNodes: -1 }), TypeError)
  assert.throws(() => createIntentions({ ...baseConfig, agents: [] }), RangeError)
})

test('plan: competing hunger vs work deadline and stable risk ties', () => {
  const cfg = cloneCfg(baseConfig)
  const b = createIntentions(cfg)
  const before = JSON.stringify(cfg)
  const early = b.plan('alice')
  assert.equal(JSON.stringify(cfg), before)
  assert.equal(early.status, 'found')
  assert.ok(early.steps.length >= 1)
  assert.equal(early.steps[0].taskId, 'work')

  const hungry = createIntentions({
    ...baseConfig,
    needs: [
      { id: 'hunger', level: 95, decay: 1, critical: 40 },
      { id: 'duty', level: 5, decay: 0, deadlineAt: 200 },
    ],
  })
  const late = hungry.plan('alice')
  assert.equal(late.status, 'found')
  assert.equal(late.steps[0].taskId, 'eat')

  const tied = createIntentions({
    now: 0,
    needs: [{ id: 'a', level: 10, decay: 0 }],
    tasks: [
      { id: 'b', duration: 1, priority: 5, satisfies: 'a', risk: 1 },
      { id: 'a', duration: 1, priority: 5, satisfies: 'a', risk: 1 },
    ],
    agents: [{ id: 'x' }],
    horizon: 5,
    maxPlanNodes: 50,
  })
  const p = tied.plan('x')
  assert.deepEqual(
    p.steps.map((s) => s.taskId),
    ['a'],
  )
})

test('tick decays needs, completes tasks, no caller mutation', () => {
  const cfg = cloneCfg(baseConfig)
  const b = createIntentions(cfg)
  b.start({ agentId: 'alice', taskId: 'eat' })
  const snapNeeds = b.snapshot().needs.find((n) => n.id === 'hunger').level
  b.tick(3)
  const mid = b.snapshot()
  assert.ok(mid.needs.find((n) => n.id === 'hunger').level < snapNeeds)
  assert.equal(mid.running.length, 1)
  const done = b.tick(6)
  assert.deepEqual(done.completed, ['alice'])
  assert.equal(b.snapshot().running.length, 0)
  assert.equal(JSON.stringify(cfg), JSON.stringify(cloneCfg(baseConfig)))
})

test('cancel persists progress and start resumes', () => {
  const b = createIntentions(baseConfig)
  b.start({ agentId: 'alice', taskId: 'work' })
  b.tick(5)
  const cancelled = b.cancel({ agentId: 'alice' })
  assert.equal(cancelled.progress, 5)
  assert.equal(b.snapshot().progress.length, 1)
  assert.equal(b.snapshot().progress[0].progress, 5)
  const restarted = b.start({ agentId: 'alice', taskId: 'work' })
  assert.equal(restarted.progress, 5)
  assert.equal(b.snapshot().progress.length, 0)
})

test('handover transfers reservations and progress; blocked when unqualified', () => {
  const b = createIntentions(baseConfig)
  b.start({ agentId: 'alice', taskId: 'work' })
  b.tick(4)
  const bad = b.handover({ fromAgent: 'alice', toAgent: 'bob', taskId: 'work' })
  assert.equal(bad.ok, false)
  assert.equal(bad.reason, 'unqualified')
  const snap = b.snapshot()
  assert.equal(snap.running[0].agentId, 'alice')
  assert.equal(snap.running[0].progress, 4)

  const ok = b.handover({ fromAgent: 'alice', toAgent: 'bob', taskId: 'work' })
  assert.equal(ok.ok, false)
  assert.equal(ok.reason, 'unqualified')

  b.cancel({ agentId: 'alice' })
  b.start({ agentId: 'alice', taskId: 'eat' })
  b.tick(5)
  const eatHand = b.handover({ fromAgent: 'alice', toAgent: 'bob', taskId: 'eat' })
  assert.equal(eatHand.ok, true)
  assert.equal(eatHand.toAgent, 'bob')
  assert.equal(eatHand.progress, 1)
  const after = b.snapshot()
  assert.equal(after.running[0].agentId, 'bob')
  assert.equal(after.reserves[0].agentId, 'bob')
})

test('blocked handover when target busy or wrong task', () => {
  const b = createIntentions(baseConfig)
  b.start({ agentId: 'alice', taskId: 'eat' })
  assert.throws(() => b.start({ agentId: 'bob', taskId: 'eat' }), /unavailable/)
  b.cancel({agentId:'alice'})
  b.start({agentId:'alice',taskId:'work'})
  b.start({ agentId: 'bob', taskId: 'eat' })
  assert.equal(b.handover({fromAgent:'alice',toAgent:'bob',taskId:'work'}).reason,'target_busy')
  assert.throws(() => b.start({ agentId: 'bob', taskId: 'eat' }), /already running|unavailable/)
  b.cancel({ agentId: 'bob' })
  const busy = b.handover({ fromAgent: 'alice', toAgent: 'bob', taskId: 'eat' })
  assert.equal(busy.ok, false)
  assert.equal(busy.reason, 'not_running')
})

test('JSON snapshot roundtrip and atomic restore on invalid snapshot', () => {
  const b = createIntentions(baseConfig)
  b.start({ agentId: 'alice', taskId: 'work' })
  b.tick(2)
  const snap = b.snapshot()
  const json = JSON.parse(JSON.stringify(snap))
  assert.deepEqual(json.needs.map((n) => n.id), ['duty', 'hunger'])
  assert.ok(json.running.length === 1)
  const clone = createIntentions(baseConfig)
  clone.restore(json)
  assert.deepEqual(clone.snapshot(), b.snapshot())

  const corrupt = { ...json, running: [...json.running, json.running[0]] }
  assert.throws(() => b.restore(corrupt), /duplicate running/)
  assert.deepEqual(b.snapshot(), snap)

  assert.throws(() => b.restore({ ...json, needs: [] }), /missing need/)
  assert.deepEqual(b.snapshot(), snap)
})

test('start cancel handover validate arguments', () => {
  const b = createIntentions(baseConfig)
  assert.throws(() => b.start(null), TypeError)
  assert.throws(() => b.start({ agentId: 'alice', taskId: 'nope' }), RangeError)
  assert.throws(() => b.cancel({ agentId: 'ghost' }), RangeError)
  assert.throws(() => b.cancel({ agentId: 'alice' }), /no running/)
  assert.throws(() => b.plan('ghost'), RangeError)
  assert.throws(() => b.tick(-1), RangeError)
  assert.throws(() => b.handover({ fromAgent: 'alice', toAgent: 'alice', taskId: 'eat' }), RangeError)
  b.start({ agentId: 'alice', taskId: 'work' })
  assert.throws(() => b.start({ agentId: 'bob', taskId: 'work' }), /qualifications/)
})

test('plan budget when maxPlanNodes exhausted', () => {
  const b = createIntentions({ ...baseConfig, maxPlanNodes: 0 })
  const r = b.plan('alice')
  assert.equal(r.status, 'budget')
  assert.equal(r.visited, 0)
})

function cloneCfg(c) {
  return JSON.parse(JSON.stringify(c))
}