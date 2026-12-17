import test from 'node:test';
import assert from 'node:assert/strict';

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
} from './material.mjs';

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

function createRecordingMockWebGL2(overrides = {}) {
  const calls = [];
  let nextId = 1;
  const allocated = {
    shaders: new Set(),
    programs: new Set(),
    textures: new Set(),
    framebuffers: new Set(),
  };
  // Opaque WebGLShader objects — type tracked separately (matches WebGL2).
  const shaderTypes = new WeakMap();
  const compileFailed = new WeakSet();
  let failFragmentCompile = false;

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
      shaderTypes.set(shader, type);
      allocated.shaders.add(shader);
      calls.push(['createShader', type]);
      return shader;
    },
    shaderSource(shader, source) {
      calls.push(['shaderSource', shader, source]);
    },
    compileShader(shader) {
      calls.push(['compileShader', shader]);
      if (failFragmentCompile && shaderTypes.get(shader) === this.FRAGMENT_SHADER) {
        compileFailed.add(shader);
      }
    },
    getShaderParameter(shader, pname) {
      calls.push(['getShaderParameter', shader, pname]);
      if (pname === this.COMPILE_STATUS && compileFailed.has(shader)) {
        return false;
      }
      return true;
    },
    getShaderInfoLog(shader) {
      calls.push(['getShaderInfoLog', shader]);
      return compileFailed.has(shader) ? 'mock fragment error' : '';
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
    getProgramParameter(program, pname) {
      calls.push(['getProgramParameter', program, pname]);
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
    isContextLost() {
      return false;
    },
    setCompileFailure() {
      failFragmentCompile = true;
    },
    ...overrides,
  };

  return { gl, calls, allocated };
}

test('createMaterialPass validates gl, fragment source, and uniform schema', () => {
  const { gl } = createRecordingMockWebGL2();
  assert.throws(() => createMaterialPass(null, PASS_FRAGMENT), TypeError);
  assert.throws(() => createMaterialPass(gl, ''), TypeError);
  assert.throws(
    () => createMaterialPass(gl, PASS_FRAGMENT, { uniforms: { u_strength: 'mat3' } }),
    /float, vec2, color, or sampler2D/,
  );
});

test('createMaterialPass surfaces fragment shader compile errors', () => {
  const { gl, allocated } = createRecordingMockWebGL2();
  gl.setCompileFailure();

  assert.throws(
    () =>
      createMaterialPass(gl, PASS_FRAGMENT, {
        uniforms: { u_strength: 'float' },
      }),
    /mock fragment error/,
  );
  assert.equal(allocated.programs.size, 0);
  assert.equal(allocated.shaders.size, 0);
});

test('createMaterialPass links, resolves u_image, and draw records framebuffer output', () => {
  const { gl, calls, allocated } = createRecordingMockWebGL2();
  const input = { id: 99 };
  const pass = createMaterialPass(gl, PASS_FRAGMENT, {
    uniforms: { u_strength: 'float' },
  });

  assert.equal(allocated.programs.size, 1);
  assert.ok(calls.some((c) => c[0] === 'getUniformLocation' && c[2] === 'u_image'));
  assert.ok(calls.some((c) => c[0] === 'getUniformLocation' && c[2] === 'u_strength'));

  calls.length = 0;
  const targetFb = { id: 50 };
  pass.draw({
    input,
    output: targetFb,
    width: 128,
    height: 64,
    uniforms: { u_strength: 0.5 },
  });

  assert.deepEqual(calls.find((c) => c[0] === 'viewport'), ['viewport', 0, 0, 128, 64]);
  assert.deepEqual(
    calls.filter((c) => c[0] === 'bindFramebuffer'),
    [
      ['bindFramebuffer', gl.FRAMEBUFFER, targetFb],
      ['bindFramebuffer', gl.FRAMEBUFFER, { kind: 'defaultFb' }],
    ],
  );
  assert.ok(calls.some((c) => c[0] === 'bindTexture' && c[2] === input));
  assert.ok(calls.some((c) => c[0] === 'uniform1i' && c[2] === 0));
  assert.ok(calls.some((c) => c[0] === 'uniform1f' && c[2] === 0.5));
  assert.deepEqual(calls.find((c) => c[0] === 'drawArrays'), [
    'drawArrays',
    gl.TRIANGLE_STRIP,
    0,
    4,
  ]);

  pass.dispose();
  assert.equal(allocated.programs.size, 0);
  pass.dispose();
  assert.throws(
    () =>
      pass.draw({
        input,
        width: 1,
        height: 1,
        uniforms: { u_strength: 1 },
      }),
    /disposed/,
  );
});

test('draw applies vec2, color, and extra sampler2D uniforms', () => {
  const fragment = `#version 300 es
precision highp float;
uniform sampler2D u_image;
uniform vec2 u_offset;
uniform vec4 u_tint;
uniform sampler2D u_mask;
in vec2 v_uv;
out vec4 outColor;
void main() {
  outColor = vec4(u_offset, 0.0, 1.0) * u_tint;
}
`;
  const { gl, calls } = createRecordingMockWebGL2();
  const pass = createMaterialPass(gl, fragment, {
    uniforms: {
      u_offset: 'vec2',
      u_tint: 'color',
      u_mask: 'sampler2D',
    },
  });

  const maskTex = { id: 7 };
  calls.length = 0;
  pass.draw({
    input: { id: 1 },
    width: 4,
    height: 4,
    uniforms: {
      u_offset: [0.1, 0.2],
      u_tint: [1, 0.5, 0.25],
      u_mask: { texture: maskTex, unit: 2 },
    },
  });

  assert.deepEqual(calls.find((c) => c[0] === 'uniform2f')?.slice(2), [0.1, 0.2]);
  assert.deepEqual(calls.find((c) => c[0] === 'uniform4f')?.slice(2), [1, 0.5, 0.25, 1]);
  assert.ok(
    calls.some((c) => c[0] === 'activeTexture' && c[1] === gl.TEXTURE0 + 2),
  );
  assert.ok(calls.some((c) => c[0] === 'bindTexture' && c[2] === maskTex));
  pass.dispose();
});

test('createMaterialFramebuffer allocates RGBA target and disposes', () => {
  const { gl, calls, allocated } = createRecordingMockWebGL2();
  const target = createMaterialFramebuffer(gl, 32, 16);
  assert.equal(allocated.textures.size, 1);
  assert.equal(allocated.framebuffers.size, 1);
  // WebGL2: texImage2D(target, level, internalformat, width, height, border, format, type, data)
  assert.ok(calls.some((c) => c[0] === 'texImage2D' && c[4] === 32 && c[5] === 16));

  target.dispose();
  assert.equal(allocated.textures.size, 0);
  assert.equal(allocated.framebuffers.size, 0);
  target.dispose();
});

test('vertex shader source documents v_uv corners for fragment authors', () => {
  const { gl, calls } = createRecordingMockWebGL2();
  createMaterialPass(gl, PASS_FRAGMENT, { uniforms: { u_strength: 'float' } }).dispose();
  const vsSource = calls.find(
    (c) => c[0] === 'shaderSource' && typeof c[2] === 'string' && c[2].includes('gl_VertexID'),
  )?.[2];
  assert.match(vsSource, /\bout vec2 v_uv\b/);
  assert.match(vsSource, /gl_VertexID/);
});

test('capability matrix covers Canvas2D, WebGL2, WebGPU from implemented effects', () => {
  assert.deepEqual([...MATERIAL_BACKENDS], ['canvas2d', 'webgl2', 'webgpu']);
  assert.equal(getMaterialCapabilityMatrix(), MATERIAL_CAPABILITIES);

  for (const backend of MATERIAL_BACKENDS) {
    const caps = MATERIAL_CAPABILITIES[backend];
    for (const effect of MATERIAL_EFFECTS) {
      assert.equal(typeof caps[effect], 'boolean');
      assert.equal(materialEffectSupported(backend, effect), caps[effect]);
    }
  }

  // Grounded in web/2d modules: material pass = WebGL2 only; lit = GL+GPU; lights/CPU = canvas.
  assert.equal(materialEffectSupported('webgl2', 'customFragment'), true);
  assert.equal(materialEffectSupported('webgl2', 'materialFramebuffer'), true);
  assert.equal(materialEffectSupported('webgl2', 'litPass'), true);
  assert.equal(materialEffectSupported('webgpu', 'litPass'), true);
  assert.equal(materialEffectSupported('webgpu', 'customFragment'), false);
  assert.equal(materialEffectSupported('canvas2d', 'customFragment'), false);
  assert.equal(materialEffectSupported('canvas2d', 'litPass'), false);
  assert.equal(materialEffectSupported('canvas2d', 'visibilityLights'), true);
  assert.equal(materialEffectSupported('canvas2d', 'normalLight'), true);
  assert.equal(materialEffectSupported('canvas2d', 'colorMatrix'), true);
  assert.equal(materialEffectSupported('canvas2d', 'heightfieldNormals'), true);
  assert.equal(materialEffectSupported('webgl2', 'visibilityLights'), false);
  assert.equal(materialEffectSupported('webgpu', 'normalLight'), false);

  for (const backend of MATERIAL_BACKENDS) {
    assert.equal(materialEffectSupported(backend, 'spriteDraw'), true);
    assert.equal(materialEffectSupported(backend, 'spriteTint'), true);
  }

  assert.throws(() => materialEffectSupported('metal', 'spriteDraw'), /backend must be/);
  assert.throws(() => materialEffectSupported('webgl2', 'bloom'), /effect must be/);
});

test('inspectMaterialCapabilities lists supported and unsupported per backend', () => {
  const gl = inspectMaterialCapabilities('webgl2');
  assert.equal(gl.backend, 'webgl2');
  assert.ok(gl.supported.includes('customFragment'));
  assert.ok(gl.supported.includes('litPass'));
  assert.ok(gl.unsupported.includes('visibilityLights'));
  assert.ok(gl.unsupported.includes('normalLight'));

  const canvas = inspectMaterialCapabilities('canvas2d');
  assert.ok(canvas.supported.includes('visibilityLights'));
  assert.ok(canvas.unsupported.includes('customFragment'));
  assert.ok(canvas.unsupported.includes('litPass'));

  const gpu = inspectMaterialCapabilities('webgpu');
  assert.ok(gpu.supported.includes('litPass'));
  assert.ok(gpu.unsupported.includes('customFragment'));
  assert.ok(gpu.unsupported.includes('materialFramebuffer'));
});

test('resolveMaterialVariant runs author impl on supported backends', () => {
  const log = [];
  const spriteFallback = () => {
    log.push('fallback');
    return 'sprite';
  };
  const webglImpl = () => {
    log.push('webgl2');
    return 'pass';
  };
  const webgpuImpl = () => {
    log.push('webgpu');
    return 'lit';
  };

  const custom = resolveMaterialVariant(
    {
      effect: 'customFragment',
      implementations: { webgl2: webglImpl },
      fallback: spriteFallback,
    },
    'webgl2',
  );
  assert.equal(custom.mode, 'implementation');
  assert.equal(custom.reason, null);
  assert.equal(custom.backend, 'webgl2');
  assert.equal(custom.run(), 'pass');

  const litGpu = resolveMaterialVariant(
    {
      effect: 'litPass',
      implementations: { webgpu: webgpuImpl, webgl2: webglImpl },
      fallback: spriteFallback,
    },
    'webgpu',
  );
  assert.equal(litGpu.mode, 'implementation');
  assert.equal(litGpu.run(), 'lit');

  const tint = resolveMaterialVariant(
    {
      effect: 'spriteTint',
      implementations: {
        canvas2d: () => 'tint-c',
        webgl2: () => 'tint-gl',
        webgpu: () => 'tint-gpu',
      },
      fallback: spriteFallback,
    },
    'canvas2d',
  );
  assert.equal(tint.mode, 'implementation');
  assert.equal(tint.run(), 'tint-c');
  assert.deepEqual(log, ['webgl2', 'webgpu']);
});

test('resolveMaterialVariant falls back with exact reason; never switches backend', () => {
  const calls = [];
  const fallback = (...args) => {
    calls.push(['fallback', ...args]);
    return 'sprite-draw';
  };
  const webglOnly = () => {
    calls.push('webgl2-impl');
    return 'gl';
  };

  const onCanvas = resolveMaterialVariant(
    {
      effect: 'customFragment',
      implementations: { webgl2: webglOnly },
      fallback,
    },
    'canvas2d',
  );
  assert.equal(onCanvas.mode, 'fallback');
  assert.equal(onCanvas.backend, 'canvas2d');
  assert.match(onCanvas.reason, /customFragment.*unsupported.*canvas2d/);
  assert.equal(onCanvas.run('ctx'), 'sprite-draw');
  assert.ok(!calls.includes('webgl2-impl'));

  const missingLit = resolveMaterialVariant(
    {
      effect: 'litPass',
      implementations: {},
      fallback,
    },
    'webgpu',
  );
  assert.equal(missingLit.mode, 'fallback');
  assert.match(missingLit.reason, /no author implementation for backend "webgpu".*litPass/);

  const litOnCanvas = resolveMaterialVariant(
    {
      effect: 'litPass',
      implementations: { webgl2: webglOnly, webgpu: () => 'gpu' },
      fallback,
    },
    'canvas2d',
  );
  assert.equal(litOnCanvas.mode, 'fallback');
  assert.match(litOnCanvas.reason, /litPass.*unsupported.*canvas2d/);
  assert.equal(litOnCanvas.run(), 'sprite-draw');
});

test('resolveMaterialVariant refuses when refuseUnsupported is set', () => {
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
    /no author implementation for backend "webgl2"/,
  );
});

test('resolveMaterialVariant validates variant shape and unknown keys', () => {
  assert.throws(() => resolveMaterialVariant(null, 'webgl2'), TypeError);
  assert.throws(
    () =>
      resolveMaterialVariant(
        { effect: 'spriteDraw', fallback: null },
        'webgl2',
      ),
    /fallback must be a function/,
  );
  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'spriteDraw',
          implementations: { vulkan: () => {} },
          fallback: () => {},
        },
        'webgl2',
      ),
    /implementations key/,
  );
  assert.throws(
    () =>
      resolveMaterialVariant(
        { effect: 'spriteDraw', fallback: () => {} },
        'opengl',
      ),
    /backend must be/,
  );
});

test('createWebGL2MaterialImplementation reuses createMaterialPass for variants', () => {
  const { gl, calls, allocated } = createRecordingMockWebGL2();
  const impl = createWebGL2MaterialImplementation(gl, PASS_FRAGMENT, {
    uniforms: { u_strength: 'float' },
  });
  assert.equal(allocated.programs.size, 1);

  const resolved = resolveMaterialVariant(
    {
      effect: 'customFragment',
      implementations: {
        webgl2: (params) => {
          impl.draw(params);
          return 'drawn';
        },
      },
      fallback: () => 'sprite',
    },
    'webgl2',
  );
  assert.equal(resolved.mode, 'implementation');

  calls.length = 0;
  const input = { id: 3 };
  assert.equal(
    resolved.run({
      input,
      width: 8,
      height: 8,
      uniforms: { u_strength: 1 },
    }),
    'drawn',
  );
  assert.ok(calls.some((c) => c[0] === 'drawArrays'));

  impl.dispose();
  assert.equal(allocated.programs.size, 0);

  assert.throws(
    () =>
      resolveMaterialVariant(
        {
          effect: 'customFragment',
          implementations: {
            webgl2: () => {
              throw new Error('must not run on canvas2d');
            },
          },
          fallback: () => 'sprite',
          refuseUnsupported: true,
        },
        'canvas2d',
      ),
    /unsupported.*canvas2d/,
  );
});