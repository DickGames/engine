import test from 'node:test'
import assert from 'node:assert/strict'
import {createContainers} from './containers.mjs'

const catalog = {
  bag: {
    weight: 1,
    volume: 1,
    slots: 3,
    capacityWeight: 10,
    capacityVolume: 8,
    slot: 'back',
  },
  pouch: {weight: 1, volume: 1, slots: 2, capacityWeight: 4, capacityVolume: 3},
  gem: {weight: 2, volume: 1},
  rock: {weight: 5, volume: 4},
}

test('rejects bad catalog, ids, and capacity without slots', () => {
  assert.throws(() => createContainers(null), TypeError)
  assert.throws(() => createContainers({a: {weight: NaN, volume: 1}}), TypeError)
  assert.throws(() => createContainers({a: {weight: -1, volume: 1}}), RangeError)
  assert.throws(() => createContainers({['__proto__']: {weight: 1, volume: 1}}), Error)
  assert.throws(
    () => createContainers({a: {weight: 1, volume: 1, capacityWeight: 2}}),
    TypeError,
  )
  assert.throws(() => createContainers({a: {weight: 1, volume: 1, slots: 0}}), RangeError)
  const c = createContainers(catalog)
  assert.throws(() => c.create('', 'gem'), TypeError)
  assert.throws(() => c.create('x', 'missing'), RangeError)
  assert.throws(() => c.parent('missing'), RangeError)
})

test('does not mutate caller catalog; create/put/children are stable', () => {
  const src = {
    box: {weight: 1, volume: 1, slots: 2, capacityWeight: 9},
    a: {weight: 2, volume: 1},
    b: {weight: 2, volume: 1},
  }
  const c = createContainers(src)
  src.box.capacityWeight = 0
  src.a.weight = 99
  c.create('box', 'box')
  c.create('b', 'b')
  c.create('a', 'a')
  c.put('b', 'box')
  c.put('a', 'box')
  assert.deepEqual(c.children('box'), ['a', 'b'])
  assert.deepEqual(c.load('box'), {weight: 4, volume: 2, slots: 2})
})

test('prevents cycles and enforces recursive weight, volume, and slot limits', () => {
  const c = createContainers(catalog)
  c.create('pack', 'bag')
  c.create('p', 'pouch')
  c.create('g1', 'gem')
  c.create('g2', 'gem')
  c.create('g3', 'gem')
  c.put('p', 'pack')
  c.put('g1', 'p')
  assert.throws(() => c.put('pack', 'p'), /Cycle/)
  assert.throws(() => c.put('p', 'p'), /itself/)
  assert.equal(c.parent('g1'), 'p')
  c.put('g2', 'p')
  assert.throws(() => c.put('g3', 'p'), /Slot limit/)
  assert.equal(c.parent('g3'), null)
  c.take('g2')
  c.put('g2', 'pack')
  c.create('heavy', 'rock')
  assert.throws(() => c.put('heavy', 'p'), /Weight limit|Volume limit/)
  assert.equal(c.parent('heavy'), null)
})

test('move between bags is atomic on capacity failure', () => {
  const c = createContainers({
    big: {weight: 1, volume: 1, slots: 4, capacityWeight: 20, capacityVolume: 20},
    tiny: {weight: 1, volume: 1, slots: 2, capacityWeight: 1, capacityVolume: 1},
    pouch: {weight: 1, volume: 1, slots: 2, capacityWeight: 4, capacityVolume: 3},
    gem: {weight: 2, volume: 1},
  })
  c.create('a', 'big')
  c.create('b', 'tiny')
  c.create('g', 'gem')
  c.put('g', 'a')
  assert.throws(() => c.move('g', 'b'), /Weight limit|Volume limit/)
  assert.equal(c.parent('g'), 'a')
  c.create('p', 'pouch')
  c.put('p', 'a')
  assert.equal(c.move('g', 'p'), 'p')
  assert.equal(c.parent('g'), 'p')
  assert.deepEqual(c.children('p'), ['g'])
})

test('pickup places free item into equipped backpack', () => {
  const c = createContainers(catalog)
  c.create('pack', 'bag')
  c.create('ore', 'gem')
  assert.throws(() => c.pickup('ore'), /backpack/)
  assert.equal(c.equip('pack'), 'back')
  assert.throws(() => c.equip('pack'), /occupied/)
  assert.equal(c.pickup('ore'), 'pack')
  assert.equal(c.parent('ore'), 'pack')
  assert.deepEqual(c.load('pack'), {weight: 2, volume: 1, slots: 1})
  assert.throws(() => c.pickup('ore'), /already held/)
  assert.throws(() => c.put('pack', 'pack'), /itself|Cycle/)
  assert.equal(c.unequip('back'), 'pack')
  assert.throws(() => c.unequip('back'), RangeError)
})

test('snapshot / restore JSON-safe; rejects invalid graphs', () => {
  const c = createContainers(catalog)
  c.create('pack', 'bag')
  c.create('p', 'pouch')
  c.create('g', 'gem')
  c.equip('pack')
  c.put('p', 'pack')
  c.put('g', 'p')
  const snap = c.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  assert.deepEqual(Object.keys(snap.items), ['g', 'p', 'pack'])
  snap.items.g.parent = 'missing'
  assert.equal(c.parent('g'), 'p')
  const other = createContainers(catalog)
  other.restore(c.snapshot())
  assert.deepEqual(other.snapshot(), c.snapshot())
  assert.equal(other.parent('g'), 'p')
  assert.throws(() => other.restore({items: null, equipped: {}}), TypeError)
  assert.throws(
    () =>
      other.restore({
        items: {
          a: {kind: 'bag', parent: 'b'},
          b: {kind: 'pouch', parent: 'a'},
        },
        equipped: {},
      }),
    /Cycle/,
  )
  assert.throws(
    () =>
      other.restore({
        items: {
          pack: {kind: 'pouch', parent: null},
          g: {kind: 'gem', parent: 'pack'},
          r: {kind: 'rock', parent: 'pack'},
        },
        equipped: {},
      }),
    /Weight limit|Volume limit/,
  )
  assert.throws(
    () =>
      other.restore({
        items: {pack: {kind: 'bag', parent: null}},
        equipped: {back: 'pack', hand: 'pack'},
      }),
    /slot|Duplicate|does not use/,
  )
})
