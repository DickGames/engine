import test from 'node:test'
import assert from 'node:assert/strict'
import createSquads, {
  createSquads as named,
  planSquads,
  SQUAD_UNASSIGNED_REASONS,
} from './squads.mjs'

function sampleWorld() {
  return {
    members: [
      {id: 'bravo', location: 'yard', morale: 0.7, personality: 0.6},
      {id: 'alpha', location: 'yard', morale: 0.9, personality: 0.8},
      {id: 'child', location: 'yard', morale: 0.4, personality: 0.2, vulnerable: true},
      {id: 'delta', location: 'pier', morale: 0.5, personality: 0.5},
    ],
    shelters: [
      {id: 'bunker', location: 'bunker', capacity: 2},
      {id: 'cave', location: 'cave', capacity: 3},
    ],
    routes: [
      {from: 'yard', to: 'cave', cost: 2},
      {from: 'cave', to: 'yard', cost: 2},
      {from: 'yard', to: 'bunker', cost: 5},
      {from: 'bunker', to: 'yard', cost: 5},
      {from: 'pier', to: 'cave', cost: 4},
      {from: 'cave', to: 'pier', cost: 4},
      {from: 'pier', to: 'bunker', cost: 1},
      {from: 'bunker', to: 'pier', cost: 1},
    ],
  }
}

test('default and named createSquads export match', () => {
  assert.equal(createSquads, named)
})

test('rejects invalid create, member, shelter, route, and restore inputs', () => {
  assert.throws(() => createSquads(null), TypeError)
  assert.throws(() => createSquads({members: null}), TypeError)
  assert.throws(
    () => createSquads({members: [{id: '', location: 'a', morale: 1, personality: 1}]}),
    TypeError,
  )
  assert.throws(
    () => createSquads({members: [{id: '__proto__', location: 'a', morale: 1, personality: 1}]}),
    /Unsafe/,
  )
  assert.throws(
    () => createSquads({members: [{id: 'a', location: 'a', morale: 1.5, personality: 0}]}),
    RangeError,
  )
  assert.throws(
    () => createSquads({members: [{id: 'a', location: 'a', morale: 0, personality: -0.1}]}),
    RangeError,
  )
  assert.throws(
    () =>
      createSquads({
        members: [
          {id: 'a', location: 'x', morale: 1, personality: 1},
          {id: 'a', location: 'y', morale: 0, personality: 0},
        ],
      }),
    /duplicate member/,
  )
  assert.throws(() => createSquads({shelters: [{id: 's', location: 's', capacity: 0}]}), RangeError)
  assert.throws(
    () => createSquads({shelters: [{id: 's', location: 's', capacity: 1, occupied: 2}]}),
    RangeError,
  )
  assert.throws(() => createSquads({routes: [{from: 'a', to: 'b', cost: -1}]}), TypeError)
  assert.throws(
    () =>
      createSquads({
        routes: [
          {from: 'a', to: 'b', cost: 1},
          {from: 'a', to: 'b', cost: 2},
        ],
      }),
    /duplicate route/,
  )

  const s = createSquads(sampleWorld())
  assert.throws(() => s.addMember({id: 'alpha', location: 'yard', morale: 1, personality: 1}), /duplicate/)
  assert.throws(() => s.addShelter({id: 'cave', location: 'cave', capacity: 1}), /duplicate/)
  assert.throws(() => s.addRoute({from: 'yard', to: 'cave', cost: 9}), /duplicate/)
  assert.throws(() => s.casualty('missing'), /Unknown member/)
  assert.throws(() => s.setOccupied('missing', 0), /Unknown shelter/)
  assert.throws(() => s.setOccupied('cave', 9), /exceeds/)
  assert.throws(() => s.restore(null), TypeError)
  assert.throws(() => s.restore({version: 2, members: [], shelters: [], routes: [], plan: null}), RangeError)
})

test('does not mutate caller inputs; planSquads is pure and JSON-safe', () => {
  const world = sampleWorld()
  const before = JSON.stringify(world)
  const plan = planSquads(world)
  world.members[0].morale = 0
  world.shelters[0].capacity = 99
  world.routes[0].cost = 99
  assert.equal(JSON.stringify(world) !== before, true)
  const again = planSquads(JSON.parse(before))
  assert.deepEqual(again, plan)
  assert.equal(JSON.stringify(plan), JSON.stringify(JSON.parse(JSON.stringify(plan))))
  assert.deepEqual(
    plan.assignments.map((a) => a.member),
    [...plan.assignments.map((a) => a.member)].sort(),
  )
  assert.deepEqual(
    plan.unassigned.map((u) => u.member),
    [...plan.unassigned.map((u) => u.member)].sort(),
  )
})

test('elects leader by morale*personality with stable id ties; escorts vulnerable', () => {
  const plan = planSquads(sampleWorld())
  assert.equal(plan.leader, 'alpha')
  const child = plan.assignments.find((a) => a.member === 'child')
  assert.ok(child)
  assert.equal(child.role, 'ward')
  assert.ok(child.pair)
  const escort = plan.assignments.find((a) => a.member === child.pair)
  assert.ok(escort)
  assert.equal(escort.role, 'escort')
  assert.equal(escort.pair, 'child')
  assert.equal(escort.shelter, child.shelter)
  assert.equal(plan.unassigned.length, 0)
  assert.equal(SQUAD_UNASSIGNED_REASONS.no_escort, 'no_escort')
})

test('deterministic across identical worlds and stable shelter cost preference', () => {
  const a = planSquads(sampleWorld())
  const b = planSquads(sampleWorld())
  assert.deepEqual(a, b)
  const alpha = a.assignments.find((x) => x.member === 'alpha')
  assert.equal(alpha.shelter, 'cave')
  assert.deepEqual(alpha.path, ['yard', 'cave'])
  assert.equal(alpha.cost, 2)
})

test('explicit unassigned reasons: capacity, no_route, no_escort, no_shelter, dead', () => {
  const capacity = planSquads({
    members: [
      {id: 'a', location: 'x', morale: 1, personality: 1},
      {id: 'b', location: 'x', morale: 0.5, personality: 0.5},
    ],
    shelters: [{id: 's', location: 's', capacity: 1}],
    routes: [
      {from: 'x', to: 's', cost: 1},
      {from: 's', to: 'x', cost: 1},
    ],
  })
  assert.equal(capacity.assignments.length, 1)
  assert.deepEqual(capacity.unassigned, [{member: 'b', reason: 'capacity'}])

  const noRoute = planSquads({
    members: [{id: 'a', location: 'island', morale: 1, personality: 1}],
    shelters: [{id: 's', location: 's', capacity: 1}],
    routes: [],
  })
  assert.deepEqual(noRoute.unassigned, [{member: 'a', reason: 'no_route'}])

  const noEscort = planSquads({
    members: [{id: 'kid', location: 'x', morale: 0.2, personality: 0.1, vulnerable: true}],
    shelters: [{id: 's', location: 's', capacity: 2}],
    routes: [
      {from: 'x', to: 's', cost: 1},
      {from: 's', to: 'x', cost: 1},
    ],
  })
  assert.deepEqual(noEscort.unassigned, [{member: 'kid', reason: 'no_escort'}])

  const noShelter = planSquads({
    members: [{id: 'a', location: 'x', morale: 1, personality: 1}],
    shelters: [],
    routes: [],
  })
  assert.deepEqual(noShelter.unassigned, [{member: 'a', reason: 'no_shelter'}])

  const dead = planSquads({
    members: [{id: 'a', location: 'x', morale: 1, personality: 1, alive: false}],
    shelters: [{id: 's', location: 'x', capacity: 1}],
    routes: [],
  })
  assert.deepEqual(dead.unassigned, [{member: 'a', reason: 'dead'}])
  assert.equal(dead.leader, null)
})

test('casualty of leader lowers morale, re-elects, and replans; occupied shelters replan', () => {
  const s = createSquads(sampleWorld())
  const first = s.plan()
  assert.equal(first.leader, 'alpha')
  const after = s.casualty('alpha')
  assert.notEqual(after.leader, 'alpha')
  assert.equal(after.leader, 'bravo')
  const dead = after.unassigned.find((u) => u.member === 'alpha')
  assert.deepEqual(dead, {member: 'alpha', reason: 'dead'})
  const snap = s.snapshot()
  const bravo = snap.members.find((m) => m.id === 'bravo')
  assert.ok(bravo.morale < 0.7)
  assert.equal(bravo.alive, true)

  const full = s.setOccupied('cave', 3)
  const caveFree = full.shelters.find((sh) => sh.id === 'cave')
  assert.equal(caveFree.free, 0)
  assert.ok(full.assignments.every((a) => a.shelter !== 'cave') || full.unassigned.length > 0)
})

test('snapshot is JSON-roundtrippable, stable, restore atomic on failure', () => {
  const s = createSquads(sampleWorld())
  s.plan()
  s.casualty('delta')
  const snap = s.snapshot()
  assert.equal(snap.version, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap)
  assert.deepEqual(
    snap.members.map((m) => m.id),
    [...snap.members.map((m) => m.id)].sort(),
  )
  assert.deepEqual(
    snap.shelters.map((sh) => sh.id),
    [...snap.shelters.map((sh) => sh.id)].sort(),
  )

  const other = createSquads({
    members: [{id: 'solo', location: 'x', morale: 1, personality: 1}],
    shelters: [{id: 'hut', location: 'x', capacity: 1}],
    routes: [],
  })
  other.plan()
  const kept = other.snapshot()
  assert.throws(
    () =>
      other.restore({
        ...snap,
        plan: {
          ...snap.plan,
          shelters: [
            ...snap.plan.shelters,
            {
              id: 'bad',
              location: 'bad',
              capacity: 1,
              occupied: 0,
              reserved: 0,
              free: 2,
            },
          ],
        },
      }),
    /occupancy mismatch|Unsafe|Expected/,
  )
  assert.deepEqual(other.snapshot(), kept)

  const restored = other.restore(snap)
  assert.deepEqual(restored, snap)
  assert.notEqual(restored.members, snap.members)
  assert.deepEqual(other.plan(), snap.plan)
})
