import test from 'node:test'
import assert from 'node:assert/strict'
import {createInfluence, materialInteract} from './influence.mjs'

test('rejects bad cellSize, bodies, auras, and queries', () => {
  assert.throws(() => createInfluence(0), RangeError)
  assert.throws(() => createInfluence(-1), RangeError)
  assert.throws(() => createInfluence(NaN), TypeError)
  const i = createInfluence(4)
  assert.throws(() => i.place('', {x: 0, y: 0}), TypeError)
  assert.throws(() => i.place('a', null), TypeError)
  assert.throws(() => i.place('a', {x: NaN, y: 0}), TypeError)
  assert.throws(() => i.place('__proto__', {x: 0, y: 0}), /Unsafe/)
  i.place('a', {x: 0, y: 0, team: 'red'})
  assert.throws(() => i.place('a', {x: 1, y: 1}), /Duplicate/)
  assert.throws(() => i.move('missing', {x: 0, y: 0}), RangeError)
  assert.throws(() => i.attach('missing', {
    id: 'aura',
    radius: 1,
    modifiers: [{id: 'm', stat: 'atk', amount: 1, op: 'add'}],
  }), RangeError)
  assert.throws(() => i.attach('a', {
    id: 'aura',
    radius: -1,
    modifiers: [{id: 'm', stat: 'atk', amount: 1, op: 'add'}],
  }), RangeError)
  assert.throws(() => i.attach('a', {
    id: 'aura',
    radius: 1,
    falloff: 'quadratic',
    modifiers: [{id: 'm', stat: 'atk', amount: 1, op: 'add'}],
  }), TypeError)
  assert.throws(() => i.attach('a', {
    id: 'aura',
    radius: 1,
    modifiers: [{id: 'm', stat: 'atk', amount: 1, op: 'set'}],
  }), TypeError)
  assert.throws(() => i.attach('a', {id: 'aura', radius: 1, modifiers: []}), RangeError)
  assert.throws(() => i.query(null, 1), TypeError)
  assert.throws(() => i.query({x: 0, y: 0}, -1), RangeError)
  assert.throws(() => i.resolve('ghost'), RangeError)
})

test('place does not mutate caller; query radius stable order', () => {
  const i = createInfluence(8)
  const body = {x: 0, y: 0, z: 0, team: 'red'}
  const placed = i.place('src', body)
  body.x = 99
  body.team = 'hack'
  assert.deepEqual(placed, {id: 'src', x: 0, y: 0, team: 'red'})
  assert.deepEqual(i.get('src'), {id: 'src', x: 0, y: 0, team: 'red'})
  i.place('b', {x: 3, y: 0})
  i.place('a', {x: 3, y: 0})
  i.place('far', {x: 40, y: 0})
  assert.deepEqual(
    i.query({x: 0, y: 0}, 5).map((r) => r.id),
    ['src', 'a', 'b'],
  )
  assert.deepEqual(i.query([0, 0], 0).map((r) => r.id), ['src'])
})

test('stacked overlapping auras resolve add/multiply by priority then id', () => {
  const i = createInfluence(4)
  i.place('tower', {x: 0, y: 0, team: 'blue'})
  i.place('shrine', {x: 1, y: 0, team: 'blue'})
  i.place('hero', {x: 0.5, y: 0, team: 'blue'})
  i.attach('tower', {
    id: 't-aura',
    radius: 3,
    team: 'blue',
    falloff: 'none',
    priority: 0,
    modifiers: [
      {id: 't-add', stat: 'atk', amount: 2, op: 'add'},
      {id: 't-mul', stat: 'atk', amount: 2, op: 'multiply', priority: 2},
    ],
  })
  i.attach('shrine', {
    id: 's-aura',
    radius: 3,
    team: 'blue',
    priority: 1,
    modifiers: [{id: 's-add', stat: 'atk', amount: 5, op: 'add'}],
  })
  const mods = i.resolve('hero')
  assert.deepEqual(
    mods.map((m) => m.id),
    ['t-add', 's-add', 't-mul'],
  )
  assert.deepEqual(mods[0], {id: 't-add', stat: 'atk', amount: 2, op: 'add', source: 'tower', priority: 0})
  assert.deepEqual(mods[1], {id: 's-add', stat: 'atk', amount: 5, op: 'add', source: 'shrine', priority: 1})
  assert.deepEqual(mods[2], {id: 't-mul', stat: 'atk', amount: 2, op: 'multiply', source: 'tower', priority: 2})
  // enemy team ignored
  i.place('foe', {x: 0.5, y: 0, team: 'red'})
  assert.deepEqual(i.resolve('foe'), [])
  // self excluded
  assert.deepEqual(i.resolve('tower').map(m=>m.source), ['shrine'])
})

test('move returns added/removed; linear falloff scales amount', () => {
  const i = createInfluence(5)
  i.place('src', {x: 0, y: 0, team: 'ally'})
  i.attach('src', {
    id: 'warmth',
    radius: 10,
    team: 'ally',
    falloff: 'linear',
    priority: 0,
    modifiers: [{id: 'warm', stat: 'hp', amount: 10, op: 'add'}],
  })
  i.place('unit', {x: 0, y: 0, team: 'ally'})
  // at same cell as source but distinct body — dist 0 → full
  assert.deepEqual(i.resolve('unit'), [
    {id: 'warm', stat: 'hp', amount: 10, op: 'add', source: 'src', priority: 0},
  ])
  const mid = i.move('unit', {x: 5, y: 0})
  assert.deepEqual(mid.removed, [
    {id: 'warm', stat: 'hp', amount: 10, op: 'add', source: 'src', priority: 0},
  ])
  assert.deepEqual(mid.added, [
    {id: 'warm', stat: 'hp', amount: 5, op: 'add', source: 'src', priority: 0},
  ])
  const out = i.move('unit', {x: 20, y: 0})
  assert.deepEqual(out.added, [])
  assert.deepEqual(out.removed, [
    {id: 'warm', stat: 'hp', amount: 5, op: 'add', source: 'src', priority: 0},
  ])
  assert.deepEqual(i.resolve('unit'), [])
})

test('3D distance, remove clears auras, detach, material table', () => {
  const i = createInfluence(2)
  i.place('a', {x: 0, y: 0, z: 0, team: 't'})
  i.place('b', {x: 0, y: 0, z: 3, team: 't'})
  i.attach('a', {
    id: 'z-aura',
    radius: 4,
    team: 't',
    modifiers: [{id: 'z-m', stat: 'spd', amount: 1, op: 'add'}],
  })
  assert.equal(i.resolve('b').length, 1)
  i.move('b', [0, 0, 5])
  assert.equal(i.resolve('b').length, 0)
  assert.equal(i.detach('z-aura'), true)
  assert.equal(i.detach('z-aura'), false)
  i.attach('a', {
    id: 'again',
    radius: 10,
    team: 't',
    modifiers: [{id: 'again-m', stat: 'spd', amount: 3, op: 'add'}],
  })
  const gone = i.remove('a')
  assert.equal(i.list().some((b) => b.id === 'a'), false)
  assert.throws(() => i.resolve('a'), RangeError)
  assert.deepEqual(gone.removed, [])
  assert.equal(materialInteract('wet', 'fire'), 'extinguish')
  assert.equal(materialInteract('fire', 'ice'), 'melt')
  assert.equal(materialInteract('ice', 'wet'), 'freeze')
  assert.equal(materialInteract('wet', 'wet'), null)
  assert.throws(() => materialInteract('wet', 'stone'), RangeError)
  assert.throws(() => materialInteract('', 'fire'), TypeError)
})

test('snapshot JSON round-trip is atomic and restore rejects without mutation', () => {
  const i = createInfluence(6)
  i.place('a', {x: 1, y: 2, team: 'red'})
  i.place('b', {x: 2, y: 2, team: 'red'})
  i.attach('a', {
    id: 'aura',
    radius: 4,
    team: 'red',
    falloff: 'linear',
    priority: 3,
    modifiers: [
      {id: 'm1', stat: 'atk', amount: 4, op: 'add'},
      {id: 'm2', stat: 'def', amount: 1.5, op: 'multiply', priority: 9},
    ],
  })
  const snap = i.snapshot()
  const json = JSON.stringify(snap)
  assert.equal(json, JSON.stringify(JSON.parse(json)))
  snap.bodies[0].x = 99
  assert.equal(i.get('a').x, 1)

  i.move('b', {x: 50, y: 50})
  i.place('c', {x: 0, y: 0})
  assert.notDeepEqual(i.snapshot().bodies.map((b) => b.id), ['a', 'b'])

  i.restore(JSON.parse(json))
  assert.deepEqual(i.snapshot(), JSON.parse(json))
  assert.equal(i.resolve('b').length, 2)

  const pristine = i.snapshot()
  const pristineJson = JSON.stringify(pristine)
  assert.throws(() => i.restore({...pristine, cellSize: 99}), /mismatch/)
  assert.deepEqual(i.snapshot(), JSON.parse(pristineJson))
  assert.throws(() => i.restore({...pristine, version: 2}), RangeError)
  assert.deepEqual(i.snapshot(), JSON.parse(pristineJson))
  const badAura = JSON.parse(pristineJson)
  badAura.auras[0].source = 'ghost'
  assert.throws(() => i.restore(badAura), /Unknown aura source/)
  assert.deepEqual(i.snapshot(), JSON.parse(pristineJson))
  const dup = JSON.parse(pristineJson)
  dup.bodies.push({id: 'a', x: 0, y: 0})
  assert.throws(() => i.restore(dup), /Duplicate/)
  assert.deepEqual(i.snapshot(), JSON.parse(pristineJson))
})
