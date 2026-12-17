import test from 'node:test'
import assert from 'node:assert/strict'
import { createCampaign } from './campaign.mjs'

function base(extra = {}) {
  return createCampaign({
    scenes: ['dock', 'cave'],
    actors: { hero: { scene: 'dock', inventory: [] } },
    capacity: 2,
    rewards: {
      key: { item: 'key', flags: ['has_key'], reputation: 1 },
      gem: { item: 'gem', flags: ['wealthy'], reputation: 2 },
      seal: { flags: ['seal'], reputation: -1 },
    },
    ...extra,
  })
}

test('rejects invalid config and unsafe ids', () => {
  assert.throws(() => createCampaign(null), TypeError)
  assert.throws(() => createCampaign({ scenes: [], actors: { a: { scene: 'x' } }, capacity: 1 }), TypeError)
  assert.throws(
    () => createCampaign({ scenes: ['dock'], actors: {}, capacity: 1 }),
    TypeError,
  )
  assert.throws(
    () =>
      createCampaign({
        scenes: ['dock'],
        actors: { hero: { scene: 'missing' } },
        capacity: 1,
      }),
    /unknown/i,
  )
  assert.throws(
    () =>
      createCampaign({
        scenes: ['dock', 'dock'],
        actors: { hero: { scene: 'dock' } },
        capacity: 1,
      }),
    /duplicate/,
  )
  assert.throws(
    () =>
      createCampaign({
        scenes: ['dock'],
        actors: { hero: { scene: 'dock', inventory: ['a', 'a'] } },
        capacity: 2,
      }),
    /duplicate/,
  )
  assert.throws(
    () =>
      createCampaign({
        scenes: ['dock'],
        actors: { hero: { scene: 'dock', inventory: ['a', 'b'] } },
        capacity: 1,
      }),
    /capacity/,
  )
  assert.throws(
    () =>
      createCampaign({
        scenes: ['dock'],
        actors: { hero: { scene: 'dock' } },
        capacity: 1,
        rewards: { x: {} },
      }),
    TypeError,
  )
  assert.throws(
    () =>
      createCampaign({
        scenes: ['__proto__'],
        actors: { hero: { scene: '__proto__' } },
        capacity: 1,
      }),
    /Unsafe/,
  )
})

test('transferActor moves actor and exposes scene facts to dependent quests', () => {
  const c = base()
  assert.deepEqual(c.facts('hero'), ['scene:dock'])
  const moved = c.transferActor('hero', 'cave')
  assert.equal(moved.actors.hero.scene, 'cave')
  assert.deepEqual(c.facts('hero'), ['scene:cave'])
  assert.deepEqual(c.getActor('hero'), { scene: 'cave', inventory: [] })
  assert.throws(() => c.transferActor('hero', 'void'), /Unknown scene/)
  assert.throws(() => c.transferActor('npc', 'dock'), /Unknown actor/)
})

test('resolveQuest applies flags, reputation, and unique items transactionally', () => {
  const c = base()
  c.transferActor('hero', 'cave')
  const snap = c.resolveQuest('hero', { rewardsClaimed: { key: true } })
  assert.deepEqual(snap.actors.hero.inventory, ['key'])
  assert.deepEqual(snap.flags, ['has_key'])
  assert.equal(snap.reputation, 1)
  assert.deepEqual(snap.claimed, ['key'])
  assert.deepEqual(c.facts('hero'), ['has_key', 'scene:cave'])
})

test('capacity failure is atomic and does not mutate caller inputs', () => {
  const empty = base({ capacity: 1 })
  assert.throws(
    () => empty.resolveQuest('hero', { rewardsClaimed: { key: true, gem: true } }),
    /capacity/i,
  )
  assert.deepEqual(empty.snapshot().actors.hero.inventory, [])
  assert.deepEqual(empty.snapshot().claimed, [])

  const c = base({ capacity: 1 })
  c.resolveQuest('hero', { rewardsClaimed: { key: true } })
  const before = c.snapshot()
  const quest = { rewardsClaimed: { gem: true } }
  assert.throws(() => c.resolveQuest('hero', quest), /capacity/i)
  assert.deepEqual(c.snapshot(), before)
  quest.rewardsClaimed.gem = false
  assert.equal(before.claimed[0], 'key')

  const input = {
    scenes: ['dock', 'cave'],
    actors: { hero: { scene: 'dock', inventory: ['torch'] } },
    capacity: 2,
    rewards: { key: { item: 'key', flags: ['has_key'], reputation: 1 } },
  }
  const c2 = createCampaign(input)
  input.actors.hero.inventory.push('mutated')
  input.scenes.push('extra')
  assert.deepEqual(c2.getActor('hero').inventory, ['torch'])
  assert.deepEqual(c2.snapshot().scenes, ['cave', 'dock'])
})

test('double claim is prevented on return and replay', () => {
  const c = base()
  c.resolveQuest('hero', { rewardsClaimed: { key: true } })
  c.transferActor('hero', 'cave')
  c.transferActor('hero', 'dock')
  const again = c.resolveQuest('hero', { rewardsClaimed: { key: true } })
  assert.deepEqual(again.actors.hero.inventory, ['key'])
  assert.equal(again.reputation, 1)
  assert.deepEqual(again.claimed, ['key'])
  assert.deepEqual(again.flags, ['has_key'])

  // Replaying a richer quest snapshot only grants newly claimed rewards.
  const multi = c.resolveQuest('hero', { rewardsClaimed: { key: true, seal: true } })
  assert.deepEqual(multi.flags, ['has_key', 'seal'])
  assert.equal(multi.reputation, 0)
  assert.deepEqual(multi.claimed, ['key', 'seal'])
  assert.deepEqual(multi.actors.hero.inventory, ['key'])
})

test('snapshot JSON round-trip is stable and restore is atomic', () => {
  const c = base()
  c.transferActor('hero', 'cave')
  c.resolveQuest('hero', { rewardsClaimed: { key: true, seal: true } })
  const snap = c.snapshot()
  const json = JSON.parse(JSON.stringify(snap))
  assert.deepEqual(json, snap)
  assert.deepEqual(json.scenes, [...json.scenes].sort())
  assert.deepEqual(json.flags, [...json.flags].sort())
  assert.deepEqual(json.claimed, [...json.claimed].sort())
  assert.deepEqual(Object.keys(json.actors), [...Object.keys(json.actors)].sort())

  const live = base()
  live.resolveQuest('hero', { rewardsClaimed: { gem: true } })
  const before = live.snapshot()
  assert.throws(
    () =>
      live.restore({
        ...snap,
        claimed: ['key', 'missing'],
      }),
    /unknown reward/i,
  )
  assert.deepEqual(live.snapshot(), before)

  const restored = live.restore(json)
  assert.deepEqual(restored, snap)
  assert.notEqual(restored.actors, snap.actors)
  assert.notEqual(restored.flags, snap.flags)
  snap.flags.push('tamper')
  assert.deepEqual(live.snapshot().flags, ['has_key', 'seal'])
})

test('restore and resolveQuest reject forged or incomplete inputs', () => {
  const c = base()
  const valid = c.snapshot()
  assert.throws(() => c.restore(null), TypeError)
  assert.throws(() => c.restore({ ...valid, version: 2 }), /version/)
  assert.throws(() => c.restore({ ...valid, capacity: 9 }), /capacity/)
  assert.throws(() => c.restore({ ...valid, scenes: ['dock'] }), /scenes/)
  assert.throws(
    () => c.restore({ ...valid, actors: { hero: { scene: 'dock', inventory: ['a', 'b', 'c'] } } }),
    /capacity/,
  )
  assert.throws(() => c.restore({ ...valid, actors: {} }), /missing actor|non-empty/i)
  assert.throws(() => c.restore({ ...valid, flags: [1] }), TypeError)
  assert.throws(() => c.restore({ ...valid, reputation: NaN }), TypeError)

  assert.throws(() => c.resolveQuest('hero', null), TypeError)
  assert.throws(() => c.resolveQuest('hero', { rewardsClaimed: null }), TypeError)
  assert.throws(() => c.resolveQuest('hero', { rewardsClaimed: { key: false } }), TypeError)
  assert.throws(() => c.resolveQuest('hero', { rewardsClaimed: { unknown: true } }), /Unknown reward/)
  assert.throws(() => c.facts(''), TypeError)
})
