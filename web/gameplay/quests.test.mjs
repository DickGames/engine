import test from 'node:test';
import assert from 'node:assert/strict';
import { createQuest } from './quests.mjs';

const nodes = {
  start: {
    choices: [
      { id: 'a', to: 'a', requires: ['key'] },
      { id: 'b', to: 'b' },
    ],
  },
  a: { terminal: true, reward: 'gold' },
  b: { choices: [{ id: 'loop', to: 'b' }], reward: 'gem', deadline: 2, failure: 'late' },
};

test('branches based on facts and stable ordering', () => {
  const q = createQuest(nodes, 'start');
  assert.deepEqual(q.choices([]), ['b']);
  assert.deepEqual(q.choices(['key']), ['a', 'b']);
});

test('rejects unknown choices and invalid facts', () => {
  const q = createQuest(nodes, 'start');
  assert.throws(() => q.choose('zzz', []), /unknown choice/);
  assert.throws(() => q.choices([123]), /string\[\]/);
  assert.throws(() => q.choices('key'), /string\[\]/);
  assert.throws(() => q.choose('b', [123]), /string\[\]/);
});

test('rejects missing required fact', () => {
  const q = createQuest(nodes, 'start');
  assert.throws(() => q.choose('a', []), /requires/);
});

test('terminal node blocks further choices', () => {
  const q = createQuest(nodes, 'start');
  const s = q.choose('a', ['key']);
  assert.equal(s.done, true);
  assert.equal(s.rewardsClaimed.gold, true);
  assert.deepEqual(q.choices([]), []);
  assert.throws(() => q.choose('b', []), /terminal/);
});

test('deadline failure transitions and tick idempotence at 0', () => {
  const q = createQuest(nodes, 'start');
  q.choose('b', []);
  assert.equal(q.tick(0).failed, false);
  assert.equal(q.tick(2).failed, false);
  const s = q.tick(1);
  assert.equal(s.failed, true);
  assert.equal(s.failureReason, 'late');
  assert.throws(() => q.choose('loop', []), /failed/);
});

test('reward is once-only across loops and reload', () => {
  const q = createQuest(nodes, 'start');
  q.choose('b', []);
  q.choose('loop', []);
  const snap = q.snapshot();
  assert.equal(snap.rewardsClaimed.gem, true);
  const q2 = createQuest(nodes, 'start');
  q2.restore(snap);
  assert.equal(q2.snapshot().rewardsClaimed.gem, true);
  q2.choose('loop', []);
  assert.equal(q2.snapshot().rewardsClaimed.gem, true);
});

test('snapshot is defensive and restore validates', () => {
  const q = createQuest(nodes, 'start');
  const s = q.snapshot();
  s.visited.start = 99;
  assert.equal(q.snapshot().visited.start, 1);
  assert.throws(() => q.restore({}), /snapshot/);
});

test('createQuest validates link targets and duplicates', () => {
  assert.throws(
    () => createQuest({ n: { choices: [{ id: 'x', to: 'missing' }] } }, 'n'),
    /unknown node/,
  );
  assert.throws(
    () => createQuest({ n: { choices: [{ id: 'x', to: 'n' }, { id: 'x', to: 'n' }] } }, 'n'),
    /duplicate/,
  );
  assert.throws(() => createQuest({ n: {} }, 'toString'), /startId/);
  assert.throws(
    () => createQuest({ n: { choices: [{ id: 'x', to: 'toString' }] } }, 'n'),
    /unknown node/,
  );
});

test('reentering deadline node resets timer and multi-tick stops at exact deadline', () => {
  const q = createQuest(nodes, 'start');
  q.choose('b', []);
  assert.equal(q.tick(2).failed, false);
  const reentered = q.choose('loop', []);
  assert.equal(reentered.failed, false);
  assert.equal(reentered.enteredAt, 2);
  assert.equal(q.tick(2).failed, false);
  const expired = q.tick(10);
  assert.equal(expired.failed, true);
  assert.equal(expired.failureReason, 'late');
  assert.equal(expired.turns, 5);
});

test('restore validates snapshot consistency against history, deadlines, and inherited ids', () => {
  const q = createQuest(nodes, 'start');
  q.choose('b', []);
  const valid = q.snapshot();

  assert.throws(() => q.restore({ ...valid, nodeId: 'toString' }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, history: ['b'] }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, history: ['start', 'a', 'b'], nodeId: 'b', visited: { start: 1, a: 1, b: 1 }, rewardsClaimed: { gold: true, gem: true } }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, done: true }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, visited: { start: 1, b: 2 } }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, rewardsClaimed: {} }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, enteredAt: 1, turns: 0 }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, turns: 3, failed: false }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, turns: 4, failed: true, failureReason: 'late' }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, turns: 3, failed: true, failureReason: 'wrong' }), /snapshot/);
  assert.throws(() => q.restore({ ...valid, failureReason: 'late' }), /snapshot/);

  const startSnap = createQuest(nodes, 'start').snapshot();
  assert.throws(() => q.restore({ ...startSnap, turns: 2, enteredAt: 1 }), /snapshot/);
  assert.throws(() => q.restore({ ...startSnap, failed: true, failureReason: 'deadline' }), /snapshot/);

  const expiredSnap = q.tick(5);
  const q2 = createQuest(nodes, 'start');
  assert.deepEqual(q2.restore(expiredSnap), expiredSnap);
});
