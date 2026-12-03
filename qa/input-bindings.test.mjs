import assert from 'node:assert/strict';
import test from 'node:test';
import {createPlayerInput} from '../web/input-bindings.mjs';

function memory() {
  const data = new Map();
  return () => ({getItem: key => data.get(key), setItem: (key,value) => data.set(key,value)});
}

test('held keyboard alternatives, touch and analog movement compose independently', () => {
  const input = createPlayerInput('one', memory());
  input.key('KeyA', true);
  input.key('ArrowLeft', true);
  input.key('KeyA', false);
  assert.equal(input.sample().x, -1);
  input.action('left', true);
  input.key('ArrowLeft', false);
  assert.equal(input.sample().x, -1);
  input.action('left', false);
  assert.equal(input.sample({axes:[.4,.1], buttons:[]}).x, .4);
  assert.equal(input.sample({axes:[.4,.1], buttons:[]}).z, 0);
  input.setBinding('up','gamepad',['Axis3+']);
  assert.equal(input.sample({axes:[0,0,0,.8], buttons:[]}).z, -.8);
});

test('short taps survive release, identical repeat / held pad fires only once', () => {
  const input = createPlayerInput('one', memory());
  input.key('KeyE',true); input.key('KeyE',false);
  assert.ok(input.sample().interact);
  input.key('KeyR',true);
  assert.ok(input.sample().restart);
  input.key('KeyR',true);
  assert.equal(input.sample().restart,false);
  const pad = {buttons:[{pressed:true}],axes:[]};
  assert.ok(input.sample(pad).interact);
  assert.equal(input.sample(pad).interact,false);
  input.sample(); assert.ok(input.sample(pad).interact);
});

test('rebind validates atomically, persists by game, resets and handles damaged storage', () => {
  const storage = memory();
  const input = createPlayerInput('one', storage);
  input.setBinding('interact','keyboard',['KeyF']);
  assert.throws(()=>input.setBinding('right','keyboard',['KeyF']), /already assigned/);
  assert.throws(()=>input.setBinding('interact','keyboard',['Escape']), /Unknown/);
  assert.deepEqual(createPlayerInput('one',storage).getBindings().interact.keyboard,['KeyF']);
  assert.deepEqual(createPlayerInput('two',storage).getBindings().interact.keyboard,['Space','KeyE']);
  input.resetBindings();
  assert.ok(createPlayerInput('one',storage).key('Space',true));
  storage().setItem('engine-sdk.input.v1.one','null');
  assert.ok(createPlayerInput('one',storage).key('Space',true));
});
