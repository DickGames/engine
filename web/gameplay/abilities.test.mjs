import test from 'node:test'
import assert from 'node:assert/strict'
import {createAbilities} from './abilities.mjs'

test('rejects invalid config, specs, tokens, and unsafe keys', () => {
  assert.throws(() => createAbilities(null), TypeError)
  assert.throws(() => createAbilities({energy: 0, maxEnergy: 0, regen: 0}), RangeError)
  assert.throws(() => createAbilities({energy: 5, maxEnergy: 3, regen: 0}), /exceeds/)
  const ab = createAbilities({energy: 10, maxEnergy: 10, regen: 1})
  assert.throws(() => ab.check('', {cost: 0, cooldown: 0}), TypeError)
  assert.throws(() => ab.check('x', null), TypeError)
  assert.throws(() => ab.check('x', {cost: 1}), TypeError)
  assert.throws(() => ab.check('x', {cost: -1, cooldown: 0}), RangeError)
  assert.throws(() => ab.check('x', {cost: 0, cooldown: 1.5}), RangeError)
  assert.throws(() => ab.check('__proto__', {cost: 0, cooldown: 0}), /Unsafe/)
  assert.throws(() => ab.check('a', {cost: 0, cooldown: 0}, 'yes'), TypeError)
  assert.throws(() => ab.reserve('', 'a', {cost: 0, cooldown: 0}), TypeError)
  assert.throws(() => ab.commit('missing'), /Unknown/)
  assert.throws(() => ab.cancel('missing'), /Unknown/)
  assert.throws(() => ab.tick(-1), RangeError)
})

test('does not mutate caller config or spec; check is stable', () => {
  const cfg = {energy: 8, maxEnergy: 10, regen: 2}
  const ab = createAbilities(cfg)
  cfg.energy = 0
  const spec = {cost: 3, cooldown: 2}
  ab.check('blink', spec, true)
  spec.cost = 99
  assert.deepEqual(ab.check('blink', {cost: 3, cooldown: 2}), {ok: true, reason: ''})
  assert.deepEqual(ab.check('blink', {cost: 3, cooldown: 2}, false), {
    ok: false,
    reason: 'disabled',
  })
})

test('reserve commit applies cooldown; tick regens and decays cooldown', () => {
  const ab = createAbilities({energy: 10, maxEnergy: 10, regen: 1})
  assert.deepEqual(ab.reserve('u1', 'dash', {cost: 4, cooldown: 3}), {
    id: 'dash',
    cost: 4,
    cooldown: 3,
  })
  assert.equal(ab.snapshot().energy, 6)
  assert.deepEqual(ab.commit('u1'), {id: 'dash', cooldown: 3})
  assert.deepEqual(ab.check('dash', {cost: 1, cooldown: 0}), {ok: false, reason: 'cooldown'})
  ab.tick(2)
  assert.deepEqual(ab.snapshot().cooldowns, {dash: 1})
  assert.equal(ab.snapshot().energy, 8)
  ab.tick(1)
  assert.deepEqual(ab.check('dash', {cost: 1, cooldown: 0}), {ok: true, reason: ''})
  assert.deepEqual(ab.snapshot().cooldowns, {})
})

test('prevents simultaneous same ability and duplicate tokens', () => {
  const ab = createAbilities({energy: 20, maxEnergy: 20, regen: 0})
  ab.reserve('a', 'fire', {cost: 5, cooldown: 1})
  assert.deepEqual(ab.check('fire', {cost: 1, cooldown: 0}), {ok: false, reason: 'busy'})
  assert.throws(() => ab.reserve('b', 'fire', {cost: 1, cooldown: 0}), /busy/)
  assert.throws(() => ab.reserve('a', 'ice', {cost: 1, cooldown: 0}), /Duplicate/)
  ab.reserve('c', 'ice', {cost: 2, cooldown: 0})
  assert.equal(ab.snapshot().energy, 13)
})

test('abort cancel refunds energy and skips cooldown', () => {
  const ab = createAbilities({energy: 6, maxEnergy: 10, regen: 0})
  ab.reserve('cast', 'heal', {cost: 6, cooldown: 4})
  assert.equal(ab.snapshot().energy, 0)
  assert.deepEqual(ab.cancel('cast'), {id: 'heal', refund: 6})
  assert.equal(ab.snapshot().energy, 6)
  assert.deepEqual(ab.check('heal', {cost: 6, cooldown: 4}), {ok: true, reason: ''})
  ab.reserve('cast', 'heal', {cost: 6, cooldown: 4})
  ab.commit('cast')
  assert.throws(() => ab.cancel('cast'), /Unknown/)
  assert.deepEqual(ab.snapshot().cooldowns, {heal: 4})
})

test('energy check blocks reserve; JSON-safe sorted snapshot', () => {
  const ab = createAbilities({energy: 2, maxEnergy: 10, regen: 0})
  assert.deepEqual(ab.check('bolt', {cost: 3, cooldown: 0}), {ok: false, reason: 'energy'})
  assert.throws(() => ab.reserve('t', 'bolt', {cost: 3, cooldown: 0}), /energy/)
  ab.tick(0)
  const snap = ab.snapshot()
  assert.deepEqual(Object.keys(snap.cooldowns), [])
  assert.deepEqual(Object.keys(snap.reserved), [])
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
})

test('restore is atomic; malformed snapshot leaves state unchanged', () => {
  const ab = createAbilities({energy: 10, maxEnergy: 10, regen: 1})
  const snap = ab.snapshot()
  ab.reserve('r', 'dash', {cost: 2, cooldown: 1})
  ab.commit('r')
  ab.tick(1)
  const mid = ab.snapshot()
  assert.notDeepEqual(mid, snap)
  ab.restore(snap)
  assert.deepEqual(ab.snapshot(), snap)
  snap.energy = 999
  const pristine = {...snap,energy:10}
  assert.equal(ab.snapshot().energy, 10)
  assert.throws(() => ab.restore({energy: 5, maxEnergy: 4, regen: 0, cooldowns: {}, reserved: {}}), /exceeds/)
  assert.deepEqual(ab.snapshot(), pristine)
  assert.throws(
    () =>
      ab.restore({
        energy: 1,
        maxEnergy: 10,
        regen: 1,
        cooldowns: {},
        reserved: {t1: {id: 'a', cost: 2, cooldown: 0}, t2: {id: 'a', cost: 1, cooldown: 0}},
      }),
    /simultaneous/,
  )
  assert.deepEqual(ab.snapshot(), pristine)
  assert.throws(
    () =>
      ab.restore({
        energy: 1,
        maxEnergy: 10,
        regen: 1,
        cooldowns: {},
        reserved: {t: {id: 'x', cost: 5, cooldown: 0}},
      }),
    /over-reserves/,
  )
  assert.throws(() => ab.restore({...pristine, energy: 9, maxEnergy: 9}), /mismatch/)
  assert.deepEqual(ab.snapshot(), pristine)
})