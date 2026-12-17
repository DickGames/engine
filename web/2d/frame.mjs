// Optional advanced 2D sprite frame v1. Sixteen floats per instance; batched by
// page/filter/clip. Independent from compact createCommands. No imports.
const FLOATS = 16
const VERSION = 1

function requireFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new TypeError('Expected finite ' + name)
  return value
}

function requireClip(clip) {
  if (clip == null) return null
  if (!Array.isArray(clip) || clip.length !== 4)
    throw new TypeError('Expected clip null or [x,y,w,h]')
  const out = new Array(4)
  for (let i = 0; i < 4; i++) {
    if (!Number.isInteger(clip[i])) throw new TypeError('Expected integer clip values')
    out[i] = clip[i]
  }
  return out
}

function sameClip(a, b) {
  if (a === b) return true
  if (!a || !b) return false
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3]
}

export function createFrame(capacity = 256) {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new RangeError('Expected a positive capacity')
  const data = new Float32Array(capacity * FLOATS)
  const batches = []
  const pool = []
  let count = 0

  function releaseBatches() {
    for (let i = 0; i < batches.length; i++) pool.push(batches[i])
    batches.length = 0
  }

  return {
    version: VERSION,
    data,
    get count() {
      return count
    },
    batches,
    reset() {
      count = 0
      releaseBatches()
    },
    sprite(
      x,
      y,
      w,
      h,
      {
        u = 0,
        v = 0,
        uw = 1,
        vh = 1,
        opacity = 1,
        pivotX = 0,
        pivotY = 0,
        rotation = 0,
        r = 1,
        g = 1,
        b = 1,
        flipX = false,
        flipY = false,
        page = 0,
        filter = 'nearest',
        clip = null,
      } = {},
    ) {
      if (count >= capacity)
        throw new Error(
          'Frame buffer full (count=' + count + ' capacity=' + capacity + ')',
        )
      requireFinite('x', x)
      requireFinite('y', y)
      requireFinite('w', w)
      requireFinite('h', h)
      requireFinite('u', u)
      requireFinite('v', v)
      requireFinite('uw', uw)
      requireFinite('vh', vh)
      requireFinite('opacity', opacity)
      requireFinite('pivotX', pivotX)
      requireFinite('pivotY', pivotY)
      requireFinite('rotation', rotation)
      requireFinite('r', r)
      requireFinite('g', g)
      requireFinite('b', b)
      if (typeof flipX !== 'boolean' || typeof flipY !== 'boolean')
        throw new TypeError('Expected boolean flipX/flipY')
      if (!Number.isSafeInteger(page) || page < 0)
        throw new RangeError('Expected nonnegative integer page')
      if (filter !== 'nearest' && filter !== 'linear')
        throw new RangeError('Expected filter "nearest" or "linear"')
      const clipCopy = requireClip(clip)

      let uu = u
      let vv = v
      let uuw = uw
      let vvh = vh
      if (flipX) {
        uu = u + uw
        uuw = -uw
      }
      if (flipY) {
        vv = v + vh
        vvh = -vh
      }

      const last = batches.length ? batches[batches.length - 1] : null
      if (
        last &&
        last.page === page &&
        last.filter === filter &&
        sameClip(last.clip, clipCopy)
      ) {
        last.count++
      } else {
        const batch = pool.pop() || {
          start: 0,
          count: 0,
          page: 0,
          filter: 'nearest',
          clip: null,
        }
        batch.start = count
        batch.count = 1
        batch.page = page
        batch.filter = filter
        batch.clip = clipCopy
        batches.push(batch)
      }

      const o = count * FLOATS
      data[o] = x
      data[o + 1] = y
      data[o + 2] = w
      data[o + 3] = h
      data[o + 4] = uu
      data[o + 5] = vv
      data[o + 6] = uuw
      data[o + 7] = vvh
      data[o + 8] = opacity
      data[o + 9] = pivotX
      data[o + 10] = pivotY
      data[o + 11] = rotation
      data[o + 12] = r
      data[o + 13] = g
      data[o + 14] = b
      data[o + 15] = 0
      count++
    },
  }
}
