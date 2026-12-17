import test from 'node:test';
import assert from 'node:assert/strict';
import { createParticlesGPU } from './compute.mjs';

const BUFFER_USAGE_MAP_READ = 0x0001;

function withMockGPU(gpu, fn) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    value: gpu === undefined ? {} : { gpu },
    configurable: true,
    writable: true,
  });
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (original) {
        Object.defineProperty(globalThis, 'navigator', original);
      } else {
        delete globalThis.navigator;
      }
    });
}

function createMockWebGPU(options = {}) {
  const devices = [];
  const contextState = {
    configured: false,
    configureCount: 0,
    unconfigureCount: 0,
  };

  const context = {
    configure(desc) {
      contextState.configured = true;
      contextState.configureCount += 1;
      contextState.lastConfig = desc;
    },
    unconfigure() {
      contextState.configured = false;
      contextState.unconfigureCount += 1;
    },
    getCurrentTexture() {
      return {
        createView() {
          return { kind: 'textureView' };
        },
      };
    },
  };

  const canvas = {
    width: options.width ?? 256,
    height: options.height ?? 256,
    getContext(kind) {
      if (kind !== 'webgpu') return null;
      return options.nullContext ? null : context;
    },
  };

  let requestAdapterCalls = 0;

  const gpu = {
    getPreferredCanvasFormat() {
      return 'bgra8unorm';
    },
    async requestAdapter() {
      requestAdapterCalls += 1;
      const failAdapter =
        typeof options.nullAdapter === 'function'
          ? options.nullAdapter(requestAdapterCalls)
          : options.nullAdapter;
      if (failAdapter) {
        return null;
      }
      return {
        async requestDevice() {
          if (options.nullDevice) {
            return null;
          }
          let resolveLost;
          const lostPromise = new Promise((resolve) => {
            resolveLost = resolve;
          });
          const buffers = [];
          const submits = [];
          const writeBuffers = [];
          const deviceRecord = {
            destroyed: false,
            buffers,
            submits,
            writeBuffers,
            triggerLost(reason = 'unknown') {
              resolveLost({ reason, message: 'mock device lost' });
            },
          };

          const device = {
            limits: {
              maxBufferSize: 268435456,
              maxStorageBufferBindingSize: 134217728,
              maxComputeWorkgroupSizeX: 256,
              maxComputeInvocationsPerWorkgroup: 256,
              maxComputeWorkgroupsPerDimension: 65535,
              ...(options.limits ?? {}),
            },
            lost: lostPromise,
            queue: {
              writeBuffer(buffer, offset, data, dataOffset = 0, size) {
                const bytes =
                  data instanceof ArrayBuffer
                    ? new Uint8Array(data, dataOffset, size ?? data.byteLength - dataOffset)
                    : new Uint8Array(
                        data.buffer,
                        data.byteOffset + dataOffset,
                        size ?? data.byteLength - dataOffset,
                      );
                buffer._bytes.set(bytes, offset);
                writeBuffers.push({ buffer, offset, byteLength: bytes.byteLength });
              },
              submit(commandBuffers) {
                submits.push(commandBuffers);
              },
            },
            createBuffer(desc) {
              const buf = {
                size: desc.size,
                usage: desc.usage,
                destroyed: false,
                mapped: false,
                unmappedCount: 0,
                _bytes: new Uint8Array(desc.size),
                async mapAsync() {
                  if (options.failMapAsync) {
                    throw new Error('mapAsync failed');
                  }
                  buf.mapped = true;
                },
                getMappedRange() {
                  return buf._bytes.buffer;
                },
                unmap() {
                  buf.mapped = false;
                  buf.unmappedCount += 1;
                },
                destroy() {
                  buf.destroyed = true;
                },
              };
              buffers.push(buf);
              return buf;
            },
            createShaderModule(desc) {
              return { code: desc.code };
            },
            createComputePipeline() {
              if (options.failComputePipeline) {
                throw new Error('compute pipeline failed');
              }
              return {
                getBindGroupLayout() {
                  return { kind: 'computeLayout' };
                },
              };
            },
            createRenderPipeline() {
              if (options.failRenderPipeline) {
                throw new Error('render pipeline failed');
              }
              return {
                getBindGroupLayout() {
                  return { kind: 'renderLayout' };
                },
              };
            },
            createBindGroup(desc) {
              return { kind: 'bindGroup', desc };
            },
            createCommandEncoder() {
              const ops = [];
              return {
                beginComputePass() {
                  const passOps = [];
                  ops.push({ type: 'compute', ops: passOps });
                  return {
                    setPipeline(p) {
                      passOps.push(['setPipeline', p]);
                    },
                    setBindGroup(i, bg) {
                      passOps.push(['setBindGroup', i, bg]);
                    },
                    dispatchWorkgroups(x) {
                      passOps.push(['dispatchWorkgroups', x]);
                    },
                    end() {
                      passOps.push(['end']);
                    },
                  };
                },
                beginRenderPass(desc) {
                  const passOps = [];
                  ops.push({ type: 'render', desc, ops: passOps });
                  return {
                    setPipeline(p) {
                      passOps.push(['setPipeline', p]);
                    },
                    setBindGroup(i, bg) {
                      passOps.push(['setBindGroup', i, bg]);
                    },
                    setVertexBuffer(slot, buf) {
                      passOps.push(['setVertexBuffer', slot, buf]);
                    },
                    draw(vertexCount, instanceCount) {
                      passOps.push(['draw', vertexCount, instanceCount]);
                    },
                    end() {
                      passOps.push(['end']);
                    },
                  };
                },
                copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) {
                  dst._bytes.set(src._bytes.subarray(srcOffset, srcOffset + size), dstOffset);
                  ops.push({ type: 'copyBufferToBuffer', src, dst, size });
                },
                finish() {
                  return { ops };
                },
              };
            },
            destroy() {
              deviceRecord.destroyed = true;
              resolveLost({ reason: 'destroyed', message: 'destroyed' });
            },
          };

          deviceRecord.device = device;
          devices.push(deviceRecord);
          return device;
        },
      };
    },
  };

  return { gpu, canvas, contextState, devices };
}

test('rejects invalid canvas arguments', async () => {
  const data = new Float32Array([0.1, 0.2, 0.3, 0.4]);
  await assert.rejects(() => createParticlesGPU(null, data), TypeError);
  await assert.rejects(() => createParticlesGPU({}, data), TypeError);
  await assert.rejects(
    () => createParticlesGPU({ getContext() {}, width: '10', height: 10 }, data),
    TypeError,
  );
  await assert.rejects(
    () => createParticlesGPU({ getContext() {}, width: -1, height: 10 }, data),
    RangeError,
  );
  await assert.rejects(
    () => createParticlesGPU({ getContext() {}, width: 10.5, height: 10 }, data),
    RangeError,
  );
});

test('rejects invalid particle data', async () => {
  const { canvas } = createMockWebGPU();
  await assert.rejects(() => createParticlesGPU(canvas, [0, 0, 0, 0]), TypeError);
  await assert.rejects(() => createParticlesGPU(canvas, new Float32Array(0)), RangeError);
  await assert.rejects(() => createParticlesGPU(canvas, new Float32Array(6)), RangeError);
  await assert.rejects(
    () => createParticlesGPU(canvas, new Float32Array([0.1, Number.NaN, 0, 0])),
    RangeError,
  );
  await assert.rejects(
    () => createParticlesGPU(canvas, new Float32Array([0.1, 0.2, Infinity, 0])),
    RangeError,
  );
});

test('rejects when WebGPU support, context, adapter, or device is unavailable', async () => {
  const data = new Float32Array([0.1, 0.2, 0.01, -0.02]);

  await withMockGPU(undefined, async () => {
    const { canvas } = createMockWebGPU();
    await assert.rejects(() => createParticlesGPU(canvas, data), /WebGPU is unavailable/);
  });

  {
    const { gpu, canvas } = createMockWebGPU({ nullContext: true });
    await withMockGPU(gpu, async () => {
      await assert.rejects(() => createParticlesGPU(canvas, data), /WebGPU context is unavailable/);
    });
  }

  {
    const { gpu, canvas } = createMockWebGPU({ nullAdapter: true });
    await withMockGPU(gpu, async () => {
      await assert.rejects(() => createParticlesGPU(canvas, data), /WebGPU adapter is unavailable/);
    });
  }

  {
    const { gpu, canvas } = createMockWebGPU({ nullDevice: true });
    await withMockGPU(gpu, async () => {
      await assert.rejects(() => createParticlesGPU(canvas, data), /WebGPU device is unavailable/);
    });
  }
});

test('validates device buffer and compute size limits and cleans up on failure', async () => {
  const twoParticles = new Float32Array(8);
  const manyParticles = new Float32Array(128 * 4);

  {
    const { gpu, canvas, devices } = createMockWebGPU({ limits: { maxBufferSize: 16 } });
    await withMockGPU(gpu, async () => {
      await assert.rejects(() => createParticlesGPU(canvas, twoParticles), RangeError);
    });
    assert.equal(devices[0].destroyed, true);
  }

  {
    const { gpu, canvas, devices } = createMockWebGPU({
      limits: { maxStorageBufferBindingSize: 16 },
    });
    await withMockGPU(gpu, async () => {
      await assert.rejects(() => createParticlesGPU(canvas, twoParticles), RangeError);
    });
    assert.equal(devices[0].destroyed, true);
  }

  {
    const { gpu, canvas, devices } = createMockWebGPU({
      limits: { maxComputeWorkgroupsPerDimension: 1 },
    });
    await withMockGPU(gpu, async () => {
      await assert.rejects(() => createParticlesGPU(canvas, manyParticles), RangeError);
    });
    assert.equal(devices[0].destroyed, true);
  }

  {
    const { gpu, canvas, devices } = createMockWebGPU({
      limits: { maxComputeWorkgroupSizeX: 32 },
    });
    await withMockGPU(gpu, async () => {
      await assert.rejects(() => createParticlesGPU(canvas, twoParticles), RangeError);
    });
    assert.equal(devices[0].destroyed, true);
  }
});

test('destroys partially created buffers and device if pipeline creation fails', async () => {
  const data = new Float32Array([0.5, 0.5, 0.1, 0.2]);
  const { gpu, canvas, contextState, devices } = createMockWebGPU({ failRenderPipeline: true });

  await withMockGPU(gpu, async () => {
    await assert.rejects(() => createParticlesGPU(canvas, data), /render pipeline failed/);
  });

  assert.equal(devices.length, 1);
  assert.equal(devices[0].destroyed, true);
  assert.equal(devices[0].buffers.length, 2);
  assert.ok(devices[0].buffers.every((b) => b.destroyed));
  assert.equal(contextState.unconfigureCount, 1);
});

test('step submits compute + render in one submit with no readback, and read cleans up staging buffer', async () => {
  const data = new Float32Array([0.25, 0.75, 0.1, -0.2, 0.5, 0.5, -0.1, 0.3]);
  const { gpu, canvas, devices } = createMockWebGPU();

  await withMockGPU(gpu, async () => {
    const sim = await createParticlesGPU(canvas, data);
    assert.equal(sim.lost, false);

    assert.throws(() => sim.step('0.016'), TypeError);
    assert.throws(() => sim.step(Number.NaN), RangeError);
    assert.throws(() => sim.step(-0.01), RangeError);

    sim.step(0.016);
    assert.equal(devices[0].submits.length, 1);
    const ops = devices[0].submits[0][0].ops;
    assert.deepEqual(
      ops.map((o) => o.type),
      ['compute', 'render'],
    );
    assert.ok(
      devices[0].buffers.every((b) => (b.usage & BUFFER_USAGE_MAP_READ) === 0),
      'step must not allocate a MAP_READ buffer',
    );

    const out = await sim.read();
    assert.ok(out instanceof Float32Array);
    assert.deepEqual(Array.from(out), Array.from(data));
    const staging = devices[0].buffers.filter((b) => (b.usage & BUFFER_USAGE_MAP_READ) !== 0);
    assert.equal(staging.length, 1);
    assert.equal(staging[0].unmappedCount, 1);
    assert.equal(staging[0].destroyed, true);

    sim.dispose();
  });
});

test('guards lost, destroyDevice, restore, and dispose lifecycles', async () => {
  const data = new Float32Array([0.1, 0.2, 0.3, 0.4]);
  let failRestoreOnce = false;
  const { gpu, canvas, contextState, devices } = createMockWebGPU({
    nullAdapter: () => failRestoreOnce,
  });

  await withMockGPU(gpu, async () => {
    const sim = await createParticlesGPU(canvas, data);
    assert.equal(sim.lost, false);

    // Simulate device destruction for test.
    sim.destroyDevice();
    assert.equal(sim.lost, true);
    assert.equal(devices[0].destroyed, true);
    assert.ok(devices[0].buffers.every((b) => b.destroyed));

    const submitsBefore = devices[0].submits.length;
    sim.step(0.016);
    assert.equal(devices[0].submits.length, submitsBefore);
    await assert.rejects(() => sim.read(), /WebGPU device is lost/);

    // Failed restore keeps lost = true.
    failRestoreOnce = true;
    await assert.rejects(() => sim.restore(), /WebGPU adapter is unavailable/);
    assert.equal(sim.lost, true);

    // Successful restore recovers and ignores stale lost events.
    failRestoreOnce = false;
    await sim.restore();
    assert.equal(sim.lost, false);
    assert.equal(devices.length, 2);

    // Flush microtasks to verify stale device[0].lost does not mark restored device lost.
    await Promise.resolve();
    assert.equal(sim.lost, false);

    sim.step(0.016);
    assert.equal(devices[1].submits.length, 1);

    // External device.lost marks lost = true.
    devices[1].triggerLost('unknown');
    await Promise.resolve();
    assert.equal(sim.lost, true);
    await assert.rejects(() => sim.read(), /WebGPU device is lost/);

    // Permanent dispose guards everything and is idempotent.
    sim.dispose();
    sim.dispose();
    assert.equal(devices[1].destroyed, true);
    assert.ok(devices[1].buffers.every((b) => b.destroyed));
    assert.ok(contextState.unconfigureCount >= 2);
    assert.throws(() => sim.step(0.016), /disposed/);
    await assert.rejects(() => sim.read(), /disposed/);
    await assert.rejects(() => sim.restore(), /disposed/);
  });
});
