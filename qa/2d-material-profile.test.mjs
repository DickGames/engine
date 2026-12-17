/**
 * Scenario profile: material variant resolver + real material draw APIs.
 * Same draw input → WebGL2 pass when supported; explicit plain-sprite fallback
 * on other backends; diagnostics (reason / inspect) and refuseUnsupported.
 * Deterministic fake WebGL2 only — no custom renderer, no new deps.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createMaterialPass,
  createMaterialFramebuffer,
  createWebGL2MaterialImplementation,
  MATERIAL_BACKENDS,
  MATERIAL_EFFECTS,
  MATERIAL_CAPABILITIES,
  getMaterialCapabilityMatrix,
  inspectMaterialCapabilities,
  materialEffectSupported,
  resolveMaterialVariant,
} from '../web/2d/material.mjs';
import { createCommands } from '../web/2d/commands.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const MATERIAL_SRC = join(ROOT, '../web/2d/material.mjs');
const MATERIAL_DTS = join(ROOT, '../web/2d/material.d.mts');

const PASS_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_image;
uniform float u_strength;
in vec2 v_uv;
out vec4 outColor;
void main() {
  outColor = texture(u_image, v_uv) * u_strength;
}
`;

/** Renderer modules that material must not import (authors supply callables). */
const RENDERER_MODULES = [
  'paint',
  'gl-frame',
  'gpu-frame',
  'lit-pass',
  'lights',
  'normal-light',
  'canvas',
  'surfaces',
  'shapes',
  'frame',
];

function createRecordingMockWebGL2() {
  const calls = [];
  let nextId = 1;
  const allocated = {
    shaders: new Set(),
    programs: new Set(),
    textures: new Set(),
    framebuffers: new Set(),
  };
  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_BINDING: 0x8ca6,
    TEXTURE_BINDING_2D: 0x8069,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    TRIANGLE_STRIP: 0x0005,
    BLEND: 0x0be2,

    createShader(type) {
      const shader = { id: nextId++ };
      allocated.shaders.add(shader);
      calls.push(['createShader', type]);
      return shader;
    },
    shaderSource(shader, source) {
      calls.push(['shaderSource', shader, source]);
    },
    compileShader(shader) {
      calls.push(['compileShader', shader]);
    },
    getShaderParameter() {
      return true;
    },
    getShaderInfoLog() {
      return '';
    },
    deleteShader(shader) {
      allocated.shaders.delete(shader);
      calls.push(['deleteShader', shader]);
    },
    createProgram() {
      const program = { id: nextId++ };
      allocated.programs.add(program);
      calls.push(['createProgram']);
      return program;
    },
    attachShader(program, shader) {
      calls.push(['attachShader', program, shader]);
    },
    detachShader(program, shader) {
      calls.push(['detachShader', program, shader]);
    },
    linkProgram(program) {
      calls.push(['linkProgram', program]);
    },
    getProgramParameter() {
      return true;
    },
    getProgramInfoLog() {
      return '';
    },
    deleteProgram(program) {
      allocated.programs.delete(program);
      calls.push(['deleteProgram', program]);
    },
    getUniformLocation(program, name) {
      calls.push(['getUniformLocation', program, name]);
      return { program, name };
    },
    useProgram(program) {
      calls.push(['useProgram', program]);
    },
    viewport(x, y, w, h) {
      calls.push(['viewport', x, y, w, h]);
    },
    getParameter(pname) {
      calls.push(['getParameter', pname]);
      if (pname === this.FRAMEBUFFER_BINDING) {
        return { kind: 'defaultFb' };
      }
      if (pname === this.TEXTURE_BINDING_2D) {
        return null;
      }
      return null;
    },
    bindFramebuffer(target, fb) {
      calls.push(['bindFramebuffer', target, fb]);
    },
    activeTexture(unit) {
      calls.push(['activeTexture', unit]);
    },
    bindTexture(target, tex) {
      calls.push(['bindTexture', target, tex]);
    },
    uniform1i(loc, unit) {
      calls.push(['uniform1i', loc, unit]);
    },
    uniform1f(loc, value) {
      calls.push(['uniform1f', loc, value]);
    },
    uniform2f(loc, x, y) {
      calls.push(['uniform2f', loc, x, y]);
    },
    uniform4f(loc, r, g, b, a) {
      calls.push(['uniform4f', loc, r, g, b, a]);
    },
    disable(cap) {
      calls.push(['disable', cap]);
    },
    drawArrays(mode, first, count) {
      calls.push(['drawArrays', mode, first, count]);
    },
    createTexture() {
      const tex = { id: nextId++ };
      allocated.textures.add(tex);
      calls.push(['createTexture']);
      return tex;
    },
    texParameteri(target, pname, value) {
      calls.push(['texParameteri', target, pname, value]);
    },
    texImage2D(...args) {
      calls.push(['texImage2D', ...args]);
    },
    createFramebuffer() {
      const fb = { id: nextId++ };
      allocated.framebuffers.add(fb);
      calls.push(['createFramebuffer']);
      return fb;
    },
    framebufferTexture2D(...args) {
      calls.push(['framebufferTexture2D', ...args]);
    },
    checkFramebufferStatus() {
      calls.push(['checkFramebufferStatus']);
      return this.FRAMEBUFFER_COMPLETE;
    },
    deleteFramebuffer(fb) {
      allocated.framebuffers.delete(fb);
      calls.push(['deleteFramebuffer', fb]);
    },
    deleteTexture(tex) {
      allocated.textures.delete(tex);
      calls.push(['deleteTexture', tex]);
    },
  };

  return { gl, calls, allocated };
}

test('material.mjs has no renderer imports', () => {
  const source = readFileSync(MATERIAL_SRC, 'utf8');
  assert.equal(
    /^\s*import\b/m.test(source),
    false,
    'material.mjs must not import other modules',
  );
  assert.doesNotMatch(source, /\bfrom\s+['"][^'"]+['"]/);
  for (const name of RENDERER_MODULES) {
    assert.doesNotMatch(
      source,
      new RegExp(`from\\s+['"][^'"]*${name}(\\.mjs)?['"]`),
      `must not import renderer ${name}`,
    );
  }
});

test('public exports match material.d.mts surface used by this profile', () => {
  const dts = readFileSync(MATERIAL_DTS, 'utf8');
  for (const name of [
    'createMaterialPass',
    'createMaterialFramebuffer',
    'createWebGL2MaterialImplementation',
    'resolveMaterialVariant',
    'inspectMaterialCapabilities',
    'materialEffectSupported',
    'getMaterialCapabilityMatrix',
    'MATERIAL_BACKENDS',
    'MATERIAL_EFFECTS',
    'MATERIAL_CAPABILITIES',
  ]) {
    assert.match(dts, new RegExp(`\\b${name}\\b`), name);
  }
  assert.equal(getMaterialCapabilityMatrix(), MATERIAL_CAPABILITIES);
  assert.deepEqual([...MATERIAL_BACKENDS], ['canvas2d', 'webgl2', 'webgpu']);
  assert.ok(MATERIAL_EFFECTS.includes('customFragment'));
});

test('same draw input: WebGL2 pass when supported; plain sprite commands on other backends', () => {
  const { gl, calls, allocated } = createRecordingMockWebGL2();
  const target = createMaterialFramebuffer(gl, 16, 8);
  const impl = createWebGL2MaterialImplementation(gl, PASS_FRAGMENT, {
    uniforms: { u_strength: 'float' },
  });

  const DRAW = Object.freeze({
    input: { id: 'shared-input' },
    output: target.framebuffer,
    width: 16,
    height: 8,
    uniforms: Object.freeze({ u_strength: 0.75 }),
  });

  const sprites = createCommands(4);
  const log = [];

  const variant = {
    effect: 'customFragment',
    implementations: {
      webgl2: (params) => {
        impl.draw(params);
        log.push(['webgl2', params]);
        return 'pass';
      },
    },
    fallback: (params) => {
      // Explicit plain sprite — packed via public commands API (no renderer).
      sprites.reset();
      sprites.sprite(0, 0, params.width, params.height);
      log.push(['sprite', params, sprites.count]);
      return 'sprite';
    },
  };

  const byBackend = {};
  for (const backend of MATERIAL_BACKENDS) {
    byBackend[backend] = resolveMaterialVariant(variant, backend);
  }

  assert.equal(byBackend.webgl2.mode, 'implementation');
  assert.equal(byBackend.webgl2.reason, null);
  assert.equal(byBackend.webgl2.backend, 'webgl2');
  assert.equal(byBackend.webgl2.effect, 'customFragment');

  for (const backend of ['canvas2d', 'webgpu']) {
    assert.equal(byBackend[backend].mode, 'fallback');
    assert.equal(byBackend[backend].backend, backend);
    assert.match(
      byBackend[backend].reason,
      new RegExp(`customFragment.*unsupported.*${backend}`),
    );
  }

  calls.length = 0;
  assert.equal(byBackend.webgl2.run(DRAW), 'pass');
  assert.ok(calls.some((c) => c[0] === 'drawArrays'));
  assert.deepEqual(calls.find((c) => c[0] === 'viewport'), [
    'viewport',
    0,
    0,
    DRAW.width,
    DRAW.height,
  ]);
  assert.ok(calls.some((c) => c[0] === 'bindTexture' && c[2] === DRAW.input));
  assert.ok(calls.some((c) => c[0] === 'uniform1f' && c[2] === 0.75));
  assert.ok(
    calls.some(
      (c) => c[0] === 'bindFramebuffer' && c[2] === DRAW.output,
    ),
  );

  assert.equal(byBackend.canvas2d.run(DRAW), 'sprite');
  assert.equal(sprites.count, 1);
  assert.deepEqual([...sprites.data.subarray(0, 4)], [0, 0, 16, 8]);

  assert.equal(byBackend.webgpu.run(DRAW), 'sprite');
  assert.equal(sprites.count, 1);
  assert.deepEqual([...sprites.data.subarray(0, 4)], [0, 0, 16, 8]);

  assert.deepEqual(
    log.map((e) => e[0]),
    ['webgl2', 'sprite', 'sprite'],
  );
  // Same object identity for every backend run.
  assert.equal(log[0][1], DRAW);
  assert.equal(log[1][1], DRAW);
  assert.equal(log[2][1], DRAW);

  // Resolver never switches backend or invents a WebGL path on canvas/gpu.
  assert.ok(!log.some((e) => e[0] === 'webgl2' && e !== log[0]));

  impl.dispose();
  target.dispose();
  assert.equal(allocated.programs.size, 0);
  assert.equal(allocated.framebuffers.size, 0);
  assert.equal(allocated.textures.size, 0);
});

test('diagnostics: inspect + missing impl reason; refuseUnsupported throws', () => {
  const webgl = inspectMaterialCapabilities('webgl2');
  assert.equal(webgl.backend, 'webgl2');
  assert.ok(webgl.supported.includes('customFragment'));
  assert.ok(webgl.supported.includes('materialFramebuffer'));
  assert.ok(webgl.unsupported.includes('visibilityLights'));

  assert.equal(materialEffectSupported('webgl2', 'customFragment'), true);
  assert.equal(materialEffectSupported('canvas2d', 'customFragment'), false);
  assert.equal(materialEffectSupported('webgpu', 'customFragment'), false);

  const missing = resolveMaterialVariant(
    {
      effect: 'customFragment',
      implementations: {},
      fallback: () => 'sprite',
    },
    'webgl2',
  );
  assert.equal(missing.mode, 'fallback');
  assert.match(
    missing.reason,
    /no author implementation for backend "webgl2".*customFragment/,
  );

  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'customFragment',
          implementations: {
            webgl2: () => {
              throw new Error('must not run');
            },
          },
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'canvas2d',
      ),
    /customFragment.*unsupported.*canvas2d/,
  );

  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'customFragment',
          implementations: {},
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'webgl2',
      ),
    /no author implementation for backend "webgl2"/,
  );

  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'customFragment',
          implementations: {},
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'webgpu',
      ),
    /customFragment.*unsupported.*webgpu/,
  );
});

test('strict inspect sets match capability matrix for every backend × effect', () => {
  // Exact supported/unsupported partitions — no invented effect ids.
  for (const backend of MATERIAL_BACKENDS) {
    const caps = MATERIAL_CAPABILITIES[backend];
    const inspected = inspectMaterialCapabilities(backend);
    assert.equal(inspected.backend, backend);
    assert.equal(inspected.effects, caps);

    const expectedSupported = [];
    const expectedUnsupported = [];
    for (const effect of MATERIAL_EFFECTS) {
      assert.equal(typeof caps[effect], 'boolean', `${backend}.${effect}`);
      assert.equal(
        materialEffectSupported(backend, effect),
        caps[effect],
        `${backend}.${effect} supported flag`,
      );
      if (caps[effect]) {
        expectedSupported.push(effect);
      } else {
        expectedUnsupported.push(effect);
      }
    }
    assert.deepEqual([...inspected.supported], expectedSupported);
    assert.deepEqual([...inspected.unsupported], expectedUnsupported);
    assert.equal(
      inspected.supported.length + inspected.unsupported.length,
      MATERIAL_EFFECTS.length,
    );
  }

  // Grounded against real modules: material.mjs WebGL2-only; lit-pass GL+GPU;
  // lights.mjs Canvas2D; normal-light.mjs CPU (matrix: canvas2d row only).
  assert.deepEqual([...inspectMaterialCapabilities('canvas2d').unsupported], [
    'customFragment',
    'materialFramebuffer',
    'litPass',
  ]);
  assert.deepEqual([...inspectMaterialCapabilities('webgl2').unsupported], [
    'visibilityLights',
    'normalLight',
    'colorMatrix',
    'heightfieldNormals',
  ]);
  assert.deepEqual([...inspectMaterialCapabilities('webgpu').unsupported], [
    'customFragment',
    'materialFramebuffer',
    'visibilityLights',
    'normalLight',
    'colorMatrix',
    'heightfieldNormals',
  ]);
});

test('unsupported effect ignores author impl; fallback reason is exact; never switches', () => {
  const log = [];
  const never = (label) => () => {
    log.push(label);
    throw new Error(`${label} must not run`);
  };
  const sprite = createCommands(2);
  const fallback = (params) => {
    sprite.reset();
    sprite.sprite(0, 0, params.width, params.height);
    log.push(['fallback', params]);
    return 'sprite';
  };
  const DRAW = Object.freeze({ width: 4, height: 2, tag: 'shared' });

  // visibilityLights exists only on canvas2d (lights.mjs). Author webgl2/webgpu
  // callables must not run when resolving those backends.
  for (const backend of ['webgl2', 'webgpu']) {
    const resolved = resolveMaterialVariant(
      {
        effect: 'visibilityLights',
        implementations: {
          canvas2d: never('canvas-lights'),
          webgl2: never('gl-lights'),
          webgpu: never('gpu-lights'),
        },
        fallback,
      },
      backend,
    );
    assert.equal(resolved.mode, 'fallback');
    assert.equal(resolved.backend, backend);
    assert.equal(resolved.effect, 'visibilityLights');
    assert.equal(
      resolved.reason,
      `effect "visibilityLights" is unsupported on backend "${backend}"`,
    );
    assert.equal(resolved.run(DRAW), 'sprite');
  }

  // litPass: createLitGL / createLitPass — not canvas2d. Keep GL+GPU impls unused.
  const litCanvas = resolveMaterialVariant(
    {
      effect: 'litPass',
      implementations: {
        webgl2: never('lit-gl'),
        webgpu: never('lit-gpu'),
      },
      fallback,
    },
    'canvas2d',
  );
  assert.equal(litCanvas.mode, 'fallback');
  assert.equal(litCanvas.backend, 'canvas2d');
  assert.equal(
    litCanvas.reason,
    'effect "litPass" is unsupported on backend "canvas2d"',
  );
  assert.equal(litCanvas.run(DRAW), 'sprite');

  // materialFramebuffer / customFragment: material.mjs WebGL2 only.
  for (const effect of ['materialFramebuffer', 'customFragment']) {
    for (const backend of ['canvas2d', 'webgpu']) {
      const resolved = resolveMaterialVariant(
        {
          effect,
          implementations: { webgl2: never(`gl-${effect}`) },
          fallback,
        },
        backend,
      );
      assert.equal(resolved.mode, 'fallback');
      assert.equal(resolved.backend, backend);
      assert.equal(
        resolved.reason,
        `effect "${effect}" is unsupported on backend "${backend}"`,
      );
      assert.equal(resolved.run(DRAW), 'sprite');
    }
  }

  // CPU normal-light effects: matrix marks webgl2/webgpu unsupported.
  for (const effect of ['normalLight', 'colorMatrix', 'heightfieldNormals']) {
    for (const backend of ['webgl2', 'webgpu']) {
      const resolved = resolveMaterialVariant(
        {
          effect,
          implementations: {
            canvas2d: never(`cpu-${effect}`),
            [backend]: never(`${backend}-${effect}`),
          },
          fallback,
        },
        backend,
      );
      assert.equal(resolved.mode, 'fallback');
      assert.equal(
        resolved.reason,
        `effect "${effect}" is unsupported on backend "${backend}"`,
      );
      assert.equal(resolved.run(DRAW), 'sprite');
    }
  }

  assert.ok(log.every((entry) => Array.isArray(entry) && entry[0] === 'fallback'));
  assert.ok(log.every((entry) => entry[1] === DRAW));
  assert.equal(sprite.count, 1);
  assert.deepEqual([...sprite.data.subarray(0, 4)], [0, 0, 4, 2]);
});

test('supported backends prefer author impl; missing impl vs unsupported reasons differ', () => {
  const log = [];
  const fallback = () => {
    log.push('fallback');
    return 'sprite';
  };

  const litGl = resolveMaterialVariant(
    {
      effect: 'litPass',
      implementations: {
        webgl2: () => {
          log.push('lit-gl');
          return 'lit-gl';
        },
        webgpu: () => {
          log.push('lit-gpu');
          return 'lit-gpu';
        },
      },
      fallback,
    },
    'webgl2',
  );
  assert.equal(litGl.mode, 'implementation');
  assert.equal(litGl.reason, null);
  assert.equal(litGl.run(), 'lit-gl');

  const litGpu = resolveMaterialVariant(
    {
      effect: 'litPass',
      implementations: {
        webgl2: () => 'lit-gl',
        webgpu: () => {
          log.push('lit-gpu');
          return 'lit-gpu';
        },
      },
      fallback,
    },
    'webgpu',
  );
  assert.equal(litGpu.mode, 'implementation');
  assert.equal(litGpu.run(), 'lit-gpu');

  const lights = resolveMaterialVariant(
    {
      effect: 'visibilityLights',
      implementations: {
        canvas2d: () => {
          log.push('lights');
          return 'lights';
        },
      },
      fallback,
    },
    'canvas2d',
  );
  assert.equal(lights.mode, 'implementation');
  assert.equal(lights.run(), 'lights');

  // Supported backend, no author callable → missing-impl reason (not unsupported).
  const missingFb = resolveMaterialVariant(
    {
      effect: 'materialFramebuffer',
      implementations: {},
      fallback,
    },
    'webgl2',
  );
  assert.equal(missingFb.mode, 'fallback');
  assert.equal(
    missingFb.reason,
    'no author implementation for backend "webgl2" (effect "materialFramebuffer")',
  );
  assert.equal(missingFb.run(), 'sprite');

  const missingLitGpu = resolveMaterialVariant(
    {
      effect: 'litPass',
      implementations: { webgl2: () => 'gl-only' },
      fallback,
    },
    'webgpu',
  );
  assert.equal(missingLitGpu.mode, 'fallback');
  assert.equal(
    missingLitGpu.reason,
    'no author implementation for backend "webgpu" (effect "litPass")',
  );
  assert.equal(missingLitGpu.run(), 'sprite');

  // Same effect unsupported on canvas must not reuse the missing-impl wording.
  const litUnsupported = resolveMaterialVariant(
    {
      effect: 'litPass',
      implementations: {},
      fallback,
    },
    'canvas2d',
  );
  assert.equal(
    litUnsupported.reason,
    'effect "litPass" is unsupported on backend "canvas2d"',
  );
  assert.notEqual(litUnsupported.reason, missingLitGpu.reason);

  assert.deepEqual(log, ['lit-gl', 'lit-gpu', 'lights', 'fallback', 'fallback']);
});

test('refuseUnsupported: unsupported vs missing-impl across grounded effects', () => {
  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'visibilityLights',
          implementations: {
            webgl2: () => {
              throw new Error('must not run');
            },
          },
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'webgl2',
      ),
    (err) => {
      assert.equal(
        err.message,
        'effect "visibilityLights" is unsupported on backend "webgl2"',
      );
      return true;
    },
  );

  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'materialFramebuffer',
          implementations: {},
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'webgpu',
      ),
    (err) => {
      assert.equal(
        err.message,
        'effect "materialFramebuffer" is unsupported on backend "webgpu"',
      );
      return true;
    },
  );

  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'litPass',
          implementations: { webgpu: () => 'gpu' },
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'canvas2d',
      ),
    (err) => {
      assert.equal(
        err.message,
        'effect "litPass" is unsupported on backend "canvas2d"',
      );
      return true;
    },
  );

  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'litPass',
          implementations: {},
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'webgl2',
      ),
    (err) => {
      assert.equal(
        err.message,
        'no author implementation for backend "webgl2" (effect "litPass")',
      );
      return true;
    },
  );

  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'normalLight',
          implementations: { canvas2d: () => 'cpu' },
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'webgpu',
      ),
    (err) => {
      assert.equal(
        err.message,
        'effect "normalLight" is unsupported on backend "webgpu"',
      );
      return true;
    },
  );

  // refuseUnsupported falsey values do not refuse.
  const soft = resolveMaterialVariant(
    {
      effect: 'customFragment',
      implementations: {},
      fallback: () => 'sprite',
      refuseUnsupported: false,
    },
    'webgpu',
  );
  assert.equal(soft.mode, 'fallback');
  assert.equal(soft.run(), 'sprite');
});

test('createMaterialPass draw validates; profile errors stay focused', () => {
  const { gl } = createRecordingMockWebGL2();
  const pass = createMaterialPass(gl, PASS_FRAGMENT, {
    uniforms: { u_strength: 'float' },
  });

  assert.throws(() => pass.draw(null), TypeError);
  assert.throws(
    () =>
      pass.draw({
        input: { id: 1 },
        width: 4,
        height: 4,
      }),
    /Missing uniform value/,
  );
  assert.throws(
    () =>
      pass.draw({
        input: { id: 1 },
        width: 0,
        height: 4,
        uniforms: { u_strength: 1 },
      }),
    RangeError,
  );

  pass.dispose();
  assert.throws(
    () =>
      pass.draw({
        input: { id: 1 },
        width: 1,
        height: 1,
        uniforms: { u_strength: 1 },
      }),
    /disposed/,
  );

  assert.throws(() => resolveMaterialVariant(null, 'webgl2'), TypeError);
  assert.throws(
    () =>
      resolveMaterialVariant(
        { effect: 'customFragment', fallback: null },
        'webgl2',
      ),
    /fallback must be a function/,
  );
  assert.throws(
    () => materialEffectSupported('metal', 'spriteDraw'),
    /backend must be/,
  );
  assert.throws(
    () => materialEffectSupported('webgl2', 'bloom'),
    /effect must be/,
  );
});
