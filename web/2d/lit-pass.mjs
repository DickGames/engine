// Portable 2D lighting material pass for WebGPU and WebGL2.
// Zero imports. Positions use normalized top-left UV coordinates:
// (0, 0) at top-left, (1, 1) at bottom-right.

const MAX_LIGHTS = 32;
const FLOATS_PER_VEC4 = 4;
const PACKED_FLOAT_COUNT = (1 + MAX_LIGHTS) * FLOATS_PER_VEC4; // 132 floats
const PACKED_BYTE_LENGTH = PACKED_FLOAT_COUNT * Float32Array.BYTES_PER_ELEMENT; // 528 bytes
const LIGHT_BLOCK_BINDING = 0;

export const litWGSL = `struct LightUniforms {
  ambient: vec4<f32>,
  lights: array<vec4<f32>, 32>,
};

@group(0) @binding(0) var inputTexture: texture_2d<f32>;
@group(0) @binding(1) var inputSampler: sampler;
@group(0) @binding(2) var<uniform> lightData: LightUniforms;

struct VertexOutput {
  @builtin(position) position: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs(@builtin(vertex_index) vertexIndex: u32) -> VertexOutput {
  let x = f32((vertexIndex << 1u) & 2u);
  let y = f32(vertexIndex & 2u);
  var out: VertexOutput;
  out.position = vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
  out.uv = vec2<f32>(x, y);
  return out;
}

@fragment
fn fs(input: VertexOutput) -> @location(0) vec4<f32> {
  let src = textureSample(inputTexture, inputSampler, input.uv);
  let count = min(u32(max(lightData.ambient.w, 0.0) + 0.5), 32u);
  var lightSum = 0.0;
  for (var i: u32 = 0u; i < count; i = i + 1u) {
    let light = lightData.lights[i];
    let d = distance(input.uv, light.xy);
    let t = clamp(1.0 - d / max(light.z, 1e-6), 0.0, 1.0);
    lightSum = lightSum + t * t * light.w;
  }
  return vec4<f32>(src.rgb * (lightData.ambient.rgb + vec3<f32>(lightSum)), src.a);
}
`;

export const litGLSL = `#version 300 es
precision highp float;

uniform sampler2D u_image;

layout(std140) uniform LightBlock {
  vec4 ambient;
  vec4 lights[32];
};

in vec2 v_uv;
out vec4 outColor;

void main() {
  vec4 src = texture(u_image, v_uv);
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  int count = min(int(max(ambient.w, 0.0) + 0.5), 32);
  float lightSum = 0.0;
  for (int i = 0; i < 32; i++) {
    if (i >= count) {
      break;
    }
    vec4 light = lights[i];
    float d = distance(uv, light.xy);
    float t = clamp(1.0 - d / max(light.z, 1e-6), 0.0, 1.0);
    lightSum += t * t * light.w;
  }
  outColor = vec4(src.rgb * (ambient.rgb + vec3(lightSum)), src.a);
}
`;

function assertFiniteNumber(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number`);
  }
}

function validatePacked(packed) {
  if (!(packed instanceof Float32Array)) {
    throw new TypeError('packed lights must be a Float32Array');
  }
  if (packed.length !== PACKED_FLOAT_COUNT) {
    throw new RangeError(
      `packed lights must have length ${PACKED_FLOAT_COUNT}, got ${packed.length}`,
    );
  }
}

export function packLights(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new TypeError('packLights expects an object { ambient, lights }');
  }

  const { ambient = [0, 0, 0], lights = [] } = spec;

  if (!Array.isArray(ambient)) {
    throw new TypeError('ambient must be an array [r, g, b]');
  }
  if (ambient.length !== 3) {
    throw new RangeError('ambient must have length 3');
  }
  for (let i = 0; i < 3; i++) {
    assertFiniteNumber(ambient[i], `ambient[${i}]`);
    if (ambient[i] < 0) {
      throw new RangeError(`ambient[${i}] must be non-negative`);
    }
  }

  if (!Array.isArray(lights)) {
    throw new TypeError('lights must be an array');
  }
  if (lights.length > MAX_LIGHTS) {
    throw new RangeError(`lights length (${lights.length}) exceeds maximum of ${MAX_LIGHTS}`);
  }

  const out = new Float32Array(PACKED_FLOAT_COUNT);
  out[0] = ambient[0];
  out[1] = ambient[1];
  out[2] = ambient[2];
  out[3] = lights.length;

  for (let i = 0; i < lights.length; i++) {
    const light = lights[i];
    if (!light || typeof light !== 'object' || Array.isArray(light)) {
      throw new TypeError(`lights[${i}] must be an object { x, y, radius, power }`);
    }
    const { x, y, radius, power } = light;
    assertFiniteNumber(x, `lights[${i}].x`);
    assertFiniteNumber(y, `lights[${i}].y`);
    assertFiniteNumber(radius, `lights[${i}].radius`);
    assertFiniteNumber(power, `lights[${i}].power`);
    if (radius <= 0) {
      throw new RangeError(`lights[${i}].radius must be greater than 0`);
    }
    if (power < 0) {
      throw new RangeError(`lights[${i}].power must be non-negative`);
    }

    const base = FLOATS_PER_VEC4 + i * FLOATS_PER_VEC4;
    out[base] = x;
    out[base + 1] = y;
    out[base + 2] = radius;
    out[base + 3] = power;
  }

  return out;
}

export async function createLitPass(device, format) {
  if (
    !device ||
    typeof device !== 'object' ||
    typeof device.createShaderModule !== 'function' ||
    typeof device.createBuffer !== 'function' ||
    typeof device.createSampler !== 'function' ||
    typeof device.createBindGroup !== 'function' ||
    (typeof device.createRenderPipelineAsync !== 'function' &&
      typeof device.createRenderPipeline !== 'function') ||
    !device.queue ||
    typeof device.queue.writeBuffer !== 'function'
  ) {
    throw new TypeError('device must be a valid GPUDevice');
  }
  if (typeof format !== 'string' || format.length === 0) {
    throw new TypeError('format must be a non-empty GPUTextureFormat string');
  }

  const BUFFER_USAGE_COPY_DST = globalThis.GPUBufferUsage?.COPY_DST ?? 0x0008;
  const BUFFER_USAGE_UNIFORM = globalThis.GPUBufferUsage?.UNIFORM ?? 0x0040;

  let uniformBuffer = null;
  let sampler = null;
  let pipeline = null;
  let bindGroupLayout = null;
  let cachedInputView = null;
  let cachedBindGroup = null;
  let disposed = false;

  const cleanup = () => {
    if (uniformBuffer) {
      uniformBuffer.destroy();
      uniformBuffer = null;
    }
    sampler = null;
    pipeline = null;
    bindGroupLayout = null;
    cachedInputView = null;
    cachedBindGroup = null;
  };

  try {
    uniformBuffer = device.createBuffer({
      size: PACKED_BYTE_LENGTH,
      usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
    });

    sampler = device.createSampler({
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });

    const shaderModule = device.createShaderModule({
      code: litWGSL,
    });

    const descriptor = {
      layout: 'auto',
      vertex: {
        module: shaderModule,
        entryPoint: 'vs',
      },
      fragment: {
        module: shaderModule,
        entryPoint: 'fs',
        targets: [{ format }],
      },
      primitive: {
        topology: 'triangle-list',
        cullMode: 'none',
      },
    };

    pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(descriptor)
        : device.createRenderPipeline(descriptor);

    bindGroupLayout = pipeline.getBindGroupLayout(0);
  } catch (error) {
    cleanup();
    throw error;
  }

  function draw(encoder, inputView, outputView, packed, timestampWrites) {
    if (disposed) {
      throw new Error('Lit pass has been disposed');
    }
    if (!encoder || typeof encoder !== 'object' || typeof encoder.beginRenderPass !== 'function') {
      throw new TypeError('encoder must be a GPUCommandEncoder');
    }
    if (!inputView || typeof inputView !== 'object') {
      throw new TypeError('inputView must be a GPUTextureView');
    }
    if (!outputView || typeof outputView !== 'object') {
      throw new TypeError('outputView must be a GPUTextureView');
    }
    validatePacked(packed);

    device.queue.writeBuffer(
      uniformBuffer,
      0,
      packed.buffer,
      packed.byteOffset,
      PACKED_BYTE_LENGTH,
    );

    if (cachedInputView !== inputView || !cachedBindGroup) {
      cachedInputView = inputView;
      cachedBindGroup = device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: inputView },
          { binding: 1, resource: sampler },
          { binding: 2, resource: { buffer: uniformBuffer } },
        ],
      });
    }

    const pass = encoder.beginRenderPass({
      timestampWrites,
      colorAttachments: [
        {
          view: outputView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, cachedBindGroup);
    pass.draw(3);
    pass.end();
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

export function createLitGL(gl, createMaterialPass) {
  if (
    !gl ||
    typeof gl !== 'object' ||
    typeof gl.createBuffer !== 'function' ||
    typeof gl.bindBuffer !== 'function' ||
    typeof gl.bufferData !== 'function' ||
    typeof gl.bufferSubData !== 'function' ||
    typeof gl.bindBufferBase !== 'function' ||
    typeof gl.deleteBuffer !== 'function'
  ) {
    throw new TypeError('gl must be a WebGL2 rendering context');
  }
  if (typeof createMaterialPass !== 'function') {
    throw new TypeError('createMaterialPass must be a function');
  }

  let materialPass = null;
  let ubo = null;
  let disposed = false;

  const cleanup = () => {
    if (ubo) {
      gl.deleteBuffer(ubo);
      ubo = null;
    }
    if (materialPass) {
      materialPass.dispose();
      materialPass = null;
    }
  };

  try {
    materialPass = createMaterialPass(gl, litGLSL);
    if (!materialPass || typeof materialPass.draw !== 'function' || typeof materialPass.dispose !== 'function') {
      throw new TypeError('createMaterialPass must return { draw, dispose }');
    }

    if (
      materialPass.program &&
      typeof gl.getUniformBlockIndex === 'function' &&
      typeof gl.uniformBlockBinding === 'function'
    ) {
      const blockIndex = gl.getUniformBlockIndex(materialPass.program, 'LightBlock');
      if (blockIndex === gl.INVALID_INDEX) {
        throw new Error('Fragment shader missing uniform block LightBlock');
      }
      gl.uniformBlockBinding(materialPass.program, blockIndex, LIGHT_BLOCK_BINDING);
    }

    ubo = gl.createBuffer();
    if (!ubo) {
      throw new Error('Failed to create WebGL2 uniform buffer');
    }
    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
    gl.bufferData(gl.UNIFORM_BUFFER, PACKED_BYTE_LENGTH, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.UNIFORM_BUFFER, null);
  } catch (error) {
    cleanup();
    throw error;
  }

  function draw(target, packed) {
    if (disposed) {
      throw new Error('Lit GL pass has been disposed');
    }
    if (!target || typeof target !== 'object' || Array.isArray(target)) {
      throw new TypeError('draw target must be an object { input, output, width, height }');
    }
    validatePacked(packed);

    const { input, output = null, width, height } = target;

    gl.bindBuffer(gl.UNIFORM_BUFFER, ubo);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, packed);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, LIGHT_BLOCK_BINDING, ubo);
    try {
      materialPass.draw({ input, output, width, height });
    } finally {
      gl.bindBufferBase(gl.UNIFORM_BUFFER, LIGHT_BLOCK_BINDING, null);
      gl.bindBuffer(gl.UNIFORM_BUFFER, null);
    }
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
