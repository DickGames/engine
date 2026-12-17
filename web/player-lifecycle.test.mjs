import assert from 'node:assert/strict';
import test from 'node:test';
import {bindPlayerInputLifecycle, createPlayerInput} from './input-bindings.mjs';

function memory() {
  const data = new Map();
  return () => ({getItem: key => data.get(key), setItem: (key, value) => data.set(key, value)});
}

function pageTarget(hidden = false) {
  const page = new EventTarget();
  page.hidden = hidden;
  return page;
}

function minimalPlayerHost(input, lifecycleTargets) {
  const events = new AbortController();
  let inputLifecycle = bindPlayerInputLifecycle(input, lifecycleTargets);
  let stopped = false;
  return {
    events,
    dispose() {
      if (stopped) return;
      stopped = true;
      inputLifecycle?.dispose();
      inputLifecycle = undefined;
      events.abort();
    },
    simulateFailedInit() {
      this.dispose();
    },
    get stopped() {
      return stopped;
    },
  };
}

test('bindPlayerInputLifecycle clears held input on blur and gamepad disconnect', () => {
  const input = createPlayerInput('player-life', memory());
  const focus = new EventTarget();
  const page = pageTarget(false);
  const pads = new EventTarget();
  const host = minimalPlayerHost(input, {focus, page, gamepad: pads});
  input.key('ArrowLeft', true);
  focus.dispatchEvent(new Event('blur'));
  assert.equal(input.sample().x, 0);
  input.key('KeyD', true);
  pads.dispatchEvent(new Event('gamepaddisconnected'));
  assert.equal(input.sample().x, 0);
  host.dispose();
  input.key('KeyA', true);
  focus.dispatchEvent(new Event('blur'));
  assert.equal(input.sample().x, -1);
});

test('player host dispose is idempotent and clears input on teardown', () => {
  const input = createPlayerInput('player-teardown', memory());
  const focus = new EventTarget();
  const host = minimalPlayerHost(input, {focus, page: pageTarget(false), gamepad: focus});
  input.key('KeyW', true);
  assert.equal(input.sample().z, -1);
  host.dispose();
  assert.ok(host.stopped);
  host.dispose();
  assert.equal(input.sample().z, 0);
});

test('failed init teardown runs lifecycle dispose once', () => {
  const input = createPlayerInput('player-fail', memory());
  const focus = new EventTarget();
  const host = minimalPlayerHost(input, {focus, page: pageTarget(false), gamepad: focus});
  input.key('KeyA', true);
  host.simulateFailedInit();
  assert.ok(host.stopped);
  assert.equal(input.sample().x, 0);
  focus.dispatchEvent(new Event('blur'));
  assert.equal(input.sample().x, 0);
  host.simulateFailedInit();
  assert.equal(input.sample().x, 0);
});