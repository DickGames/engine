import test from 'node:test';
import assert from 'node:assert/strict';
import { projectIso, inverseIso, depthSort, carryPoint } from './isometric.mjs';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

test('projectIso diamond projection and inverse round-trip (positive)', () => {
  const p = projectIso(2, 1, 0, 32, 16, 8);
  near(p.x, 16);
  near(p.y, 24);
  const inv = inverseIso(p.x, p.y, 0, 32, 16, 8);
  near(inv.x, 2);
  near(inv.y, 1);
});

test('negative coordinates and non-zero z round-trip', () => {
  for (const [x, y, z] of [[-3, -2, 1.5], [-1, 4, -2], [0, -5, 0], [5.5, -3.25, 2]]) {
    const p = projectIso(x, y, z, 64, 32, 12);
    const inv = inverseIso(p.x, p.y, z, 64, 32, 12);
    near(inv.x, x, 1e-8);
    near(inv.y, y, 1e-8);
  }
});

test('boundary origin projects to zero and elevation lifts y', () => {
  const o = projectIso(0, 0, 0, 32, 16, 8);
  assert.deepEqual(o, { x: 0, y: 0 });
  const lifted = projectIso(0, 0, 2, 32, 16, 8);
  assert.deepEqual(lifted, { x: 0, y: -16 });
});

test('depthSort layer ordering and stable ties', () => {
  const objs = [
    { id: 'b', x: 1, y: 1, z: 0 },
    { id: 'a', x: 0, y: 2, z: 0 },
    { id: 'c', x: 0, y: 1, z: 1 },
    { id: 'top', x: 0, y: 0, z: 5 },
    { id: 'd', x: 1, y: 1, z: 0 },
  ];
  const snapshot = JSON.stringify(objs);
  const out = depthSort(objs);
  assert.equal(JSON.stringify(objs), snapshot, 'input not mutated');
  assert.deepEqual(out.map(o => o.id), ['top', 'c', 'a', 'b', 'd']);
  // Stable: duplicate id/coords keep input order via index tie-break, values preserved.
  assert.deepEqual(depthSort([]), []);
});

test('depthSort breaks x+y ties by z', () => {
  const objs = [
    { id: 1, x: 2, y: 0, z: 0 },
    { id: 2, x: 0, y: 2, z: 0 },
    { id: 3, x: 1, y: 1, z: 1 },
  ];
  const out = depthSort(objs);
  assert.equal(out[out.length - 1].id, 3);
  assert.deepEqual(out.map(o => o.id), [1, 2, 3]);
});

test('carryPoint rotates and translates between platform poses', () => {
  const oldP = { x: 10, y: 0, angle: 0 };
  const newP = { x: 0, y: 20, angle: Math.PI / 2 };
  const out = carryPoint({ x: 12, y: 0 }, oldP, newP);
  // local (2,0) rotated 90deg -> (0,2), translated to (0,22)
  near(out.x, 0);
  near(out.y, 22);
});

test('carryPoint inverse transform round-trip', () => {
  const a = { x: -4, y: 3, angle: 0.7 };
  const b = { x: 9, y: -2, angle: -1.2 };
  const p = { x: 5.5, y: -1.25 };
  const moved = carryPoint(p, a, b);
  const back = carryPoint(moved, b, a);
  near(back.x, p.x, 1e-8);
  near(back.y, p.y, 1e-8);
});

test('errors on invalid input', () => {
  assert.throws(() => projectIso(NaN, 0, 0, 32, 16, 8), TypeError);
  assert.throws(() => projectIso(0, 0, 0, 0, 16, 8), RangeError);
  assert.throws(() => projectIso(0, 0, 0, 32, -1, 8), RangeError);
  assert.throws(() => inverseIso(0, 0, 0, 32, 16, Infinity), TypeError);
  assert.throws(() => depthSort('nope'), TypeError);
  assert.throws(() => depthSort([{ id: 'a', x: 0, y: 0 }]), TypeError);
  assert.throws(() => carryPoint(null, { x: 0, y: 0, angle: 0 }, { x: 0, y: 0, angle: 0 }), TypeError);
  assert.throws(() => carryPoint({ x: 0, y: 0 }, { x: 0, y: 0, angle: NaN }, { x: 0, y: 0, angle: 0 }), TypeError);
});
