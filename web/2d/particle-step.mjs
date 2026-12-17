// CPU reference for WGSL particle integrate: interleaved Float32Array [x,y,vx,vy].
// Positions are normalized and wrap with fract (including negatives). No imports.

const f32 = Math.fround

/** WGSL fract(e) = e - floor(e); result in [0, 1) for finite e. */
function fract(x) {
  return f32(x - Math.floor(x))
}

/**
 * In-place step: position = fract(position + dt * velocity) for each particle.
 * Uses f32 rounding to match WGSL. Velocity unchanged.
 * @param {Float32Array} data length multiple of 4: [x,y,vx,vy]…
 * @param {number} dt seconds
 * @returns {Float32Array} same buffer
 */
export function stepParticles(data, dt) {
  if (!(data instanceof Float32Array)) throw new TypeError('Expected Float32Array data')
  if (data.length % 4 !== 0) throw new RangeError('Expected length multiple of 4')
  if (typeof dt !== 'number' || !Number.isFinite(dt)) throw new TypeError('Expected finite dt')
  const d = f32(dt)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = fract(f32(data[i] + f32(d * data[i + 2])))
    data[i + 1] = fract(f32(data[i + 1] + f32(d * data[i + 3])))
  }
  return data
}
