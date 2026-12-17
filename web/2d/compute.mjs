const FLOATS_PER_PARTICLE = 4;
const BYTES_PER_PARTICLE = FLOATS_PER_PARTICLE * Float32Array.BYTES_PER_ELEMENT;
const UNIFORM_BUFFER_SIZE = 16;
const WORKGROUP_SIZE = 64;
const QUAD_PIXELS = 4.0;

const COMPUTE_WGSL = `
struct Params {
  dt: f32,
  count: u32,
  halfSizeX: f32,
  halfSizeY: f32,
};

struct Particle {
  pos: vec2<f32>,
  vel: vec2<f32>,
};

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read_write> particles: array<Particle>;

@compute @workgroup_size(${WORKGROUP_SIZE})
fn csMain(@builtin(global_invocation_id) gid: vec3<u32>) {
  let idx = gid.x;
  if (idx >= params.count) {
    return;
  }
  var p = particles[idx];
  p.pos = fract(p.pos + p.vel * params.dt);
  particles[idx] = p;
}
`;

const RENDER_WGSL = `
struct Params {
  dt: f32,
  count: u32,
  halfSizeX: f32,
  halfSizeY: f32,
};

@group(0) @binding(0) var<uniform> params: Params;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) color: vec4<f32>,
};

@vertex
fn vsMain(
  @builtin(vertex_index) vertexIndex: u32,
  @location(0) pos: vec2<f32>,
  @location(1) vel: vec2<f32>,
) -> VertexOutput {
  let corner = vec2<f32>(
    f32(vertexIndex & 1u) * 2.0 - 1.0,
    f32((vertexIndex >> 1u) & 1u) * 2.0 - 1.0,
  );
  let center = vec2<f32>(pos.x * 2.0 - 1.0, 1.0 - pos.y * 2.0);
  let ndc = center + corner * vec2<f32>(params.halfSizeX, params.halfSizeY);
  let speed = clamp(length(vel), 0.0, 1.0);

  var out: VertexOutput;
  out.position = vec4<f32>(ndc, 0.0, 1.0);
  out.color = vec4<f32>(0.8 + 0.2 * speed, 0.92, 1.0, 1.0);
  return out;
}

@fragment
fn fsMain(input: VertexOutput) -> @location(0) vec4<f32> {
  return input.color;
}
`;

function validateCanvas(canvas) {
  if (!canvas || typeof canvas !== 'object' || typeof canvas.getContext !== 'function') {
    throw new TypeError('canvas must be an HTMLCanvasElement');
  }
  if (typeof canvas.width !== 'number' || typeof canvas.height !== 'number') {
    throw new TypeError('canvas must have numeric width and height');
  }
  if (
    !Number.isInteger(canvas.width) ||
    canvas.width < 0 ||
    !Number.isInteger(canvas.height) ||
    canvas.height < 0
  ) {
    throw new RangeError('canvas width and height must be non-negative integers');
  }
}

function validateData(data) {
  if (!(data instanceof Float32Array)) {
    throw new TypeError('data must be a Float32Array');
  }
  if (data.length === 0 || data.length % FLOATS_PER_PARTICLE !== 0) {
    throw new RangeError('data length must be a positive multiple of 4');
  }
  for (let i = 0; i < data.length; i += 1) {
    if (!Number.isFinite(data[i])) {
      throw new RangeError('data must contain only finite numbers');
    }
  }
}

function validateDt(dt) {
  if (typeof dt !== 'number') {
    throw new TypeError('dt must be a number');
  }
  if (!Number.isFinite(dt) || dt < 0) {
    throw new RangeError('dt must be a finite non-negative number');
  }
}

function validateLimits(limits, byteLength, workgroupsX) {
  if (!limits || typeof limits !== 'object') {
    return;
  }
  if (Number.isFinite(limits.maxBufferSize) && byteLength > limits.maxBufferSize) {
    throw new RangeError(
      `Particle buffer size (${byteLength}) exceeds maxBufferSize (${limits.maxBufferSize})`,
    );
  }
  if (
    Number.isFinite(limits.maxStorageBufferBindingSize) &&
    byteLength > limits.maxStorageBufferBindingSize
  ) {
    throw new RangeError(
      `Particle buffer size (${byteLength}) exceeds maxStorageBufferBindingSize (${limits.maxStorageBufferBindingSize})`,
    );
  }
  if (
    Number.isFinite(limits.maxComputeWorkgroupSizeX) &&
    WORKGROUP_SIZE > limits.maxComputeWorkgroupSizeX
  ) {
    throw new RangeError(
      `Workgroup size (${WORKGROUP_SIZE}) exceeds maxComputeWorkgroupSizeX (${limits.maxComputeWorkgroupSizeX})`,
    );
  }
  if (
    Number.isFinite(limits.maxComputeInvocationsPerWorkgroup) &&
    WORKGROUP_SIZE > limits.maxComputeInvocationsPerWorkgroup
  ) {
    throw new RangeError(
      `Workgroup size (${WORKGROUP_SIZE}) exceeds maxComputeInvocationsPerWorkgroup (${limits.maxComputeInvocationsPerWorkgroup})`,
    );
  }
  if (
    Number.isFinite(limits.maxComputeWorkgroupsPerDimension) &&
    workgroupsX > limits.maxComputeWorkgroupsPerDimension
  ) {
    throw new RangeError(
      `Workgroup count (${workgroupsX}) exceeds maxComputeWorkgroupsPerDimension (${limits.maxComputeWorkgroupsPerDimension})`,
    );
  }
}

export async function createParticlesGPU(canvas, data) {
  validateCanvas(canvas);
  validateData(data);

  const count = data.length / FLOATS_PER_PARTICLE;
  const byteLength = count * BYTES_PER_PARTICLE;
  const workgroupsX = Math.ceil(count / WORKGROUP_SIZE);
  const snapshot = new Float32Array(data);

  const BUFFER_USAGE_MAP_READ = globalThis.GPUBufferUsage?.MAP_READ ?? 0x0001;
  const BUFFER_USAGE_COPY_SRC = globalThis.GPUBufferUsage?.COPY_SRC ?? 0x0004;
  const BUFFER_USAGE_COPY_DST = globalThis.GPUBufferUsage?.COPY_DST ?? 0x0008;
  const BUFFER_USAGE_VERTEX = globalThis.GPUBufferUsage?.VERTEX ?? 0x0020;
  const BUFFER_USAGE_UNIFORM = globalThis.GPUBufferUsage?.UNIFORM ?? 0x0040;
  const BUFFER_USAGE_STORAGE = globalThis.GPUBufferUsage?.STORAGE ?? 0x0080;
  const TEXTURE_USAGE_RENDER_ATTACHMENT = globalThis.GPUTextureUsage?.RENDER_ATTACHMENT ?? 0x10;
  const MAP_MODE_READ = globalThis.GPUMapMode?.READ ?? 0x0001;

  const uniformData = new ArrayBuffer(UNIFORM_BUFFER_SIZE);
  const uniformF32 = new Float32Array(uniformData);
  const uniformU32 = new Uint32Array(uniformData);

  let context = null;
  let contextConfigured = false;
  let device = null;
  let particleBuffer = null;
  let uniformBuffer = null;
  let computePipeline = null;
  let renderPipeline = null;
  let computeBindGroup = null;
  let renderBindGroup = null;
  let disposed = false;
  let lost = false;
  let generation = 0;
  let restoring = null;

  function cleanupResources() {
    if (particleBuffer) {
      try {
        particleBuffer.destroy();
      } catch {
        // Ignore cleanup errors on lost devices.
      }
      particleBuffer = null;
    }
    if (uniformBuffer) {
      try {
        uniformBuffer.destroy();
      } catch {
        // Ignore cleanup errors on lost devices.
      }
      uniformBuffer = null;
    }
    if (context && contextConfigured && typeof context.unconfigure === 'function') {
      try {
        context.unconfigure();
      } catch {
        // Ignore unconfigure errors on lost devices.
      }
      contextConfigured = false;
    }
    if (device && typeof device.destroy === 'function') {
      try {
        device.destroy();
      } catch {
        // Ignore destroy errors on already-destroyed devices.
      }
    }
    device = null;
    computePipeline = null;
    renderPipeline = null;
    computeBindGroup = null;
    renderBindGroup = null;
  }

  async function initGPU() {
    const gpu = globalThis.navigator?.gpu;
    if (!gpu || typeof gpu.requestAdapter !== 'function') {
      throw new Error('WebGPU is unavailable');
    }

    const nextContext = context ?? canvas.getContext('webgpu');
    if (!nextContext) {
      throw new Error('WebGPU context is unavailable');
    }
    context = nextContext;

    const gen = ++generation;
    let nextDevice = null;

    try {
      const adapter = await gpu.requestAdapter();
      if (disposed) {
        throw new Error('Particles GPU backend has been disposed');
      }
      if (!adapter || typeof adapter.requestDevice !== 'function') {
        throw new Error('WebGPU adapter is unavailable');
      }

      nextDevice = await adapter.requestDevice();
      if (disposed) {
        if (nextDevice && typeof nextDevice.destroy === 'function') {
          nextDevice.destroy();
        }
        throw new Error('Particles GPU backend has been disposed');
      }
      if (!nextDevice) {
        throw new Error('WebGPU device is unavailable');
      }

      device = nextDevice;
      validateLimits(device.limits, byteLength, workgroupsX);

      if (device.lost && typeof device.lost.then === 'function') {
        device.lost.then(
          () => {
            if (generation === gen) {
              lost = true;
            }
          },
          () => {
            if (generation === gen) {
              lost = true;
            }
          },
        );
      }

      const format =
        typeof gpu.getPreferredCanvasFormat === 'function'
          ? gpu.getPreferredCanvasFormat()
          : 'bgra8unorm';
      context.configure({
        device,
        format,
        alphaMode: 'premultiplied',
        usage: TEXTURE_USAGE_RENDER_ATTACHMENT,
      });
      contextConfigured = true;

      uniformBuffer = device.createBuffer({
        size: UNIFORM_BUFFER_SIZE,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      particleBuffer = device.createBuffer({
        size: byteLength,
        usage:
          BUFFER_USAGE_STORAGE |
          BUFFER_USAGE_VERTEX |
          BUFFER_USAGE_COPY_SRC |
          BUFFER_USAGE_COPY_DST,
      });

      device.queue.writeBuffer(
        particleBuffer,
        0,
        snapshot.buffer,
        snapshot.byteOffset,
        snapshot.byteLength,
      );

      const computeModule = device.createShaderModule({ code: COMPUTE_WGSL });
      const renderModule = device.createShaderModule({ code: RENDER_WGSL });

      computePipeline = device.createComputePipeline({
        layout: 'auto',
        compute: {
          module: computeModule,
          entryPoint: 'csMain',
        },
      });

      renderPipeline = device.createRenderPipeline({
        layout: 'auto',
        vertex: {
          module: renderModule,
          entryPoint: 'vsMain',
          buffers: [
            {
              arrayStride: BYTES_PER_PARTICLE,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x2' },
                { shaderLocation: 1, offset: 8, format: 'float32x2' },
              ],
            },
          ],
        },
        fragment: {
          module: renderModule,
          entryPoint: 'fsMain',
          targets: [
            {
              format,
              blend: {
                color: {
                  operation: 'add',
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
                },
                alpha: {
                  operation: 'add',
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
                },
              },
            },
          ],
        },
        primitive: {
          topology: 'triangle-strip',
          cullMode: 'none',
        },
      });

      computeBindGroup = device.createBindGroup({
        layout: computePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: { buffer: particleBuffer } },
        ],
      });

      renderBindGroup = device.createBindGroup({
        layout: renderPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });

      lost = false;
    } catch (error) {
      cleanupResources();
      lost = true;
      throw error;
    }
  }

  await initGPU();

  function step(dt) {
    if (disposed) {
      throw new Error('Particles GPU backend has been disposed');
    }
    validateDt(dt);
    validateCanvas(canvas);
    if (lost || !device || !particleBuffer || !uniformBuffer) {
      return;
    }

    const width = canvas.width;
    const height = canvas.height;
    uniformF32[0] = dt;
    uniformU32[1] = count;
    uniformF32[2] = width > 0 ? QUAD_PIXELS / width : 0;
    uniformF32[3] = height > 0 ? QUAD_PIXELS / height : 0;

    device.queue.writeBuffer(uniformBuffer, 0, uniformData, 0, UNIFORM_BUFFER_SIZE);

    const encoder = device.createCommandEncoder();

    const computePass = encoder.beginComputePass();
    computePass.setPipeline(computePipeline);
    computePass.setBindGroup(0, computeBindGroup);
    computePass.dispatchWorkgroups(workgroupsX);
    computePass.end();

    if (width > 0 && height > 0) {
      const targetTexture = context.getCurrentTexture();
      const renderPass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: targetTexture.createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
          },
        ],
      });
      renderPass.setPipeline(renderPipeline);
      renderPass.setBindGroup(0, renderBindGroup);
      renderPass.setVertexBuffer(0, particleBuffer);
      renderPass.draw(4, count, 0, 0);
      renderPass.end();
    }

    device.queue.submit([encoder.finish()]);
  }

  async function read() {
    if (disposed) {
      throw new Error('Particles GPU backend has been disposed');
    }
    if (lost || !device || !particleBuffer) {
      throw new Error('WebGPU device is lost');
    }

    const currentGen = generation;
    const currentDevice = device;
    const readBuffer = currentDevice.createBuffer({
      size: byteLength,
      usage: BUFFER_USAGE_COPY_DST | BUFFER_USAGE_MAP_READ,
    });
    let mapped = false;

    try {
      const encoder = currentDevice.createCommandEncoder();
      encoder.copyBufferToBuffer(particleBuffer, 0, readBuffer, 0, byteLength);
      currentDevice.queue.submit([encoder.finish()]);
      await readBuffer.mapAsync(MAP_MODE_READ);
      mapped = true;

      if (disposed) {
        throw new Error('Particles GPU backend has been disposed');
      }
      if (lost || generation !== currentGen) {
        throw new Error('WebGPU device is lost');
      }

      const out = new Float32Array(readBuffer.getMappedRange().slice(0));
      snapshot.set(out);
      return out;
    } finally {
      if (mapped) {
        try {
          readBuffer.unmap();
        } catch {
          // Ignore unmap errors if device was lost/destroyed.
        }
      }
      try {
        readBuffer.destroy();
      } catch {
        // Ignore destroy errors if device was lost/destroyed.
      }
    }
  }

  async function restore() {
    if (disposed) {
      throw new Error('Particles GPU backend has been disposed');
    }
    if (restoring) {
      return restoring;
    }
    restoring = (async () => {
      cleanupResources();
      await initGPU();
    })();
    try {
      await restoring;
    } finally {
      restoring = null;
    }
  }

  function destroyDevice() {
    if (disposed) {
      return;
    }
    lost = true;
    cleanupResources();
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    generation += 1;
    cleanupResources();
  }

  return {
    step,
    read,
    get lost() {
      return lost;
    },
    dispose,
    restore,
    destroyDevice,
  };
}
