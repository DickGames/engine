/**
 * In-place step: position = fract(position + dt * velocity) for each particle.
 * Uses f32 rounding to match WGSL. Velocity unchanged.
 * `data` length must be a multiple of 4: `[x, y, vx, vy]...`.
 */
export function stepParticles(data: Float32Array, dt: number): Float32Array;
