import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_BOX_RENDERER_OPTIONS,
  normalizeBoxRendererOptions,
  validateBox,
  validateBoxList,
  validateBoxRendererCamera,
  createBoxRenderer,
} from './boxes.mjs';

test('normalizeBoxRendererOptions applies harbor-aligned defaults', () => {
  const o = normalizeBoxRendererOptions();
  assert.equal(o.water, true);
  assert.equal(o.waterExtent, 80);
  assert.equal(o.shadowMapSize, 1024);
  assert.deepEqual(o.sun, [0.45, 0.92, 0.25]);
  assert.deepEqual(o.clearColor.main, DEFAULT_BOX_RENDERER_OPTIONS.clearColor.main);
});

test('normalizeBoxRendererOptions validates water and shadow map', () => {
  assert.throws(() => normalizeBoxRendererOptions({ water: { extent: 0 } }), /extent/);
  assert.throws(() => normalizeBoxRendererOptions({ shadowMapSize: 32 }), /shadowMapSize/);
  assert.throws(() => normalizeBoxRendererOptions([]), /plain object/);
});

test('normalizeBoxRendererOptions can disable water', () => {
  const o = normalizeBoxRendererOptions({ water: false });
  assert.equal(o.water, false);
});

test('validateBox and validateBoxList enforce box contract', () => {
  const good = { p: [0, 1, 2], size: [1, 1, 1], color: [0.5, 0.5, 0.5] };
  validateBox(good);
  validateBoxList([good]);
  assert.throws(() => validateBox(null), /boxes\[0\]/);
  assert.throws(() => validateBox({ p: [0], size: [1, 1, 1], color: [0, 0, 0] }), /\.p/);
  assert.throws(() => validateBoxList('nope'), /array/);
});

test('validateBoxRendererCamera enforces eye, target, viewport, reflections', () => {
  validateBoxRendererCamera({ eye: [0, 0, 0], target: [0, 1, 0] });
  validateBoxRendererCamera({ eye: [0, 0, 0], target: [0, 1, 0], viewport: [0, 0, 100, 50], reflections: false });
  assert.throws(() => validateBoxRendererCamera({ eye: [0, 0], target: [0, 1, 0] }), /eye/);
  assert.throws(() => validateBoxRendererCamera({ eye: [0, 0, 0], target: [0, 1, 0], viewport: [0, 0, 0, 10] }), /width/);
  assert.throws(() => validateBoxRendererCamera({ eye: [0, 0, 0], target: [0, 1, 0], reflections: 1 }), /reflections/);
});

test('createBoxRenderer rejects missing canvas and WebGL2', () => {
  assert.throws(() => createBoxRenderer(null), /canvas is required/);
  const canvas = { getContext() { return null; }, width: 1, height: 1 };
  assert.throws(() => createBoxRenderer(canvas), /WebGL2 required/);
});

function createMockWebGL2({
  framebufferComplete = true,
  failFramebufferOn = null,
  compileStatus = true,
  linkStatus = true,
  failCompileOn = null,
  failLinkOn = null,
} = {}) {
  let nextId = 1;
  let framebufferChecks = 0;
  let compileCount = 0;
  let linkCount = 0;
  const allocated = {
    programs: new Set(),
    shaders: new Set(),
    buffers: new Set(),
    vaos: new Set(),
    textures: new Set(),
    framebuffers: new Set(),
    renderbuffers: new Set(),
  };
  const created = {
    programs: 0,
    shaders: 0,
    buffers: 0,
    vaos: 0,
    textures: 0,
    framebuffers: 0,
    renderbuffers: 0,
  };
  /** @type {{ width: number, height: number }[]} */
  const texImageSizes = [];
  /** @type {{ width: number, height: number }[]} */
  const renderbufferSizes = [];
  /** @type {[number, number, number, number][]} */
  const viewports = [];
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TRIANGLES: 0x0004,
    TEXTURE0: 0x84c0,
    TEXTURE1: 0x84c1,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    DEPTH_COMPONENT24: 0x81a6,
    DEPTH_COMPONENT: 0x1902,
    UNSIGNED_INT: 0x1405,
    TEXTURE_COMPARE_MODE: 0x884c,
    COMPARE_REF_TO_TEXTURE: 0x884e,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    DEPTH_ATTACHMENT: 0x8d00,
    RENDERBUFFER: 0x8d41,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    NONE: 0,
    DEPTH_BUFFER_BIT: 0x0100,
    COLOR_BUFFER_BIT: 0x4000,
    DEPTH_TEST: 0x0b71,
    CULL_FACE: 0x0b44,
    SCISSOR_TEST: 0x0c11,
    BLEND: 0x0be2,
    SRC_ALPHA: 0x0302,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    createShader() {
      const s = { id: nextId++ };
      created.shaders += 1;
      allocated.shaders.add(s);
      return s;
    },
    shaderSource() {},
    compileShader() {},
    getShaderParameter(_, p) {
      if (p !== gl.COMPILE_STATUS) return false;
      compileCount += 1;
      if (failCompileOn != null && compileCount === failCompileOn) return false;
      return compileStatus;
    },
    getShaderInfoLog() { return 'Shader compile failed'; },
    deleteShader(s) { allocated.shaders.delete(s); },
    createProgram() {
      const p = { id: nextId++ };
      created.programs += 1;
      allocated.programs.add(p);
      return p;
    },
    attachShader() {},
    linkProgram() {},
    getProgramParameter(_, p) {
      if (p !== gl.LINK_STATUS) return false;
      linkCount += 1;
      if (failLinkOn != null && linkCount === failLinkOn) return false;
      return linkStatus;
    },
    getProgramInfoLog() { return 'Program link failed'; },
    deleteProgram(p) { allocated.programs.delete(p); },
    getUniformLocation(_, name) { return { name }; },
    createVertexArray() {
      const v = { id: nextId++ };
      created.vaos += 1;
      allocated.vaos.add(v);
      return v;
    },
    bindVertexArray() {},
    deleteVertexArray(v) { allocated.vaos.delete(v); },
    createBuffer() {
      const b = { id: nextId++ };
      created.buffers += 1;
      allocated.buffers.add(b);
      return b;
    },
    bindBuffer() {},
    bufferData() {},
    deleteBuffer(b) { allocated.buffers.delete(b); },
    vertexAttribPointer() {},
    enableVertexAttribArray() {},
    createTexture() {
      const t = { id: nextId++ };
      created.textures += 1;
      allocated.textures.add(t);
      return t;
    },
    bindTexture() {},
    texImage2D(_target, _level, _internal, width, height) {
      if (typeof width === 'number' && typeof height === 'number') texImageSizes.push({ width, height });
    },
    texParameteri() {},
    createFramebuffer() {
      const f = { id: nextId++ };
      created.framebuffers += 1;
      allocated.framebuffers.add(f);
      return f;
    },
    bindFramebuffer() {},
    framebufferTexture2D() {},
    createRenderbuffer() {
      const r = { id: nextId++ };
      created.renderbuffers += 1;
      allocated.renderbuffers.add(r);
      return r;
    },
    bindRenderbuffer() {},
    renderbufferStorage(_target, _fmt, width, height) {
      renderbufferSizes.push({ width, height });
    },
    framebufferRenderbuffer() {},
    drawBuffers() {},
    readBuffer() {},
    checkFramebufferStatus() {
      framebufferChecks += 1;
      if (failFramebufferOn != null && framebufferChecks === failFramebufferOn) return 0x8cd6;
      return framebufferComplete ? gl.FRAMEBUFFER_COMPLETE : 0x8cd6;
    },
    useProgram() {},
    uniformMatrix4fv() {},
    uniform3fv() {},
    uniform1f() {},
    uniform1i() {},
    enable() {},
    disable() {},
    clearColor() {},
    clear() {},
    viewport(x, y, w, h) {
      viewports.push([x, y, w, h]);
    },
    scissor() {},
    blendFunc() {},
    depthMask() {},
    activeTexture() {},
    drawArrays() {},
    deleteFramebuffer(f) { allocated.framebuffers.delete(f); },
    deleteTexture(t) { allocated.textures.delete(t); },
    deleteRenderbuffer(r) { allocated.renderbuffers.delete(r); },
  };
  return { gl, allocated, created, texImageSizes, renderbufferSizes, viewports };
}

function assertNoGlAllocations(allocated) {
  assert.equal(allocated.programs.size, 0);
  assert.equal(allocated.shaders.size, 0);
  assert.equal(allocated.buffers.size, 0);
  assert.equal(allocated.vaos.size, 0);
  assert.equal(allocated.textures.size, 0);
  assert.equal(allocated.framebuffers.size, 0);
  assert.equal(allocated.renderbuffers.size, 0);
}

test('createBoxRenderer initializes and dispose releases GPU objects', () => {
  const { gl, allocated } = createMockWebGL2();
  const canvas = { width: 64, height: 48, getContext(_t, _o) { return gl; } };
  const renderer = createBoxRenderer(canvas, { water: false });
  assert.ok(allocated.programs.size >= 2);
  assert.equal(allocated.shaders.size, 0);
  renderer.dispose();
  assertNoGlAllocations(allocated);
  renderer.dispose();
});

test('createBoxRenderer water-enabled dispose releases all GPU objects', () => {
  const { gl, allocated } = createMockWebGL2();
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  const renderer = createBoxRenderer(canvas);
  assert.ok(allocated.programs.size >= 3);
  assert.ok(allocated.framebuffers.size >= 2);
  assert.ok(allocated.renderbuffers.size >= 1);
  renderer.dispose();
  assertNoGlAllocations(allocated);
  renderer.dispose();
});

test('createBoxRenderer render throws after dispose and on bad input', () => {
  const { gl } = createMockWebGL2();
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  const renderer = createBoxRenderer(canvas, { water: false });
  const cam = { eye: [3, 3, 6], target: [0, 1, 0] };
  const box = { p: [0, 0, 0], size: [1, 1, 1], color: [1, 0, 0] };
  renderer.render([box], cam);
  renderer.dispose();
  assert.throws(() => renderer.render([box], cam), /disposed/);
  assert.throws(() => renderer.resize(), /disposed/);
});

test('createBoxRenderer resize updates reflection target storage', () => {
  const { gl, allocated, texImageSizes, renderbufferSizes } = createMockWebGL2();
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  const renderer = createBoxRenderer(canvas);
  const beforeTex = texImageSizes.length;
  const beforeRb = renderbufferSizes.length;
  canvas.width = 128;
  canvas.height = 96;
  renderer.resize();
  assert.ok(texImageSizes.length > beforeTex);
  assert.deepEqual(texImageSizes.at(-1), { width: 128, height: 96 });
  assert.ok(renderbufferSizes.length > beforeRb);
  assert.deepEqual(renderbufferSizes.at(-1), { width: 128, height: 96 });
  renderer.resize();
  assert.equal(texImageSizes.length, beforeTex + 1);
  const cam = { eye: [3, 3, 6], target: [0, 1, 0] };
  const box = { p: [0, 1, 0], size: [1, 1, 1], color: [1, 0, 0] };
  renderer.render([box], cam);
  renderer.dispose();
  assertNoGlAllocations(allocated);
});

test('createBoxRenderer releases allocations when shadow framebuffer is incomplete', () => {
  const { gl, allocated } = createMockWebGL2({ framebufferComplete: false });
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  assert.throws(() => createBoxRenderer(canvas, { water: false }), /Incomplete render target/);
  assertNoGlAllocations(allocated);
});

test('createBoxRenderer releases allocations when reflection framebuffer is incomplete', () => {
  const { gl, allocated } = createMockWebGL2({ failFramebufferOn: 2 });
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  assert.throws(() => createBoxRenderer(canvas), /Incomplete render target/);
  assertNoGlAllocations(allocated);
});

test('createBoxRenderer releases allocations when shader compile fails', () => {
  const { gl, allocated } = createMockWebGL2({ failCompileOn: 3 });
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  assert.throws(() => createBoxRenderer(canvas, { water: false }), /Shader compile failed/);
  assertNoGlAllocations(allocated);
});

test('createBoxRenderer releases allocations when program link fails', () => {
  const { gl, allocated } = createMockWebGL2({ failLinkOn: 2 });
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  assert.throws(() => createBoxRenderer(canvas, { water: false }), /Program link failed/);
  assertNoGlAllocations(allocated);
});

test('createBoxRenderer releases allocations when water program link fails', () => {
  const { gl, allocated } = createMockWebGL2({ failLinkOn: 3 });
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  assert.throws(() => createBoxRenderer(canvas), /Program link failed/);
  assertNoGlAllocations(allocated);
});

test('createBoxRenderer does not reallocate GPU resources across repeated frames at same dimensions', () => {
  const { gl, allocated, created, texImageSizes, renderbufferSizes } = createMockWebGL2();
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  const renderer = createBoxRenderer(canvas);
  const initialCreated = { ...created };
  const initialTexCalls = texImageSizes.length;
  const initialRbCalls = renderbufferSizes.length;
  const cam = { eye: [3, 3, 6], target: [0, 1, 0] };
  const box = { p: [0, 1, 0], size: [1, 1, 1], color: [1, 0, 0] };

  for (let i = 0; i < 3; i++) renderer.render([box], cam);
  assert.deepEqual(created, initialCreated);
  assert.equal(texImageSizes.length, initialTexCalls);
  assert.equal(renderbufferSizes.length, initialRbCalls);

  canvas.width = 160;
  canvas.height = 90;
  for (let i = 0; i < 3; i++) renderer.render([box], cam);
  assert.deepEqual(created, initialCreated);
  assert.equal(texImageSizes.length, initialTexCalls + 1);
  assert.equal(renderbufferSizes.length, initialRbCalls + 1);
  assert.deepEqual(texImageSizes.at(-1), { width: 160, height: 90 });
  assert.deepEqual(renderbufferSizes.at(-1), { width: 160, height: 90 });

  renderer.dispose();
  assertNoGlAllocations(allocated);
});

test('createBoxRenderer keeps reflection targets valid across resize while reflections disabled and re-enabled', () => {
  const { gl, allocated, created, texImageSizes, renderbufferSizes, viewports } = createMockWebGL2();
  const canvas = { width: 64, height: 48, getContext() { return gl; } };
  const renderer = createBoxRenderer(canvas);
  const initialCreated = { ...created };
  const initialTexCalls = texImageSizes.length;
  const initialRbCalls = renderbufferSizes.length;
  const box = { p: [0, 1, 0], size: [1, 1, 1], color: [1, 0, 0] };

  renderer.render([box], { eye: [3, 3, 6], target: [0, 1, 0], reflections: false });
  assert.equal(texImageSizes.length, initialTexCalls);
  assert.equal(renderbufferSizes.length, initialRbCalls);

  canvas.width = 128;
  canvas.height = 96;
  renderer.render([box], { eye: [3, 3, 6], target: [0, 1, 0], reflections: false });
  assert.deepEqual(created, initialCreated);
  assert.equal(texImageSizes.length, initialTexCalls + 1);
  assert.equal(renderbufferSizes.length, initialRbCalls + 1);
  assert.deepEqual(texImageSizes.at(-1), { width: 128, height: 96 });
  assert.deepEqual(renderbufferSizes.at(-1), { width: 128, height: 96 });

  viewports.length = 0;
  renderer.render([box], { eye: [3, 3, 6], target: [0, 1, 0], reflections: true });
  renderer.render([box], { eye: [3, 3, 6], target: [0, 1, 0], reflections: true });
  assert.deepEqual(created, initialCreated);
  assert.equal(texImageSizes.length, initialTexCalls + 1);
  assert.equal(renderbufferSizes.length, initialRbCalls + 1);
  assert.deepEqual(viewports[0], [0, 0, 1024, 1024]);
  assert.deepEqual(viewports[1], [0, 0, 128, 96]);

  canvas.width = 200;
  canvas.height = 100;
  viewports.length = 0;
  renderer.render([box], { eye: [3, 3, 6], target: [0, 1, 0], reflections: true });
  assert.deepEqual(created, initialCreated);
  assert.equal(texImageSizes.length, initialTexCalls + 2);
  assert.equal(renderbufferSizes.length, initialRbCalls + 2);
  assert.deepEqual(texImageSizes.at(-1), { width: 200, height: 100 });
  assert.deepEqual(renderbufferSizes.at(-1), { width: 200, height: 100 });
  assert.deepEqual(viewports[0], [0, 0, 1024, 1024]);
  assert.deepEqual(viewports[1], [0, 0, 200, 100]);

  renderer.dispose();
  assertNoGlAllocations(allocated);
});

test('createBoxRenderer clamps zero canvas dimensions and validates reflection framebuffer on resize', () => {
  const { gl, allocated, texImageSizes, renderbufferSizes } = createMockWebGL2();
  const canvas = { width: 0, height: 0, getContext() { return gl; } };
  const renderer = createBoxRenderer(canvas);
  assert.deepEqual(texImageSizes.at(-1), { width: 1, height: 1 });
  assert.deepEqual(renderbufferSizes.at(-1), { width: 1, height: 1 });
  const initTex = texImageSizes.length;
  const initRb = renderbufferSizes.length;
  const cam = { eye: [3, 3, 6], target: [0, 1, 0] };
  const box = { p: [0, 1, 0], size: [1, 1, 1], color: [1, 0, 0] };

  renderer.render([box], cam);
  assert.equal(texImageSizes.length, initTex);
  assert.equal(renderbufferSizes.length, initRb);

  canvas.width = 80;
  canvas.height = 60;
  renderer.resize();
  assert.equal(texImageSizes.length, initTex + 1);
  assert.equal(renderbufferSizes.length, initRb + 1);
  assert.deepEqual(texImageSizes.at(-1), { width: 80, height: 60 });
  assert.deepEqual(renderbufferSizes.at(-1), { width: 80, height: 60 });

  canvas.width = 0;
  canvas.height = 0;
  renderer.resize();
  renderer.resize();
  assert.equal(texImageSizes.length, initTex + 2);
  assert.equal(renderbufferSizes.length, initRb + 2);
  assert.deepEqual(texImageSizes.at(-1), { width: 1, height: 1 });
  assert.deepEqual(renderbufferSizes.at(-1), { width: 1, height: 1 });
  renderer.dispose();
  assertNoGlAllocations(allocated);

  const mockFail = createMockWebGL2({ failFramebufferOn: 3 });
  const canvasFail = { width: 64, height: 48, getContext() { return mockFail.gl; } };
  const rendererFail = createBoxRenderer(canvasFail);
  canvasFail.width = 128;
  canvasFail.height = 96;
  assert.throws(() => rendererFail.resize(), /Incomplete render target/);
  rendererFail.resize();
  assert.deepEqual(mockFail.texImageSizes.at(-1), { width: 128, height: 96 });
  assert.deepEqual(mockFail.renderbufferSizes.at(-1), { width: 128, height: 96 });
  rendererFail.dispose();
  assertNoGlAllocations(mockFail.allocated);
});