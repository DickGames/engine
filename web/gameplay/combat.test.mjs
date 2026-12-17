import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveAttack, initiativeOrder, runReactionChain, lineOfSight } from './combat.mjs';

test('resolveAttack forecast without mutating inputs', () => {
  const attacker = { id: 'a', power: 10, ap: 3 };
  const target = { id: 'b', hp: 20, armor: 2 };
  const snapshot = JSON.stringify({ attacker, target });
  const r = resolveAttack(attacker, target, { cost: 1, cover: 0.5, block: false, reaction: true });
  assert.equal(JSON.stringify({ attacker, target }), snapshot);
  assert.equal(r.damage, 3);
  assert.deepEqual(r.attacker, attacker);
  assert.deepEqual(r.target, target);
  assert.ok(r.events.includes('reaction triggered'));
  assert.doesNotThrow(() => JSON.stringify(r));
});

test('resolveAttack block yields zero damage and cover edges', () => {
  const r = resolveAttack({ id: 'a', power: 8, ap: 1 }, { id: 'b', hp: 5, armor: 0 }, { block: true, cover: 1 });
  assert.equal(r.damage, 0);
  assert.ok(r.events.includes('attack blocked'));
});

test('resolveAttack rejects invalid inputs', () => {
  assert.throws(() => resolveAttack(null, { id: 'b', hp: 1, armor: 0 }), TypeError);
  assert.throws(() => resolveAttack({ id: 'a', power: -1, ap: 1 }, { id: 'b', hp: 1, armor: 0 }), TypeError);
  assert.throws(() => resolveAttack({ id: 'a', power: 1, ap: 0 }, { id: 'b', hp: 1, armor: 0 }, { cost: 2 }), TypeError);
  assert.throws(() => resolveAttack({ id: 'a', power: 1, ap: 1 }, { id: 'b', hp: 1, armor: -1 }), TypeError);
  assert.throws(() => resolveAttack({ id: 'a', power: 1, ap: 1 }, { id: 'b', hp: 1, armor: 0 }, { cover: 2 }), TypeError);
});

test('initiativeOrder is stable on ties', () => {
  const input = [
    { id: 'x', initiative: 5 },
    { id: 'a', initiative: 10 },
    { id: 'b', initiative: 10 },
    { id: 'c', initiative: 5 }
  ];
  const order = initiativeOrder(input);
  assert.deepEqual(order.map(c => c.id), ['a', 'b', 'x', 'c']);
  assert.throws(() => initiativeOrder('nope'), TypeError);
  assert.throws(() => initiativeOrder([{ id: '', initiative: 1 }]), TypeError);
});

test('runReactionChain detects cycles and respects maxSteps', () => {
  const edges = (id) => id === 'a' ? ['b'] : id === 'b' ? ['a'] : [];
  const r = runReactionChain('a', edges);
  assert.deepEqual(r.order, ['a', 'b']);
  assert.equal(r.cycles.length, 1);
  assert.deepEqual(r.cycles[0], ['a', 'b', 'a']);
  assert.equal(r.truncated, false);

  const big = runReactionChain('n0', (id) => {
    const n = Number(id.slice(1));
    return n < 200 ? [`n${n + 1}`] : [];
  }, 5);
  assert.equal(big.truncated, true);
  assert.equal(big.order.length, 5);
  assert.throws(() => runReactionChain('', edges), TypeError);
});

test('lineOfSight stops at blocking cell and covers fog of war', () => {
  const pts = lineOfSight(0, 0, 4, 0, (x) => x === 2);
  assert.deepEqual(pts, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 2, y: 0 }]);
  const clear = lineOfSight(0, 0, 2, 2, () => false);
  assert.deepEqual(clear[clear.length - 1], { x: 2, y: 2 });
  assert.throws(() => lineOfSight(0, 0, 1, 1, () => 'no'), TypeError);
  assert.throws(() => lineOfSight(0.5, 0, 1, 1, () => false), TypeError);
});
