// Optional CPU normal-map point light, heightfield→normals, color matrix.
// Pure RGBA bytes. No DOM, no imports.

function requireSize(n, label) {
  if (!Number.isInteger(n) || n <= 0)
    throw new RangeError('Expected positive integer ' + label)
  return n
}

function requireFinite(name, v) {
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new TypeError('Expected finite ' + name)
  return v
}

function isBytes(v) {
  return v instanceof Uint8Array || v instanceof Uint8ClampedArray
}

function requireRgba(buf, pixels, label) {
  if (!isBytes(buf)) throw new TypeError('Expected ' + label + ' RGBA bytes')
  if (buf.length !== pixels * 4)
    throw new RangeError('Expected ' + label + ' length ' + pixels * 4)
  return buf
}

function resolveOut(out, pixels) {
  if (out == null) return new Uint8ClampedArray(pixels * 4)
  if (!isBytes(out)) throw new TypeError('Expected out RGBA bytes')
  if (out.length !== pixels * 4)
    throw new RangeError('Expected out length ' + pixels * 4)
  return out
}

function sampleHeight(heights, w, h, x, y) {
  if (x < 0) x = 0
  else if (x >= w) x = w - 1
  if (y < 0) y = 0
  else if (y >= h) y = h - 1
  return +heights[y * w + x]
}

function quantize(v) {
  const n = (v * 0.5 + 0.5) * 255
  return n < 0 ? 0 : n > 255 ? 255 : (n + 0.5) | 0
}

function clampByte(v) {
  return v < 0 ? 0 : v > 255 ? 255 : (v + 0.5) | 0
}

function readRgb01(src, label) {
  if (src == null) return null
  if (!Array.isArray(src) || src.length < 3)
    throw new TypeError('Expected ' + label + ' [r,g,b]')
  return [
    requireFinite(label + '[0]', src[0]),
    requireFinite(label + '[1]', src[1]),
    requireFinite(label + '[2]', src[2]),
  ]
}

/**
 * Heightfield → RGBA normal map (OpenGL-style encode, Y image-down).
 * @param {ArrayLike<number>} heights length width*height
 * @param {number} width
 * @param {number} height
 * @param {{strength?: number, out?: Uint8Array|Uint8ClampedArray}} [opts]
 * @returns {Uint8Array|Uint8ClampedArray}
 */
export function heightfieldToNormals(heights, width, height, opts = {}) {
  const w = requireSize(width, 'width')
  const h = requireSize(height, 'height')
  const pixels = w * h
  if (heights == null || typeof heights.length !== 'number')
    throw new TypeError('Expected heights array')
  if (heights.length !== pixels)
    throw new RangeError('Expected heights length ' + pixels)
  const strength =
    opts.strength == null ? 1 : requireFinite('strength', opts.strength)
  const out = resolveOut(opts.out, pixels)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = sampleHeight(heights, w, h, x + 1, y) - sampleHeight(heights, w, h, x - 1, y)
      const dy = sampleHeight(heights, w, h, x, y + 1) - sampleHeight(heights, w, h, x, y - 1)
      let nx = -dx * strength
      let ny = -dy * strength
      let nz = 1
      const inv = 1 / Math.hypot(nx, ny, nz)
      nx *= inv
      ny *= inv
      nz *= inv
      const i = (y * w + x) * 4
      out[i] = quantize(nx)
      out[i + 1] = quantize(ny)
      out[i + 2] = quantize(nz)
      out[i + 3] = 255
    }
  }
  return out
}

/**
 * Diffuse RGBA × normal map with one point light → shaded RGBA.
 * Light: {x,y,z?,radius?,intensity?,color?[r,g,b] 0–1, ambient? number|[r,g,b]}.
 * @returns {Uint8Array|Uint8ClampedArray}
 */
export function normalLight(color, normals, width, height, light, opts = {}) {
  const w = requireSize(width, 'width')
  const h = requireSize(height, 'height')
  const pixels = w * h
  const src = requireRgba(color, pixels, 'color')
  const nrm = requireRgba(normals, pixels, 'normals')
  if (!light || typeof light !== 'object') throw new TypeError('Expected light object')
  const lx = requireFinite('light.x', light.x)
  const ly = requireFinite('light.y', light.y)
  const lz = light.z == null ? 32 : requireFinite('light.z', light.z)
  const radius =
    light.radius == null ? Infinity : requireFinite('light.radius', light.radius)
  if (!(radius >= 0)) throw new RangeError('Expected non-negative radius')
  const intensity =
    light.intensity == null ? 1 : requireFinite('light.intensity', light.intensity)
  const lc = readRgb01(light.color, 'light.color') || [1, 1, 1]
  let ar = 0.2
  let ag = 0.2
  let ab = 0.2
  if (light.ambient != null) {
    if (typeof light.ambient === 'number') {
      ar = ag = ab = requireFinite('ambient', light.ambient)
    } else {
      const a = readRgb01(light.ambient, 'ambient')
      ar = a[0]
      ag = a[1]
      ab = a[2]
    }
  }
  const out = resolveOut(opts.out, pixels)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const nx = nrm[i] / 127.5 - 1
      const ny = nrm[i + 1] / 127.5 - 1
      const nz = nrm[i + 2] / 127.5 - 1
      const dx = lx - x
      const dy = ly - y
      const dz = lz
      const dist = Math.hypot(dx, dy, dz)
      let diff = 0
      let att = 0
      if (dist > 0) {
        const inv = 1 / dist
        diff = nx * dx * inv + ny * dy * inv + nz * dz * inv
        if (diff < 0) diff = 0
        if (Number.isFinite(radius) && radius > 0) {
          const t = dist / radius
          att = t >= 1 ? 0 : (1 - t) * (1 - t)
        } else if (radius === 0) {
          att = 0
        } else {
          att = 1
        }
      }
      const lit = intensity * diff * att
      out[i] = clampByte(src[i] * (ar + lc[0] * lit))
      out[i + 1] = clampByte(src[i + 1] * (ag + lc[1] * lit))
      out[i + 2] = clampByte(src[i + 2] * (ab + lc[2] * lit))
      out[i + 3] = src[i + 3]
    }
  }
  return out
}

/**
 * Apply a 4×5 (20-value) color matrix to RGBA bytes (0–1 math, SVG/CSS layout).
 * @param {number[]|Float32Array} matrix length 20
 * @returns {Uint8Array|Uint8ClampedArray}
 */
export function colorMatrix(rgba, width, height, matrix, opts = {}) {
  const w = requireSize(width, 'width')
  const h = requireSize(height, 'height')
  const pixels = w * h
  const src = requireRgba(rgba, pixels, 'rgba')
  if (matrix == null || typeof matrix.length !== 'number')
    throw new TypeError('Expected matrix array')
  if (matrix.length !== 20) throw new RangeError('Expected matrix length 20')
  const m = new Float64Array(20)
  for (let k = 0; k < 20; k++) m[k] = requireFinite('matrix[' + k + ']', matrix[k])
  const out = resolveOut(opts.out, pixels)

  for (let i = 0; i < pixels; i++) {
    const o = i * 4
    const r = src[o] / 255
    const g = src[o + 1] / 255
    const b = src[o + 2] / 255
    const a = src[o + 3] / 255
    out[o] = clampByte((m[0] * r + m[1] * g + m[2] * b + m[3] * a + m[4]) * 255)
    out[o + 1] = clampByte((m[5] * r + m[6] * g + m[7] * b + m[8] * a + m[9]) * 255)
    out[o + 2] = clampByte((m[10] * r + m[11] * g + m[12] * b + m[13] * a + m[14]) * 255)
    out[o + 3] = clampByte((m[15] * r + m[16] * g + m[17] * b + m[18] * a + m[19]) * 255)
  }
  return out
}
