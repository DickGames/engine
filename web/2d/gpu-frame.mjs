const FLOATS_PER_INSTANCE = 16;
const BYTES_PER_INSTANCE = FLOATS_PER_INSTANCE * Float32Array.BYTES_PER_ELEMENT;
const INITIAL_CAPACITY = 64;
const UNIFORM_BUFFER_SIZE = 16;

const SHADER_SOURCE = `
struct Uniforms {
  viewport: vec2<f32>,
};

@group(0) @binding(0) var<uniform> uniforms: Uniforms;
@group(1) @binding(0) var atlasSampler: sampler;
@group(2) @binding(0) var atlasTexture: texture_2d<f32>;

struct VertexInput {
  @builtin(vertex_index) vertexIndex: u32,
  @location(0) rect: vec4<f32>,
  @location(1) uv: vec4<f32>,
  @location(2) transform: vec4<f32>,
  @location(3) tint: vec4<f32>,
};

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
  @location(1) color: vec4<f32>,
};

@vertex
fn vsMain(input: VertexInput) -> VertexOutput {
  let corner = vec2<f32>(
    f32(input.vertexIndex & 1u),
    f32((input.vertexIndex >> 1u) & 1u),
  );
  let size = input.rect.zw;
  let pivot = input.transform.yz;
  let pivotPos = input.rect.xy + pivot * size;
  let local = (corner - pivot) * size;
  let angle = input.transform.w;
  let c = cos(angle);
  let s = sin(angle);
  let rotated = vec2<f32>(
    local.x * c - local.y * s,
    local.x * s + local.y * c,
  );
  let pos = pivotPos + rotated;
  let ndc = vec2<f32>(
    (pos.x / uniforms.viewport.x) * 2.0 - 1.0,
    1.0 - (pos.y / uniforms.viewport.y) * 2.0,
  );
  let opacity = clamp(input.transform.x, 0.0, 1.0);
  let rgb = clamp(input.tint.xyz, vec3<f32>(0.0), vec3<f32>(1.0));

  var output: VertexOutput;
  output.position = vec4<f32>(ndc, 0.0, 1.0);
  output.uv = input.uv.xy + corner * input.uv.zw;
  output.color = vec4<f32>(rgb * opacity, opacity);
  return output;
}

@fragment
fn fsMain(input: VertexOutput) -> @location(0) vec4<f32> {
  return textureSample(atlasTexture, atlasSampler, input.uv) * input.color;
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

function validateAtlas(atlas, label = 'atlas') {
  if (!atlas || typeof atlas !== 'object') {
    throw new TypeError(`${label} must be an HTMLCanvasElement`);
  }
  if (typeof atlas.width !== 'number' || typeof atlas.height !== 'number') {
    throw new TypeError(`${label} must have numeric width and height`);
  }
  if (!Number.isInteger(atlas.width) || atlas.width <= 0 || !Number.isInteger(atlas.height) || atlas.height <= 0) {
    throw new RangeError(`${label} width and height must be positive integers`);
  }
}

function validatePages(pages) {
  if (!Array.isArray(pages)) {
    throw new TypeError('pages must be a non-empty array of HTMLCanvasElements');
  }
  if (pages.length === 0) {
    throw new RangeError('pages must be a non-empty array');
  }
  for (let i = 0; i < pages.length; i++) {
    validateAtlas(pages[i], `pages[${i}]`);
  }
}

function validatePageIndex(page, pageCount) {
  if (typeof page !== 'number') {
    throw new TypeError('page must be a non-negative integer');
  }
  if (!Number.isInteger(page) || page < 0 || page >= pageCount) {
    throw new RangeError(`page index (${page}) must be an integer in [0, ${pageCount - 1}]`);
  }
}

function validateClip(clip, index) {
  if (clip === null) {
    return;
  }
  if (!Array.isArray(clip) || clip.length !== 4) {
    throw new TypeError(`batches[${index}].clip must be null or [x, y, w, h]`);
  }
  for (let i = 0; i < 4; i++) {
    if (typeof clip[i] !== 'number' || !Number.isInteger(clip[i])) {
      throw new RangeError(`batches[${index}].clip[${i}] must be an integer`);
    }
  }
  if (clip[2] < 0 || clip[3] < 0) {
    throw new RangeError(`batches[${index}].clip width and height must be non-negative`);
  }
}

function validateFrame(frame, pageCount) {
  if (!frame || typeof frame !== 'object') {
    throw new TypeError('frame must be an object');
  }
  if (frame.version !== 1) {
    throw new RangeError(`Unsupported frame.version (${frame.version}); expected 1`);
  }
  const { data, count, batches } = frame;
  if (!(data instanceof Float32Array)) {
    throw new TypeError('frame.data must be a Float32Array');
  }
  if (typeof count !== 'number') {
    throw new TypeError('frame.count must be a number');
  }
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError('frame.count must be a non-negative integer');
  }
  if (data.length < count * FLOATS_PER_INSTANCE) {
    throw new RangeError(
      `frame.data length (${data.length}) is smaller than count * ${FLOATS_PER_INSTANCE} (${count * FLOATS_PER_INSTANCE})`,
    );
  }
  if (!Array.isArray(batches)) {
    throw new TypeError('frame.batches must be an array');
  }

  let expectedStart = 0;
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    if (!batch || typeof batch !== 'object') {
      throw new TypeError(`frame.batches[${i}] must be an object`);
    }
    if (typeof batch.start !== 'number' || !Number.isInteger(batch.start)) {
      throw new TypeError(`frame.batches[${i}].start must be an integer`);
    }
    if (typeof batch.count !== 'number' || !Number.isInteger(batch.count)) {
      throw new TypeError(`frame.batches[${i}].count must be an integer`);
    }
    if (batch.count <= 0) {
      throw new RangeError(`frame.batches[${i}].count (${batch.count}) must be positive`);
    }
    if (batch.start !== expectedStart) {
      throw new RangeError(
        `frame.batches[${i}].start (${batch.start}) does not match expected contiguous start (${expectedStart})`,
      );
    }
    expectedStart += batch.count;
    if (expectedStart > count) {
      throw new RangeError(`frame.batches[${i}] exceeds frame.count (${count})`);
    }
    validatePageIndex(batch.page, pageCount);
    if (batch.filter !== 'nearest' && batch.filter !== 'linear') {
      throw new RangeError(`frame.batches[${i}].filter must be 'nearest' or 'linear'`);
    }
    validateClip(batch.clip, i);
  }

  if (expectedStart !== count) {
    throw new RangeError(`frame.batches covers ${expectedStart} instances, expected ${count}`);
  }
}

export async function createGPUFrame(canvas, pages) {
  validateCanvas(canvas);
  validatePages(pages);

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

  const pageSources = pages.slice();
  const viewportData = new Float32Array(4);

  let device = null;
  let contextConfigured = false;
  let uniformBuffer = null;
  let instanceBuffer = null;
  let pipeline = null;
  let uniformBindGroup = null;
  let samplerBindGroups = null;
  let pageTextures = [];
  let pageBindGroups = [];
  let instanceCapacity = 0;
  let viewportWidth = 0;
  let viewportHeight = 0;
  let disposed = false;
  let deviceLost = false;
  let restorePromise = null;

  const cleanup = () => {
    if (instanceBuffer) {
      instanceBuffer.destroy();
      instanceBuffer = null;
    }
    if (uniformBuffer) {
      uniformBuffer.destroy();
      uniformBuffer = null;
    }
    for (let i = 0; i < pageTextures.length; i++) {
      if (pageTextures[i]) {
        pageTextures[i].destroy();
      }
    }
    pageTextures = [];
    pageBindGroups = [];
    if (contextConfigured && typeof context.unconfigure === 'function') {
      context.unconfigure();
      contextConfigured = false;
    }
    const oldDevice = device;
    device = null;
    if (oldDevice && typeof oldDevice.destroy === 'function') {
      oldDevice.destroy();
    }
    pipeline = null;
    uniformBindGroup = null;
    samplerBindGroups = null;
    instanceCapacity = 0;
    viewportWidth = 0;
    viewportHeight = 0;
  };

  const createPageEntry = (activeDevice, activePipeline, atlas) => {
    const texture = activeDevice.createTexture({
      size: [atlas.width, atlas.height, 1],
      format: 'rgba8unorm',
      usage: TEXTURE_USAGE_TEXTURE_BINDING | TEXTURE_USAGE_COPY_DST | TEXTURE_USAGE_RENDER_ATTACHMENT,
    });
    activeDevice.queue.copyExternalImageToTexture(
      { source: atlas, flipY: false },
      { texture, premultipliedAlpha: true },
      [atlas.width, atlas.height],
    );
    const bindGroup = activeDevice.createBindGroup({
      layout: activePipeline.getBindGroupLayout(2),
      entries: [{ binding: 0, resource: texture.createView() }],
    });
    return { texture, bindGroup };
  };

  const initDevice = async () => {
    try {
      const adapter = await gpu.requestAdapter();
      if (!adapter) {
        throw new Error('WebGPU adapter is unavailable');
      }
      if (disposed) {
        throw new Error('WebGPU frame renderer has been disposed');
      }

      const newDevice = await adapter.requestDevice();
      if (!newDevice) {
        throw new Error('WebGPU device is unavailable');
      }
      if (disposed) {
        if (typeof newDevice.destroy === 'function') {
          newDevice.destroy();
        }
        throw new Error('WebGPU frame renderer has been disposed');
      }

      device = newDevice;
      if (newDevice.lost && typeof newDevice.lost.then === 'function') {
        newDevice.lost.then(
          () => {
            if (!disposed && device === newDevice) {
              deviceLost = true;
            }
          },
          () => {
            if (!disposed && device === newDevice) {
              deviceLost = true;
            }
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

      const nearestSampler = device.createSampler({
        magFilter: 'nearest',
        minFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      const linearSampler = device.createSampler({
        magFilter: 'linear',
        minFilter: 'linear',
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
              arrayStride: BYTES_PER_INSTANCE,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
                { shaderLocation: 2, offset: 32, format: 'float32x4' },
                { shaderLocation: 3, offset: 48, format: 'float32x4' },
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

      uniformBindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });

      const samplerLayout = pipeline.getBindGroupLayout(1);
      samplerBindGroups = {
        nearest: device.createBindGroup({
          layout: samplerLayout,
          entries: [{ binding: 0, resource: nearestSampler }],
        }),
        linear: device.createBindGroup({
          layout: samplerLayout,
          entries: [{ binding: 0, resource: linearSampler }],
        }),
      };

      pageTextures = new Array(pageSources.length);
      pageBindGroups = new Array(pageSources.length);
      for (let i = 0; i < pageSources.length; i++) {
        const entry = createPageEntry(device, pipeline, pageSources[i]);
        pageTextures[i] = entry.texture;
        pageBindGroups[i] = entry.bindGroup;
      }
    } catch (error) {
      cleanup();
      throw error;
    }
  };

  await initDevice();

  function draw(frame) {
    if (disposed) {
      throw new Error('WebGPU frame renderer has been disposed');
    }
    validateFrame(frame, pageSources.length);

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

    const { data, count, batches } = frame;
    if (count > 0) {
      if (count > instanceCapacity) {
        let nextCapacity = instanceCapacity > 0 ? instanceCapacity : INITIAL_CAPACITY;
        while (nextCapacity < count) {
          nextCapacity *= 2;
        }
        const nextBuffer = device.createBuffer({
          size: nextCapacity * BYTES_PER_INSTANCE,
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
        count * BYTES_PER_INSTANCE,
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
      let boundPipeline = false;
      let activeFilter = null;
      let activePage = -1;
      let scissorX = 0;
      let scissorY = 0;
      let scissorW = width;
      let scissorH = height;

      for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        let sx = 0;
        let sy = 0;
        let sw = width;
        let sh = height;

        if (batch.clip !== null) {
          const [cx, cy, cw, ch] = batch.clip;
          const x0 = Math.max(0, cx);
          const y0 = Math.max(0, cy);
          const x1 = Math.min(width, cx + cw);
          const y1 = Math.min(height, cy + ch);
          sw = x1 - x0;
          sh = y1 - y0;
          if (sw <= 0 || sh <= 0) {
            continue;
          }
          sx = x0;
          sy = y0;
        }

        if (!boundPipeline) {
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, uniformBindGroup);
          pass.setVertexBuffer(0, instanceBuffer);
          boundPipeline = true;
        }

        if (sx !== scissorX || sy !== scissorY || sw !== scissorW || sh !== scissorH) {
          pass.setScissorRect(sx, sy, sw, sh);
          scissorX = sx;
          scissorY = sy;
          scissorW = sw;
          scissorH = sh;
        }

        if (batch.filter !== activeFilter) {
          pass.setBindGroup(1, samplerBindGroups[batch.filter]);
          activeFilter = batch.filter;
        }

        if (batch.page !== activePage) {
          pass.setBindGroup(2, pageBindGroups[batch.page]);
          activePage = batch.page;
        }

        pass.draw(4, batch.count, 0, batch.start);
      }
    }

    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  function replace(page, atlas) {
    if (disposed) {
      throw new Error('WebGPU frame renderer has been disposed');
    }
    validatePageIndex(page, pageSources.length);
    validateAtlas(atlas, 'atlas');
    pageSources[page] = atlas;

    if (deviceLost) {
      return;
    }

    const oldTexture = pageTextures[page];
    if (oldTexture && oldTexture.width === atlas.width && oldTexture.height === atlas.height) {
      device.queue.copyExternalImageToTexture(
        { source: atlas, flipY: false },
        { texture: oldTexture, premultipliedAlpha: true },
        [atlas.width, atlas.height],
      );
      return;
    }

    const entry = createPageEntry(device, pipeline, atlas);
    pageTextures[page] = entry.texture;
    pageBindGroups[page] = entry.bindGroup;
    if (oldTexture) {
      oldTexture.destroy();
    }
  }

  async function restore() {
    if (disposed) {
      throw new Error('WebGPU frame renderer has been disposed');
    }
    if (!deviceLost) {
      return;
    }
    if (restorePromise) {
      return restorePromise;
    }
    restorePromise = (async () => {
      try {
        cleanup();
        await initDevice();
        deviceLost = false;
      } finally {
        restorePromise = null;
      }
    })();
    return restorePromise;
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    cleanup();
  }

  return {
    draw,
    replace,
    restore,
    dispose,
    get lost() {
      return deviceLost;
    },
  };
}
