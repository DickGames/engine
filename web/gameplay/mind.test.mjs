import test from 'node:test';
import assert from 'node:assert/strict';
import createMind, { createMindBoard } from './mind.mjs';

const PATROL_FSM = {
  initial: 'idle',
  transitions: [
    { from: 'idle', event: 'patrol', to: 'patrol.walk' },
    { from: 'patrol.walk', event: 'alert', to: 'combat.aim' },
    { from: 'combat.aim', event: 'flee', to: 'flee' },
    { from: 'flee', event: 'safe', to: 'idle' },
    { from: 'combat', event: 'stun', to: 'stunned' },
  ],
};

const TREE_IDLE = {
  status: 'idle',
  root: { type: 'action', running: false },
};

test('createMind validates spec and rejects unsafe ids', () => {
  assert.throws(() => createMind(null), TypeError);
  assert.throws(() => createMind({ id: '' }), TypeError);
  assert.throws(() => createMind({ id: '__proto__' }), TypeError);
  assert.throws(() => createMind({ id: 'a', historyLimit: 0 }), RangeError);
  assert.throws(() => createMind({ id: 'a', fsm: { initial: 'idle', transitions: null } }), TypeError);
});

test('fsm send, utility decide, and bounded history are JSON-safe without mutating caller', () => {
  const ctx = { alarm: false, hp: 10 };
  const ctxSnap = JSON.stringify(ctx);
  const options = [
    { id: 'heal', score: 5 },
    { id: 'fight', score: 9, allowed: false, reason: 'wounded' },
    { id: 'flee', score: 9 },
  ];
  const optSnap = JSON.stringify(options);
  const mind = createMind({ id: 'guard', context: ctx, fsm: PATROL_FSM, historyLimit: 4 });

  mind.send('patrol');
  const util = mind.decide(options);
  assert.equal(util.choice, 'flee');
  mind.send('alert');
  mind.decide([{ id: 'only', score: 1 }]);
  mind.send('flee');

  assert.equal(JSON.stringify(ctx), ctxSnap);
  assert.equal(JSON.stringify(options), optSnap);
  const explained = mind.explain();
  assert.ok(explained.length <= 4);
  assert.equal(explained[0].actor, 'guard');
  assert.ok(JSON.parse(JSON.stringify(explained)));
});

test('named checkpoints and full snapshot roundtrip with stable ordering', () => {
  const mind = createMind({ id: 'alpha', context: { phase: 1 }, fsm: PATROL_FSM, historyLimit: 32 });
  mind.send('patrol');
  const cp = mind.checkpoint('before-alert');
  assert.equal(cp.fsm.state, 'patrol.walk');
  mind.send('alert');
  assert.equal(mind.fsmState(), 'combat.aim');

  const snap = mind.snapshot();
  assert.deepEqual(Object.keys(snap.checkpoints).sort(), ['before-alert']);
  const wire = JSON.parse(JSON.stringify(snap));
  mind.send('flee');
  mind.restore(wire);
  assert.equal(mind.fsmState(), 'combat.aim');
  assert.deepEqual(mind.context(), { phase: 1 });

  mind.restoreCheckpoint('before-alert');
  assert.equal(mind.fsmState(), 'patrol.walk');
  assert.deepEqual(mind.explain({ kind: 'checkpoint' }).map((e) => e.summary), [
    'before-alert',
    'before-alert',
  ]);
});

test('interleaved interrupt resume rollback preserves stack and invalid restore is atomic', () => {
  const mind = createMind({ id: 'bravo', context: { task: 'patrol' }, fsm: PATROL_FSM });
  mind.send('patrol');
  mind.checkpoint('stable');

  mind.interrupt({ label: 'combat', context: { task: 'fight' }, fsm: { state: 'combat.aim' } });
  assert.equal(mind.interruptDepth(), 1);
  assert.equal(mind.fsmState(), 'combat.aim');

  mind.interrupt({ label: 'flee', context: { task: 'run' }, fsm: { state: 'flee' } });
  assert.equal(mind.interruptDepth(), 2);
  assert.equal(mind.context().task, 'run');

  mind.resume();
  assert.equal(mind.interruptDepth(), 1);
  assert.equal(mind.fsmState(), 'combat.aim');
  assert.equal(mind.context().task, 'fight');

  const before = mind.snapshot();
  const corrupted = JSON.parse(JSON.stringify(before));
  corrupted.fsm.state = 'unknown.state';
  assert.throws(() => mind.restore(corrupted), RangeError);
  assert.equal(mind.fsmState(), 'combat.aim');
  assert.equal(mind.context().task, 'fight');

  mind.resume();
  assert.equal(mind.interruptDepth(), 0);
  assert.equal(mind.fsmState(), 'patrol.walk');
  assert.equal(mind.context().task, 'patrol');

  assert.throws(() => mind.restoreCheckpoint('missing'), RangeError);
  assert.throws(() => mind.resume(), RangeError);
  mind.restoreCheckpoint('stable');
  assert.equal(mind.fsmState(), 'patrol.walk');
});

test('tree snapshots reject callbacks and invalid shapes', () => {
  const mind = createMind({ id: 'tree', tree: TREE_IDLE });
  assert.throws(() => mind.setTree({ status: 'nope', root: { type: 'action', running: false } }), TypeError);
  assert.throws(
    () => mind.setTree({ status: 'running', root: { type: 'sequence', running: false, index: 1, children: [] } }),
    RangeError,
  );
  assert.throws(() => createMind({ id: 'cb', context: { fn: () => {} } }), TypeError);
});

test('createMindBoard explain merges actors with deterministic ordering', () => {
  const board = createMindBoard({ historyLimit: 16 });
  const a = board.register({ id: 'a', fsm: PATROL_FSM });
  const b = board.register({ id: 'b', fsm: PATROL_FSM });
  a.send('patrol');
  b.send('patrol');
  a.send('alert');
  const merged = board.explain({ actors: ['b', 'a'], limit: 10 });
  assert.ok(merged.length >= 3);
  for (let i = 1; i < merged.length; i += 1) {
    const prev = merged[i - 1];
    const cur = merged[i];
    assert.ok(prev.tick < cur.tick || (prev.tick === cur.tick && prev.actor <= cur.actor));
  }

  const boardSnap = board.snapshot();
  b.send('alert');
  b.send('flee');
  const bad = JSON.parse(JSON.stringify(boardSnap));
  bad.actors.a.version = 99;
  assert.throws(() => board.restore(bad), RangeError);
  assert.equal(b.fsmState(), 'flee');

  board.restore(JSON.parse(JSON.stringify(boardSnap)));
  assert.equal(a.fsmState(), 'combat.aim');
  assert.equal(b.fsmState(), 'patrol.walk');
});

test('invalid board and mind restore cases', () => {
  const board = createMindBoard();
  board.register({ id: 'solo', fsm: PATROL_FSM });
  assert.throws(() => board.register({ id: 'solo', fsm: PATROL_FSM }), RangeError);
  assert.throws(() => board.get('nope'), RangeError);
  assert.throws(() => board.restore({ version: 1, historyLimit: 64, actors: {} }), RangeError);

  const m = createMind({ id: 'solo', fsm: PATROL_FSM, historyLimit: 2 });
  m.send('patrol');
  m.send('alert');
  m.send('flee');
  const rows = m.explain();
  assert.equal(rows.length, 2);
  assert.throws(() => m.send(''), TypeError);
  assert.throws(() => m.restore({ version: 2, id: 'solo', tick: 0, historyLimit: 2 }), RangeError);
});