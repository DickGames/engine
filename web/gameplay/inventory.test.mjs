import test from 'node:test'
import assert from 'node:assert/strict'
import {createInventory} from './inventory.mjs'

const catalog = {
  herb: {weight: 1, volume: 1},
  sword: {weight: 5, volume: 2, slot: 'hand', durability: 10},
  gem: {weight: 0.5, volume: 0.5},
}

test('rejects bad catalog, limits, and ids', () => {
  assert.throws(() => createInventory(null), TypeError)
  assert.throws(() => createInventory({a: {weight: NaN, volume: 1}}), TypeError)
  assert.throws(() => createInventory({a: {weight: -1, volume: 1}}), RangeError)
  assert.throws(() => createInventory({['__proto__']: {weight: 1, volume: 1}}), Error)
  assert.throws(
    () => createInventory({a: {weight: 1, volume: 1, durability: 0}}),
    RangeError,
  )
  assert.throws(() => createInventory({a: {weight: 1, volume: 1}}, {weight: -1}), RangeError)
  const bag = createInventory(catalog)
  assert.throws(() => bag.add('missing'), RangeError)
  assert.throws(() => bag.add('herb', 0), RangeError)
  assert.throws(() => bag.add('herb', 1.5), RangeError)
  assert.throws(() => bag.available(''), TypeError)
})

test('add respects capacity atomically; does not mutate caller catalog', () => {
  const src = {rock: {weight: 4, volume: 3}}
  const bag = createInventory(src, {weight: 10, volume: 9})
  src.rock.weight = 99
  assert.equal(bag.add('rock', 2), 2)
  assert.throws(() => bag.add('rock', 1), /Weight limit/)
  assert.equal(bag.available('rock'), 2)
  const small = createInventory({a: {weight: 1, volume: 5}}, {volume: 4})
  assert.throws(() => small.add('a', 1), /Volume limit/)
})

test('reserve / release / consume protect stock and reject overspend', () => {
  const bag = createInventory(catalog, {weight: 50})
  bag.add('herb', 5)
  assert.equal(bag.reserve('craft', 'herb', 2), 3)
  assert.equal(bag.available('herb'), 3)
  assert.throws(() => bag.reserve('craft', 'herb', 1), /Duplicate/)
  assert.throws(() => bag.reserve('more', 'herb', 4), /Insufficient/)
  assert.equal(bag.release('craft'), 5)
  bag.reserve('use', 'herb', 3)
  assert.equal(bag.consume('use'), 2)
  assert.equal(bag.available('herb'), 2)
  assert.throws(() => bag.release('use'), RangeError)
  assert.throws(() => bag.consume('nope'), RangeError)
})

test('transfer is atomic across inventories', () => {
  const a = createInventory(catalog, {weight: 20})
  const b = createInventory(catalog, {weight: 4})
  a.add('sword', 1)
  a.add('herb', 2)
  assert.throws(() => a.transfer(b, 'sword', 1), /Weight limit/)
  assert.equal(a.available('sword'), 1)
  assert.equal(b.available('sword'), 0)
  assert.equal(a.transfer(b, 'herb', 2), 0)
  assert.equal(b.available('herb'), 2)
  assert.throws(() => a.transfer(null, 'herb', 1), TypeError)
  assert.throws(() => a.transfer(b, 'herb', 1), /Insufficient/)
})

test('equip / unequip lock one unit; wear and repair durability', () => {
  const bag = createInventory(catalog, {weight: 40})
  bag.add('sword', 1)
  bag.add('herb', 1)
  assert.throws(() => bag.equip('herb'), /no slot/)
  assert.equal(bag.equip('sword'), 'hand')
  assert.equal(bag.available('sword'), 0)
  assert.throws(() => bag.equip('sword'), /occupied|Insufficient/)
  assert.throws(() => bag.reserve('x', 'sword', 1), /Insufficient/)
  assert.equal(bag.unequip('hand'), 'sword')
  assert.equal(bag.available('sword'), 1)
  assert.throws(() => bag.unequip('hand'), RangeError)
  assert.equal(bag.wear('sword', 3), 7)
  assert.throws(() => bag.wear('sword', 8), /overspend/)
  assert.equal(bag.repair('sword', 2), 9)
  assert.throws(() => bag.repair('sword', 2), /overspend/)
  assert.throws(() => bag.wear('herb', 1), /no durability/)
})

test('snapshot / restore JSON-safe, stable, non-mutating', () => {
  const bag = createInventory(catalog, {weight: 40})
  bag.add('gem', 2)
  bag.add('sword', 1)
  bag.reserve('q', 'gem', 1)
  bag.equip('sword')
  bag.wear('sword', 4)
  const snap = bag.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  assert.deepEqual(Object.keys(snap.items), ['gem', 'sword'])
  snap.items.gem = 99
  assert.equal(bag.available('gem'), 1)
  const other = createInventory(catalog, {weight: 40})
  other.restore(bag.snapshot())
  assert.deepEqual(other.snapshot(), bag.snapshot())
  assert.equal(other.available('gem'), 1)
  assert.equal(other.unequip('hand'), 'sword')
  assert.throws(() => other.restore({items: null, reserved: {}, equipped: {}, durability: {}}), TypeError)
  assert.throws(
    () => other.restore({items: {sword: 1}, reserved: {t: {id: 'sword', n: 2}}, equipped: {}, durability: {sword: 10}}),
    /over-reserves/,
  )
})
