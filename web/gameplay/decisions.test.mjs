import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseUtility, createFSM, createTree } from './decisions.mjs';

test('chooseUtility selects highest score, breaks ties by ordinal smaller id, and separates excluded', () => {
  const input = [
    { id: 'patrol', score: 10 },
    { id: 'attack', score: 10, allowed: true, reason: 'in-range' },
    { id: 'Attack', score: 10 },
    { id: 'flee', score: 50, allowed: false, reason: 'trapped' },
    { id: 'heal', score: -0, allowed: false },
  ];
  const snapshot = JSON.stringify(input);

  const result = chooseUtility(input);

  // 'Attack' < 'attack' < 'patrol' in ordinal UTF-16 order.
  assert.equal(result.choice, 'Attack');
  assert.deepEqual(result.ranked, [
    { id: 'Attack', score: 10, allowed: true },
    { id: 'attack', score: 10, allowed: true, reason: 'in-range' },
    { id: 'patrol', score: 10, allowed: true },
  ]);
  assert.deepEqual(result.excluded, [
    { id: 'flee', score: 50, allowed: false, reason: 'trapped' },
    { id: 'heal', score: 0, allowed: false },
  ]);
  assert.ok(Object.is(result.excluded[1].score, 0));

  // Caller data is not mutated and output is JSON-safe.
  assert.equal(JSON.stringify(input), snapshot);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
});

test('chooseUtility returns null choice when empty or all excluded', () => {
  assert.deepEqual(chooseUtility([]), { choice: null, ranked: [], excluded: [] });

  const allExcluded = chooseUtility([
    { id: 'b', score: 1, allowed: false },
    { id: 'a', score: 1, allowed: false },
  ]);
  assert.equal(allExcluded.choice, null);
  assert.deepEqual(allExcluded.ranked, []);
  assert.deepEqual(allExcluded.excluded.map((e) => e.id), ['a', 'b']);
});

test('chooseUtility validates inputs and rejects invalid options', () => {
  assert.throws(() => chooseUtility(null), TypeError);
  assert.throws(() => chooseUtility([null]), TypeError);
  assert.throws(() => chooseUtility([{ id: '', score: 1 }]), TypeError);
  assert.throws(() => chooseUtility([{ id: 'a', score: Number.NaN }]), TypeError);
  assert.throws(() => chooseUtility([{ id: 'a', score: Number.POSITIVE_INFINITY }]), TypeError);
  assert.throws(() => chooseUtility([{ id: 'a', score: 1, allowed: 'yes' }]), TypeError);
  assert.throws(() => chooseUtility([{ id: 'a', score: 1, reason: 42 }]), TypeError);
  assert.throws(
    () => chooseUtility([{ id: 'dup', score: 1 }, { id: 'dup', score: 2 }]),
    RangeError,
  );
});

test('createFSM supports hierarchical dotted states and parent fallback', () => {
  const transitions = [
    { from: 'idle', event: 'engage', to: 'combat.melee.windup' },
    { from: 'combat.melee.windup', event: 'release', to: 'combat.melee.swing' },
    { from: 'combat.melee', event: 'disarm', to: 'combat.unarmed' },
    { from: 'combat', event: 'stun', to: 'stunned' },
    { from: 'stunned', event: 'recover', to: 'idle' },
    { from: 'idle', event: 'ping', to: 'idle' },
  ];
  const fsm = createFSM('idle', transitions);

  // Mutating caller transitions after creation must not affect the FSM.
  transitions.push({ from: 'idle', event: 'hack', to: 'stunned' });
  transitions[0].to = 'broken';

  assert.equal(fsm.state(), 'idle');
  assert.equal(fsm.can('hack'), false);
  assert.equal(fsm.matches('idle'), true);
  assert.equal(fsm.matches('combat'), false);

  // Self-transition is handled without changing state.
  assert.deepEqual(fsm.send('ping'), {
    changed: false,
    handled: true,
    from: 'idle',
    to: 'idle',
    event: 'ping',
    matched: 'idle',
  });

  // Direct transition into nested state.
  const engaged = fsm.send('engage');
  assert.deepEqual(engaged, {
    changed: true,
    handled: true,
    from: 'idle',
    to: 'combat.melee.windup',
    event: 'engage',
    matched: 'idle',
  });
  assert.equal(fsm.state(), 'combat.melee.windup');
  assert.equal(fsm.matches('combat'), true);
  assert.equal(fsm.matches('combat.melee'), true);
  assert.equal(fsm.matches('combat.m'), false);

  // Child-specific transition wins, then falls back to parent 'combat.melee', then 'combat'.
  assert.equal(fsm.send('release').to, 'combat.melee.swing');
  assert.deepEqual(fsm.send('disarm'), {
    changed: true,
    handled: true,
    from: 'combat.melee.swing',
    to: 'combat.unarmed',
    event: 'disarm',
    matched: 'combat.melee',
  });

  assert.deepEqual(fsm.send('stun'), {
    changed: true,
    handled: true,
    from: 'combat.unarmed',
    to: 'stunned',
    event: 'stun',
    matched: 'combat',
  });

  // Unhandled event leaves state intact and returns JSON-safe result.
  const unhandled = fsm.send('unknown');
  assert.deepEqual(unhandled, {
    changed: false,
    handled: false,
    from: 'stunned',
    to: 'stunned',
    event: 'unknown',
    matched: null,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(unhandled)), unhandled);

  assert.equal(fsm.reset(), 'idle');
  assert.equal(fsm.state(), 'idle');
});

test('createFSM validates states, events, and duplicate transitions', () => {
  assert.throws(() => createFSM('', []), TypeError);
  assert.throws(() => createFSM('.bad', []), RangeError);
  assert.throws(() => createFSM('bad..state', []), RangeError);
  assert.throws(() => createFSM('ok', null), TypeError);
  assert.throws(() => createFSM('ok', [null]), TypeError);
  assert.throws(() => createFSM('ok', [{ from: 'ok', event: '', to: 'b' }]), TypeError);
  assert.throws(() => createFSM('ok', [{ from: 'ok', event: 'go', to: 'b.' }]), RangeError);
  assert.throws(
    () =>
      createFSM('ok', [
        { from: 'ok', event: 'go', to: 'a' },
        { from: 'ok', event: 'go', to: 'b' },
      ]),
    RangeError,
  );

  const fsm = createFSM('ok', []);
  assert.throws(() => fsm.send(''), TypeError);
  assert.throws(() => fsm.can(123), TypeError);
  assert.throws(() => fsm.matches('a..b'), RangeError);
});

test('createTree runs stateful sequence and resumes running child without re-running prior siblings', () => {
  const log = [];
  let chargeTicks = 0;

  const root = {
    type: 'sequence',
    children: [
      {
        type: 'condition',
        check: (ctx) => {
          log.push('check-ammo');
          return ctx.ammo > 0;
        },
      },
      {
        type: 'action',
        tick: () => {
          chargeTicks += 1;
          log.push(`charge-${chargeTicks}`);
          return chargeTicks < 2 ? 'running' : 'success';
        },
      },
      {
        type: 'action',
        tick: () => {
          log.push('fire');
          return 'success';
        },
      },
    ],
  };

  const tree = createTree(root);
  // Mutating caller definition after creation must not affect the compiled tree.
  root.children.pop();

  assert.equal(tree.status(), 'idle');
  assert.equal(tree.tick({ ammo: 0 }), 'failure');
  assert.deepEqual(log, ['check-ammo']);

  log.length = 0;
  assert.equal(tree.tick({ ammo: 1 }), 'running');
  assert.equal(tree.status(), 'running');
  assert.deepEqual(log, ['check-ammo', 'charge-1']);

  // Second tick resumes directly at charge action; condition is not re-evaluated.
  assert.equal(tree.tick({ ammo: 1 }), 'success');
  assert.equal(tree.status(), 'success');
  assert.deepEqual(log, ['check-ammo', 'charge-1', 'charge-2', 'fire']);
});

test('createTree runs stateful selector and falls through when running child fails', () => {
  const log = [];
  let attempt = 0;

  const tree = createTree({
    type: 'selector',
    children: [
      {
        type: 'sequence',
        children: [
          {
            type: 'condition',
            check: () => {
              log.push('cond-primary');
              return true;
            },
          },
          {
            type: 'action',
            tick: () => {
              attempt += 1;
              log.push(`primary-${attempt}`);
              return attempt === 1 ? 'running' : 'failure';
            },
          },
        ],
      },
      {
        type: 'action',
        tick: () => {
          log.push('fallback');
          return 'success';
        },
      },
    ],
  });

  assert.equal(tree.tick(), 'running');
  assert.deepEqual(log, ['cond-primary', 'primary-1']);

  assert.equal(tree.tick(), 'success');
  assert.deepEqual(log, ['cond-primary', 'primary-1', 'primary-2', 'fallback']);
});

test('createTree supports cancel and reset on running and idle trees', () => {
  const events = [];
  const tree = createTree({
    type: 'sequence',
    children: [
      {
        type: 'action',
        tick: () => {
          events.push('step-1');
          return 'success';
        },
        onReset: (ctx) => events.push(`reset-1:${ctx}`),
        onCancel: (ctx) => events.push(`cancel-1:${ctx}`),
      },
      {
        type: 'action',
        tick: () => {
          events.push('step-2');
          return 'running';
        },
        onReset: (ctx) => events.push(`reset-2:${ctx}`),
        onCancel: (ctx) => events.push(`cancel-2:${ctx}`),
      },
    ],
  });

  // Cancelling an idle tree is a no-op and returns false.
  assert.equal(tree.cancel('idle'), false);

  assert.equal(tree.tick(), 'running');
  assert.deepEqual(events, ['step-1', 'step-2']);

  // Cancel invokes onCancel only on the actively running action and clears state.
  assert.equal(tree.cancel('interrupted'), true);
  assert.equal(tree.status(), 'idle');
  assert.deepEqual(events, ['step-1', 'step-2', 'cancel-2:interrupted']);

  // Next tick restarts from step-1.
  events.length = 0;
  assert.equal(tree.tick(), 'running');
  assert.deepEqual(events, ['step-1', 'step-2']);

  // Reset invokes onReset across nodes without invoking onCancel.
  assert.equal(tree.reset('round-end'), 'idle');
  assert.equal(tree.status(), 'idle');
  assert.deepEqual(events, ['step-1', 'step-2', 'reset-1:round-end', 'reset-2:round-end']);
});

test('createTree handles empty composites and validates definitions and return values', () => {
  assert.equal(createTree({ type: 'sequence', children: [] }).tick(), 'success');
  assert.equal(createTree({ type: 'selector', children: [] }).tick(), 'failure');

  assert.throws(() => createTree(null), TypeError);
  assert.throws(() => createTree({ type: 'unknown' }), TypeError);
  assert.throws(() => createTree({ type: 'sequence', children: 'nope' }), TypeError);
  assert.throws(() => createTree({ type: 'condition', check: true }), TypeError);
  assert.throws(() => createTree({ type: 'action', tick: null }), TypeError);
  assert.throws(() => createTree({ type: 'action', tick: () => 'success', onCancel: 1 }), TypeError);
  assert.throws(() => createTree({ type: 'action', tick: () => 'success', onReset: 1 }), TypeError);
  assert.throws(() => createTree({ type: 'action', id: '', tick: () => 'success' }), TypeError);

  const cyclic = { type: 'sequence', children: [] };
  cyclic.children.push(cyclic);
  assert.throws(() => createTree(cyclic), RangeError);

  const badCond = createTree({ type: 'condition', check: () => 'yes' });
  assert.throws(() => badCond.tick(), TypeError);

  const badAction = createTree({ type: 'action', tick: () => 'done' });
  assert.throws(() => badAction.tick(), TypeError);
});

test('createFSM snapshot restore is JSON-safe, atomic, and validates state compatibility', () => {
  const fsm = createFSM('idle', [
    { from: 'idle', event: 'engage', to: 'combat.aim' },
    { from: 'combat', event: 'stun', to: 'stunned' },
    { from: 'stunned', event: 'recover', to: 'idle' },
  ]);

  assert.equal(fsm.send('engage').to, 'combat.aim');
  const snap = fsm.snapshot();
  assert.deepEqual(snap, { state: 'combat.aim' });
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);

  fsm.send('stun');
  assert.equal(fsm.state(), 'stunned');
  fsm.restore(JSON.parse(JSON.stringify(snap)));
  assert.equal(fsm.state(), 'combat.aim');

  const before = fsm.snapshot();
  assert.throws(() => fsm.restore(null), TypeError);
  assert.throws(() => fsm.restore({ state: '' }), TypeError);
  assert.throws(() => fsm.restore({ state: 'unknown' }), RangeError);
  assert.throws(() => fsm.restore({ state: 'combat.melee' }), RangeError);
  assert.deepEqual(fsm.snapshot(), before);
  assert.equal(fsm.state(), 'combat.aim');
});

test('createTree snapshot restore resumes running leaf without replaying siblings or callbacks', () => {
  const log = [];
  let charge = 0;
  const tree = createTree({
    type: 'sequence',
    children: [
      {
        type: 'action',
        tick: () => {
          log.push('ready');
          return 'success';
        },
        onCancel: () => log.push('cancel-ready'),
        onReset: () => log.push('reset-ready'),
      },
      {
        type: 'action',
        tick: () => {
          charge += 1;
          log.push(`charge-${charge}`);
          return charge < 2 ? 'running' : 'success';
        },
        onCancel: () => log.push('cancel-charge'),
        onReset: () => log.push('reset-charge'),
      },
      {
        type: 'action',
        tick: () => {
          log.push('fire');
          return 'success';
        },
      },
    ],
  });

  assert.equal(tree.tick(), 'running');
  assert.deepEqual(log, ['ready', 'charge-1']);
  const snap = tree.snapshot();
  assert.equal(snap.status, 'running');
  assert.deepEqual(JSON.parse(JSON.stringify(snap)), snap);
  assert.equal(typeof snap.root.children[1].tick, 'undefined');

  // Invalid restore is atomic: tree stays on the running leaf.
  const before = tree.snapshot();
  assert.throws(() => tree.restore(null), TypeError);
  assert.throws(() => tree.restore({ status: 'nope', root: snap.root }), TypeError);
  assert.throws(
    () => tree.restore({ status: 'running', root: { type: 'action', running: true } }),
    RangeError,
  );
  assert.throws(
    () =>
      tree.restore({
        status: 'running',
        root: {
          type: 'sequence',
          index: 1,
          running: true,
          children: [
            { type: 'action', running: false },
            { type: 'condition', running: true },
            { type: 'action', running: false },
          ],
        },
      }),
    RangeError,
  );
  assert.deepEqual(tree.snapshot(), before);

  // Interrupt clears runtime, then restore resumes without replaying ready.
  assert.equal(tree.cancel('interrupt'), true);
  assert.equal(tree.status(), 'idle');
  assert.deepEqual(log, ['ready', 'charge-1', 'cancel-charge']);

  tree.restore(JSON.parse(JSON.stringify(snap)));
  assert.deepEqual(tree.snapshot(), snap);
  assert.equal(tree.status(), 'running');

  log.length = 0;
  assert.equal(tree.tick(), 'success');
  assert.deepEqual(log, ['charge-2', 'fire']);
});
