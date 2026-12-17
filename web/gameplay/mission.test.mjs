import test from 'node:test'
import assert from 'node:assert/strict'
import {createMission, rayCells} from './mission.mjs'

function base(extra = {}) {
  return createMission({
    width: 5,
    height: 3,
    walls: [{x: 2, y: 0}],
    cover: [{x: 2, y: 1}],
    actors: [
      {id: 'a', owner: 'p1', team: 'red', hp: 10, ap: 5, x: 0, y: 1, power: 4, initiative: 10},
      {id: 'b', owner: 'p2', team: 'blue', hp: 6, ap: 4, x: 4, y: 1, power: 3, initiative: 8},
      {id: 'c', owner: 'p2', team: 'blue', hp: 4, ap: 3, x: 3, y: 0, power: 2, initiative: 5},
    ],
    ...extra,
  })
}

test('rejects invalid config and unsafe ids', () => {
  assert.throws(() => createMission(null), TypeError)
  assert.throws(() => createMission({width: 1, height: 1, actors: []}), TypeError)
  assert.throws(
    () =>
      createMission({
        width: 1,
        height: 1,
        actors: [{id: 'a', owner: 'p', team: 't', hp: 1, ap: 1, x: 2, y: 0}],
      }),
    RangeError,
  )
  assert.throws(
    () =>
      createMission({
        width: 2,
        height: 2,
        actors: [
          {id: 'a', owner: 'p', team: 't', hp: 1, ap: 1, x: 0, y: 0},
          {id: 'a', owner: 'p', team: 't', hp: 1, ap: 1, x: 1, y: 0},
        ],
      }),
    /duplicate/,
  )
  assert.throws(
    () =>
      createMission({
        width: 2,
        height: 2,
        walls: [{x: 0, y: 0}],
        actors: [{id: 'a', owner: 'p', team: 't', hp: 1, ap: 1, x: 0, y: 0}],
      }),
    /wall/,
  )
  assert.throws(
    () =>
      createMission({
        width: 1,
        height: 1,
        actors: [{id: '__proto__', owner: 'p', team: 't', hp: 1, ap: 1, x: 0, y: 0}],
      }),
    /Unsafe/,
  )
  assert.throws(() => rayCells(0.5, 0, 1, 0), TypeError)
})

test('does not mutate caller config; results are JSON-safe', () => {
  const cfg = {
    width: 3,
    height: 2,
    solids: [{x: 1, y: 0}],
    cover: [{x: 1, y: 1}],
    actors: [
      {id: 'a', owner: 'p1', team: 'red', hp: 5, ap: 3, x: 0, y: 0, power: 2},
      {id: 'b', owner: 'p2', team: 'blue', hp: 5, ap: 3, x: 2, y: 0, power: 2},
    ],
  }
  const m = createMission(cfg)
  cfg.actors[0].hp = 0
  cfg.solids.push({x: 0, y: 1})
  assert.equal(cfg.actors[0].hp, 0)
  assert.equal(m.list().find((a) => a.id === 'a').hp, 5)
  assert.deepEqual(m.walls(), [{x: 1, y: 0}])
  assert.doesNotThrow(() => JSON.stringify(m.snapshot()))
  assert.doesNotThrow(() => JSON.stringify(m.status()))
})

test('snapshot JSON round-trip is stable and restore is atomic', () => {
  const m = base()
  m.apply({type: 'move', actor: 'a', owner: 'p1', version: 0, x: 1, y: 1})
  const snap = m.snapshot()
  assert.equal(snap.version, 1)
  assert.deepEqual(
    snap.actors.map((a) => a.id),
    ['a', 'b', 'c'],
  )
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap)

  const other = base()
  other.apply({type: 'guard', actor: 'a', owner: 'p1', version: 0})
  const kept = other.snapshot()
  assert.throws(
    () =>
      other.restore({
        ...snap,
        actors: snap.actors.map((a) => (a.id === 'a' ? {...a, owner: 'forged'} : a)),
      }),
    /owner mismatch/,
  )
  assert.deepEqual(other.snapshot().actors, kept.actors)
  assert.equal(other.snapshot().pending !== null, true)

  const restored = other.restore(JSON.parse(JSON.stringify(snap)))
  assert.deepEqual(restored.actors, snap.actors)
  assert.equal(restored.stateVersion, snap.stateVersion)
  assert.equal(other.list().find((a) => a.id === 'a').x, 1)
})

test('illegal intents: turn, owner, version, AP', () => {
  const m = base()
  assert.throws(
    () => m.apply({type: 'attack', actor: 'b', owner: 'p2', version: 0, target: 'a'}),
    /not actor turn/,
  )
  assert.throws(
    () => m.apply({type: 'move', actor: 'a', owner: 'eve', version: 0, x: 1, y: 1}),
    /owner mismatch/,
  )
  assert.throws(
    () => m.apply({type: 'move', actor: 'a', owner: 'p1', version: 9, x: 1, y: 1}),
    /stale version/,
  )
  m.apply({type: 'move', actor: 'a', owner: 'p1', version: 0, x: 1, y: 1})
  m.apply({type: 'move', actor: 'a', owner: 'p1', version: 0, x: 0, y: 1})
  m.apply({type: 'move', actor: 'a', owner: 'p1', version: 0, x: 1, y: 1})
  m.apply({type: 'move', actor: 'a', owner: 'p1', version: 0, x: 0, y: 1})
  m.apply({type: 'move', actor: 'a', owner: 'p1', version: 0, x: 1, y: 1})
  assert.throws(
    () => m.apply({type: 'move', actor: 'a', owner: 'p1', version: 0, x: 0, y: 1}),
    /insufficient AP/,
  )
  m.undo()
  assert.equal(m.status().pending, false)
  assert.equal(m.list().find((a) => a.id === 'a').x, 0)
})

test('occluded shots: wall and intervening actor', () => {
  const m = createMission({
    width: 5,
    height: 1,
    walls: [{x: 2, y: 0}],
    actors: [
      {id: 'a', owner: 'p1', team: 'red', hp: 8, ap: 3, x: 0, y: 0, power: 5, initiative: 2},
      {id: 'b', owner: 'p2', team: 'blue', hp: 8, ap: 3, x: 4, y: 0, power: 5, initiative: 1},
    ],
  })
  assert.throws(
    () => m.apply({type: 'attack', actor: 'a', owner: 'p1', version: 0, target: 'b'}),
    /occluded by wall/,
  )
  const blocked = createMission({
    width: 4,
    height: 1,
    actors: [
      {id: 'a', owner: 'p1', team: 'red', hp: 8, ap: 2, x: 0, y: 0, power: 5, initiative: 3},
      {id: 'mid', owner: 'p2', team: 'blue', hp: 8, ap: 2, x: 1, y: 0, power: 1, initiative: 2},
      {id: 'b', owner: 'p2', team: 'blue', hp: 8, ap: 2, x: 3, y: 0, power: 5, initiative: 1},
    ],
  })
  assert.throws(
    () => blocked.apply({type: 'attack', actor: 'a', owner: 'p1', version: 0, target: 'b'}),
    /occluded by actor/,
  )
  const ray = blocked.ray('a', 'b')
  assert.equal(ray.kind, 'actor')
  assert.equal(ray.actor, 'mid')
})

test('cover halves damage; forecast matches apply+commit', () => {
  const m = createMission({
    width: 5,
    height: 1,
    cover: [{x: 2, y: 0}],
    actors: [
      {id: 'a', owner: 'p1', team: 'red', hp: 10, ap: 2, x: 0, y: 0, power: 4, initiative: 2},
      {id: 'b', owner: 'p2', team: 'blue', hp: 10, ap: 2, x: 4, y: 0, power: 4, initiative: 1},
    ],
  })
  const intent = {type: 'attack', actor: 'a', owner: 'p1', version: 0, target: 'b'}
  const before = m.snapshot()
  const forecast = m.preview(intent)
  assert.deepEqual(m.snapshot(), before)
  assert.equal(forecast.receipt.cover, true)
  assert.equal(forecast.receipt.hit.damage, 2)
  assert.equal(forecast.actors.find((a) => a.id === 'b').hp, 8)

  const live = m.apply(intent)
  assert.equal(live.hit.damage, 2)
  const after = m.commit()
  assert.equal(after.victory, forecast.victory)
  assert.deepEqual(
    m.list().map((a) => ({id: a.id, hp: a.hp, x: a.x, y: a.y})),
    forecast.actors.map((a) => ({id: a.id, hp: a.hp, x: a.x, y: a.y})),
  )
})

test('guard reactions fire on move; undo before commit restores', () => {
  const m = createMission({
    width: 4,
    height: 1,
    actors: [
      {id: 'a', owner: 'p1', team: 'red', hp: 10, ap: 4, x: 0, y: 0, power: 2, initiative: 10},
      {id: 'b', owner: 'p2', team: 'blue', hp: 10, ap: 4, x: 3, y: 0, power: 4, initiative: 5},
    ],
  })
  m.apply({type: 'guard', actor: 'a', owner: 'p1', version: 0})
  assert.equal(m.commit().actor, 'b')
  m.apply({type: 'guard', actor: 'b', owner: 'p2', version: 1})
  assert.equal(m.commit().actor, 'a')
  assert.equal(m.status().version, 2)

  const prev = m.snapshot()
  const moved = m.apply({type: 'move', actor: 'a', owner: 'p1', version: 2, x: 1, y: 0})
  assert.equal(moved.reactions.length, 1)
  assert.equal(moved.reactions[0].tag, 'reaction')
  assert.equal(moved.reactions[0].damage, 4)
  assert.equal(m.list().find((a) => a.id === 'a').hp, 6)
  m.undo()
  assert.deepEqual(
    m.list().map((a) => ({id: a.id, hp: a.hp, x: a.x})),
    prev.actors.map((a) => ({id: a.id, hp: a.hp, x: a.x})),
  )
  assert.equal(m.status().pending, false)
})

test('complete winning tactical mission with preview parity', () => {
  const m = createMission({
    width: 5,
    height: 1,
    cover: [{x: 2, y: 0}],
    actors: [
      {id: 'hero', owner: 'p1', team: 'red', hp: 10, ap: 6, x: 0, y: 0, power: 5, initiative: 10},
      {id: 'foe', owner: 'p2', team: 'blue', hp: 4, ap: 4, x: 4, y: 0, power: 3, initiative: 1},
    ],
  })

  m.apply({type: 'move', actor: 'hero', owner: 'p1', version: 0, x: 1, y: 0})
  m.commit()
  assert.equal(m.status().actor, 'foe')
  m.apply({type: 'guard', actor: 'foe', owner: 'p2', version: 1})
  m.commit()

  const shot = {type: 'attack', actor: 'hero', owner: 'p1', version: 2, target: 'foe'}
  const forecast = m.preview(shot)
  assert.equal(forecast.receipt.hit.damage, 2)
  assert.equal(forecast.victory, null)
  m.apply(shot)
  m.commit()
  assert.equal(m.list().find((a) => a.id === 'foe').hp, 2)

  m.apply({type: 'attack', actor: 'foe', owner: 'p2', version: 3, target: 'hero'})
  m.commit()

  const fin = {type: 'attack', actor: 'hero', owner: 'p1', version: 4, target: 'foe'}
  const winForecast = m.preview(fin)
  assert.equal(winForecast.victory, 'red')
  assert.equal(winForecast.receipt.hit.damage, 2)
  m.apply(fin)
  const done = m.commit()
  assert.equal(done.victory, 'red')
  assert.equal(m.list().find((a) => a.id === 'foe').hp, 0)
  assert.deepEqual(
    m.list().map((a) => a.hp),
    winForecast.actors.map((a) => a.hp),
  )
  assert.throws(
    () => m.apply({type: 'move', actor: 'hero', owner: 'p1', version: done.version, x: 2, y: 0}),
    /already decided/,
  )
})
