import test from 'node:test'
import assert from 'node:assert/strict'
import {createEffects, aura} from './effects.mjs'

test('rejects bad options, effects, and step input', () => {
  assert.throws(() => createEffects(null), TypeError)
  assert.throws(() => createEffects({max: 0}), RangeError)
  assert.throws(() => createEffects({max: 1.5}), RangeError)
  const e = createEffects({max: 2})
  assert.throws(() => e.apply(null), TypeError)
  assert.throws(() => e.apply({id: '', kind: 'fire', source: 'a', duration: 1}), TypeError)
  assert.throws(() => e.apply({id: 'a', kind: 'fire', source: 'a', duration: 0}), RangeError)
  assert.throws(() => e.apply({id: 'a', kind: 'fire', source: 'a', duration: 1, period: 1}), TypeError)
  assert.throws(() => e.apply({id: 'a', kind: 'fire', source: 'a', duration: 1, amount: 1}), TypeError)
  assert.throws(() => e.apply({id: 'a', kind: 'fire', source: 'a', duration: 1, period: 1, amount: NaN}), TypeError)
  assert.throws(() => e.apply({id: '__proto__', kind: 'fire', source: 'a', duration: 1}), /Unsafe/)
  assert.throws(() => e.step(-1), RangeError)
  assert.throws(() => e.step(1.5), RangeError)
  assert.throws(() => e.setImmune(''), TypeError)
  assert.throws(() => e.setImmune('fire', 'yes'), TypeError)
})

test('apply does not mutate caller; capacity and duplicate id', () => {
  const e = createEffects({max: 1})
  const input = {id: 'burn', kind: 'fire', source: 'torch', duration: 3, period: 1, amount: 2}
  e.apply(input)
  input.amount = 99
  input.duration = 1
  assert.deepEqual(e.list(), [{id: 'burn', kind: 'fire', source: 'torch', duration: 3, period: 1, amount: 2}])
  assert.throws(() => e.apply({id: 'burn', kind: 'damage', source: 'x', duration: 1, period: 1, amount: 1}), /Duplicate/)
  assert.throws(() => e.apply({id: 'other', kind: 'heal', source: 'x', duration: 1, period: 1, amount: 1}), /capacity/)
})

test('periodic damage/heal ticks; wet extinguishes fire; immunity', () => {
  const e = createEffects()
  e.apply({id: 'burn', kind: 'fire', source: 'lava', duration: 3, period: 1, amount: 4})
  e.apply({id: 'hot', kind: 'damage', source: 'dot', duration: 2, period: 2, amount: 1})
  assert.deepEqual(e.step(1), [
    {id: 'burn', kind: 'damage', source: 'lava', amount: 4, at: 1, effect: 'fire'},
  ])
  e.apply({id: 'soak', kind: 'wet', source: 'rain', duration: 2})
  assert.equal(e.list().some((x) => x.kind === 'fire'), false)
  assert.throws(
    () => e.apply({id: 'again', kind: 'fire', source: 'x', duration: 1, period: 1, amount: 1}),
    /Wet extinguishes fire/,
  )
  const heal = createEffects()
  heal.apply({id: 'regen', kind: 'heal', source: 'potion', duration: 2, period: 1, amount: 3})
  assert.deepEqual(heal.step(2), [
    {id: 'regen', kind: 'heal', source: 'potion', amount: 3, at: 1, effect: 'heal'},
    {id: 'regen', kind: 'heal', source: 'potion', amount: 3, at: 2, effect: 'heal'},
  ])
  assert.deepEqual(heal.list(), [])
  const imm = createEffects()
  imm.setImmune('fire')
  assert.throws(() => imm.apply({id: 'b', kind: 'fire', source: 't', duration: 1, period: 1, amount: 1}), /Immune/)
  imm.setImmune('fire', false)
  imm.apply({id: 'b', kind: 'fire', source: 't', duration: 1, period: 1, amount: 1})
  assert.equal(imm.list().length, 1)
})

test('snapshot restore is JSON-safe and does not duplicate ticks', () => {
  const e = createEffects({max: 4})
  e.apply({id: 'burn', kind: 'fire', source: 't', duration: 4, period: 2, amount: 5})
  e.step(1)
  const snap = e.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  snap.effects[0].amount = 999
  assert.deepEqual(e.step(1), [
    {id: 'burn', kind: 'damage', source: 't', amount: 5, at: 2, effect: 'fire'},
  ])
  const e2 = createEffects()
  e2.restore(e.snapshot())
  assert.deepEqual(e2.step(2), [
    {id: 'burn', kind: 'damage', source: 't', amount: 5, at: 4, effect: 'fire'},
  ])
  assert.deepEqual(e2.list(), [])
  assert.throws(() => e2.restore({time: -1, effects: []}), RangeError)
  assert.throws(() => e2.restore({time: 0, effects: null}), TypeError)
})

test('aura filters nearby allies with stable distance then id ties', () => {
  assert.throws(() => aura(null, [], 1), TypeError)
  assert.throws(() => aura({x: 0, y: 0}, null, 1), TypeError)
  assert.throws(() => aura({x: 0, y: 0}, [], -1), RangeError)
  const origin = {x: 0, y: 0}
  const units = [
    {id: 'b', x: 1, y: 0, ally: true},
    {id: 'a', x: 1, y: 0, ally: true},
    {id: 'f', x: 1, y: 0, ally: false},
    {id: 'far', x: 10, y: 0, ally: true},
    {id: 'mid', position: [3, 0], ally: true},
  ]
  assert.deepEqual(aura(origin, units, 3), [
    {id: 'a', x: 1, y: 0},
    {id: 'b', x: 1, y: 0},
    {id: 'mid', x: 3, y: 0},
  ])
  units[0].x = 99
  assert.deepEqual(aura([0, 0], [{id: 'a', x: 0, y: 0, ally: true}], 0), [{id: 'a', x: 0, y: 0}])
})

test('reject impossible pulse phase and overlapping wet and fire before mutating',()=>{
  const fx=createEffects()
  fx.apply({id:'burn',kind:'fire',source:'torch',duration:6,amount:2,period:3})
  fx.step(1)
  const saved=fx.snapshot()
  for(const patch of [{left:7},{left:0},{since:2}]){
    const invalid=structuredClone(saved)
    Object.assign(invalid.effects[0],patch)
    assert.throws(()=>fx.restore(invalid),RangeError)
    assert.deepEqual(fx.snapshot(),saved)
  }
  const overlap=structuredClone(saved)
  overlap.effects.push({id:'water',kind:'wet',source:'rain',duration:2,left:2,since:0})
  assert.throws(()=>fx.restore(overlap),/Wet/)
  assert.deepEqual(fx.snapshot(),saved)
})
