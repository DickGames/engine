import test from 'node:test';
import assert from 'node:assert/strict';
import {openSaveSlots, createMemorySlots, relativeScene, sceneFromSave} from '../web/save-slots.js';

function memoryStorage() {
  const data = new Map();
  return {
    get length() {return data.size;},
    key(i) {return [...data.keys()][i];},
    getItem(k) {return data.get(k) ?? null;},
    setItem(k,v) {if (v==='full') throw Error('Quota exceeded'); data.set(k,v);},
    removeItem(k) {data.delete(k);}
  };
}

test('slot isolation, invalid names, and quota failure preserve previous save', () => {
  const storage = memoryStorage();
  const a=openSaveSlots('a',()=>storage), b=openSaveSlots('a:b',()=>storage);
  a.write('quick','old'); a.write('checkpoint','other'); b.write('quick','second game');
  assert.throws(()=>a.write('Quick','new'));
  assert.throws(()=>a.write('quick','full'));
  assert.equal(a.read('quick'),'old');
  assert.deepEqual(a.list(),['checkpoint','quick']);
  a.remove('quick');
  assert.throws(()=>a.read('quick'));
  assert.equal(b.read('quick'),'second game');
});

test('portable scene path survives moved deployment; external and traversal paths are rejected', () => {
  const root=new URL('https://example.test/demo/');
  const name='scenes/二 号.json';
  const current=new URL('scenes/%E4%BA%8C%20%E5%8F%B7.json',root);
  assert.equal(relativeScene(current,root),name);
  const saved=scene=>JSON.stringify({game:'demo',format:1,scene});
  const moved=new URL('https://example.test/release/');
  assert.equal(sceneFromSave(saved(name),'demo',moved).href,new URL(name,moved).href);
  for(const bad of ['../scene.json','scenes/../../bad','https://example.test/x','/outside','x\\y','a//b','x?y','x#y']) assert.throws(()=>sceneFromSave(saved(bad),'demo',root), bad);
  assert.throws(()=>relativeScene(new URL('https://other.test/demo/scene.json'),root));
  assert.throws(()=>relativeScene(new URL('scenes/a%2fb',root),root));
  assert.throws(()=>sceneFromSave(saved(name),'other',root));
});

function exerciseSlots(slots) {
  slots.write('quick', 'payload\nwith\tlines');
  slots.write('checkpoint', 'other');
  assert.throws(() => slots.write('Quick', 'bad'));
  assert.throws(() => slots.write('', 'bad'));
  assert.equal(slots.read('quick'), 'payload\nwith\tlines');
  assert.deepEqual(slots.list(), ['checkpoint', 'quick']);
  slots.write('quick', 'replaced');
  assert.equal(slots.read('quick'), 'replaced');
  slots.remove('quick');
  assert.throws(() => slots.read('quick'));
  assert.deepEqual(slots.list(), ['checkpoint']);
}

test('memory and localStorage adapters share the same slot operations', () => {
  const storage = memoryStorage();
  exerciseSlots(openSaveSlots('shared', () => storage));
  exerciseSlots(createMemorySlots('shared'));
  const a = createMemorySlots('same'), b = createMemorySlots('same');
  a.write('quick', 'only-a');
  assert.throws(() => b.read('quick'));
  assert.deepEqual(b.list(), []);
  assert.equal(a.read('quick'), 'only-a');
});
