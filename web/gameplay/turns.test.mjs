import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createTurns,
  initiativeOrder,
  controlZoneCost,
} from './turns.mjs'
import {
  initiativeOrder as combatInitiative,
  resolveAttack,
  runReactionChain,
} from './combat.mjs'

function sampleConfig() {
  return {
    width: 5,
    height: 3,
    units: [
      {id: 'a', team: 'red', initiative: 10, ap: 4, x: 0, y: 1, sight: 2},
      {id: 'b', team: 'blue', initiative: 10, ap: 3, x: 3, y: 1, sight: 1},
      {id: 'c', team: 'red', initiative: 5, ap: 2, x: 0, y: 0, sight: 1},
    ],
    zones: [{x: 1, y: 1, cost: 2, team: 'blue'}],
  }
}

test('rejects invalid config and unsafe ids', () => {
  assert.throws(() => createTurns(null), TypeError)
  assert.throws(() => createTurns({units: [], width: 1, height: 1}), TypeError)
  assert.throws(
    () => createTurns({units: [{id: 'a', team: 't', initiative: 1, ap: 1, x: 2, y: 0}], width: 1, height: 1}),
    RangeError,
  )
  assert.throws(
    () =>
      createTurns({
        units: [
          {id: 'a', team: 't', initiative: 1, ap: 1, x: 0, y: 0},
          {id: 'a', team: 't', initiative: 1, ap: 1, x: 0, y: 0},
        ],
        width: 2,
        height: 2,
      }),
    /duplicate/,
  )
  assert.throws(
    () =>
      createTurns({
        units: [{id: '__proto__', team: 't', initiative: 1, ap: 1, x: 0, y: 0}],
        width: 1,
        height: 1,
      }),
    /Unsafe/,
  )
  assert.throws(() => initiativeOrder('nope'), TypeError)
  assert.throws(() => controlZoneCost(0, 0, null, 'red'), TypeError)
})

test('does not mutate caller data; results are JSON-safe', () => {
  const cfg = sampleConfig()
  const snap = JSON.stringify(cfg)
  const t = createTurns(cfg)
  assert.equal(JSON.stringify(cfg), snap)
  cfg.units[0].ap = 0
  cfg.zones[0].cost = 99
  const st = t.begin()
  assert.equal(st.actor, 'a')
  assert.equal(t.list()[0].ap, 4)
  assert.doesNotThrow(() => JSON.stringify(t.snapshot()))
  assert.doesNotThrow(() => JSON.stringify(t.visible('red')))
})

test('initiativeOrder matches combat ties and drives turn order', () => {
  const rows = [
    {id: 'x', initiative: 5},
    {id: 'a', initiative: 10},
    {id: 'b', initiative: 10},
  ]
  assert.deepEqual(
    initiativeOrder(rows).map((r) => r.id),
    combatInitiative(rows).map((r) => r.id),
  )
  const t = createTurns(sampleConfig())
  assert.equal(t.begin().actor, 'a')
  t.commit()
  t.end()
  assert.equal(t.begin().actor, 'b')
})

test('phases, AP spend, control zone move cost, rollback before commit', () => {
  const t = createTurns(sampleConfig())
  assert.equal(t.begin().phase, 'upkeep')
  assert.equal(t.advance().phase, 'move')
  const moved = t.move(1, 1)
  assert.equal(moved.steps, 1)
  assert.equal(moved.zone, 2)
  assert.equal(moved.cost, 3)
  assert.equal(moved.ap, 1)
  t.spend(1)
  assert.equal(t.status().ap, 0)
  assert.throws(() => t.spend(1), /insufficient/)
  const mid = t.list().find((u) => u.id === 'a')
  assert.deepEqual({x: mid.x, y: mid.y, ap: mid.ap}, {x: 1, y: 1, ap: 0})
  t.rollback()
  const back = t.list().find((u) => u.id === 'a')
  assert.deepEqual({x: back.x, y: back.y, ap: back.ap}, {x: 0, y: 1, ap: 4})
  assert.equal(t.status().phase, 'upkeep')
  assert.equal(t.status().committed, false)
})

test('commit locks turn; end advances round; reaction interrupt resumes', () => {
  const t = createTurns(sampleConfig())
  t.begin()
  t.advance()
  t.move(1, 0)
  const interrupted = t.react('b')
  assert.equal(interrupted.actor, 'b')
  assert.equal(interrupted.reacting, true)
  assert.throws(() => t.commit(), /reaction/)
  assert.throws(() => t.rollback(), /reaction/)
  t.spend(1)
  const resumed = t.resume()
  assert.equal(resumed.actor, 'a')
  assert.equal(resumed.reacting, false)
  assert.equal(t.list().find((u) => u.id === 'b').ap, 2)
  t.commit()
  assert.equal(t.status().committed, true)
  assert.throws(() => t.rollback(), /committed/)
  assert.throws(() => t.spend(0), /commit/)
  assert.throws(() => t.advance(), /commit/)
  assert.throws(() => t.move(2, 0), /commit/)
  assert.throws(() => t.react('c'), /commit/)
  t.end()
  assert.equal(t.status().open, false)
  assert.equal(t.begin().actor, 'b')
})

test('rejects reaction cycles and moves onto occupied cells', () => {
  const t = createTurns(sampleConfig())
  t.begin()
  t.advance()
  assert.throws(() => t.move(0, 0), /occupied/)
  t.move(1, 0)
  t.react('b')
  assert.throws(() => t.react('a'), /cycle/)
  assert.throws(() => t.react('b'), /self/)
  t.resume()
})

test('team visible cells accumulate explored memory', () => {
  const t = createTurns(sampleConfig())
  t.begin()
  const v1 = t.visible('red')
  assert.ok(v1.visible.some((c) => c.x === 0 && c.y === 1))
  assert.ok(v1.explored.length >= v1.visible.length)
  t.advance()
  t.move(2, 1)
  const v2 = t.visible('red')
  assert.ok(v2.explored.length >= v1.explored.length)
  assert.ok(v2.visible.some((c) => c.x === 2 && c.y === 1))
  const blue = t.visible('blue')
  assert.equal(blue.team, 'blue')
  assert.ok(blue.visible.every((c) => typeof c.x === 'number'))
})

test('integrates with combat resolveAttack and reaction chain', () => {
  const t = createTurns(sampleConfig())
  t.begin()
  t.advance()
  t.advance()
  assert.equal(t.status().phase, 'action')
  t.spend(1)
  const attacker = {id: 'a', power: 6, ap: t.status().ap}
  const target = {id: 'b', hp: 10, armor: 1}
  const hit = resolveAttack(attacker, target, {cost: 1, cover: 0, reaction: true})
  assert.equal(hit.damage, 5)
  assert.ok(hit.events.includes('reaction triggered'))
  const chain = runReactionChain('b', (id) => (id === 'b' ? ['a'] : []))
  assert.deepEqual(chain.order, ['b', 'a'])
  t.react('b')
  t.resume()
  t.commit()
  t.end()
})

test('snapshot restore is atomic and round-trips', () => {
  const t = createTurns(sampleConfig())
  t.begin()
  t.advance()
  t.move(1, 0)
  const mid = t.snapshot()
  const midJson = JSON.stringify(mid)
  t.react('b')
  const reacting = t.snapshot()
  const reactingJson = JSON.stringify(reacting)
  t.resume()
  t.commit()
  const committed = t.snapshot()
  const committedJson = JSON.stringify(committed)
  assert.equal(committed.checkpoint, null)
  assert.equal(committed.stack.length, 0)

  t.end()
  t.begin()
  t.restore(JSON.parse(midJson))
  assert.deepEqual(t.snapshot(), JSON.parse(midJson))
  assert.equal(t.status().actor, 'a')
  assert.equal(t.status().phase, 'move')

  t.restore(JSON.parse(reactingJson))
  assert.deepEqual(t.snapshot(), JSON.parse(reactingJson))
  assert.equal(t.status().actor, 'b')
  assert.equal(t.status().reacting, true)

  t.restore(JSON.parse(committedJson))
  assert.deepEqual(t.snapshot(), JSON.parse(committedJson))
  assert.equal(t.status().committed, true)

  const pristine = t.snapshot()
  const pristineJson = JSON.stringify(pristine)
  assert.throws(() => t.restore({...pristine, width: 99}), /mismatch/)
  assert.deepEqual(t.snapshot(), JSON.parse(pristineJson))

  const forgedAp = JSON.parse(pristineJson)
  forgedAp.units[0].ap = forgedAp.units[0].maxAp + 1
  assert.throws(() => t.restore(forgedAp), /ap exceeds/)
  assert.deepEqual(t.snapshot(), JSON.parse(pristineJson))

  const forgedTeam = JSON.parse(pristineJson)
  forgedTeam.units[0].team = 'forged'
  assert.throws(() => t.restore(forgedTeam), /team/)
  assert.deepEqual(t.snapshot(), JSON.parse(pristineJson))

  const forgedMax = JSON.parse(pristineJson)
  forgedMax.units[0].maxAp = forgedMax.units[0].maxAp + 3
  assert.throws(() => t.restore(forgedMax), /maxAp/)
  assert.deepEqual(t.snapshot(), JSON.parse(pristineJson))

  const forgedId = JSON.parse(pristineJson)
  forgedId.units[0].id = 'ghost'
  assert.throws(() => t.restore(forgedId), /unknown|missing/)
  assert.deepEqual(t.snapshot(), JSON.parse(pristineJson))

  const forgedPhase = JSON.parse(pristineJson)
  forgedPhase.phaseIndex = 99
  assert.throws(() => t.restore(forgedPhase), /phaseIndex/)
  assert.deepEqual(t.snapshot(), JSON.parse(pristineJson))

  const forgedExplored = JSON.parse(pristineJson)
  forgedExplored.explored.red = ['9,9']
  assert.throws(() => t.restore(forgedExplored), /bounds/)
  assert.deepEqual(t.snapshot(), JSON.parse(pristineJson))

  t.restore(JSON.parse(midJson))
  const withCp = t.snapshot()
  const withCpJson = JSON.stringify(withCp)
  const forgedCp = JSON.parse(withCpJson)
  forgedCp.checkpoint.units[0].x = 99
  assert.throws(() => t.restore(forgedCp), /outside|bounds/)
  assert.deepEqual(t.snapshot(), JSON.parse(withCpJson))

  const forgedStack = JSON.parse(reactingJson)
  forgedStack.stack.push({actorId: 'b', phaseIndex: 0, ap: 1})
  assert.throws(() => t.restore(forgedStack), /cycle/)
  assert.deepEqual(t.snapshot(), JSON.parse(withCpJson))

  const badStackAp = JSON.parse(reactingJson)
  badStackAp.stack[0].ap = 99
  assert.throws(() => t.restore(badStackAp), /ap exceeds/)
  assert.deepEqual(t.snapshot(), JSON.parse(withCpJson))

  const badStackPhase = JSON.parse(reactingJson)
  badStackPhase.stack[0].phaseIndex = 99
  assert.throws(() => t.restore(badStackPhase), /phase/)
  assert.deepEqual(t.snapshot(), JSON.parse(withCpJson))

  const badStackActor = JSON.parse(reactingJson)
  badStackActor.stack[0].actorId = 'ghost'
  assert.throws(() => t.restore(badStackActor), /unknown/)
  assert.deepEqual(t.snapshot(), JSON.parse(withCpJson))
})
