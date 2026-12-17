// Optional deterministic fixed-capacity CPU particle pool. Lifetime, gravity,
// dense recycle, createFrame draw, reset. No module imports. No RNG.

function requireCapacity(capacity) {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new RangeError('Expected a positive capacity')
  return capacity
}

function requireFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new TypeError('Expected finite ' + name)
  return value
}

function swap(a, i, j) {
  const t = a[i]
  a[i] = a[j]
  a[j] = t
}

/**
 * @param {number} capacity fixed pool size
 * @param {{gravityX?: number, gravityY?: number}} [opts]
 */
export function createParticles(capacity, opts = {}) {
  const cap = requireCapacity(capacity)
  let gravityX = requireFinite('gravityX', opts.gravityX ?? 0)
  let gravityY = requireFinite('gravityY', opts.gravityY ?? 0)

  const x = new Float32Array(cap)
  const y = new Float32Array(cap)
  const vx = new Float32Array(cap)
  const vy = new Float32Array(cap)
  const life = new Float32Array(cap)
  const maxLife = new Float32Array(cap)
  const size = new Float32Array(cap)
  const r = new Float32Array(cap)
  const g = new Float32Array(cap)
  const b = new Float32Array(cap)
  const opacity = new Float32Array(cap)
  let count = 0

  function kill(i) {
    const last = count - 1
    if (i !== last) {
      swap(x, i, last)
      swap(y, i, last)
      swap(vx, i, last)
      swap(vy, i, last)
      swap(life, i, last)
      swap(maxLife, i, last)
      swap(size, i, last)
      swap(r, i, last)
      swap(g, i, last)
      swap(b, i, last)
      swap(opacity, i, last)
    }
    count = last
  }

  return {
    version: 1,
    capacity: cap,
    get count() {
      return count
    },
    get gravityX() {
      return gravityX
    },
    get gravityY() {
      return gravityY
    },
    setGravity(gx, gy) {
      gravityX = requireFinite('gravityX', gx)
      gravityY = requireFinite('gravityY', gy)
    },
    /** Dense SoA views for the live prefix `[0, count)`. */
    data: {x, y, vx, vy, life, maxLife, size, r, g, b, opacity},

    /**
     * Spawn one particle. Returns false when the pool is full.
     * All kinematics are explicit — no randomness.
     */
    emit({
      x: px,
      y: py,
      vx: pvx = 0,
      vy: pvy = 0,
      life: lifeSec,
      size: psz = 1,
      r: pr = 1,
      g: pg = 1,
      b: pb = 1,
      opacity: po = 1,
    } = {}) {
      if (count >= cap) return false
      requireFinite('x', px)
      requireFinite('y', py)
      requireFinite('vx', pvx)
      requireFinite('vy', pvy)
      requireFinite('life', lifeSec)
      if (!(lifeSec > 0)) throw new RangeError('Expected positive life')
      requireFinite('size', psz)
      requireFinite('r', pr)
      requireFinite('g', pg)
      requireFinite('b', pb)
      requireFinite('opacity', po)
      const i = count++
      x[i] = px
      y[i] = py
      vx[i] = pvx
      vy[i] = pvy
      life[i] = lifeSec
      maxLife[i] = lifeSec
      size[i] = psz
      r[i] = pr
      g[i] = pg
      b[i] = pb
      opacity[i] = po
      return true
    },

    /** Integrate gravity and velocity; recycle expired particles. `dt` in seconds. */
    update(dt) {
      requireFinite('dt', dt)
      if (!(dt > 0)) return
      let i = 0
      while (i < count) {
        vx[i] += gravityX * dt
        vy[i] += gravityY * dt
        x[i] += vx[i] * dt
        y[i] += vy[i] * dt
        life[i] -= dt
        if (!(life[i] > 0)) kill(i)
        else i++
      }
    },

    /**
     * Emit one sprite per live particle into an advanced createFrame buffer.
     * Opacity fades by remaining life / maxLife unless `fade` is false.
     */
    draw(
      frame,
      {
        u = 0,
        v = 0,
        uw = 1,
        vh = 1,
        page = 0,
        filter = 'nearest',
        clip = null,
        pivotX = 0.5,
        pivotY = 0.5,
        fade = true,
      } = {},
    ) {
      if (!frame || typeof frame.sprite !== 'function')
        throw new TypeError('Expected a frame with sprite()')
      for (let i = 0; i < count; i++) {
        const s = size[i]
        const lifeT = maxLife[i] > 0 ? life[i] / maxLife[i] : 0
        const a = fade ? opacity[i] * lifeT : opacity[i]
        if (!(a > 0) || !(s > 0)) continue
        frame.sprite(x[i] - s * pivotX, y[i] - s * pivotY, s, s, {
          u,
          v,
          uw,
          vh,
          opacity: a,
          pivotX: 0,
          pivotY: 0,
          r: r[i],
          g: g[i],
          b: b[i],
          page,
          filter,
          clip,
        })
      }
    },

    reset() {
      count = 0
    },
  }
}
