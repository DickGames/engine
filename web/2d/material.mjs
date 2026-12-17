// WebGL2 fullscreen pass with optional custom fragment shader (post-process).
// Built-in vertex shader exports v_uv for the fragment stage.
//
// Fragment contract:
//   in vec2 v_uv  — normalized coordinates over the fullscreen quad: origin (0,0) at the
//     bottom-left corner, (1,1) at the top-right (OpenGL texture / NDC mapping).
//   uniform sampler2D u_image — input color texture; bound to TEXTURE0 on draw() unless
//     createMaterialPass was given inputUniform / inputUnit overrides.

const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

out vec2 v_uv;

void main() {
  vec2 corner = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  v_uv = corner;
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}
`;

const UNIFORM_TYPES = new Set(['float', 'vec2', 'color', 'sampler2D']);

function validateGl(gl) {
  if (!gl || typeof gl !== 'object' || typeof gl.createShader !== 'function') {
    throw new TypeError('gl must be a WebGL2 rendering context');
  }
}

function validateFragmentSource(source) {
  if (typeof source !== 'string' || source.length === 0) {
    throw new TypeError('fragmentSource must be a non-empty string');
  }
}

function validateUniformSchema(uniforms) {
  if (uniforms === undefined) {
    return {};
  }
  if (!uniforms || typeof uniforms !== 'object' || Array.isArray(uniforms)) {
    throw new TypeError('uniforms must be a plain object of name → type');
  }
  const out = {};
  for (const [name, type] of Object.entries(uniforms)) {
    if (typeof name !== 'string' || name.length === 0) {
      throw new TypeError('uniform names must be non-empty strings');
    }
    if (typeof type !== 'string' || !UNIFORM_TYPES.has(type)) {
      throw new RangeError(`uniform "${name}" type must be float, vec2, color, or sampler2D`);
    }
    out[name] = type;
  }
  return out;
}

function validateDimensions(width, height, label) {
  if (typeof width !== 'number' || typeof height !== 'number') {
    throw new TypeError(`${label} width and height must be numbers`);
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new RangeError(`${label} width and height must be positive integers`);
  }
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Failed to create WebGL2 shader');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'Unknown shader compile error';
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compilation failed: ${info}`);
  }
  return shader;
}

function normalizeColor(value) {
  if (!Array.isArray(value)) {
    throw new TypeError('color uniform value must be an array of length 3 or 4');
  }
  if (value.length !== 3 && value.length !== 4) {
    throw new RangeError('color uniform value must have length 3 or 4');
  }
  for (let i = 0; i < value.length; i++) {
    if (typeof value[i] !== 'number' || !Number.isFinite(value[i])) {
      throw new TypeError('color uniform components must be finite numbers');
    }
  }
  if (value.length === 3) {
    return [value[0], value[1], value[2], 1];
  }
  return value;
}

function validateSamplerValue(value) {
  if (!value || typeof value !== 'object') {
    throw new TypeError('sampler2D uniform value must be { texture, unit }');
  }
  if (typeof value.unit !== 'number' || !Number.isInteger(value.unit) || value.unit < 0) {
    throw new RangeError('sampler2D uniform unit must be a non-negative integer');
  }
  return value;
}

export function createMaterialFramebuffer(gl, width, height) {
  validateGl(gl);
  validateDimensions(width, height, 'framebuffer');

  const texture = gl.createTexture();
  if (!texture) {
    throw new Error('Failed to create material framebuffer texture');
  }
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) {
    gl.deleteTexture(texture);
    throw new Error('Failed to create material framebuffer');
  }

  const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);

  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
  gl.bindTexture(gl.TEXTURE_2D, prevTex);

  if (status !== gl.FRAMEBUFFER_COMPLETE) {
    gl.deleteFramebuffer(framebuffer);
    gl.deleteTexture(texture);
    throw new Error('Material framebuffer is incomplete');
  }

  let disposed = false;

  return {
    framebuffer,
    texture,
    width,
    height,
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
    },
  };
}

export function createMaterialPass(gl, fragmentSource, options = {}) {
  validateGl(gl);
  validateFragmentSource(fragmentSource);

  const uniformSchema = validateUniformSchema(options.uniforms);
  const inputUniform =
    options.inputUniform === undefined ? 'u_image' : options.inputUniform;
  if (typeof inputUniform !== 'string' || inputUniform.length === 0) {
    throw new TypeError('inputUniform must be a non-empty string');
  }
  const inputUnit = options.inputUnit === undefined ? 0 : options.inputUnit;
  if (typeof inputUnit !== 'number' || !Number.isInteger(inputUnit) || inputUnit < 0) {
    throw new RangeError('inputUnit must be a non-negative integer');
  }

  let vertexShader = null;
  let fragmentShader = null;
  let program = null;
  const uniformLocations = {};
  let inputUniformLocation = null;
  let disposed = false;

  function cleanup() {
    if (vertexShader) {
      gl.deleteShader(vertexShader);
      vertexShader = null;
    }
    if (fragmentShader) {
      gl.deleteShader(fragmentShader);
      fragmentShader = null;
    }
    if (program) {
      gl.useProgram(null);
      gl.deleteProgram(program);
      program = null;
    }
    inputUniformLocation = null;
    for (const key of Object.keys(uniformLocations)) {
      delete uniformLocations[key];
    }
  }

  try {
    vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);

    program = gl.createProgram();
    if (!program) {
      throw new Error('Failed to create WebGL2 program');
    }
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program) || 'Unknown program link error';
      throw new Error(`WebGL2 program link failed: ${info}`);
    }

    gl.detachShader(program, vertexShader);
    gl.deleteShader(vertexShader);
    vertexShader = null;
    gl.detachShader(program, fragmentShader);
    gl.deleteShader(fragmentShader);
    fragmentShader = null;

    inputUniformLocation = gl.getUniformLocation(program, inputUniform);
    if (inputUniformLocation === null) {
      throw new Error(`Fragment shader must declare uniform sampler2D ${inputUniform}`);
    }

    for (const [name, type] of Object.entries(uniformSchema)) {
      const loc = gl.getUniformLocation(program, name);
      if (loc === null) {
        throw new Error(`Fragment shader missing uniform ${name}`);
      }
      uniformLocations[name] = { loc, type };
    }
  } catch (error) {
    cleanup();
    throw error;
  }

  function applyUniform(name, spec, value) {
    const { loc, type } = spec;
    if (type === 'float') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new TypeError(`uniform ${name} expects a finite number`);
      }
      gl.uniform1f(loc, value);
      return;
    }
    if (type === 'vec2') {
      if (!Array.isArray(value) || value.length !== 2) {
        throw new TypeError(`uniform ${name} expects [x, y]`);
      }
      if (!Number.isFinite(value[0]) || !Number.isFinite(value[1])) {
        throw new TypeError(`uniform ${name} components must be finite numbers`);
      }
      gl.uniform2f(loc, value[0], value[1]);
      return;
    }
    if (type === 'color') {
      const rgba = normalizeColor(value);
      gl.uniform4f(loc, rgba[0], rgba[1], rgba[2], rgba[3]);
      return;
    }
    if (type === 'sampler2D') {
      const sample = validateSamplerValue(value);
      gl.activeTexture(gl.TEXTURE0 + sample.unit);
      gl.bindTexture(gl.TEXTURE_2D, sample.texture);
      gl.uniform1i(loc, sample.unit);
    }
  }

  function draw(params) {
    if (disposed) {
      throw new Error('Material pass has been disposed');
    }
    if (!params || typeof params !== 'object') {
      throw new TypeError('draw params must be an object');
    }

    const { input, output = null, width, height, uniforms = {} } = params;
    if (input == null) {
      throw new TypeError('draw params.input must be a WebGLTexture');
    }
    validateDimensions(width, height, 'draw');
    if (uniforms !== null && (typeof uniforms !== 'object' || Array.isArray(uniforms))) {
      throw new TypeError('draw params.uniforms must be an object');
    }

    gl.useProgram(program);
    gl.viewport(0, 0, width, height);

    const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.FRAMEBUFFER, output);

    gl.activeTexture(gl.TEXTURE0 + inputUnit);
    gl.bindTexture(gl.TEXTURE_2D, input);
    gl.uniform1i(inputUniformLocation, inputUnit);

    for (const [name, spec] of Object.entries(uniformLocations)) {
      if (!Object.prototype.hasOwnProperty.call(uniforms, name)) {
        throw new RangeError(`Missing uniform value for ${name}`);
      }
      applyUniform(name, spec, uniforms[name]);
    }

    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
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

// ---------------------------------------------------------------------------
// Backend capability matrix + material variant resolver
// Effects below mirror what web/2d modules actually implement today. This
// module does not import those renderers; authors supply callables or fall back.
// ---------------------------------------------------------------------------

/** Fixed renderer targets. Resolvers never switch between these. */
export const MATERIAL_BACKENDS = Object.freeze(['canvas2d', 'webgl2', 'webgpu']);

/**
 * Material-related effects grounded in current web/2d modules:
 * - spriteDraw: canvas / webgl2 / webgpu / paint / gl-frame / gpu-frame
 * - spriteTint: paint / gl-frame / gpu-frame (RGB multiply)
 * - customFragment / materialFramebuffer: material.mjs (WebGL2 only)
 * - litPass: lit-pass.mjs (WebGL2 via createMaterialPass, WebGPU WGSL)
 * - visibilityLights: lights.mjs (Canvas2D)
 * - normalLight / colorMatrix / heightfieldNormals: normal-light.mjs (CPU RGBA)
 */
export const MATERIAL_EFFECTS = Object.freeze([
  'spriteDraw',
  'spriteTint',
  'customFragment',
  'materialFramebuffer',
  'litPass',
  'visibilityLights',
  'normalLight',
  'colorMatrix',
  'heightfieldNormals',
]);

const EFFECT_SET = new Set(MATERIAL_EFFECTS);
const BACKEND_SET = new Set(MATERIAL_BACKENDS);

function freezeCaps(row) {
  return Object.freeze({ ...row });
}

/**
 * Inspectable capability matrix. `true` only where a concrete module path exists.
 * @type {Readonly<{
 *   canvas2d: Readonly<Record<string, boolean>>,
 *   webgl2: Readonly<Record<string, boolean>>,
 *   webgpu: Readonly<Record<string, boolean>>,
 * }>}
 */
export const MATERIAL_CAPABILITIES = Object.freeze({
  canvas2d: freezeCaps({
    spriteDraw: true,
    spriteTint: true,
    customFragment: false,
    materialFramebuffer: false,
    litPass: false,
    visibilityLights: true,
    normalLight: true,
    colorMatrix: true,
    heightfieldNormals: true,
  }),
  webgl2: freezeCaps({
    spriteDraw: true,
    spriteTint: true,
    customFragment: true,
    materialFramebuffer: true,
    litPass: true,
    visibilityLights: false,
    normalLight: false,
    colorMatrix: false,
    heightfieldNormals: false,
  }),
  webgpu: freezeCaps({
    spriteDraw: true,
    spriteTint: true,
    customFragment: false,
    materialFramebuffer: false,
    litPass: true,
    visibilityLights: false,
    normalLight: false,
    colorMatrix: false,
    heightfieldNormals: false,
  }),
});

function validateBackend(backend) {
  if (typeof backend !== 'string' || !BACKEND_SET.has(backend)) {
    throw new RangeError(
      `backend must be one of ${MATERIAL_BACKENDS.join(', ')}; got ${JSON.stringify(backend)}`,
    );
  }
  return backend;
}

function validateEffect(effect) {
  if (typeof effect !== 'string' || !EFFECT_SET.has(effect)) {
    throw new RangeError(
      `effect must be one of ${MATERIAL_EFFECTS.join(', ')}; got ${JSON.stringify(effect)}`,
    );
  }
  return effect;
}

/** Frozen snapshot of the full backend × effect matrix. */
export function getMaterialCapabilityMatrix() {
  return MATERIAL_CAPABILITIES;
}

/**
 * Inspect one backend: which effects are supported vs unsupported.
 * @param {'canvas2d'|'webgl2'|'webgpu'} backend
 */
export function inspectMaterialCapabilities(backend) {
  const b = validateBackend(backend);
  const effects = MATERIAL_CAPABILITIES[b];
  const supported = [];
  const unsupported = [];
  for (const effect of MATERIAL_EFFECTS) {
    if (effects[effect]) {
      supported.push(effect);
    } else {
      unsupported.push(effect);
    }
  }
  return Object.freeze({
    backend: b,
    effects,
    supported: Object.freeze(supported),
    unsupported: Object.freeze(unsupported),
  });
}

/** @param {'canvas2d'|'webgl2'|'webgpu'} backend @param {string} effect */
export function materialEffectSupported(backend, effect) {
  return MATERIAL_CAPABILITIES[validateBackend(backend)][validateEffect(effect)] === true;
}

/**
 * Build a WebGL2 customFragment implementation by reusing createMaterialPass.
 * Returns { draw, dispose } suitable as implementations.webgl2 for a variant.
 *
 * @param {WebGL2RenderingContext} gl
 * @param {string} fragmentSource
 * @param {object} [options]
 */
export function createWebGL2MaterialImplementation(gl, fragmentSource, options) {
  const pass = createMaterialPass(gl, fragmentSource, options);
  return {
    draw(params) {
      pass.draw(params);
    },
    dispose() {
      pass.dispose();
    },
  };
}

function validateImplementations(implementations) {
  if (implementations === undefined || implementations === null) {
    return {};
  }
  if (typeof implementations !== 'object' || Array.isArray(implementations)) {
    throw new TypeError('implementations must be a plain object of backend → function');
  }
  const out = {};
  for (const key of Object.keys(implementations)) {
    if (!BACKEND_SET.has(key)) {
      throw new RangeError(
        `implementations key must be one of ${MATERIAL_BACKENDS.join(', ')}; got ${JSON.stringify(key)}`,
      );
    }
    const value = implementations[key];
    if (value != null && typeof value !== 'function') {
      throw new TypeError(`implementations.${key} must be a function`);
    }
    if (typeof value === 'function') {
      out[key] = value;
    }
  }
  return out;
}

function unsupportedReason(effect, backend) {
  return `effect "${effect}" is unsupported on backend "${backend}"`;
}

function missingImplReason(effect, backend) {
  return `no author implementation for backend "${backend}" (effect "${effect}")`;
}

/**
 * Resolve a material variant for one fixed backend.
 * Never switches renderer. Prefer author implementation when the effect is
 * supported and supplied; otherwise use explicit fallback and report why.
 * With refuseUnsupported, missing support or missing impl throws instead.
 *
 * @param {{
 *   effect: string,
 *   implementations?: {canvas2d?: Function, webgl2?: Function, webgpu?: Function},
 *   fallback: Function,
 *   refuseUnsupported?: boolean,
 * }} variant
 * @param {'canvas2d'|'webgl2'|'webgpu'} backend
 * @returns {{
 *   backend: string,
 *   effect: string,
 *   mode: 'implementation'|'fallback',
 *   reason: string|null,
 *   run: Function,
 * }}
 */
export function resolveMaterialVariant(variant, backend) {
  const b = validateBackend(backend);
  if (!variant || typeof variant !== 'object' || Array.isArray(variant)) {
    throw new TypeError('variant must be an object');
  }
  const effect = validateEffect(variant.effect);
  const implementations = validateImplementations(variant.implementations);
  const refuse = variant.refuseUnsupported === true;

  if (typeof variant.fallback !== 'function') {
    throw new TypeError('variant.fallback must be a function (e.g. unmodified sprite draw)');
  }

  const supported = MATERIAL_CAPABILITIES[b][effect] === true;
  const impl = implementations[b];

  if (supported && typeof impl === 'function') {
    return Object.freeze({
      backend: b,
      effect,
      mode: 'implementation',
      reason: null,
      run: impl,
    });
  }

  let reason;
  if (!supported) {
    reason = unsupportedReason(effect, b);
  } else {
    reason = missingImplReason(effect, b);
  }

  if (refuse) {
    throw new Error(reason);
  }

  return Object.freeze({
    backend: b,
    effect,
    mode: 'fallback',
    reason,
    run: variant.fallback,
  });
}