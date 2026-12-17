// Usage: import { projectIso, inverseIso, depthSort, carryPoint } from './isometric.mjs';
//   const p = projectIso(x, y, z, tileWidth, tileHeight, elevation);

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v);

const assertNumber = (v, name) => {
  if (!isFiniteNumber(v)) throw new TypeError(`${name} must be a finite number`);
};

const assertPositive = (v, name) => {
  assertNumber(v, name);
  if (v <= 0) throw new RangeError(`${name} must be greater than 0`);
};

const assertObject = (v, name) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    throw new TypeError(`${name} must be an object`);
  }
};

const jsonSafe = (n) => {
  if (!Number.isFinite(n)) throw new RangeError('computed coordinate is not finite');
  const r = Object.is(n, -0) ? 0 : n;
  if (Math.abs(r) > 1.7976931348623157e308) throw new RangeError('computed coordinate overflows');
  return r;
};

export function projectIso(x, y, z, tileWidth, tileHeight, elevation) {
  assertNumber(x, 'x');
  assertNumber(y, 'y');
  assertNumber(z, 'z');
  assertPositive(tileWidth, 'tileWidth');
  assertPositive(tileHeight, 'tileHeight');
  assertNumber(elevation, 'elevation');
  const halfW = tileWidth / 2;
  const halfH = tileHeight / 2;
  const px = (x - y) * halfW;
  const py = (x + y) * halfH - z * elevation;
  return { x: jsonSafe(px), y: jsonSafe(py) };
}

export function inverseIso(px, py, z, tileWidth, tileHeight, elevation) {
  assertNumber(px, 'x');
  assertNumber(py, 'y');
  assertNumber(z, 'z');
  assertPositive(tileWidth, 'tileWidth');
  assertPositive(tileHeight, 'tileHeight');
  assertNumber(elevation, 'elevation');
  const halfW = tileWidth / 2;
  const halfH = tileHeight / 2;
  const a = px / halfW;                 // x - y
  const b = (py + z * elevation) / halfH; // x + y
  const x = (a + b) / 2;
  const y = (b - a) / 2;
  return { x: jsonSafe(x), y: jsonSafe(y) };
}

export function depthSort(objects) {
  if (!Array.isArray(objects)) throw new TypeError('objects must be an array');
  const keyed = objects.map((o, i) => {
    assertObject(o, `objects[${i}]`);
    assertNumber(o.x, `objects[${i}].x`);
    assertNumber(o.y, `objects[${i}].y`);
    assertNumber(o.z, `objects[${i}].z`);
    if (o.id === undefined || (typeof o.id !== 'string' && !isFiniteNumber(o.id))) {
      throw new TypeError(`objects[${i}].id must be a string or finite number`);
    }
    // Higher x+y+z draws later (in front). z breaks x+y ties; id and index break remaining ties.
    const run = o.x + o.y;
    const depth = run + o.z;
    return { o, i, run, depth };
  });
  keyed.sort((a, b) => {
    if (a.run !== b.run) return a.run - b.run;
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (a.o.z !== b.o.z) return a.o.z - b.o.z;
    const ia = typeof a.o.id === 'number' ? a.o.id : Number(a.o.id);
    const ib = typeof b.o.id === 'number' ? b.o.id : Number(b.o.id);
    const na = isFiniteNumber(ia), nb = isFiniteNumber(ib);
    if (na && nb && ia !== ib) return ia - ib;
    if (typeof a.o.id === 'string' && typeof b.o.id === 'string' && a.o.id !== b.o.id) {
      return a.o.id < b.o.id ? -1 : 1;
    }
    return a.i - b.i;
  });
  return keyed.map(({ o }) => ({ id: o.id, x: jsonSafe(o.x), y: jsonSafe(o.y), z: jsonSafe(o.z) }));
}

export function carryPoint(point, oldPlatform, newPlatform) {
  assertObject(point, 'point');
  assertNumber(point.x, 'point.x');
  assertNumber(point.y, 'point.y');
  for (const [name, plat] of [['oldPlatform', oldPlatform], ['newPlatform', newPlatform]]) {
    assertObject(plat, name);
    assertNumber(plat.x, `${name}.x`);
    assertNumber(plat.y, `${name}.y`);
    assertNumber(plat.angle, `${name}.angle`);
  }
  const cosA = Math.cos(oldPlatform.angle);
  const sinA = Math.sin(oldPlatform.angle);
  const dx = point.x - oldPlatform.x;
  const dy = point.y - oldPlatform.y;
  // Express point in old platform local space.
  const lx = dx * cosA + dy * sinA;
  const ly = -dx * sinA + dy * cosA;
  const cosB = Math.cos(newPlatform.angle);
  const sinB = Math.sin(newPlatform.angle);
  // Apply new platform rotation then translate to new platform origin.
  const wx = lx * cosB - ly * sinB;
  const wy = lx * sinB + ly * cosB;
  return {
    x: jsonSafe(newPlatform.x + wx),
    y: jsonSafe(newPlatform.y + wy),
  };
}
