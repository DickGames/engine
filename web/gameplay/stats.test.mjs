import test from 'node:test'
import assert from 'node:assert/strict'
import {createStats} from './stats.mjs'

test('rejects bad base, formulas, and nonfinite input', () => {
  assert.throws(() => createStats(null), TypeError)
  assert.throws(() => createStats({hp: NaN}), TypeError)
  assert.throws(() => createStats({hp: Infinity}), TypeError)
  assert.throws(() => createStats({['__proto__']: 1}), Error)
  assert.throws(
    () => createStats({a: 1}, {a: {base: 0, terms: {}}}),
    /overlaps base/,
  )
  assert.throws(
    () => createStats({a: 1}, {b: {base: 0, terms: {c: 1}}}),
    /Unknown term/,
  )
  assert.throws(
    () => createStats({}, {x: {base: 0, terms: {y: 1}}, y: {base: 0, terms: {x: 1}}}),
    /cycle/,
  )
  assert.throws(
    () => createStats({a: 1}, {b: {base: 0, terms: {a: 1}, min: 5, max: 1}}),
    RangeError,
  )
  const s = createStats({hp: 10})
  assert.throws(() => s.add({id: 'm', stat: 'hp', amount: NaN, op: 'add'}), TypeError)
  assert.throws(() => s.add({id: 'm', stat: 'hp', amount: 1, op: 'scale'}), TypeError)
  assert.throws(() => s.add({id: 'm', stat: 'missing', amount: 1, op: 'add'}), RangeError)
  assert.throws(() => s.add({id: 'm', stat: 'hp', amount: 1, op: 'add', duration: 0}), RangeError)
  assert.throws(() => s.tick(-1), RangeError)
  assert.throws(() => s.tick(1.5), RangeError)
  assert.throws(() => s.value('nope'), RangeError)
})

test('add/multiply/set with stable priority then id order', () => {
  const s = createStats({atk: 10})
  s.add({id: 'b', stat: 'atk', amount: 2, op: 'add', priority: 0})
  s.add({id: 'a', stat: 'atk', amount: 3, op: 'add', priority: 0})
  // same priority: id a then b → 10+3+2
  assert.equal(s.value('atk'), 15)
  s.add({id: 'm', stat: 'atk', amount: 2, op: 'multiply', priority: 1})
  assert.equal(s.value('atk'), 30)
  s.add({id: 'z', stat: 'atk', amount: 7, op: 'set', priority: 2})
  assert.equal(s.value('atk'), 7)
  const ex = s.explain('atk')
  assert.equal(ex.kind, 'base')
  assert.deepEqual(
    ex.modifiers.map((m) => m.id),
    ['a', 'b', 'm', 'z'],
  )
})

test('does not mutate caller objects; remove and duplicate id', () => {
  const base = {hp: 10}
  const formulas = {armor: {base: 1, terms: {hp: 0.5}}}
  const s = createStats(base, formulas)
  base.hp = 999
  formulas.armor.base = 99
  assert.equal(s.value('hp'), 10)
  assert.equal(s.value('armor'), 6)
  const mod = {id: 'buff', stat: 'hp', amount: 5, op: 'add'}
  s.add(mod)
  mod.amount = 100
  assert.equal(s.value('hp'), 15)
  assert.throws(() => s.add({id: 'buff', stat: 'hp', amount: 1, op: 'add'}), /Duplicate/)
  assert.equal(s.remove('buff'), true)
  assert.equal(s.remove('buff'), false)
  assert.equal(s.value('hp'), 10)
})

test('duration expires after exact ticks', () => {
  const s = createStats({spd: 1})
  s.add({id: 'haste', stat: 'spd', amount: 3, op: 'add', duration: 3, source: 'potion'})
  assert.equal(s.value('spd'), 4)
  s.tick(2)
  assert.equal(s.value('spd'), 4)
  s.tick(1)
  assert.equal(s.value('spd'), 1)
  s.add({id: 'burst', stat: 'spd', amount: 10, op: 'set', duration: 2})
  s.tick(2)
  assert.equal(s.value('spd'), 1)
  s.tick(0)
  assert.equal(s.value('spd'), 1)
})

test('derived formulas, clamp, explain, snapshot restore JSON-safe', () => {
  const s = createStats(
    {str: 5, dex: 2},
    {
      atk: {base: 1, terms: {str: 2, dex: 1}, min: 0, max: 20},
      power: {base: 0, terms: {atk: 3}},
    },
  )
  assert.equal(s.value('atk'), 13)
  assert.equal(s.value('power'), 39)
  s.add({id: 'ring', stat: 'str', amount: 10, op: 'add', priority: 1, source: 'ring'})
  assert.equal(s.value('atk'), 20)
  assert.equal(s.value('power'), 60)
  const ex = s.explain('atk')
  assert.equal(ex.kind, 'derived')
  assert.equal(ex.max, 20)
  assert.ok(ex.terms.some((t) => t.stat === 'str' && t.contribution === 30))
  const snap = s.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  snap.modifiers[0].amount = 999
  assert.equal(s.value('str'), 15)
  const s2 = createStats(
    {str: 5, dex: 2},
    {
      atk: {base: 1, terms: {str: 2, dex: 1}, min: 0, max: 20},
      power: {base: 0, terms: {atk: 3}},
    },
  )
  s2.restore(s.snapshot())
  assert.equal(s2.value('power'), 60)
  s2.tick(1)
  const mid = s2.snapshot()
  s2.add({id: 'tmp', stat: 'dex', amount: 8, op: 'add'})
  s2.restore(mid)
  assert.equal(s2.value('dex'), 2)
  assert.throws(() => s2.restore({time: 0, modifiers: null}), TypeError)
  assert.throws(() => s2.restore({time: -1, modifiers: []}), RangeError)
})
