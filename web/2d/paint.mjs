// Canvas 2D consumer for advanced frame v1. Exact RGB multiply via cached
// getImageData on an offscreen surface. No module imports.
const FLOATS = 16
const VERSION = 1
const CACHE_LIMIT = 64

function requireAtlas(atlas, label) {
  if (!atlas || typeof atlas !== 'object') throw new TypeError('Expected ' + label)
  if (!Number.isInteger(atlas.width) || atlas.width <= 0)
    throw new RangeError('Expected positive integer ' + label + '.width')
  if (!Number.isInteger(atlas.height) || atlas.height <= 0)
    throw new RangeError('Expected positive integer ' + label + '.height')
  return atlas
}

function validateClip(clip) {
  if (clip == null) return null
  if (!Array.isArray(clip) || clip.length !== 4)
    throw new TypeError('Expected clip null or [x,y,w,h]')
  for (let i = 0; i < 4; i++) {
    if (!Number.isInteger(clip[i])) throw new TypeError('Expected integer clip values')
  }
  return clip
}

function validateFrame(frame, pageCount) {
  if (!frame || typeof frame !== 'object') throw new TypeError('Expected a frame')
  if (frame.version !== VERSION) throw new RangeError('Expected frame.version 1')
  const {data, count, batches} = frame
  if (!(data instanceof Float32Array)) throw new TypeError('Expected Float32Array data')
  if (!Number.isInteger(count) || count < 0)
    throw new RangeError('Expected non-negative integer count')
  if (data.length < count * FLOATS)
    throw new RangeError('Frame data shorter than count')
  if (!Array.isArray(batches)) throw new TypeError('Expected batches array')
  let cursor = 0
  for (let i = 0; i < batches.length; i++) {
    const batch = batches[i]
    if (!batch || typeof batch !== 'object') throw new TypeError('Invalid batch')
    const {start, count: n, page, filter} = batch
    if (!Number.isInteger(start) || start !== cursor)
      throw new RangeError('Batches must be contiguous from 0')
    if (!Number.isInteger(n) || n < 0) throw new RangeError('Invalid batch count')
    if (!Number.isInteger(page) || page < 0 || page >= pageCount)
      throw new RangeError('Batch page out of range')
    if (filter !== 'nearest' && filter !== 'linear')
      throw new RangeError('Expected filter "nearest" or "linear"')
    validateClip(batch.clip)
    cursor += n
  }
  if (cursor !== count) throw new RangeError('Batches must cover all instances')
}

function makeSurface(width, height) {
  if (typeof OffscreenCanvas === 'function') {
    try {
      return new OffscreenCanvas(width, height)
    } catch (_) {
      /* fall through */
    }
  }
  if (typeof document !== 'undefined' && document?.createElement) {
    const c = document.createElement('canvas')
    c.width = width
    c.height = height
    return c
  }
  throw new Error('Offscreen canvas unavailable')
}

function quantize(channel) {
  const c = channel < 0 ? 0 : channel > 1 ? 1 : channel
  return (c * 255 + 0.5) | 0
}

export function createPaint(canvas, pages) {
  if (!canvas || typeof canvas.getContext !== 'function')
    throw new TypeError('Expected a canvas')
  if (!Array.isArray(pages) || pages.length < 1)
    throw new TypeError('Expected a nonempty pages array')
  const atlases = new Array(pages.length)
  for (let i = 0; i < pages.length; i++) atlases[i] = requireAtlas(pages[i], 'pages[' + i + ']')

  const ctx = canvas.getContext('2d', {alpha: true})
  if (!ctx) throw new Error('Canvas 2D unavailable')

  let disposed = false
  let lost = false
  const cache = new Map()
  let scratch = null
  let scratchCtx = null

  function clearCache() {
    cache.clear()
    scratch = null
    scratchCtx = null
  }

  function dropPage(page) {
    const prefix = page + ':'
    for (const key of [...cache.keys()]) {
      if (key.startsWith(prefix)) cache.delete(key)
    }
  }

  function onLost(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault()
    lost = true
    clearCache()
  }

  function onRestored() {
    lost = false
    clearCache()
  }

  if (typeof canvas.addEventListener === 'function') {
    canvas.addEventListener('contextlost', onLost)
    canvas.addEventListener('contextrestored', onRestored)
  }

  function ensureScratch(w, h) {
    if (!scratch || scratch.width < w || scratch.height < h) {
      scratch = makeSurface(Math.max(w, 1), Math.max(h, 1))
      scratchCtx = scratch.getContext('2d', {willReadFrequently: true, alpha: true})
      if (!scratchCtx) throw new Error('Tint surface 2D unavailable')
    } else {
      scratchCtx.setTransform(1, 0, 0, 1, 0, 0)
    }
    return scratchCtx
  }

  function tinted(page, atlas, sx, sy, sw, sh, rQ, gQ, bQ, r, g, b) {
    const key = page + ':' + sx + ',' + sy + ',' + sw + ',' + sh + ':' + rQ + ',' + gQ + ',' + bQ
    const hit = cache.get(key)
    if (hit) {
      cache.delete(key)
      cache.set(key, hit)
      return hit
    }
    const sctx = ensureScratch(sw, sh)
    sctx.globalAlpha = 1
    sctx.globalCompositeOperation = 'copy'
    sctx.imageSmoothingEnabled = false
    sctx.clearRect(0, 0, sw, sh)
    sctx.drawImage(atlas, sx, sy, sw, sh, 0, 0, sw, sh)
    const img = sctx.getImageData(0, 0, sw, sh)
    const px = img.data
    for (let i = 0; i < px.length; i += 4) {
      px[i] *= r
      px[i + 1] *= g
      px[i + 2] *= b
    }
    sctx.putImageData(img, 0, 0)
    const surface = makeSurface(sw, sh)
    const out = surface.getContext('2d', {alpha: true})
    if (!out) throw new Error('Tint cache 2D unavailable')
    out.globalCompositeOperation = 'copy'
    out.drawImage(scratch, 0, 0, sw, sh, 0, 0, sw, sh)
    while (cache.size >= CACHE_LIMIT) {
      const oldest = cache.keys().next().value
      cache.delete(oldest)
    }
    cache.set(key, surface)
    return surface
  }

  function drawInstance(data, base, atlas, page, smoothing) {
    const x = data[base]
    const y = data[base + 1]
    const w = data[base + 2]
    const h = data[base + 3]
    let opacity = data[base + 8]
    if (!(opacity > 0) || w === 0 || h === 0) return
    if (opacity > 1) opacity = 1

    const aw = atlas.width
    const ah = atlas.height
    let sx = data[base + 4] * aw
    let sy = data[base + 5] * ah
    let sw = data[base + 6] * aw
    let sh = data[base + 7] * ah
    let flipX = false
    let flipY = false
    if (sw < 0) {
      sx += sw
      sw = -sw
      flipX = true
    }
    if (sh < 0) {
      sy += sh
      sh = -sh
      flipY = true
    }
    if (!(sw > 0) || !(sh > 0)) return

    let r = data[base + 12]
    let g = data[base + 13]
    let b = data[base + 14]
    if (!(r >= 0)) r = 0
    else if (r > 1) r = 1
    if (!(g >= 0)) g = 0
    else if (g > 1) g = 1
    if (!(b >= 0)) b = 0
    else if (b > 1) b = 1

    const pivotX = data[base + 9]
    const pivotY = data[base + 10]
    const rotation = data[base + 11]
    const px = pivotX * w
    const py = pivotY * h

    const identity = r === 1 && g === 1 && b === 1
    let source = atlas
    let srcX = sx
    let srcY = sy
    let srcW = sw
    let srcH = sh
    if (!identity) {
      const rQ = quantize(r)
      const gQ = quantize(g)
      const bQ = quantize(b)
      const tx = Math.round(sx)
      const ty = Math.round(sy)
      const tw = Math.max(1, Math.round(sw))
      const th = Math.max(1, Math.round(sh))
      source = tinted(page, atlas, tx, ty, tw, th, rQ, gQ, bQ, r, g, b)
      srcX = 0
      srcY = 0
      srcW = tw
      srcH = th
    }

    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.imageSmoothingEnabled = smoothing
    ctx.globalAlpha = opacity
    ctx.globalCompositeOperation = 'source-over'
    ctx.translate(x + px, y + py)
    if (rotation) ctx.rotate(rotation)
    if (flipX || flipY) ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1)
    ctx.drawImage(source, srcX, srcY, srcW, srcH, flipX ? px - w : -px, flipY ? py - h : -py, w, h)
  }

  return {
    draw(frame) {
      if (disposed) throw new Error('Renderer disposed')
      if (lost || (typeof ctx.isContextLost === 'function' && ctx.isContextLost())) {
        lost = true
        return
      }
      validateFrame(frame, atlases.length)
      const width = canvas.width
      const height = canvas.height
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 0 || height < 0)
        throw new RangeError('canvas width and height must be non-negative integers')
      if (width === 0 || height === 0) return

      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
      ctx.imageSmoothingEnabled = false
      ctx.clearRect(0, 0, width, height)

      const {data, batches} = frame
      for (let b = 0; b < batches.length; b++) {
        const batch = batches[b]
        const atlas = atlases[batch.page]
        const smoothing = batch.filter === 'linear'
        const clip = batch.clip
        if (clip) {
          ctx.save()
          ctx.beginPath()
          ctx.rect(clip[0], clip[1], clip[2], clip[3])
          ctx.clip()
        }
        const end = batch.start + batch.count
        for (let i = batch.start; i < end; i++) {
          drawInstance(data, i * FLOATS, atlas, batch.page, smoothing)
        }
        if (clip) {
          ctx.restore()
        } else {
          ctx.setTransform(1, 0, 0, 1, 0, 0)
          ctx.globalAlpha = 1
        }
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.imageSmoothingEnabled = false
    },
    replace(page, atlas) {
      if (disposed) throw new Error('Renderer disposed')
      if (!Number.isInteger(page) || page < 0 || page >= atlases.length)
        throw new RangeError('page out of range')
      atlases[page] = requireAtlas(atlas, 'atlas')
      dropPage(page)
    },
    dispose() {
      if (disposed) return
      disposed = true
      clearCache()
      if (typeof canvas.removeEventListener === 'function') {
        canvas.removeEventListener('contextlost', onLost)
        canvas.removeEventListener('contextrestored', onRestored)
      }
    },
    get lost() {
      return lost
    },
  }
}
