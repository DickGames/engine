// WebGL2 instanced renderer for optional advanced 2D sprite frames (v1).
// Sixteen floats per instance; batched by page/filter/clip. Self-contained ESM.

const VERSION = 1;
const FLOATS_PER_INSTANCE = 16;
const BYTES_PER_INSTANCE = FLOATS_PER_INSTANCE * Float32Array.BYTES_PER_ELEMENT;
const INITIAL_CAPACITY = 64;

const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

layout(location = 0) in vec4 aRect;
layout(location = 1) in vec4 aUv;
layout(location = 2) in vec4 aTransform;
layout(location = 3) in vec3 aColor;

uniform vec2 uViewport;

out vec2 vUv;
out float vOpacity;
out vec3 vColor;

void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vec2 pivot = aTransform.yz;
  float rotation = aTransform.w;
  vec2 local = (corner - pivot) * aRect.zw;
  float c = cos(rotation);
  float s = sin(rotation);
  vec2 rotated = vec2(
    local.x * c - local.y * s,
    local.x * s + local.y * c
  );
  vec2 pos = aRect.xy + pivot * aRect.zw + rotated;
  vec2 ndc = vec2(
    (pos.x / uViewport.x) * 2.0 - 1.0,
    1.0 - (pos.y / uViewport.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aUv.xy + corner * aUv.zw;
  vOpacity = clamp(aTransform.x, 0.0, 1.0);
  vColor = clamp(aColor, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

uniform sampler2D uAtlas;

in vec2 vUv;
in float vOpacity;
in vec3 vColor;

out vec4 outColor;

void main() {
  vec4 texel = texture(uAtlas, vUv);
  outColor = vec4(texel.rgb * vColor, texel.a) * vOpacity;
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

function validatePages(pages) {
  if (!Array.isArray(pages)) {
    throw new TypeError('pages must be a non-empty array of HTMLCanvasElements');
  }
  if (pages.length === 0) {
    throw new RangeError('pages must be a non-empty array');
  }
  for (let i = 0; i < pages.length; i++) {
    validateAtlas(pages[i]);
  }
}

function validateClip(clip) {
  if (clip === null) {
    return;
  }
  if (!Array.isArray(clip) || clip.length !== 4) {
    throw new TypeError('batch.clip must be null or [x, y, w, h]');
  }
  for (let i = 0; i < 4; i++) {
    if (!Number.isInteger(clip[i])) {
      throw new TypeError('batch.clip values must be integers');
    }
  }
  if (clip[2] < 0 || clip[3] < 0) {
    throw new RangeError('batch.clip width and height must be non-negative');
  }
}

function validateFrame(frame, pageCount) {
  if (!frame || typeof frame !== 'object') {
    throw new TypeError('frame must be an object');
  }
  if (typeof frame.version !== 'number') {
    throw new TypeError('frame.version must be a number');
  }
  if (frame.version !== VERSION) {
    throw new RangeError(`Unsupported frame version: ${frame.version}`);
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

  let cursor = 0;
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i];
    if (!batch || typeof batch !== 'object') {
      throw new TypeError(`frame.batches[${i}] must be an object`);
    }
    if (typeof batch.start !== 'number' || typeof batch.count !== 'number') {
      throw new TypeError(`frame.batches[${i}] start and count must be numbers`);
    }
    if (!Number.isInteger(batch.start) || batch.start !== cursor) {
      throw new RangeError(`frame.batches[${i}].start (${batch.start}) must equal contiguous offset ${cursor}`);
    }
    if (!Number.isInteger(batch.count) || batch.count < 1) {
      throw new RangeError(`frame.batches[${i}].count must be a positive integer`);
    }
    if (cursor + batch.count > count) {
      throw new RangeError(`frame.batches[${i}] exceeds frame.count (${count})`);
    }
    if (typeof batch.page !== 'number') {
      throw new TypeError(`frame.batches[${i}].page must be a number`);
    }
    if (!Number.isInteger(batch.page) || batch.page < 0 || batch.page >= pageCount) {
      throw new RangeError(`frame.batches[${i}].page (${batch.page}) out of bounds [0, ${pageCount})`);
    }
    if (batch.filter !== 'nearest' && batch.filter !== 'linear') {
      throw new RangeError(`frame.batches[${i}].filter must be 'nearest' or 'linear'`);
    }
    validateClip(batch.clip);
    cursor += batch.count;
  }

  if (cursor !== count) {
    throw new RangeError(`frame.batches cover ${cursor} instances, expected ${count}`);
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

export function createGLFrame(canvas, pages) {
  validateCanvas(canvas);
  validatePages(pages);

  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
  });
  if (!gl) {
    throw new Error('WebGL2 context is unavailable');
  }

  const pageSources = pages.slice();
  const textures = [];
  const pageFilters = [];

  let vertexShader = null;
  let fragmentShader = null;
  let program = null;
  let vao = null;
  let instanceBuffer = null;
  let viewportLocation = null;
  let instanceCapacity = 0;
  let viewportWidth = -1;
  let viewportHeight = -1;
  let boundBaseOffset = -1;
  let disposed = false;
  let lost = false;

  function isGlContextLost() {
    return typeof gl.isContextLost === 'function' && gl.isContextLost();
  }

  function cleanup() {
    if (vertexShader) {
      gl.deleteShader(vertexShader);
      vertexShader = null;
    }
    if (fragmentShader) {
      gl.deleteShader(fragmentShader);
      fragmentShader = null;
    }
    if (vao) {
      gl.bindVertexArray(null);
      gl.deleteVertexArray(vao);
      vao = null;
    }
    if (instanceBuffer) {
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.deleteBuffer(instanceBuffer);
      instanceBuffer = null;
    }
    if (textures.length > 0) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      for (let i = 0; i < textures.length; i++) {
        if (textures[i]) {
          gl.deleteTexture(textures[i]);
        }
      }
      textures.length = 0;
    }
    pageFilters.length = 0;
    if (program) {
      gl.useProgram(null);
      gl.deleteProgram(program);
      program = null;
    }
    viewportLocation = null;
    instanceCapacity = 0;
    viewportWidth = -1;
    viewportHeight = -1;
    boundBaseOffset = -1;
  }

  function bindInstanceAttributes(baseByteOffset) {
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, BYTES_PER_INSTANCE, baseByteOffset);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, BYTES_PER_INSTANCE, baseByteOffset + 16);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, BYTES_PER_INSTANCE, baseByteOffset + 32);
    gl.vertexAttribPointer(3, 3, gl.FLOAT, false, BYTES_PER_INSTANCE, baseByteOffset + 48);
    boundBaseOffset = baseByteOffset;
  }

  function uploadPageTexture(page, atlas, initializeParams) {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, textures[page]);
    if (initializeParams) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      pageFilters[page] = 'nearest';
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
  }

  function initGL() {
    vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);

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

    viewportLocation = gl.getUniformLocation(program, 'uViewport');
    const atlasLocation = gl.getUniformLocation(program, 'uAtlas');
    if (viewportLocation === null || atlasLocation === null) {
      throw new Error('Failed to resolve WebGL2 shader uniforms');
    }

    vao = gl.createVertexArray();
    if (!vao) {
      throw new Error('Failed to create WebGL2 vertex array object');
    }
    instanceBuffer = gl.createBuffer();
    if (!instanceBuffer) {
      throw new Error('Failed to create WebGL2 instance buffer');
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);

    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribDivisor(0, 1);
    gl.vertexAttribDivisor(1, 1);
    gl.vertexAttribDivisor(2, 1);
    gl.vertexAttribDivisor(3, 1);
    bindInstanceAttributes(0);

    for (let i = 0; i < pageSources.length; i++) {
      const tex = gl.createTexture();
      if (!tex) {
        throw new Error('Failed to create WebGL2 atlas texture');
      }
      textures.push(tex);
      uploadPageTexture(i, pageSources[i], true);
    }

    gl.useProgram(program);
    gl.uniform1i(atlasLocation, 0);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  }

  function onContextLost(event) {
    if (event && typeof event.preventDefault === 'function') {
      event.preventDefault();
    }
    lost = true;
    cleanup();
  }

  function onContextRestored() {
    if (disposed) {
      return;
    }
    try {
      initGL();
      lost = false;
    } catch (error) {
      cleanup();
      lost = true;
      if (!isGlContextLost()) {
        throw error;
      }
    }
  }

  function detachListeners() {
    if (typeof canvas.removeEventListener === 'function') {
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
    }
  }

  if (typeof canvas.addEventListener === 'function') {
    canvas.addEventListener('webglcontextlost', onContextLost);
    canvas.addEventListener('webglcontextrestored', onContextRestored);
  }

  try {
    lost = isGlContextLost();
    if (!lost) {
      initGL();
    }
  } catch (error) {
    detachListeners();
    cleanup();
    throw error;
  }

  function draw(frame) {
    if (disposed) {
      throw new Error('WebGL2 frame renderer has been disposed');
    }
    validateFrame(frame, pageSources.length);

    if (lost || isGlContextLost()) {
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

    gl.useProgram(program);

    if (width !== viewportWidth || height !== viewportHeight) {
      viewportWidth = width;
      viewportHeight = height;
      gl.viewport(0, 0, width, height);
      gl.uniform2f(viewportLocation, width, height);
    }

    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const { data, count, batches } = frame;
    if (count === 0) {
      return;
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);

    if (count > instanceCapacity) {
      let nextCapacity = instanceCapacity > 0 ? instanceCapacity : INITIAL_CAPACITY;
      while (nextCapacity < count) {
        nextCapacity *= 2;
      }
      gl.bufferData(gl.ARRAY_BUFFER, nextCapacity * BYTES_PER_INSTANCE, gl.DYNAMIC_DRAW);
      instanceCapacity = nextCapacity;
    }

    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * FLOATS_PER_INSTANCE);

    gl.activeTexture(gl.TEXTURE0);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    let boundPage = -1;
    let scissorEnabled = false;
    let clipX = 0;
    let clipY = 0;
    let clipW = 0;
    let clipH = 0;

    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i];

      if (batch.page !== boundPage) {
        gl.bindTexture(gl.TEXTURE_2D, textures[batch.page]);
        boundPage = batch.page;
      }

      if (pageFilters[batch.page] !== batch.filter) {
        const glFilter = batch.filter === 'linear' ? gl.LINEAR : gl.NEAREST;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, glFilter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, glFilter);
        pageFilters[batch.page] = batch.filter;
      }

      if (batch.clip === null) {
        if (scissorEnabled) {
          gl.disable(gl.SCISSOR_TEST);
          scissorEnabled = false;
        }
      } else {
        const sx = batch.clip[0];
        const sy = height - (batch.clip[1] + batch.clip[3]);
        const sw = batch.clip[2];
        const sh = batch.clip[3];
        if (!scissorEnabled) {
          gl.enable(gl.SCISSOR_TEST);
          scissorEnabled = true;
          gl.scissor(sx, sy, sw, sh);
          clipX = sx;
          clipY = sy;
          clipW = sw;
          clipH = sh;
        } else if (sx !== clipX || sy !== clipY || sw !== clipW || sh !== clipH) {
          gl.scissor(sx, sy, sw, sh);
          clipX = sx;
          clipY = sy;
          clipW = sw;
          clipH = sh;
        }
      }

      const baseByteOffset = batch.start * BYTES_PER_INSTANCE;
      if (baseByteOffset !== boundBaseOffset) {
        bindInstanceAttributes(baseByteOffset);
      }

      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, batch.count);
    }

    if (scissorEnabled) {
      gl.disable(gl.SCISSOR_TEST);
    }
  }

  function replace(page, atlas) {
    if (disposed) {
      throw new Error('WebGL2 frame renderer has been disposed');
    }
    if (typeof page !== 'number') {
      throw new TypeError('page must be a number');
    }
    if (!Number.isInteger(page) || page < 0 || page >= pageSources.length) {
      throw new RangeError(`page (${page}) out of bounds [0, ${pageSources.length})`);
    }
    validateAtlas(atlas);
    pageSources[page] = atlas;

    if (lost || isGlContextLost()) {
      return;
    }

    uploadPageTexture(page, atlas, false);
  }

  function dispose() {
    if (disposed) {
      return;
    }
    disposed = true;
    detachListeners();
    cleanup();
    pageSources.length = 0;
  }

  return {
    draw,
    replace,
    dispose,
    get lost() {
      return lost || isGlContextLost();
    },
  };
}
