import assert from 'node:assert/strict';
import { constrainPose, drawSkin } from './rig-limits.mjs';

const pose = constrainPose({ upper: { angle: 2 }, lower: { angle: -2 }, free: { angle: 1 } }, { upper: [-1, 1], lower: [-1, 1] });
assert.equal(pose.upper.angle, 1);
assert.equal(pose.lower.angle, -1);
assert.equal(pose.free.angle, 1);

const nonfinite = constrainPose({ a: { angle: NaN }, b: Infinity, c: { angle: 0.5 } }, { a: [-1, 1], b: [-1, 1], c: [-1, 1] });
assert.ok(Number.isNaN(nonfinite.a.angle));
assert.equal(nonfinite.b, Infinity);
assert.equal(nonfinite.c.angle, 0.5);

const reversed = constrainPose({ bone: { angle: 0 } }, { bone: [2, -2] });
assert.equal(reversed.bone.angle, 0);
const reversedHi = constrainPose({ bone: { angle: 5 } }, { bone: [2, -2] });
assert.equal(reversedHi.bone.angle, 2);
const reversedLo = constrainPose({ bone: { angle: -5 } }, { bone: [2, -2] });
assert.equal(reversedLo.bone.angle, -2);

const calls = [];
const ctx = {
  save: () => calls.push('save'),
  restore: () => calls.push('restore'),
  beginPath: () => calls.push('beginPath'),
  moveTo: () => calls.push('moveTo'),
  lineTo: () => calls.push('lineTo'),
  closePath: () => calls.push('closePath'),
  clip: () => calls.push('clip'),
  transform: () => calls.push('transform'),
  drawImage: () => calls.push('drawImage'),
};
const image = { width: 64, height: 64 };
const points = [{ x: 0, y: 0 }, { x: 64, y: 0 }, { x: 0, y: 64 }];
const uv = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }];
drawSkin(ctx, image, points, uv, [0, 1, 2]);
assert.deepEqual(calls, ['save', 'save', 'beginPath', 'moveTo', 'lineTo', 'lineTo', 'closePath', 'clip', 'transform', 'drawImage', 'restore', 'restore']);

const degenerateCalls = [];
const ctx2 = { ...ctx, save: () => degenerateCalls.push('save'), beginPath: () => degenerateCalls.push('beginPath') };
drawSkin(ctx2, image, [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 64 }], uv, [0, 1, 2]);
assert.deepEqual(degenerateCalls, ['save']);

let matrix = null;
const dest = [{ x: 3, y: 4 }, { x: 11, y: 6 }, { x: 4, y: 12 }];
const unitUv = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }];
const affineCtx = {
  save() {},
  restore() {},
  beginPath() {},
  moveTo() {},
  lineTo() {},
  closePath() {},
  clip() {},
  transform(a, b, c, d, e, f) {
    matrix = { a, b, c, d, e, f };
  },
  drawImage() {},
};
drawSkin(affineCtx, image, dest, unitUv, [0, 1, 2]);
assert.ok(matrix);
const src = [
  { x: unitUv[0].x * 64, y: unitUv[0].y * 64 },
  { x: unitUv[1].x * 64, y: unitUv[1].y * 64 },
  { x: unitUv[2].x * 64, y: unitUv[2].y * 64 },
];
for (let i = 0; i < 3; i++) {
  const x = matrix.a * src[i].x + matrix.c * src[i].y + matrix.e;
  const y = matrix.b * src[i].x + matrix.d * src[i].y + matrix.f;
  assert.ok(Math.abs(x - dest[i].x) < 1e-9, `vertex ${i} x`);
  assert.ok(Math.abs(y - dest[i].y) < 1e-9, `vertex ${i} y`);
}

const throwCalls = [];
const throwCtx = {
  save: () => throwCalls.push('save'),
  restore: () => throwCalls.push('restore'),
  beginPath() {},
  moveTo() {},
  lineTo() {},
  closePath() {},
  clip() {},
  transform() {},
  drawImage() {
    throw new Error('draw failed');
  },
};
assert.throws(() => drawSkin(throwCtx, image, points, uv, [0, 1, 2]));
assert.deepEqual(throwCalls, ['save', 'save', 'restore', 'restore']);

console.log('rig-limits tests passed');
