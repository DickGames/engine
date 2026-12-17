const FLOATS_PER_SPRITE = 9;
const BYTES_PER_SPRITE = FLOATS_PER_SPRITE * Float32Array.BYTES_PER_ELEMENT;
const INITIAL_CAPACITY = 64;
const UNIFORM_BUFFER_SIZE = 16;

const SHADER_SOURCE = `
struct Uniforms {
  viewport: vec2<f32>,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(0) @binding(1) var atlasSampler: sampler;
@group(0) @binding(2) var atlasTexture: texture_2d<f32>;

struct VertexInput {
  @builtin(vertex_index) vertexIndex: u32,
  @location(0) rect: vec4<f32>,
  @location(1) uv: vec4<f32>,
  @location(2) opacity: f32,
};

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) opacity: f32,
};

@vertex
fn vsMain(input: VertexInput) -> VertexOutput {
  let corner = vec2<f32>(
    f32(input.vertexIndex & 1u),
    f32((input.vertexIndex >> 1u) & 1u),
  );
  let pos = input.rect.xy + corner * input.rect.zw;
  let ndc = vec2<f32>(
    (pos.x / uniforms.viewport.x) * 2.0 - 1.0,
    1.0 - (pos.y / uniforms.viewport.y) * 2.0,
  );

  var output: VertexOutput;
  output.position = vec4<f32>(ndc, 0.0, 1.0);
  output.uv = input.uv.xy + corner * input.uv.zw;
  output.opacity = clamp(input.opacity, 0.0, 1.0);
  return output;
}

@fragment
fn fsMain(input: VertexOutput) -> @location(0) vec4<f32> {
  return textureSample(atlasTexture, atlasSampler, input.uv) * input.opacity;
}
`;

function validateCanvas(canvas) {
  if (!canvas || typeof canvas !== 'object' || typeof canvas.getContext !== 'function') {
    throw new TypeError('canvas must be an HTMLCanvasElement');
  }
  if (typeof canvas.width !== 'number' || typeof canvas.height !== 'number') {
    throw new TypeError('canvas must have numeric width and height');
  }
  if (!Number.isInteger(canvas.width) || canvas.width < 0 || !Number.isInteger(canvas.height) || canvas.height < 0) {
    throw new RangeError('canvas width and height must be non-negative integers');
  }
}

function validateAtlas(atlas) {
  if (!atlas || typeof atlas !== 'object') {
    throw new TypeError('atlas must be an HTMLCanvasElement');
  }
  if (typeof atlas.width !== 'number' || typeof atlas.height !== 'number') {
    throw new TypeError('atlas must have numeric width and height');
  }
  if (!Number.isInteger(atlas.width) || atlas.width <= 0 || !Number.isInteger(atlas.height) || atlas.height <= 0) {
    throw new RangeError('atlas width and height must be positive integers');
  }
}

function validateCommands(commands) {
  if (!commands || typeof commands !== 'object') {
    throw new TypeError('commands must be an object with { data, count }');
  }
  const { data, count } = commands;
  if (!(data instanceof Float32Array)) {
    throw new TypeError('commands.data must be a Float32Array');
  }
  if (typeof count !== 'number') {
    throw new TypeError('commands.count must be a number');
  }
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('commands.count must be a non-negative integer');
  }
  if (data.length < count * FLOATS_PER_SPRITE) {
    throw new RangeError(`commands.data length (${data.length}) is smaller than count * ${FLOATS_PER_SPRITE} (${count * FLOATS_PER_SPRITE})`);
  }
}

export async function createWebGPU(canvas, atlas) {
  validateCanvas(canvas);
  validateAtlas(atlas);

  const gpu = globalThis.navigator?.gpu;
  if (!gpu || typeof gpu.requestAdapter !== 'function') {
    throw new Error('WebGPU is unavailable');
  }

  const context = canvas.getContext('webgpu');
  if (!context) {
    throw new Error('WebGPU context is unavailable');
  }

  const BUFFER_USAGE_COPY_DST = globalThis.GPUBufferUsage?.COPY_DST ?? 0x0008;
  const BUFFER_USAGE_VERTEX = globalThis.GPUBufferUsage?.VERTEX ?? 0x0020;
  const BUFFER_USAGE_UNIFORM = globalThis.GPUBufferUsage?.UNIFORM ?? 0x0040;
  const TEXTURE_USAGE_COPY_DST = globalThis.GPUTextureUsage?.COPY_DST ?? 0x02;
  const TEXTURE_USAGE_TEXTURE_BINDING = globalThis.GPUTextureUsage?.TEXTURE_BINDING ?? 0x04;
  const TEXTURE_USAGE_RENDER_ATTACHMENT = globalThis.GPUTextureUsage?.RENDER_ATTACHMENT ?? 0x10;

  let device = null;
  let contextConfigured = false;
  let uniformBuffer = null;
  let instanceBuffer = null;
  let atlasTexture = null;
  let pipeline = null;
  let bindGroup = null;
  let instanceCapacity = 0;
  let viewportWidth = 0;
  let viewportHeight = 0;
  let disposed = false;
  let deviceLost = false;
  const viewportData = new Float32Array(4);

  const cleanup = () => {
    if (instanceBuffer) {
      instanceBuffer.destroy();
      instanceBuffer = null;
    }
    if (uniformBuffer) {
      uniformBuffer.destroy();
      uniformBuffer = null;
    }
    if (atlasTexture) {
      atlasTexture.destroy();
      atlasTexture = null;
    }
    if (contextConfigured && typeof context.unconfigure === 'function') {
      context.unconfigure();
      contextConfigured = false;
    }
    if (device && typeof device.destroy === 'function') {
      device.destroy();
      device = null;
    }
    pipeline = null;
    bindGroup = null;
    instanceCapacity = 0;
    viewportWidth = 0;
    viewportHeight = 0;
  };

  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) {
      throw new Error('WebGPU adapter is unavailable');
    }

    device = await adapter.requestDevice();
    if (!device) {
      throw new Error('WebGPU device is unavailable');
    }

    if (device.lost && typeof device.lost.then === 'function') {
      device.lost.then(
        () => {
          deviceLost = true;
        },
        () => {
          deviceLost = true;
        },
      );
    }

    const format = gpu.getPreferredCanvasFormat();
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

    atlasTexture = device.createTexture({
      size: [atlas.width, atlas.height, 1],
      format: 'rgba8unorm',
      usage: TEXTURE_USAGE_TEXTURE_BINDING | TEXTURE_USAGE_COPY_DST | TEXTURE_USAGE_RENDER_ATTACHMENT,
    });

    device.queue.copyExternalImageToTexture(
      { source: atlas, flipY: false },
      { texture: atlasTexture, premultipliedAlpha: true },
      [atlas.width, atlas.height],
    );

    const sampler = device.createSampler({
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    const shaderModule = device.createShaderModule({
      code: SHADER_SOURCE,
    });

    pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module: shaderModule,
        entryPoint: 'vsMain',
        buffers: [
          {
            arrayStride: BYTES_PER_SPRITE,
            stepMode: 'instance',
            attributes: [
              { shaderLocation: 0, offset: 0, format: 'float32x4' },
              { shaderLocation: 1, offset: 16, format: 'float32x4' },
              { shaderLocation: 2, offset: 32, format: 'float32' },
            ],
          },
        ],
      },
      fragment: {
        module: shaderModule,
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

    bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: sampler },
        { binding: 2, resource: atlasTexture.createView() },
      ],
    });
  } catch (error) {
    cleanup();
    throw error;
  }

  function draw(commands) {
    if (disposed) {
      throw new Error('WebGPU backend has been disposed');
    }
    validateCommands(commands);

    if (deviceLost) {
      return;
    }

    const width = canvas.width;
    const height = canvas.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0) {
      throw new RangeError('canvas width and height must be non-negative integers');
    }
    if (width === 0 || height === 0) {
      return;
    }

    if (width !== viewportWidth || height !== viewportHeight) {
      viewportWidth = width;
      viewportHeight = height;
      viewportData[0] = width;
      viewportData[1] = height;
      device.queue.writeBuffer(uniformBuffer, 0, viewportData.buffer, viewportData.byteOffset, 8);
    }

    const { data, count } = commands;
    if (count > 0) {
      if (count > instanceCapacity) {
        let nextCapacity = instanceCapacity > 0 ? instanceCapacity : INITIAL_CAPACITY;
        while (nextCapacity < count) {
          nextCapacity *= 2;
        }
        const nextBuffer = device.createBuffer({
          size: nextCapacity * BYTES_PER_SPRITE,
          usage: BUFFER_USAGE_VERTEX | BUFFER_USAGE_COPY_DST,
        });
        if (instanceBuffer) {
          instanceBuffer.destroy();
        }
        instanceBuffer = nextBuffer;
        instanceCapacity = nextCapacity;
      }

      device.queue.writeBuffer(
        instanceBuffer,
        0,
        data.buffer,
        data.byteOffset,
        count * BYTES_PER_SPRITE,
      );
    }

    const targetTexture = context.getCurrentTexture();
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: targetTexture.createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
        },
      ],
    });

    if (count > 0) {
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.setVertexBuffer(0, instanceBuffer);
      pass.draw(4, count, 0, 0);
    }

    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    cleanup();
  }

  return { draw, dispose };
}
