import test from 'node:test';
import assert from 'node:assert/strict';

import {
  litWGSL,
  litGLSL,
  packLights,
  createLitPass,
  createLitGL,
} from './lit-pass.mjs';

function approx(actual, expected, eps = 1e-6) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `expected ${actual} to be within ${eps} of ${expected}`,
  );
}

test('litWGSL and litGLSL expose expected bindings, entry points, and UV conventions', () => {
  assert.equal(typeof litWGSL, 'string');
  assert.match(litWGSL, /@group\(0\)\s+@binding\(0\)\s+var\s+\w+\s*:\s*texture_2d<f32>/);
  assert.match(litWGSL, /@group\(0\)\s+@binding\(1\)\s+var\s+\w+\s*:\s*sampler/);
  assert.match(litWGSL, /@group\(0\)\s+@binding\(2\)\s+var<uniform>/);
  assert.match(litWGSL, /@vertex[\s\S]*fn\s+vs\s*\(\s*@builtin\(vertex_index\)/);
  assert.match(litWGSL, /@fragment[\s\S]*fn\s+fs\s*\(/);
  assert.match(litWGSL, /1\.0\s*-\s*y\s*\*\s*2\.0/);
  assert.match(litWGSL, /src\.a/);

  assert.equal(typeof litGLSL, 'string');
  assert.ok(litGLSL.startsWith('#version 300 es\n'));
  assert.match(litGLSL, /uniform\s+sampler2D\s+u_image\s*;/);
  assert.match(litGLSL, /in\s+vec2\s+v_uv\s*;/);
  assert.match(litGLSL, /layout\(std140\)\s+uniform\s+LightBlock\s*\{/);
  assert.match(litGLSL, /1\.0\s*-\s*v_uv\.y/);
  assert.match(litGLSL, /src\.a/);
});

test('packLights packs ambient, light count, and light vec4s into 132-float buffer', () => {
  const empty = packLights({});
  assert.ok(empty instanceof Float32Array);
  assert.equal(empty.length, 132);
  assert.equal(empty.byteLength, 528);
  assert.ok(empty.every((v) => v === 0));

  const packed = packLights({
    ambient: [0.1, 0.2, 0.3],
    lights: [
      { x: 0.25, y: 0.75, radius: 0.5, power: 1.5 },
      { x: -0.1, y: 1.2, radius: 0.2, power: 0 },
    ],
  });

  approx(packed[0], 0.1);
  approx(packed[1], 0.2);
  approx(packed[2], 0.3);
  assert.equal(packed[3], 2);

  approx(packed[4], 0.25);
  approx(packed[5], 0.75);
  approx(packed[6], 0.5);
  approx(packed[7], 1.5);

  approx(packed[8], -0.1);
  approx(packed[9], 1.2);
  approx(packed[10], 0.2);
  approx(packed[11], 0);

  for (let i = 12; i < 132; i++) {
    assert.equal(packed[i], 0);
  }
});

test('packLights accepts exactly 32 lights', () => {
  const lights = Array.from({ length: 32 }, (_, i) => ({
    x: i / 32,
    y: 0.5,
    radius: 0.25,
    power: 1,
  }));
  const packed = packLights({ ambient: [0.05, 0.05, 0.05], lights });
  assert.equal(packed[3], 32);
  approx(packed[128], 31 / 32);
  approx(packed[129], 0.5);
  approx(packed[130], 0.25);
  approx(packed[131], 1);
});

test('packLights rejects invalid inputs, ambient, light counts, and light fields', () => {
  assert.throws(() => packLights(), TypeError);
  assert.throws(() => packLights(null), TypeError);
  assert.throws(() => packLights([]), TypeError);

  assert.throws(() => packLights({ ambient: 'white' }), TypeError);
  assert.throws(() => packLights({ ambient: [1, 1] }), RangeError);
  assert.throws(() => packLights({ ambient: [1, 1, 1, 1] }), RangeError);
  assert.throws(() => packLights({ ambient: [NaN, 0, 0] }), TypeError);
  assert.throws(() => packLights({ ambient: [0, Infinity, 0] }), TypeError);
  assert.throws(() => packLights({ ambient: [0, -0.1, 0] }), RangeError);

  assert.throws(() => packLights({ lights: 'none' }), TypeError);
  assert.throws(
    () =>
      packLights({
        lights: Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, radius: 0.2, power: 1 })),
      }),
    RangeError,
  );

  assert.throws(() => packLights({ lights: [null] }), TypeError);
  assert.throws(() => packLights({ lights: [[]] }), TypeError);
  assert.throws(
    () => packLights({ lights: [{ x: NaN, y: 0.5, radius: 0.2, power: 1 }] }),
    TypeError,
  );
  assert.throws(
    () => packLights({ lights: [{ x: 0.5, y: Infinity, radius: 0.2, power: 1 }] }),
    TypeError,
  );
  assert.throws(
    () => packLights({ lights: [{ x: 0.5, y: 0.5, radius: 0, power: 1 }] }),
    RangeError,
  );
  assert.throws(
    () => packLights({ lights: [{ x: 0.5, y: 0.5, radius: -0.5, power: 1 }] }),
    RangeError,
  );
  assert.throws(
    () => packLights({ lights: [{ x: 0.5, y: 0.5, radius: 0.2, power: -1 }] }),
    RangeError,
  );
  assert.throws(
    () => packLights({ lights: [{ x: 0.5, y: 0.5, radius: 0.2, power: NaN }] }),
    TypeError,
  );
});

test('createLitPass validates args, records WebGPU draw, and disposes cleanly', async () => {
  await assert.rejects(() => createLitPass(null, 'bgra8unorm'), TypeError);

  const calls = [];
  let destroyedBuffers = 0;
  let bindGroupCount = 0;
  const mockLayout = { kind: 'bgl0' };
  const mockPipeline = {
    getBindGroupLayout(index) {
      calls.push(['getBindGroupLayout', index]);
      return mockLayout;
    },
  };
  const device = {
    createBuffer(desc) {
      calls.push(['createBuffer', desc]);
      return {
        destroy() {
          destroyedBuffers++;
        },
      };
    },
    createSampler(desc) {
      calls.push(['createSampler', desc]);
      return { kind: 'sampler' };
    },
    createShaderModule(desc) {
      calls.push(['createShaderModule', desc]);
      return { kind: 'module' };
    },
    async createRenderPipelineAsync(desc) {
      calls.push(['createRenderPipelineAsync', desc]);
      return mockPipeline;
    },
    createBindGroup(desc) {
      bindGroupCount++;
      calls.push(['createBindGroup', desc]);
      return { kind: 'bindGroup', id: bindGroupCount };
    },
    queue: {
      writeBuffer(buf, offset, data, dataOffset, size) {
        calls.push(['writeBuffer', offset, dataOffset, size]);
      },
    },
  };

  await assert.rejects(() => createLitPass(device, ''), TypeError);

  const litPass = await createLitPass(device, 'bgra8unorm');
  assert.equal(calls.find((c) => c[0] === 'createBuffer')[1].size, 528);
  assert.equal(calls.find((c) => c[0] === 'createShaderModule')[1].code, litWGSL);

  const passCalls = [];
  const encoder = {
    beginRenderPass(desc) {
      passCalls.push(['beginRenderPass', desc]);
      return {
        setPipeline(p) {
          passCalls.push(['setPipeline', p]);
        },
        setBindGroup(i, bg) {
          passCalls.push(['setBindGroup', i, bg]);
        },
        draw(v) {
          passCalls.push(['draw', v]);
        },
        end() {
          passCalls.push(['end']);
        },
      };
    },
  };

  const viewA = { id: 'inA' };
  const viewB = { id: 'inB' };
  const outView = { id: 'out' };
  const packed = packLights({ ambient: [0.2, 0.2, 0.2], lights: [] });

  assert.throws(() => litPass.draw(encoder, viewA, outView, new Float32Array(10)), RangeError);
  assert.throws(() => litPass.draw(encoder, viewA, outView, []), TypeError);

  litPass.draw(encoder, viewA, outView, packed);
  litPass.draw(encoder, viewA, outView, packed);
  assert.equal(bindGroupCount, 1);

  litPass.draw(encoder, viewB, outView, packed);
  assert.equal(bindGroupCount, 2);

  assert.ok(passCalls.some((c) => c[0] === 'draw' && c[1] === 3));
  assert.ok(calls.some((c) => c[0] === 'writeBuffer' && c[3] === 528));

  litPass.dispose();
  litPass.dispose();
  assert.equal(destroyedBuffers, 1);
  assert.throws(() => litPass.draw(encoder, viewA, outView, packed), /disposed/);
});

test('createLitGL validates args, uploads UBO, delegates draw, and disposes cleanly', () => {
  const calls = [];
  let deletedBuffers = 0;
  let materialDisposed = 0;

  const gl = {
    UNIFORM_BUFFER: 0x8a11,
    DYNAMIC_DRAW: 0x88e8,
    INVALID_INDEX: 0xffffffff,
    createBuffer() {
      const buf = { kind: 'ubo' };
      calls.push(['createBuffer']);
      return buf;
    },
    bindBuffer(target, buf) {
      calls.push(['bindBuffer', target, buf]);
    },
    bufferData(target, size, usage) {
      calls.push(['bufferData', target, size, usage]);
    },
    bufferSubData(target, offset, data) {
      calls.push(['bufferSubData', target, offset, data.byteLength]);
    },
    bindBufferBase(target, index, buf) {
      calls.push(['bindBufferBase', target, index, buf]);
    },
    deleteBuffer(buf) {
      deletedBuffers++;
      calls.push(['deleteBuffer', buf]);
    },
  };

  let receivedFragment = null;
  const mockCreateMaterialPass = (_gl, fragment) => {
    receivedFragment = fragment;
    return {
      draw(params) {
        calls.push(['material.draw', params]);
      },
      dispose() {
        materialDisposed++;
      },
    };
  };

  assert.throws(() => createLitGL(null, mockCreateMaterialPass), TypeError);
  assert.throws(() => createLitGL(gl, null), TypeError);

  const litGL = createLitGL(gl, mockCreateMaterialPass);
  assert.equal(receivedFragment, litGLSL);
  assert.ok(
    calls.some(
      (c) => c[0] === 'bufferData' && c[1] === gl.UNIFORM_BUFFER && c[2] === 528 && c[3] === gl.DYNAMIC_DRAW,
    ),
  );

  const packed = packLights({
    ambient: [0.3, 0.3, 0.3],
    lights: [{ x: 0.5, y: 0.25, radius: 0.4, power: 1.0 }],
  });
  const inputTex = { id: 1 };
  const outputFb = { id: 2 };

  assert.throws(
    () => litGL.draw({ input: inputTex, output: outputFb, width: 64, height: 64 }, new Float32Array(4)),
    RangeError,
  );
  assert.throws(() => litGL.draw(null, packed), TypeError);

  calls.length = 0;
  litGL.draw({ input: inputTex, output: outputFb, width: 64, height: 32 }, packed);

  assert.ok(calls.some((c) => c[0] === 'bufferSubData' && c[1] === gl.UNIFORM_BUFFER && c[3] === 528));
  assert.ok(calls.some((c) => c[0] === 'bindBufferBase' && c[2] === 0 && c[3]?.kind === 'ubo'));
  assert.deepEqual(calls.find((c) => c[0] === 'material.draw'), [
    'material.draw',
    { input: inputTex, output: outputFb, width: 64, height: 32 },
  ]);

  litGL.dispose();
  litGL.dispose();
  assert.equal(deletedBuffers, 1);
  assert.equal(materialDisposed, 1);
  assert.throws(
    () => litGL.draw({ input: inputTex, output: outputFb, width: 64, height: 32 }, packed),
    /disposed/,
  );
});
