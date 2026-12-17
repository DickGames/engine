const TAU = Math.PI * 2;

const mul = (o, a, b) => {
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
  return o;
};
const persp = (o, f, asp, n, far) => {
  const t = 1 / Math.tan(f * 0.5);
  o.set([t / asp, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + n) / (n - far), -1, 0, 0, (2 * far * n) / (n - far), 0]);
  return o;
};
const look = (o, ex, ey, ez, tx, ty, tz) => {
  let zx = ex - tx,
    zy = ey - ty,
    zz = ez - tz,
    l = Math.hypot(zx, zy, zz) || 1;
  zx /= l;
  zy /= l;
  zz /= l;
  let xx = zz,
    xy = 0,
    xz = -zx;
  l = Math.hypot(xx, xy, xz) || 1;
  xx /= l;
  xy /= l;
  xz /= l;
  const yx = zy * xz - zz * xy,
    yy = zz * xx - zx * xz,
    yz = zx * xy - zy * xx;
  o.set([
    xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
    -(xx * ex + xy * ey + xz * ez), -(yx * ex + yy * ey + yz * ez), -(zx * ex + zy * ey + zz * ez), 1,
  ]);
  return o;
};
const model = (o, px, py, pz, sx, sy, sz, rx, ry, rz) => {
  const cx = Math.cos(rx),
    sxn = Math.sin(rx),
    cy = Math.cos(ry),
    syn = Math.sin(ry),
    cz = Math.cos(rz),
    szn = Math.sin(rz);
  o.set([
    cy * cz, syn * sxn * cz + cx * szn, -cx * syn * cz + sxn * szn, 0,
    -cy * szn, -syn * sxn * szn + cx * cz, cx * syn * szn + sxn * cz, 0,
    syn, -cy * sxn, cx * cy, 0,
    px, py, pz, 1,
  ]);
  if (sx !== 1 || sy !== 1 || sz !== 1) {
    o[0] *= sx;
    o[1] *= sx;
    o[2] *= sx;
    o[4] *= sy;
    o[5] *= sy;
    o[6] *= sy;
    o[8] *= sz;
    o[9] *= sz;
    o[10] *= sz;
  }
  return o;
};
const mkProg = (gl, vs, fs) => {
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('Shader create failed');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) || 'Shader compile failed';
      gl.deleteShader(shader);
      throw new Error(log);
    }
    return shader;
  };
  const vsH = compile(gl.VERTEX_SHADER, vs);
  let fsH = null;
  let program = null;
  try {
    fsH = compile(gl.FRAGMENT_SHADER, fs);
    program = gl.createProgram();
    if (!program) throw new Error('Program create failed');
    gl.attachShader(program, vsH);
    gl.attachShader(program, fsH);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'Program link failed');
    }
    gl.deleteShader(vsH);
    gl.deleteShader(fsH);
    return program;
  } catch (err) {
    gl.deleteShader(vsH);
    if (fsH) gl.deleteShader(fsH);
    if (program) gl.deleteProgram(program);
    throw err;
  }
};

/** Tracks WebGL objects created during box-renderer setup for failure/dispose release. */
function createGlOwner(gl) {
  const programs = [];
  const buffers = [];
  const vaos = [];
  const textures = [];
  const framebuffers = [];
  const renderbuffers = [];
  const track = (list, obj) => {
    if (obj) list.push(obj);
    return obj;
  };
  return {
    program: (p) => track(programs, p),
    buffer: (b) => track(buffers, b),
    vao: (v) => track(vaos, v),
    texture: (t) => track(textures, t),
    framebuffer: (f) => track(framebuffers, f),
    renderbuffer: (r) => track(renderbuffers, r),
    release() {
      for (const p of programs) gl.deleteProgram(p);
      for (const b of buffers) gl.deleteBuffer(b);
      for (const v of vaos) gl.deleteVertexArray(v);
      for (const t of textures) gl.deleteTexture(t);
      for (const f of framebuffers) gl.deleteFramebuffer(f);
      for (const r of renderbuffers) gl.deleteRenderbuffer(r);
      programs.length = 0;
      buffers.length = 0;
      vaos.length = 0;
      textures.length = 0;
      framebuffers.length = 0;
      renderbuffers.length = 0;
    },
  };
}

const cube = new Float32Array([
  -1, -1, 1, 0, 0, 1, 1, -1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 1, -1, -1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 1, -1, 1, 1, 0, 0, 1,
  1, -1, -1, 0, 0, -1, -1, -1, -1, 0, 0, -1, -1, 1, -1, 0, 0, -1, 1, -1, -1, 0, 0, -1, -1, 1, -1, 0, 0, -1, 1, 1, -1, 0, 0, -1,
  -1, 1, 1, 0, 1, 0, -1, 1, -1, 0, 1, 0, -1, -1, -1, 0, 1, 0, -1, 1, 1, 0, 1, 0, -1, -1, -1, 0, 1, 0, -1, -1, 1, 0, 1, 0,
  1, 1, 1, 0, 1, 0, 1, -1, 1, 0, 1, 0, 1, -1, -1, 0, 1, 0, 1, 1, 1, 0, 1, 0, 1, -1, -1, 0, 1, 0, 1, 1, -1, 0, 1, 0,
  -1, -1, -1, -1, 0, 0, 1, -1, -1, -1, 0, 0, 1, -1, 1, -1, 0, 0, -1, -1, -1, -1, 0, 0, 1, -1, 1, -1, 0, 0, -1, -1, 1, -1, 0, 0,
  -1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 1, 1, -1, 1, 0, 0, -1, 1, 1, 1, 0, 0, 1, 1, -1, 1, 0, 0, -1, 1, -1, 1, 0, 0,
]);

const VS = `#version 300 es
layout(location=0) in vec3 aP; layout(location=1) in vec3 aN;
uniform mat4 uM,uVP,uLVP;
out vec3 vW,vN; out vec4 vSh;
void main(){
  vec4 w=uM*vec4(aP,1.); vW=w.xyz;
  vN=mat3(uM)*aN; vSh=uLVP*w;
  gl_Position=uVP*w;
}`;
const FS = `#version 300 es
precision highp float;
in vec3 vW,vN; in vec4 vSh;
uniform vec3 uSun,uEye,uCol;
uniform float uMetal,uRough,uEmit;
uniform highp sampler2DShadow uSh;
out vec4 o;
float sat(float x){return clamp(x,0.,1.);}
vec3 sky(vec3 n){float t=sat(n.y*.5+.5);return mix(vec3(.55,.68,.82),vec3(.12,.22,.42),1.-t);}
float GGX(float NdH,float r){float a=r*r;return a/(3.14159*(NdH*NdH*(a-1.)+1.)*(NdH*NdH*(a-1.)+1.)+1e-4);}
void main(){
  vec3 N=normalize(vN), V=normalize(uEye-vW), L=normalize(uSun);
  vec3 H=normalize(L+V); float NdL=sat(dot(N,L)), NdV=sat(dot(N,V)), NdH=sat(dot(N,H));
  vec3 alb=uCol*(1.-uMetal)+uCol*uMetal;
  float k=pow(uRough+1.,2.)/8.;
  float geom=NdV/(NdV*(1.-k)+k)*NdL/(NdL*(1.-k)+k);
  vec3 f0=mix(vec3(.04),alb,uMetal);
  vec3 fresnel=f0+(1.-f0)*pow(1.-sat(dot(H,V)),5.);
  vec3 diff=alb*(1.-uMetal)*(1.-fresnel)*NdL;
  float sp=GGX(NdH,uRough)*NdL;
  vec3 spec=fresnel*geom*sp/max(4.*NdL*NdV,.001);
  vec3 suv=vec3(vSh.xy/vSh.w*.5+.5,(vSh.z/vSh.w)*.5+.5); float sh=texture(uSh, suv-vec3(0.,0.,.001));
  vec3 lit=(diff+spec)*sh*vec3(1.2,1.,.85)+sky(N)*alb*.68+uCol*uEmit;
  o=vec4(pow(clamp(lit,0.,1.),vec3(1./2.2)),1.);
}`;
const DVS = `#version 300 es
layout(location=0) in vec3 aP;
uniform mat4 uM,uLVP;
void main(){gl_Position=uLVP*uM*vec4(aP,1.);}`;
const DFS = `#version 300 es
precision highp float;
void main(){}`;
const WVS = `#version 300 es
layout(location=0) in vec3 aP;
uniform mat4 uVP;
out vec3 vW;
void main(){vec4 w=vec4(aP.x,aP.y*.02+sin(aP.x*.7+aP.z*.5)*.04,aP.z,1.);vW=w.xyz;gl_Position=uVP*w;}`;
const WFS = `#version 300 es
precision highp float;
in vec3 vW;
uniform vec3 uEye,uSun;
uniform sampler2D uRef;
uniform bool uReflect;
uniform mat4 uRefVP;
out vec4 o;
float sat(float x){return clamp(x,0.,1.);}
void main(){
  vec4 r=uRefVP*vec4(vW,1.); vec2 uv=r.xy/r.w*.5+.5;
  vec3 ref=uReflect?texture(uRef,clamp(uv,0.,1.)).rgb:vec3(.12,.54,.68);
  vec3 N=normalize(vec3(-sin(vW.x*.7+vW.z*.5)*.25,.9,0.));
  vec3 V=normalize(uEye-vW), L=normalize(uSun);
  float fr=pow(1.-sat(dot(N,V)),3.);
  vec3 col=mix(vec3(.006,.19,.23),ref*ref,.24+.55*fr);
  o=vec4(pow(col,vec3(1./2.2)),sat(.75+fr*.25));
}`;

/** @type {import('./boxes.d.mts').BoxRendererResolvedOptions} */
export const DEFAULT_BOX_RENDERER_OPTIONS = Object.freeze({
  water: true,
  waterExtent: 80,
  sun: Object.freeze([0.45, 0.92, 0.25]),
  shadowMapSize: 1024,
  sunDistance: 25,
  lightProjection: Object.freeze({ fovRadians: 0.85, aspect: 1, near: 10, far: 90 }),
  perspective: Object.freeze({ fovRadians: TAU * 0.17, near: 0.4, far: 220 }),
  clearColor: Object.freeze({
    main: Object.freeze([0.45, 0.62, 0.82]),
    reflection: Object.freeze([0.5, 0.65, 0.8]),
    shadow: Object.freeze([1, 1, 1]),
  }),
});

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function rgbTriple(v, label) {
  if (!Array.isArray(v) || v.length < 3) throw new TypeError(`${label} must be a 3-element RGB array`);
  const out = [Number(v[0]), Number(v[1]), Number(v[2])];
  if (out.some((n) => !Number.isFinite(n))) throw new TypeError(`${label} must contain finite numbers`);
  return out;
}

/** @param {unknown} options @returns {import('./boxes.d.mts').BoxRendererResolvedOptions} */
export function normalizeBoxRendererOptions(options) {
  if (options === undefined || options === null) {
    const d = DEFAULT_BOX_RENDERER_OPTIONS;
    return {
      water: d.water,
      waterExtent: d.waterExtent,
      sun: [...d.sun],
      shadowMapSize: d.shadowMapSize,
      sunDistance: d.sunDistance,
      lightProjection: { ...d.lightProjection },
      perspective: { ...d.perspective },
      clearColor: {
        main: [...d.clearColor.main],
        reflection: [...d.clearColor.reflection],
        shadow: [...d.clearColor.shadow],
      },
    };
  }
  if (!isPlainObject(options)) throw new TypeError('options must be a plain object');

  let water = DEFAULT_BOX_RENDERER_OPTIONS.water;
  let waterExtent = DEFAULT_BOX_RENDERER_OPTIONS.waterExtent;
  if (options.water === false) water = false;
  else if (options.water === true || options.water === undefined) water = true;
  else if (isPlainObject(options.water)) {
    water = true;
    if (options.water.extent !== undefined) {
      const extent = Number(options.water.extent);
      if (!Number.isFinite(extent) || extent <= 0) throw new TypeError('options.water.extent must be a positive number');
      waterExtent = extent;
    }
  } else throw new TypeError('options.water must be a boolean or { extent?: number }');

  const shadowMapSize = options.shadowMapSize === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.shadowMapSize : Number(options.shadowMapSize);
  if (!Number.isInteger(shadowMapSize) || shadowMapSize < 64 || shadowMapSize > 4096) {
    throw new TypeError('options.shadowMapSize must be an integer between 64 and 4096');
  }

  const sunDistance =
    options.sunDistance === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.sunDistance : Number(options.sunDistance);
  if (!Number.isFinite(sunDistance) || sunDistance <= 0) throw new TypeError('options.sunDistance must be a positive number');

  const sun = options.sun === undefined ? [...DEFAULT_BOX_RENDERER_OPTIONS.sun] : rgbTriple(options.sun, 'options.sun');

  const lpIn = isPlainObject(options.lightProjection) ? options.lightProjection : {};
  const lightProjection = {
    fovRadians: lpIn.fovRadians === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.lightProjection.fovRadians : Number(lpIn.fovRadians),
    aspect: lpIn.aspect === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.lightProjection.aspect : Number(lpIn.aspect),
    near: lpIn.near === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.lightProjection.near : Number(lpIn.near),
    far: lpIn.far === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.lightProjection.far : Number(lpIn.far),
  };
  if (![lightProjection.fovRadians, lightProjection.aspect, lightProjection.near, lightProjection.far].every(Number.isFinite)) {
    throw new TypeError('options.lightProjection fields must be finite numbers');
  }
  if (lightProjection.near <= 0 || lightProjection.far <= lightProjection.near) {
    throw new TypeError('options.lightProjection requires 0 < near < far');
  }

  const perspIn = isPlainObject(options.perspective) ? options.perspective : {};
  const perspective = {
    fovRadians: perspIn.fovRadians === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.perspective.fovRadians : Number(perspIn.fovRadians),
    near: perspIn.near === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.perspective.near : Number(perspIn.near),
    far: perspIn.far === undefined ? DEFAULT_BOX_RENDERER_OPTIONS.perspective.far : Number(perspIn.far),
  };
  if (![perspective.fovRadians, perspective.near, perspective.far].every(Number.isFinite)) {
    throw new TypeError('options.perspective fields must be finite numbers');
  }
  if (perspective.near <= 0 || perspective.far <= perspective.near) {
    throw new TypeError('options.perspective requires 0 < near < far');
  }

  const baseClear = DEFAULT_BOX_RENDERER_OPTIONS.clearColor;
  let clearColor;
  if (options.clearColor === undefined) {
    clearColor = { main: [...baseClear.main], reflection: [...baseClear.reflection], shadow: [...baseClear.shadow] };
  } else if (Array.isArray(options.clearColor)) {
    const triple = rgbTriple(options.clearColor, 'options.clearColor');
    clearColor = { main: [...triple], reflection: [...triple], shadow: [...triple] };
  } else if (isPlainObject(options.clearColor)) {
    clearColor = {
      main: options.clearColor.main === undefined ? [...baseClear.main] : rgbTriple(options.clearColor.main, 'options.clearColor.main'),
      reflection:
        options.clearColor.reflection === undefined ? [...baseClear.reflection] : rgbTriple(options.clearColor.reflection, 'options.clearColor.reflection'),
      shadow: options.clearColor.shadow === undefined ? [...baseClear.shadow] : rgbTriple(options.clearColor.shadow, 'options.clearColor.shadow'),
    };
  } else throw new TypeError('options.clearColor must be an RGB triple or { main?, reflection?, shadow? }');

  return {
    water,
    waterExtent,
    sun,
    shadowMapSize,
    sunDistance,
    lightProjection,
    perspective,
    clearColor,
  };
}

/** @param {unknown} box @param {number} [index] */
export function validateBox(box, index = 0) {
  const prefix = `boxes[${index}]`;
  if (!isPlainObject(box)) throw new TypeError(`${prefix} must be an object`);
  if (!Array.isArray(box.p) || box.p.length < 3) throw new TypeError(`${prefix}.p must be a 3-element position array`);
  if (!Array.isArray(box.size) || box.size.length < 3) throw new TypeError(`${prefix}.size must be a 3-element size array`);
  if (!Array.isArray(box.color) || box.color.length < 3) throw new TypeError(`${prefix}.color must be a 3-element color array`);
  for (const key of ['p', 'size', 'color']) {
    if (box[key].some((n) => !Number.isFinite(Number(n)))) throw new TypeError(`${prefix}.${key} must contain finite numbers`);
  }
  if (box.rot !== undefined) {
    if (!Array.isArray(box.rot) || box.rot.length < 3) throw new TypeError(`${prefix}.rot must be a 3-element rotation array`);
    if (box.rot.some((n) => !Number.isFinite(Number(n)))) throw new TypeError(`${prefix}.rot must contain finite numbers`);
  }
  for (const key of ['metal', 'rough', 'emissive']) {
    if (box[key] !== undefined && !Number.isFinite(Number(box[key]))) throw new TypeError(`${prefix}.${key} must be a finite number`);
  }
}

/** @param {unknown} boxes */
export function validateBoxList(boxes) {
  if (!Array.isArray(boxes)) throw new TypeError('boxes must be an array');
  for (let i = 0; i < boxes.length; i++) validateBox(boxes[i], i);
}

/** @param {unknown} camera */
export function validateBoxRendererCamera(camera) {
  if (!isPlainObject(camera)) throw new TypeError('camera must be an object');
  if (!Array.isArray(camera.eye) || camera.eye.length < 3) throw new TypeError('camera.eye must be a 3-element array');
  if (!Array.isArray(camera.target) || camera.target.length < 3) throw new TypeError('camera.target must be a 3-element array');
  if (camera.eye.some((n) => !Number.isFinite(Number(n))) || camera.target.some((n) => !Number.isFinite(Number(n)))) {
    throw new TypeError('camera.eye and camera.target must contain finite numbers');
  }
  if (camera.viewport !== undefined) {
    if (!Array.isArray(camera.viewport) || camera.viewport.length < 4) {
      throw new TypeError('camera.viewport must be a 4-element array [x, y, w, h]');
    }
    if (camera.viewport.some((n) => !Number.isFinite(Number(n)))) throw new TypeError('camera.viewport must contain finite numbers');
    const [, , w, h] = camera.viewport;
    if (w <= 0 || h <= 0) throw new TypeError('camera.viewport width and height must be positive');
  }
  if (camera.reflections !== undefined && typeof camera.reflections !== 'boolean') {
    throw new TypeError('camera.reflections must be a boolean when provided');
  }
}

function waterMesh(extent) {
  const e = extent;
  return new Float32Array([-e, 0, -e, e, 0, -e, e, 0, e, -e, 0, -e, e, 0, e, -e, 0, e]);
}

/**
 * @param {HTMLCanvasElement} canvas
 * @param {import('./boxes.d.mts').BoxRendererOptions} [options]
 */
export function createBoxRenderer(canvas, options) {
  if (!canvas) throw new TypeError('canvas is required');
  const opts = normalizeBoxRendererOptions(options);
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: true, stencil: false });
  if (!gl) throw new Error('WebGL2 required');

  const waterEnabled = opts.water !== false;
  const owner = createGlOwner(gl);

  try {
    const prog = owner.program(mkProg(gl, VS, FS));
    const dprog = owner.program(mkProg(gl, DVS, DFS));
    const wprog = waterEnabled ? owner.program(mkProg(gl, WVS, WFS)) : null;

    const vao = owner.vao(gl.createVertexArray());
    const vbo = owner.buffer(gl.createBuffer());
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, cube, gl.STATIC_DRAW);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.enableVertexAttribArray(1);

    const mkFbo = (w, h, clr) => {
      const fb = owner.framebuffer(gl.createFramebuffer());
      const tx = owner.texture(gl.createTexture());
      gl.bindTexture(gl.TEXTURE_2D, tx);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        clr ? gl.RGBA8 : gl.DEPTH_COMPONENT24,
        w,
        h,
        0,
        clr ? gl.RGBA : gl.DEPTH_COMPONENT,
        clr ? gl.UNSIGNED_BYTE : gl.UNSIGNED_INT,
        null,
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (!clr) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, clr ? gl.COLOR_ATTACHMENT0 : gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tx, 0);
      let rb = null;
      if (clr) {
        rb = owner.renderbuffer(gl.createRenderbuffer());
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
      }
      if (!clr) gl.drawBuffers([gl.NONE]), gl.readBuffer(gl.NONE);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete render target');
      return { fb, tx, rb };
    };

    const refDim = (v) => (Number.isFinite(v) && v >= 1 ? Math.floor(v) : 1);
    let lw = refDim(canvas.width);
    let lh = refDim(canvas.height);

    const shF = mkFbo(opts.shadowMapSize, opts.shadowMapSize, 0);
    const refF = waterEnabled ? mkFbo(lw, lh, 1) : null;

    let wvao = null;
    let wvbo = null;
    if (waterEnabled) {
      wvao = owner.vao(gl.createVertexArray());
      wvbo = owner.buffer(gl.createBuffer());
      gl.bindVertexArray(wvao);
      gl.bindBuffer(gl.ARRAY_BUFFER, wvbo);
      gl.bufferData(gl.ARRAY_BUFFER, waterMesh(opts.waterExtent), gl.STATIC_DRAW);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(0);
    }

    const tmpM = new Float32Array(16);
    const tmpV = new Float32Array(16);
    const tmpP = new Float32Array(16);
    const tmpVP = new Float32Array(16);
    const tmpLV = new Float32Array(16);
    const tmpLVP = new Float32Array(16);
    const tmpR = new Float32Array(16);
    const U = (p, n) => gl.getUniformLocation(p, n);
    const uM = U(prog, 'uM');
    const uVP = U(prog, 'uVP');
    const uLVP = U(prog, 'uLVP');
    const uSun = U(prog, 'uSun');
    const uEye = U(prog, 'uEye');
    const uCol = U(prog, 'uCol');
    const uMetal = U(prog, 'uMetal');
    const uRough = U(prog, 'uRough');
    const uEmit = U(prog, 'uEmit');
    const uSh = U(prog, 'uSh');
    const duM = U(dprog, 'uM');
    const duLVP = U(dprog, 'uLVP');
    /** @type {{ wuReflect: WebGLUniformLocation | null, wuVP: WebGLUniformLocation | null, wuEye: WebGLUniformLocation | null, wuSun: WebGLUniformLocation | null, wuRef: WebGLUniformLocation | null, wuRefVP: WebGLUniformLocation | null }} */
    const wu = waterEnabled
      ? {
          wuReflect: U(wprog, 'uReflect'),
          wuVP: U(wprog, 'uVP'),
          wuEye: U(wprog, 'uEye'),
          wuSun: U(wprog, 'uSun'),
          wuRef: U(wprog, 'uRef'),
          wuRefVP: U(wprog, 'uRefVP'),
        }
      : {
          wuReflect: null,
          wuVP: null,
          wuEye: null,
          wuSun: null,
          wuRef: null,
          wuRefVP: null,
        };

    let disposed = false;

    const resizeRef = () => {
      if (disposed || !refF) return;
      const w = refDim(canvas.width);
      const h = refDim(canvas.height);
      if (w === lw && h === lh) return;
      gl.bindTexture(gl.TEXTURE_2D, refF.tx);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      if (refF.rb) {
        gl.bindRenderbuffer(gl.RENDERBUFFER, refF.rb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, refF.fb);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Incomplete render target');
      lw = w;
      lh = h;
    };

    const drawBoxes = (boxes, p, vpMat, lvp) => {
      gl.useProgram(p === dprog ? dprog : prog);
      const lM = p === dprog ? duM : uM;
      if (p === prog) gl.uniformMatrix4fv(uVP, false, vpMat);
      gl.uniformMatrix4fv(p === dprog ? duLVP : uLVP, false, lvp);
      for (const b of boxes) {
        const r = b.rot || [0, 0, 0];
        model(tmpM, b.p[0], b.p[1], b.p[2], b.size[0] * 0.5, b.size[1] * 0.5, b.size[2] * 0.5, r[0], r[1], r[2]);
        gl.uniformMatrix4fv(lM, false, tmpM);
        if (p === prog) {
          gl.uniform3fv(uCol, b.color);
          gl.uniform1f(uMetal, b.metal ?? 0);
          gl.uniform1f(uRough, b.rough ?? 0.55);
          gl.uniform1f(uEmit, b.emissive ?? 0);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 36);
      }
    };

    const lightVP = (eye, target) => {
      const lp = opts.lightProjection;
      look(tmpLV, eye[0], eye[1], eye[2], target[0], target[1], target[2]);
      persp(tmpP, lp.fovRadians, lp.aspect, lp.near, lp.far);
      return mul(tmpLVP, tmpP, tmpLV);
    };

    const sun = opts.sun;
    const clear = opts.clearColor;
    const perspOpt = opts.perspective;

    return {
      render(boxes, camera) {
        if (disposed) throw new Error('BoxRenderer disposed');

        if (waterEnabled) resizeRef();
        const [ex, ey, ez] = camera.eye;
        const [tx, ty, tz] = camera.target;
        const vp = camera.viewport;
        const cw = canvas.width;
        const ch = canvas.height;
        const vx = vp ? vp[0] : 0;
        const vy = vp ? vp[1] : 0;
        const vw = vp ? vp[2] : cw;
        const vh = vp ? vp[3] : ch;
        const asp = vw / Math.max(vh, 1);
        look(tmpV, ex, ey, ez, tx, ty, tz);
        persp(tmpP, perspOpt.fovRadians, asp, perspOpt.near, perspOpt.far);
        mul(tmpVP, tmpP, tmpV);
        const d = opts.sunDistance;
        lightVP([tx + sun[0] * d, ty + sun[1] * d, tz + sun[2] * d], [tx, ty, tz]);

        gl.bindFramebuffer(gl.FRAMEBUFFER, shF.fb);
        gl.viewport(0, 0, opts.shadowMapSize, opts.shadowMapSize);
        gl.enable(gl.DEPTH_TEST);
        gl.clearColor(clear.shadow[0], clear.shadow[1], clear.shadow[2], 1);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.bindVertexArray(vao);
        drawBoxes(boxes, dprog, tmpVP, tmpLVP);
        gl.disable(gl.CULL_FACE);

        const useReflection = waterEnabled && camera.reflections !== false;
        if (useReflection) {
          look(tmpLV, ex, -ey, ez, tx, -ty, tz);
          persp(tmpP, perspOpt.fovRadians, asp, perspOpt.near, perspOpt.far);
          mul(tmpR, tmpP, tmpLV);
          gl.bindFramebuffer(gl.FRAMEBUFFER, refF.fb);
          gl.viewport(0, 0, lw, lh);
          gl.clearColor(clear.reflection[0], clear.reflection[1], clear.reflection[2], 1);
          gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          gl.disable(gl.CULL_FACE);
          gl.useProgram(prog);
          gl.bindVertexArray(vao);
          gl.uniform3fv(uSun, sun);
          gl.uniform3fv(uEye, [ex, -ey, ez]);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, shF.tx);
          gl.uniform1i(uSh, 0);
          drawBoxes(
            boxes.filter((b) => b.p[1] + b.size[1] * 0.5 > 0),
            prog,
            tmpR,
            tmpLVP,
          );
        }

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(vx, ch - vy - vh, vw, vh);
        gl.scissor(vx, ch - vy - vh, vw, vh);
        gl.enable(gl.SCISSOR_TEST);
        gl.clearColor(clear.main[0], clear.main[1], clear.main[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(prog);
        gl.bindVertexArray(vao);
        gl.uniform3fv(uSun, sun);
        gl.uniform3fv(uEye, camera.eye);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, shF.tx);
        gl.uniform1i(uSh, 0);
        drawBoxes(boxes, prog, tmpVP, tmpLVP);

        if (waterEnabled) {
          gl.enable(gl.BLEND);
          gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.useProgram(wprog);
          gl.bindVertexArray(wvao);
          gl.uniform1i(wu.wuReflect, useReflection ? 1 : 0);
          gl.uniformMatrix4fv(wu.wuVP, false, tmpVP);
          gl.uniform3fv(wu.wuEye, camera.eye);
          gl.uniform3fv(wu.wuSun, sun);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, refF.tx);
          gl.uniform1i(wu.wuRef, 1);
          gl.uniformMatrix4fv(wu.wuRefVP, false, useReflection ? tmpR : tmpVP);
          gl.depthMask(false);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
          gl.depthMask(true);
          gl.disable(gl.BLEND);
        }

        gl.disable(gl.SCISSOR_TEST);
      },
      resize() {
        if (disposed) throw new Error('BoxRenderer disposed');
        resizeRef();
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        owner.release();
      },
    };
  } catch (err) {
    owner.release();
    throw err;
  }
}