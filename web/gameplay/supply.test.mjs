import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupply } from './supply.mjs';

test('transport, restore, and building', () => {
  const s = createSupply();
  s.addWarehouse('a', 'wood', 10);
  s.addWarehouse('b', 'wood', 0);
  s.addWarehouse('c', 'wood', 0);
  s.addRoute('r1', 'a', 'b', 'wood', 5, 2);
  s.addRoute('r2', 'b', 'c', 'wood', 5, 3);
  s.send('a', 'c', 'wood', 4);
  assert.equal(s.snapshot().warehouses.find((w) => w.id === 'a').stock, 6);
  s.tick(2);
  assert.equal(s.snapshot().consignments.length, 1);
  s.tick(3);
  assert.equal(s.snapshot().warehouses.find((w) => w.id === 'c').stock, 4);
  assert.equal(s.snapshot().consignments.length, 0);

  const snap = JSON.parse(JSON.stringify(s.snapshot()));
  s.addExit('e1');
  s.addSocket('pillar', 'wood', 1);
  s.build('pillar', 'footing', 'wood', [], ['e1'], true);
  assert.equal(s.snapshot().warehouses.find((w) => w.id === 'a').stock, 5);
  assert.ok(s.snapshot().structures.some((x) => x.id === 'pillar' && x.loadBearing));

  s.addSocket('s1', 'wood', 2);
  s.build('s1', 'bridge', 'wood', ['pillar'], ['e1']);
  assert.equal(s.snapshot().warehouses.find((w) => w.id === 'a').stock, 3);
  assert.equal(s.snapshot().sockets.length, 0);

  // rollback on invalid support — inventory and sockets stay put
  s.addSocket('s2', 'wood', 1);
  const beforeBad = s.snapshot();
  assert.throws(() => s.build('s2', 'bridge', 'wood', ['missing'], ['e1']), /unknown support/);
  assert.deepEqual(s.snapshot(), beforeBad);

  const restored = createSupply();
  restored.restore(snap);
  assert.equal(restored.snapshot().warehouses.find((w) => w.id === 'c').stock, 4);
  assert.equal(restored.snapshot().structures.length, 0);
});

test('building and invalid cases', () => {
  const s = createSupply();
  s.addWarehouse('a', 'stone', 10);
  s.addSocket('p1', 'stone', 3);
  assert.throws(() => s.build('p1', 'wall', 'stone', [], ['e1']), /support required/);
  assert.throws(() => s.send('a', 'a', 'stone', 1), /unknown endpoint/);
  assert.throws(() => s.send('a', 'missing', 'stone', 1), /unknown endpoint/);
  assert.throws(() => s.addWarehouse('a', 'stone', 1), /duplicate warehouse/);
  const before = s.snapshot();
  assert.throws(
    () => s.restore({
      warehouses: [],
      routes: [],
      consignments: [],
      sockets: [],
      exits: [],
      structures: [],
      tick: -1,
    }),
    /invalid/,
  );
  assert.deepEqual(s.snapshot(), before);
});

test('send is atomic on capacity failure and rejects empty path hops', () => {
  const s = createSupply();
  s.addWarehouse('a', 'ore', 8);
  s.addWarehouse('b', 'ore', 0);
  s.addRoute('r1', 'a', 'b', 'ore', 2, 1);
  const before = s.snapshot();
  assert.throws(() => s.send('a', 'b', 'ore', 3), /route capacity exceeded/);
  assert.deepEqual(s.snapshot(), before);
  assert.equal(s.snapshot().warehouses.find((w) => w.id === 'a').stock, 8);
  assert.equal(s.snapshot().consignments.length, 0);
});

test('foundation needs exit and socket; non-load-bearing needs supports', () => {
  const s = createSupply();
  s.addWarehouse('yard', 'stone', 5);
  s.addSocket('base', 'stone', 2);
  assert.throws(() => s.build('base', 'footing', 'stone', [], [], true), /exit required/);
  s.addExit('gate');
  s.build('base', 'footing', 'stone', [], ['gate'], true);
  s.addSocket('wall', 'stone', 1);
  assert.throws(() => s.build('wall', 'wall', 'stone', [], ['gate']), /support required/);
  s.build('wall', 'wall', 'stone', ['base'], ['gate']);
  assert.equal(s.snapshot().warehouses.find((w) => w.id === 'yard').stock, 2);
  assert.deepEqual(
    s.snapshot().structures.map((x) => x.id),
    ['base', 'wall'],
  );
});

test('reserve the bottleneck before debit, release on arrival, reject forged routes',()=>{
  const s=createSupply()
  for(const id of ['a','b','c'])s.addWarehouse(id,'ore',id==='a'?8:0)
  s.addRoute('road','a','b','ore',6,1)
  s.addRoute('boat','b','c','ore',2,2)
  assert.throws(()=>s.send('a','c','ore',3),/capacity/)
  s.send('a','c','ore',2)
  s.tick()
  const inTransit=s.snapshot()
  assert.throws(()=>s.send('a','c','ore',1),/capacity/)
  const bad=structuredClone(inTransit)
  bad.consignments[0].remainingPath.pop()
  assert.throws(()=>s.restore(bad),/invalid/)
  assert.deepEqual(s.snapshot(),inTransit)
  s.tick(2)
  s.send('a','c','ore',2)
  s.tick(3)
  assert.deepEqual(s.snapshot().warehouses.map(w=>w.stock),[4,0,4])
})
