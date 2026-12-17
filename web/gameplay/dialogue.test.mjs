import test from 'node:test';
import assert from 'node:assert/strict';
import { createDialogue } from './dialogue.mjs';

const baseNodes = () => ({
  start: {
    text: 'Hello',
    speaker: 'Guide',
    answers: [
      { id: 'ask', to: 'question' },
      { id: 'leave', to: 'bye' },
    ],
  },
  question: {
    text: 'Do you accept?',
    speaker: 'Guide',
    answers: [
      { id: 'yes', to: 'reward', grant: ['trusted'], reputation: 3 },
      { id: 'secret', to: 'reward', requires: ['trusted'] },
      { id: 'no', to: 'bye', reputation: -1 },
    ],
  },
  reward: {
    text: 'Thanks',
    speaker: 'Guide',
    answers: [{ id: 'done', to: 'bye' }],
  },
  bye: { text: 'Bye', speaker: 'Guide', answers: [], end: true },
});

test('shows visible answers and progresses deterministically', () => {
  const d = createDialogue(baseNodes(), 'start');
  assert.deepEqual(d.view(), ['ask', 'leave']);
  d.say('ask');
  assert.deepEqual(d.view(), ['yes', 'no']);
  d.say('yes');
  assert.deepEqual(d.snapshot(), {
    current: 'reward',
    history: ['ask', 'yes'],
    flags: ['trusted'],
    reputation: 3,
  });
});

test('grants enable later answers and reputation accumulates', () => {
  const d = createDialogue(baseNodes(), 'start');
  d.say('ask');
  d.say('yes');
  d.say('done');
  assert.equal(d.snapshot().current, 'bye');
  assert.equal(d.snapshot().reputation, 3);
  const d2 = createDialogue(baseNodes(), 'start');
  d2.say('leave');
  assert.equal(d2.snapshot().reputation, 0);
});

test('snapshot restore replays safely and does not share mutable arrays', () => {
  const d = createDialogue(baseNodes(), 'start');
  d.say('ask');
  d.say('yes');
  const snap = d.snapshot();
  const restored = d.restore({ ...snap, history: [...snap.history] });
  assert.deepEqual(restored, snap);
  assert.notEqual(restored.history, snap.history);
});

test('does not mutate caller input', () => {
  const nodes = baseNodes();
  const before = JSON.stringify(nodes);
  const d = createDialogue(nodes, 'start');
  d.say('ask');
  d.say('yes');
  assert.equal(JSON.stringify(nodes), before);
});

test('rejects invalid answer and unavailable branch', () => {
  const d = createDialogue(baseNodes(), 'start');
  assert.throws(() => d.say('missing'), /unknown answer/);
  d.say('ask');
  assert.throws(() => d.say('secret'), /not available/);
  assert.throws(() => d.say(42), /string/);
});

test('validates graph and start references', () => {
  assert.throws(() => createDialogue({}, 'start'), /non-empty/);
  assert.throws(() => createDialogue(baseNodes(), 'missing'), /existing/);
  assert.throws(
    () => createDialogue({ a: { text: 'a', speaker: 's', answers: [{ id: 'x', to: 'missing' }] } }, 'a'),
    /existing node/,
  );
  assert.throws(
    () => createDialogue({ a: { text: 'a', speaker: 's', answers: [{ id: 'x', to: 'a', reputation: Number.NaN }] } }, 'a'),
    /finite number/,
  );
});

test('restore rejects inconsistent snapshots', () => {
  const d = createDialogue(baseNodes(), 'start');
  assert.throws(() => d.restore(null), /object/);
  assert.throws(
    () => d.restore({ current: 'question', history: ['ask'], flags: [], reputation: 1 }),
    /current|history|reputation|flags/,
  );
  assert.throws(
    () => d.restore({ current: 'start', history: ['missing'], flags: [], reputation: 0 }),
    /unknown answer/,
  );
});
