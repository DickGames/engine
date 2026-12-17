import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlayerInput, inputActions} from './input-bindings.mjs';

function memory() {
  const data = new Map();
  return () => ({getItem: key => data.get(key), setItem: (key, value) => data.set(key, value)});
}

function pageTarget(hidden = false) {
  const page = new EventTarget();
  page.hidden = hidden;
  return page;
}

test('built-in defaults and sample shape stay stable without options', () => {
  const input = createPlayerInput('base', memory());
  assert.deepEqual(Object.keys(input.getBindings()), [...inputActions]);
  input.key('KeyA', true);
  assert.equal(input.sample().x, -1);
  input.key('KeyA', false);
  input.key('KeyE', true);
  input.key('KeyE', false);
  assert.equal(input.sample().interact, true);
  assert.equal(input.sample().restart, false);
});

test('two games keep independent mappings, remaps and custom defaults', () => {
  const storage = memory();
  const one = createPlayerInput('alpha', storage, {
    defaults: {
      interact: {keyboard: ['KeyF'], gamepad: ['Button0']},
      jump: {keyboard: ['Space'], gamepad: ['Button1']},
    },
    pulse: ['jump'],
  });
  const two = createPlayerInput('beta', storage, {
    defaults: {
      interact: {keyboard: ['KeyQ'], gamepad: []},
      dash: {keyboard: ['ShiftLeft'], gamepad: ['Button2']},
    },
  });
  assert.ok(one.key('KeyF', true));
  assert.equal(two.key('KeyF', true), false);
  assert.ok(two.key('KeyQ', true));
  one.setBinding('jump', 'keyboard', ['KeyG']);
  assert.deepEqual(createPlayerInput('alpha', storage, {
    defaults: {
      interact: {keyboard: ['KeyF'], gamepad: ['Button0']},
      jump: {keyboard: ['Space'], gamepad: ['Button1']},
    },
    pulse: ['jump'],
  }).getBindings().jump.keyboard, ['KeyG']);
  assert.deepEqual(createPlayerInput('beta', storage, {
    defaults: {
      interact: {keyboard: ['KeyQ'], gamepad: []},
      dash: {keyboard: ['ShiftLeft'], gamepad: ['Button2']},
    },
  }).getBindings().dash.keyboard, ['ShiftLeft']);
  one.resetBindings();
  assert.deepEqual(one.getBindings().jump.keyboard, ['Space']);
});

test('custom pulse and continuous actions validate and sample correctly', () => {
  const input = createPlayerInput('play', memory(), {
    defaults: {
      interact: {keyboard: ['KeyE'], gamepad: ['Button0']},
      jump: {keyboard: ['Space'], gamepad: ['Button1']},
      aim: {keyboard: ['ShiftLeft'], gamepad: ['Axis2+']},
    },
    pulse: ['jump'],
  });
  input.key('Space', true);
  input.key('Space', false);
  assert.equal(input.sample().jump, true);
  assert.equal(input.sample().jump, false);
  input.key('ShiftLeft', true);
  assert.equal(input.sample().aim, 1);
  input.key('ShiftLeft', false);
  assert.equal(input.sample({axes: [0, 0, 0.8], buttons: []}).aim, 0.8);
  assert.throws(() => createPlayerInput('bad', memory(), {
    defaults: {jump: {keyboard: ['Space'], gamepad: ['Button0']}},
  }), /already assigned/);
  assert.throws(() => createPlayerInput('bad', memory(), {
    defaults: {jump: {keyboard: ['Escape'], gamepad: []}},
  }), /Unknown/);
  assert.throws(() => createPlayerInput('bad', memory(), {
    defaults: {jump: {keyboard: ['KeyZ']}},
  }), /Missing jump gamepad/);
  assert.throws(() => input.setBinding('missing', 'keyboard', ['KeyZ']), /Unknown action/);
  assert.throws(() => input.setBinding('jump', 'keyboard', ['KeyE']), /already assigned/);
});

test('lifecycle clears held state on focus, visibility, pagehide and gamepad disconnect', () => {
  const input = createPlayerInput('life', memory());
  const focus = new EventTarget();
  const page = pageTarget(false);
  const pads = new EventTarget();
  const life = input.bindLifecycle({focus, page, gamepad: pads});
  input.key('ArrowLeft', true);
  focus.dispatchEvent(new Event('blur'));
  assert.equal(input.sample().x, 0);
  input.key('ArrowRight', true);
  page.hidden = true;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(input.sample().x, 0);
  input.key('KeyA', true);
  focus.dispatchEvent(new Event('pagehide'));
  assert.equal(input.sample().x, 0);
  input.key('KeyD', true);
  assert.ok(input.sample({axes: [], buttons: [{pressed: true}]}).interact);
  assert.equal(input.sample().x, 1);
  pads.dispatchEvent(new Event('gamepaddisconnected'));
  assert.equal(input.sample().x, 0);
  assert.equal(input.sample().interact, false);
  input.key('KeyA', true);
  assert.equal(input.sample().x, -1);
  life.dispose();
  assert.equal(input.sample().x, 0);
  input.key('KeyA', true);
  focus.dispatchEvent(new Event('blur'));
  assert.equal(input.sample().x, -1);
});

test('visibility shown and dispose are idempotent; damaged storage falls back', () => {
  const storage = memory();
  const input = createPlayerInput('safe', storage);
  const page = pageTarget(false);
  const life = input.bindLifecycle({page});
  input.key('KeyW', true);
  page.hidden = false;
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(input.sample().z, -1);
  life.dispose();
  life.dispose();
  assert.throws(() => createPlayerInput('bad', memory(), {defaults: []}), /Expected action defaults/);
  storage().setItem('engine-sdk.input.v1.safe', 'null');
  assert.ok(createPlayerInput('safe', storage).key('Space', true));
});
