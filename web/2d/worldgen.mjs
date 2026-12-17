// Deterministic 2D height chunk generator: seeded multiscale value noise in
// integer world space (seamless across negative chunk borders), slope cost
// grid, and sparse tile overrides with edits roundtrip. No imports.

function requireSafeInt(name, value) {
  if (!Number.isSafeInteger(value)) throw new TypeError('Expected integer ' + name)
  return value
}

function requirePositiveInt(name, value) {
  requireSafeInt(name, value)
  if (value < 1) throw new RangeError('Expected positive integer ' + name)
  return value
}

function requireFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError('Expected finite ' + name)
  }
  return value
}

function requirePositiveFinite(name, value) {
  requireFinite(name, value)
  if (!(value > 0)) throw new RangeError('Expected positive ' + name)
  return value
}

function cellKey(x, y) {
  return x + ',' + y
}

/** Integer lattice hash → [0, 1). Works for negative lattice coords. */
function hash2(ix, iy, seed) {
  let n = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263)
  n = (n + Math.imul(seed | 0, 1442695041)) | 0
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/** Bilinear value noise at continuous (x, y). */
function valueNoise(x, y, seed) {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = fade(x - x0)
  const fy = fade(y - y0)
  const v00 = hash2(x0, y0, seed)
  const v10 = hash2(x0 + 1, y0, seed)
  const v01 = hash2(x0, y0 + 1, seed)
  const v11 = hash2(x0 + 1, y0 + 1, seed)
  const a = v00 + (v10 - v00) * fx
  const b = v01 + (v11 - v01) * fx
  return a + (b - a) * fy
}

function fbm(wx, wy, seed, octaves, frequency, lacunarity, persistence) {
  let amp = 1
  let freq = frequency
  let sum = 0
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += valueNoise(wx * freq, wy * freq, (seed + o * 1013) | 0) * amp
    norm += amp
    amp *= persistence
    freq *= lacunarity
  }
  return sum / norm
}

function slopeOf(wx, wy, sample) {
  const dx = Math.abs(sample(wx + 1, wy) - sample(wx - 1, wy)) * 0.5
  const dy = Math.abs(sample(wx, wy + 1) - sample(wx, wy - 1)) * 0.5
  return Math.hypot(dx, dy)
}

/** Map slope to path cost: 0 blocked above maxSlope, else 1..255. */
function costFromSlope(slope, maxSlope) {
  if (!(maxSlope > 0)) return 1
  if (slope >= maxSlope) return 0
  const t = slope / maxSlope
  return 1 + Math.min(254, (t * 254 + 0.5) | 0)
}

function defaultTile(height) {
  if (height < 0.28) return 0
  if (height < 0.45) return 1
  if (height < 0.7) return 2
  return 3
}

/**
 * @param {{
 *   seed?: number,
 *   size?: number,
 *   octaves?: number,
 *   frequency?: number,
 *   lacunarity?: number,
 *   persistence?: number,
 *   maxSlope?: number,
 *   tile?: (height: number, wx: number, wy: number) => number,
 * }} [options]
 */
export function createWorldgen(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const seed = opts.seed == null ? 0 : requireSafeInt('seed', opts.seed)
  const size = opts.size == null ? 16 : requirePositiveInt('size', opts.size)
  const octaves = opts.octaves == null ? 4 : requirePositiveInt('octaves', opts.octaves)
  const frequency =
    opts.frequency == null ? 0.05 : requirePositiveFinite('frequency', opts.frequency)
  const lacunarity =
    opts.lacunarity == null ? 2 : requirePositiveFinite('lacunarity', opts.lacunarity)
  const persistence =
    opts.persistence == null ? 0.5 : requirePositiveFinite('persistence', opts.persistence)
  const maxSlope =
    opts.maxSlope == null ? 0.35 : requirePositiveFinite('maxSlope', opts.maxSlope)
  const tileFn = opts.tile == null ? defaultTile : opts.tile
  if (typeof tileFn !== 'function') throw new TypeError('Expected tile function')

  const overrides = new Map()

  function sample(wx, wy) {
    return fbm(wx, wy, seed, octaves, frequency, lacunarity, persistence)
  }

  function baseTile(wx, wy, height) {
    return tileFn(height, wx, wy) | 0
  }

  function resolveTile(wx, wy, height) {
    const key = cellKey(wx, wy)
    if (overrides.has(key)) return overrides.get(key)
    return baseTile(wx, wy, height)
  }

  function requireWorld(wx, wy) {
    requireSafeInt('wx', wx)
    requireSafeInt('wy', wy)
  }

  return {
    seed,
    size,
    octaves,
    frequency,
    lacunarity,
    persistence,
    maxSlope,

    /** Height in [0, 1] at integer world cell. */
    height(wx, wy) {
      requireWorld(wx, wy)
      return sample(wx, wy)
    },

    /** Slope magnitude at integer world cell. */
    slope(wx, wy) {
      requireWorld(wx, wy)
      return slopeOf(wx, wy, sample)
    },

    /** Enter cost 0..255 at integer world cell. */
    cost(wx, wy) {
      requireWorld(wx, wy)
      return costFromSlope(slopeOf(wx, wy, sample), maxSlope)
    },

    /** Effective tile id (override or height-derived). */
    tile(wx, wy) {
      requireWorld(wx, wy)
      return resolveTile(wx, wy, sample(wx, wy))
    },

    /**
     * Generate one chunk at integer chunk coords (may be negative).
     * Row-major local [0..size): world = cx*size+lx, cy*size+ly.
     * @returns {{cx:number,cy:number,size:number,heights:Float32Array,costs:Uint8Array,tiles:Int32Array}}
     */
    chunk(cx, cy) {
      requireSafeInt('cx', cx)
      requireSafeInt('cy', cy)
      const n = size * size
      const heights = new Float32Array(n)
      const costs = new Uint8Array(n)
      const tiles = new Int32Array(n)
      const ox = cx * size
      const oy = cy * size
      for (let ly = 0; ly < size; ly++) {
        for (let lx = 0; lx < size; lx++) {
          const i = ly * size + lx
          const wx = ox + lx
          const wy = oy + ly
          const h = sample(wx, wy)
          heights[i] = h
          costs[i] = costFromSlope(slopeOf(wx, wy, sample), maxSlope)
          tiles[i] = resolveTile(wx, wy, h)
        }
      }
      return {cx, cy, size, heights, costs, tiles}
    },

    /** Sparse override; omit tile to clear. */
    setTile(wx, wy, tile) {
      requireWorld(wx, wy)
      const key = cellKey(wx, wy)
      if (tile === undefined) {
        overrides.delete(key)
        return
      }
      if (!Number.isSafeInteger(tile)) throw new TypeError('Expected integer tile')
      overrides.set(key, tile)
    },

    /** Sorted sparse edits [[wx, wy, tile], ...]. */
    edits() {
      const out = []
      for (const [key, tile] of overrides) {
        const comma = key.indexOf(',')
        out.push([Number(key.slice(0, comma)), Number(key.slice(comma + 1)), tile])
      }
      out.sort((a, b) => a[0] - b[0] || a[1] - b[1])
      return out
    },

    /** Replace all overrides from edits(); empty clears. */
    restore(edits) {
      if (!Array.isArray(edits)) throw new TypeError('Expected edits array')
      const next = new Map()
      for (let i = 0; i < edits.length; i++) {
        const e = edits[i]
        if (!Array.isArray(e) || e.length < 3) {
          throw new TypeError('Expected [wx, wy, tile] edit')
        }
        const wx = e[0]
        const wy = e[1]
        const tile = e[2]
        requireWorld(wx, wy)
        if (!Number.isSafeInteger(tile)) throw new TypeError('Expected integer tile')
        next.set(cellKey(wx, wy), tile)
      }
      overrides.clear()
      for (const [k, v] of next) overrides.set(k, v)
      return this.edits()
    },
  }
}

export default createWorldgen
