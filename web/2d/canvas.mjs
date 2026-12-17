// Canvas 2D sprite backend for the packed commands buffer. Nearest sampling,
// transparent clear, source-over with per-sprite opacity. No module imports.
const FLOATS = 9

export function createCanvas(canvas, atlas) {
  if (!canvas || typeof canvas.getContext !== 'function')
    throw Error('Expected a canvas')
  if (!atlas || !Number.isFinite(atlas.width) || !Number.isFinite(atlas.height))
    throw Error('Expected an atlas with width and height')
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Canvas 2D unavailable')
  let disposed = false
  return {
    draw(commands) {
      if (disposed) throw Error('Renderer disposed')
      const data = commands?.data
      const count = commands?.count
      if (!(data instanceof Float32Array) || !Number.isInteger(count) || count < 0 || data.length < count * FLOATS)
        throw Error('Invalid commands')
      const aw = atlas.width
      const ah = atlas.height
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.globalAlpha = 1
      ctx.imageSmoothingEnabled = false
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      for (let i = 0, n = count * FLOATS; i < n; i += FLOATS) {
        const opacity = data[i + 8]
        if (!(opacity > 0)) continue
        ctx.globalAlpha = opacity > 1 ? 1 : opacity
        ctx.drawImage(
          atlas,
          data[i + 4] * aw,
          data[i + 5] * ah,
          data[i + 6] * aw,
          data[i + 7] * ah,
          data[i],
          data[i + 1],
          data[i + 2],
          data[i + 3],
        )
      }
      ctx.globalAlpha = 1
    },
    dispose() {
      disposed = true
    },
  }
}
