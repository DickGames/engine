import test from 'node:test'
import assert from 'node:assert/strict'
import {createMarket, quote} from './economy.mjs'

test('rejects bad accounts, unsafe keys, and invalid numbers', () => {
  assert.throws(() => createMarket(null), TypeError)
  assert.throws(() => createMarket([]), TypeError)
  assert.throws(() => createMarket({['__proto__']: {coins: 0, items: {}}}), /Unsafe/)
  assert.throws(() => createMarket({a: {coins: 1.5, items: {}}}), RangeError)
  assert.throws(() => createMarket({a: {coins: -1, items: {}}}), RangeError)
  assert.throws(() => createMarket({a: {coins: 0, items: {ore: 0}}}), RangeError)
  assert.throws(() => createMarket({a: {coins: 0, items: {['constructor']: 1}}}), /Unsafe/)
  assert.throws(() => quote(NaN, 1, 1), RangeError)
  assert.throws(() => quote(1, -1, 0), RangeError)
  assert.throws(() => quote(1.5, 0, 0), RangeError)
})

test('does not mutate caller data; trade is atomic and JSON-safe', () => {
  const seed = {
    buyer: {coins: 10, items: {}},
    seller: {coins: 0, items: {ore: 2}},
  }
  const m = createMarket(seed)
  seed.buyer.coins = 0
  seed.seller.items.ore = 99
  const receipt = m.trade('buyer', 'seller', 'ore', 1, 3)
  assert.deepEqual(receipt, {
    buyer: 'buyer',
    seller: 'seller',
    item: 'ore',
    quantity: 1,
    unitPrice: 3,
    total: 3,
  })
  assert.equal(JSON.stringify(receipt), JSON.stringify(JSON.parse(JSON.stringify(receipt))))
  const snap = m.snapshot()
  assert.deepEqual(snap.accounts.buyer, {coins: 7, items: {ore: 1}})
  assert.deepEqual(snap.accounts.seller, {coins: 3, items: {ore: 1}})
  assert.throws(() => m.trade('buyer', 'seller', 'ore', 1, 100), /Insufficient coins/)
  assert.deepEqual(m.snapshot(), snap)
  assert.throws(() => m.trade('buyer', 'buyer', 'ore', 1, 1), /differ/)
  assert.throws(() => m.trade('buyer', 'missing', 'ore', 1, 1), /Unknown/)
})

test('craft consumes inputs, emits outputs, rolls back on overflow', () => {
  const m = createMarket({
    smith: {coins: 0, items: {ore: 3, wood: 1}},
  })
  const made = m.craft('smith', {ore: 2, wood: 1}, {bar: 1})
  assert.deepEqual(made.inputs, {ore: 2, wood: 1})
  assert.deepEqual(made.outputs, {bar: 1})
  assert.deepEqual(m.snapshot().accounts.smith.items, {bar: 1, ore: 1})
  assert.throws(() => m.craft('smith', {ore: 2}, {bar: 1}), /Insufficient/)
  assert.deepEqual(m.snapshot().accounts.smith.items, {bar: 1, ore: 1})
  assert.throws(
    () => m.craft('smith', {ore: 1}, {bar: Number.MAX_SAFE_INTEGER}),
    /overflow/,
  )
  assert.deepEqual(m.snapshot().accounts.smith.items, {bar: 1, ore: 1})
})

test('quote is deterministic with stable stock/demand ties', () => {
  assert.equal(quote(10, 5, 5), 10)
  assert.equal(quote(10, 0, 0), 10)
  assert.equal(quote(10, 9, 0), 1)
  assert.equal(quote(10, 0, 9), 100)
  assert.equal(quote(0, 3, 9), 0)
  assert.throws(() => quote(Number.MAX_SAFE_INTEGER, 0, Number.MAX_SAFE_INTEGER), /overflow/)
})

test('snapshot restore is atomic and sorted for stable JSON', () => {
  const m = createMarket({
    z: {coins: 1, items: {b: 1, a: 2}},
    a: {coins: 2, items: {}},
  })
  const snap = m.snapshot()
  assert.deepEqual(Object.keys(snap.accounts), ['a', 'z'])
  assert.deepEqual(Object.keys(snap.accounts.z.items), ['a', 'b'])
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  m.trade('a', 'z', 'a', 1, 1)
  m.restore(snap)
  assert.deepEqual(m.snapshot(), snap)
  assert.throws(() => m.restore({accounts: {x: {coins: 1.2, items: {}}}}), RangeError)
  assert.deepEqual(m.snapshot(), snap)
  snap.accounts.a.coins = 999
  assert.equal(m.snapshot().accounts.a.coins, 2)
})
