const FLOATS_PER_SPRITE = 9;
const BYTES_PER_SPRITE = FLOATS_PER_SPRITE * Float32Array.BYTES_PER_ELEMENT;
const INITIAL_CAPACITY = 64;

const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

layout(location = 0) in vec4 aRect;
layout(location = 1) in vec4 aUv;
layout(location = 2) in float aOpacity;

uniform vec2 uViewport;

out vec2 vUv;
out float vOpacity;

void main() {
  vec2 corner = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  vec2 pos = aRect.xy + corner * aRect.zw;
  vec2 ndc = vec2(
    (pos.x / uViewport.x) * 2.0 - 1.0,
    1.0 - (pos.y / uViewport.y) * 2.0
  );
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aUv.xy + corner * aUv.zw;
  vOpacity = clamp(aOpacity, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

uniform sampler2D uAtlas;

in vec2 vUv;
in float vOpacity;

out vec4 outColor;

void main() {
  outColor = texture(uAtlas, vUv) * vOpacity;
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

export function createWebGL2(canvas, atlas) {
  validateCanvas(canvas);
  validateAtlas(atlas);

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

  let vertexShader = null;
  let fragmentShader = null;
  let program = null;
  let vao = null;
  let instanceBuffer = null;
  let atlasTexture = null;
  let viewportLocation = null;
  let instanceCapacity = 0;
  let viewportWidth = 0;
  let viewportHeight = 0;
  let disposed = false;

  const cleanup = () => {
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
    if (atlasTexture) {
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteTexture(atlasTexture);
      atlasTexture = null;
    }
    if (program) {
      gl.useProgram(null);
      gl.deleteProgram(program);
      program = null;
    }
    viewportLocation = null;
    instanceCapacity = 0;
    viewportWidth = 0;
    viewportHeight = 0;
  };

  try {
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
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, BYTES_PER_SPRITE, 0);
    gl.vertexAttribDivisor(0, 1);

    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, BYTES_PER_SPRITE, 16);
    gl.vertexAttribDivisor(1, 1);

    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, BYTES_PER_SPRITE, 32);
    gl.vertexAttribDivisor(2, 1);

    atlasTexture = gl.createTexture();
    if (!atlasTexture) {
      throw new Error('Failed to create WebGL2 atlas texture');
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, atlas);

    gl.useProgram(program);
    gl.uniform1i(atlasLocation, 0);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
  } catch (error) {
    cleanup();
    throw error;
  }

  function draw(commands) {
    if (disposed) {
      throw new Error('WebGL2 backend has been disposed');
    }
    validateCommands(commands);

    if (typeof gl.isContextLost === 'function' && gl.isContextLost()) {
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

    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const { data, count } = commands;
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
      gl.bufferData(gl.ARRAY_BUFFER, nextCapacity * BYTES_PER_SPRITE, gl.DYNAMIC_DRAW);
      instanceCapacity = nextCapacity;
    }

    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * FLOATS_PER_SPRITE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, atlasTexture);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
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
