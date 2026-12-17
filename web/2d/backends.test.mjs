import test from 'node:test';
import assert from 'node:assert/strict';

import { createWebGL2 } from './webgl2.mjs';
import { createWebGPU } from './webgpu.mjs';

function makeAtlas(width = 64, height = 64) {
  return { width, height, getContext() { return null; } };
}

function createMockWebGL2(overrides = {}) {
  const calls = [];
  let nextId = 1;
  const allocated = {
    shaders: new Set(),
    programs: new Set(),
    vaos: new Set(),
    buffers: new Set(),
    textures: new Set(),
  };

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    DYNAMIC_DRAW: 0x88e8,
    FLOAT: 0x1406,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    RGBA8: 0x8058,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    BLEND: 0x0be2,
    FUNC_ADD: 0x8006,
    ONE: 1,
    ONE_MINUS_SRC_ALPHA: 0x0303,
    COLOR_BUFFER_BIT: 0x4000,
    TRIANGLE_STRIP: 0x0005,

    createShader(type) {
      const shader = { id: nextId++, type };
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
    getShaderParameter(shader, pname) {
      calls.push(['getShaderParameter', shader, pname]);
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
      return { name };
    },
    createVertexArray() {
      const vao = { id: nextId++ };
      allocated.vaos.add(vao);
      calls.push(['createVertexArray']);
      return vao;
    },
    bindVertexArray(vao) {
      calls.push(['bindVertexArray', vao]);
    },
    deleteVertexArray(vao) {
      allocated.vaos.delete(vao);
      calls.push(['deleteVertexArray', vao]);
    },
    createBuffer() {
      const buffer = { id: nextId++ };
      allocated.buffers.add(buffer);
      calls.push(['createBuffer']);
      return buffer;
    },
    bindBuffer(target, buffer) {
      calls.push(['bindBuffer', target, buffer]);
    },
    bufferData(target, size, usage) {
      calls.push(['bufferData', target, size, usage]);
    },
    bufferSubData(target, dstByteOffset, srcData, srcOffset, length) {
      calls.push(['bufferSubData', target, dstByteOffset, srcData, srcOffset, length]);
    },
    deleteBuffer(buffer) {
      allocated.buffers.delete(buffer);
      calls.push(['deleteBuffer', buffer]);
    },
    enableVertexAttribArray(index) {
      calls.push(['enableVertexAttribArray', index]);
    },
    vertexAttribPointer(index, size, type, normalized, stride, offset) {
      calls.push(['vertexAttribPointer', index, size, type, normalized, stride, offset]);
    },
    vertexAttribDivisor(index, divisor) {
      calls.push(['vertexAttribDivisor', index, divisor]);
    },
    createTexture() {
      const tex = { id: nextId++ };
      allocated.textures.add(tex);
      calls.push(['createTexture']);
      return tex;
    },
    activeTexture(unit) {
      calls.push(['activeTexture', unit]);
    },
    bindTexture(target, tex) {
      calls.push(['bindTexture', target, tex]);
    },
    texParameteri(target, pname, param) {
      calls.push(['texParameteri', target, pname, param]);
    },
    pixelStorei(pname, param) {
      calls.push(['pixelStorei', pname, param]);
    },
    texImage2D(...args) {
      calls.push(['texImage2D', ...args]);
    },
    deleteTexture(tex) {
      allocated.textures.delete(tex);
      calls.push(['deleteTexture', tex]);
    },
    useProgram(program) {
      calls.push(['useProgram', program]);
    },
    uniform1i(loc, value) {
      calls.push(['uniform1i', loc, value]);
    },
    uniform2f(loc, x, y) {
      calls.push(['uniform2f', loc, x, y]);
    },
    enable(cap) {
      calls.push(['enable', cap]);
    },
    blendEquation(mode) {
      calls.push(['blendEquation', mode]);
    },
    blendFunc(src, dst) {
      calls.push(['blendFunc', src, dst]);
    },
    clearColor(r, g, b, a) {
      calls.push(['clearColor', r, g, b, a]);
    },
    clear(mask) {
      calls.push(['clear', mask]);
    },
    viewport(x, y, w, h) {
      calls.push(['viewport', x, y, w, h]);
    },
    drawArraysInstanced(mode, first, count, instanceCount) {
      calls.push(['drawArraysInstanced', mode, first, count, instanceCount]);
    },
    isContextLost() {
      return false;
    },
    ...overrides,
  };

  return { gl, calls, allocated };
}

function createMockWebGPUEnv(overrides = {}) {
  const calls = [];
  let nextId = 1;
  const live = {
    buffers: new Set(),
    textures: new Set(),
    configured: false,
    deviceDestroyed: false,
  };

  const queue = {
    copyExternalImageToTexture(src, dst, size) {
      calls.push(['copyExternalImageToTexture', src, dst, size]);
    },
    writeBuffer(buffer, bufferOffset, data, dataOffset, size) {
      calls.push(['writeBuffer', buffer, bufferOffset, data, dataOffset, size]);
    },
    submit(commandBuffers) {
      calls.push(['submit', commandBuffers]);
    },
  };

  const device = {
    queue,
    lost: new Promise(() => {}),
    createBuffer(desc) {
      const buf = {
        id: nextId++,
        desc,
        destroyed: false,
        destroy() {
          this.destroyed = true;
          live.buffers.delete(this);
          calls.push(['buffer.destroy', this]);
        },
      };
      live.buffers.add(buf);
      calls.push(['createBuffer', desc, buf]);
      return buf;
    },
    createTexture(desc) {
      const tex = {
        id: nextId++,
        desc,
        destroyed: false,
        createView() {
          return { textureId: this.id };
        },
        destroy() {
          this.destroyed = true;
          live.textures.delete(this);
          calls.push(['texture.destroy', this]);
        },
      };
      live.textures.add(tex);
      calls.push(['createTexture', desc, tex]);
      return tex;
    },
    createSampler(desc) {
      const sampler = { id: nextId++, desc };
      calls.push(['createSampler', desc]);
      return sampler;
    },
    createShaderModule(desc) {
      const mod = { id: nextId++, desc };
      calls.push(['createShaderModule', desc]);
      return mod;
    },
    createRenderPipeline(desc) {
      const pipeline = {
        id: nextId++,
        desc,
        getBindGroupLayout(index) {
          return { pipelineId: this.id, index };
        },
      };
      calls.push(['createRenderPipeline', desc]);
      return pipeline;
    },
    createBindGroup(desc) {
      const bg = { id: nextId++, desc };
      calls.push(['createBindGroup', desc]);
      return bg;
    },
    createCommandEncoder() {
      const encoder = {
        beginRenderPass(desc) {
          calls.push(['beginRenderPass', desc]);
          return {
            setPipeline(pipeline) {
              calls.push(['pass.setPipeline', pipeline]);
            },
            setBindGroup(slot, bindGroup) {
              calls.push(['pass.setBindGroup', slot, bindGroup]);
            },
            setVertexBuffer(slot, buffer) {
              calls.push(['pass.setVertexBuffer', slot, buffer]);
            },
            draw(vertexCount, instanceCount, firstVertex, firstInstance) {
              calls.push(['pass.draw', vertexCount, instanceCount, firstVertex, firstInstance]);
            },
            end() {
              calls.push(['pass.end']);
            },
          };
        },
        finish() {
          const cmd = { id: nextId++ };
          calls.push(['encoder.finish', cmd]);
          return cmd;
        },
      };
      return encoder;
    },
    destroy() {
      live.deviceDestroyed = true;
      calls.push(['device.destroy']);
    },
    ...overrides.device,
  };

  const context = {
    configure(config) {
      live.configured = true;
      calls.push(['context.configure', config]);
    },
    unconfigure() {
      live.configured = false;
      calls.push(['context.unconfigure']);
    },
    getCurrentTexture() {
      const tex = {
        id: nextId++,
        createView() {
          return { swapchainTextureId: this.id };
        },
      };
      calls.push(['context.getCurrentTexture']);
      return tex;
    },
    ...overrides.context,
  };

  const adapter = {
    async requestDevice() {
      calls.push(['adapter.requestDevice']);
      return overrides.nullDevice ? null : device;
    },
  };

  const gpu = {
    async requestAdapter() {
      calls.push(['gpu.requestAdapter']);
      return overrides.nullAdapter ? null : adapter;
    },
    getPreferredCanvasFormat() {
      return 'bgra8unorm';
    },
    ...overrides.gpu,
  };

  return { gpu, context, device, calls, live };
}

async function withNavigatorGpu(gpu, fn) {
  const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: gpu === undefined ? {} : { gpu },
    configurable: true,
    writable: true,
  });
  try {
    return await fn();
  } finally {
    if (originalDesc) {
      Object.defineProperty(globalThis, 'navigator', originalDesc);
    } else {
      delete globalThis.navigator;
    }
  }
}

test('createWebGL2 validates canvas, atlas, and context availability', () => {
  const atlas = makeAtlas();

  assert.throws(() => createWebGL2(null, atlas), TypeError);
  assert.throws(() => createWebGL2({ width: 100, height: 100 }, atlas), TypeError);
  assert.throws(
    () => createWebGL2({ width: -1, height: 10, getContext: () => null }, atlas),
    RangeError,
  );
  assert.throws(
    () => createWebGL2({ width: 10.5, height: 10, getContext: () => null }, atlas),
    RangeError,
  );

  const canvas = { width: 100, height: 100, getContext: () => null };
  assert.throws(() => createWebGL2(canvas, null), TypeError);
  assert.throws(() => createWebGL2(canvas, { width: 0, height: 64 }), RangeError);
  assert.throws(() => createWebGL2(canvas, { width: 64, height: -4 }), RangeError);
  assert.throws(() => createWebGL2(canvas, atlas), /WebGL2 context is unavailable/);
});

test('createWebGL2 configures premult alpha, nearest filtering, resize, buffer reuse/growth, and lifetime', () => {
  const { gl, calls, allocated } = createMockWebGL2();
  let contextArgs = null;
  const canvas = {
    width: 320,
    height: 180,
    getContext(kind, options) {
      contextArgs = [kind, options];
      return gl;
    },
  };
  const atlas = makeAtlas(128, 64);

  const backend = createWebGL2(canvas, atlas);

  assert.deepEqual(contextArgs, [
    'webgl2',
    {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
    },
  ]);

  assert.equal(allocated.shaders.size, 0, 'compiled shaders are deleted after link');
  assert.equal(allocated.programs.size, 1);
  assert.equal(allocated.vaos.size, 1);
  assert.equal(allocated.buffers.size, 1);
  assert.equal(allocated.textures.size, 1);

  assert.ok(
    calls.some((c) => c[0] === 'pixelStorei' && c[1] === gl.UNPACK_FLIP_Y_WEBGL && c[2] === false),
  );
  assert.ok(
    calls.some((c) => c[0] === 'pixelStorei' && c[1] === gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL && c[2] === true),
  );
  assert.ok(
    calls.some((c) => c[0] === 'texParameteri' && c[2] === gl.TEXTURE_MIN_FILTER && c[3] === gl.NEAREST),
  );
  assert.ok(
    calls.some((c) => c[0] === 'texParameteri' && c[2] === gl.TEXTURE_MAG_FILTER && c[3] === gl.NEAREST),
  );
  assert.ok(
    calls.some((c) => c[0] === 'blendFunc' && c[1] === gl.ONE && c[2] === gl.ONE_MINUS_SRC_ALPHA),
  );

  // Command validation
  assert.throws(() => backend.draw(null), TypeError);
  assert.throws(() => backend.draw({ data: [], count: 0 }), TypeError);
  assert.throws(() => backend.draw({ data: new Float32Array(9), count: '1' }), TypeError);
  assert.throws(() => backend.draw({ data: new Float32Array(9), count: -1 }), RangeError);
  assert.throws(() => backend.draw({ data: new Float32Array(9), count: 1.5 }), RangeError);
  assert.throws(() => backend.draw({ data: new Float32Array(8), count: 1 }), RangeError);

  // Count 0 clears without allocating or issuing instanced draw
  calls.length = 0;
  backend.draw({ data: new Float32Array(9), count: 0 });
  assert.ok(calls.some((c) => c[0] === 'clear' && c[1] === gl.COLOR_BUFFER_BIT));
  assert.equal(calls.filter((c) => c[0] === 'bufferData').length, 0);
  assert.equal(calls.filter((c) => c[0] === 'drawArraysInstanced').length, 0);
  assert.equal(calls.filter((c) => c[0] === 'viewport').length, 1);

  // First non-empty draw allocates initial capacity (64 sprites) and draws 1 instanced call
  calls.length = 0;
  const smallData = new Float32Array(18);
  backend.draw({ data: smallData, count: 2 });
  assert.equal(calls.filter((c) => c[0] === 'viewport').length, 0, 'no redundant viewport update');
  assert.equal(calls.filter((c) => c[0] === 'bufferData').length, 1);
  assert.equal(calls.find((c) => c[0] === 'bufferData')[2], 64 * 36);
  const sub1 = calls.find((c) => c[0] === 'bufferSubData');
  assert.equal(sub1[4], 0);
  assert.equal(sub1[5], 18);
  assert.deepEqual(
    calls.filter((c) => c[0] === 'drawArraysInstanced'),
    [['drawArraysInstanced', gl.TRIANGLE_STRIP, 0, 4, 2]],
  );

  // Reuse buffer without reallocation when count <= capacity
  calls.length = 0;
  backend.draw({ data: new Float32Array(9 * 30), count: 10 });
  assert.equal(calls.filter((c) => c[0] === 'bufferData').length, 0);
  assert.equal(calls.find((c) => c[0] === 'bufferSubData')[5], 90);
  assert.deepEqual(
    calls.filter((c) => c[0] === 'drawArraysInstanced'),
    [['drawArraysInstanced', gl.TRIANGLE_STRIP, 0, 4, 10]],
  );

  // Grow buffer when count exceeds capacity, and handle viewport resize
  calls.length = 0;
  canvas.width = 640;
  canvas.height = 360;
  backend.draw({ data: new Float32Array(9 * 100), count: 100 });
  assert.deepEqual(calls.find((c) => c[0] === 'viewport'), ['viewport', 0, 0, 640, 360]);
  assert.equal(calls.filter((c) => c[0] === 'bufferData').length, 1);
  assert.equal(calls.find((c) => c[0] === 'bufferData')[2], 128 * 36);
  assert.equal(calls.find((c) => c[0] === 'bufferSubData')[5], 900);

  // Zero-sized canvas skips draw safely
  calls.length = 0;
  canvas.width = 0;
  backend.draw({ data: smallData, count: 1 });
  assert.equal(calls.length, 0);

  // Dispose cleans all resources, is idempotent, and blocks subsequent draw
  backend.dispose();
  assert.equal(allocated.programs.size, 0);
  assert.equal(allocated.vaos.size, 0);
  assert.equal(allocated.buffers.size, 0);
  assert.equal(allocated.textures.size, 0);

  calls.length = 0;
  backend.dispose();
  assert.equal(calls.length, 0, 'second dispose is a no-op');
  assert.throws(() => backend.draw({ data: smallData, count: 0 }), /disposed/);
});

test('createWebGL2 cleans up partial resources on initialization failure', () => {
  let compileCount = 0;
  const { gl, allocated } = createMockWebGL2({
    getShaderParameter() {
      compileCount += 1;
      return compileCount === 1;
    },
    getShaderInfoLog() {
      return 'bad fragment shader';
    },
  });
  const canvas = { width: 100, height: 100, getContext: () => gl };
  assert.throws(() => createWebGL2(canvas, makeAtlas()), /bad fragment shader/);
  assert.equal(allocated.shaders.size, 0);
  assert.equal(allocated.programs.size, 0);

  const env2 = createMockWebGL2({
    createTexture() {
      return null;
    },
  });
  const canvas2 = { width: 100, height: 100, getContext: () => env2.gl };
  assert.throws(() => createWebGL2(canvas2, makeAtlas()), /Failed to create WebGL2 atlas texture/);
  assert.equal(env2.allocated.shaders.size, 0);
  assert.equal(env2.allocated.programs.size, 0);
  assert.equal(env2.allocated.vaos.size, 0);
  assert.equal(env2.allocated.buffers.size, 0);
  assert.equal(env2.allocated.textures.size, 0);
});

test('createWebGPU validates inputs and availability', async () => {
  const atlas = makeAtlas();

  await assert.rejects(() => createWebGPU(null, atlas), TypeError);
  await assert.rejects(
    () => createWebGPU({ width: 10, height: 10, getContext: () => null }, { width: 0, height: 10 }),
    RangeError,
  );

  await withNavigatorGpu(undefined, async () => {
    const canvas = { width: 10, height: 10, getContext: () => ({}) };
    await assert.rejects(() => createWebGPU(canvas, atlas), /WebGPU is unavailable/);
  });

  const env = createMockWebGPUEnv({ nullAdapter: true });
  await withNavigatorGpu(env.gpu, async () => {
    const canvas = { width: 10, height: 10, getContext: () => null };
    await assert.rejects(() => createWebGPU(canvas, atlas), /WebGPU context is unavailable/);

    const canvas2 = { width: 10, height: 10, getContext: () => env.context };
    await assert.rejects(() => createWebGPU(canvas2, atlas), /WebGPU adapter is unavailable/);
  });
});

test('createWebGPU configures premult alpha, nearest filtering, resize, buffer reuse/growth, and lifetime', async () => {
  const env = createMockWebGPUEnv();
  const canvas = {
    width: 200,
    height: 150,
    getContext(kind) {
      assert.equal(kind, 'webgpu');
      return env.context;
    },
  };
  const atlas = makeAtlas(64, 32);

  await withNavigatorGpu(env.gpu, async () => {
    const backend = await createWebGPU(canvas, atlas);

    const configCall = env.calls.find((c) => c[0] === 'context.configure');
    assert.equal(configCall[1].alphaMode, 'premultiplied');
    assert.equal(configCall[1].format, 'bgra8unorm');

    const uploadCall = env.calls.find((c) => c[0] === 'copyExternalImageToTexture');
    assert.equal(uploadCall[1].flipY, false);
    assert.equal(uploadCall[2].premultipliedAlpha, true);
    assert.deepEqual(uploadCall[3], [64, 32]);

    const samplerCall = env.calls.find((c) => c[0] === 'createSampler');
    assert.equal(samplerCall[1].magFilter, 'nearest');
    assert.equal(samplerCall[1].minFilter, 'nearest');
    assert.equal(samplerCall[1].addressModeU, 'clamp-to-edge');
    assert.equal(samplerCall[1].addressModeV, 'clamp-to-edge');

    const pipelineCall = env.calls.find((c) => c[0] === 'createRenderPipeline');
    assert.equal(pipelineCall[1].primitive.topology, 'triangle-strip');
    assert.equal(pipelineCall[1].vertex.buffers[0].arrayStride, 36);
    assert.deepEqual(pipelineCall[1].fragment.targets[0].blend, {
      color: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
      alpha: { operation: 'add', srcFactor: 'one', dstFactor: 'one-minus-src-alpha' },
    });

    // Command validation
    assert.throws(() => backend.draw(null), TypeError);
    assert.throws(() => backend.draw({ data: new Uint8Array(9), count: 0 }), TypeError);
    assert.throws(() => backend.draw({ data: new Float32Array(9), count: -1 }), RangeError);
    assert.throws(() => backend.draw({ data: new Float32Array(8), count: 1 }), RangeError);

    // Count 0 clears without creating instance buffer or issuing pass.draw
    env.calls.length = 0;
    backend.draw({ data: new Float32Array(9), count: 0 });
    const pass0 = env.calls.find((c) => c[0] === 'beginRenderPass');
    assert.deepEqual(pass0[1].colorAttachments[0].clearValue, { r: 0, g: 0, b: 0, a: 0 });
    assert.equal(env.calls.filter((c) => c[0] === 'createBuffer').length, 0);
    assert.equal(env.calls.filter((c) => c[0] === 'pass.draw').length, 0);
    assert.equal(env.calls.filter((c) => c[0] === 'writeBuffer').length, 1, 'initial viewport uniform write');

    // Non-empty draw with subarray view allocates initial instance buffer and respects byteOffset
    env.calls.length = 0;
    const backing = new Float32Array(30);
    const slice = backing.subarray(3, 21);
    backend.draw({ data: slice, count: 2 });
    assert.equal(env.calls.filter((c) => c[0] === 'createBuffer').length, 1);
    assert.equal(env.calls.find((c) => c[0] === 'createBuffer')[1].size, 64 * 36);
    const writes1 = env.calls.filter((c) => c[0] === 'writeBuffer');
    assert.equal(writes1.length, 1, 'no redundant viewport uniform write');
    assert.equal(writes1[0][3], slice.buffer);
    assert.equal(writes1[0][4], slice.byteOffset);
    assert.equal(writes1[0][5], 2 * 36);
    assert.deepEqual(
      env.calls.filter((c) => c[0] === 'pass.draw'),
      [['pass.draw', 4, 2, 0, 0]],
    );

    // Reuse instance buffer without reallocating
    env.calls.length = 0;
    backend.draw({ data: new Float32Array(9 * 20), count: 20 });
    assert.equal(env.calls.filter((c) => c[0] === 'createBuffer').length, 0);
    assert.equal(env.calls.filter((c) => c[0] === 'buffer.destroy').length, 0);

    // Grow instance buffer and destroy previous buffer; also resize viewport
    env.calls.length = 0;
    canvas.width = 400;
    canvas.height = 300;
    backend.draw({ data: new Float32Array(9 * 80), count: 80 });
    assert.equal(env.calls.filter((c) => c[0] === 'createBuffer').length, 1);
    assert.equal(env.calls.find((c) => c[0] === 'createBuffer')[1].size, 128 * 36);
    assert.equal(env.calls.filter((c) => c[0] === 'buffer.destroy').length, 1);
    assert.equal(env.calls.filter((c) => c[0] === 'writeBuffer').length, 2, 'viewport + instance data');

    // Zero-sized canvas skips draw safely
    env.calls.length = 0;
    canvas.height = 0;
    backend.draw({ data: slice, count: 1 });
    assert.equal(env.calls.length, 0);

    // Dispose destroys all resources, is idempotent, and blocks subsequent draw
    backend.dispose();
    assert.equal(env.live.buffers.size, 0);
    assert.equal(env.live.textures.size, 0);
    assert.equal(env.live.configured, false);
    assert.equal(env.live.deviceDestroyed, true);

    env.calls.length = 0;
    backend.dispose();
    assert.equal(env.calls.length, 0, 'second dispose is a no-op');
    assert.throws(() => backend.draw({ data: slice, count: 0 }), /disposed/);
  });
});

test('createWebGPU cleans up partial resources on initialization failure', async () => {
  const env = createMockWebGPUEnv({
    device: {
      createRenderPipeline() {
        throw new Error('pipeline boom');
      },
    },
  });
  const canvas = { width: 100, height: 100, getContext: () => env.context };

  await withNavigatorGpu(env.gpu, async () => {
    await assert.rejects(() => createWebGPU(canvas, makeAtlas()), /pipeline boom/);
  });

  assert.equal(env.live.buffers.size, 0);
  assert.equal(env.live.textures.size, 0);
  assert.equal(env.live.configured, false);
  assert.equal(env.live.deviceDestroyed, true);
});
