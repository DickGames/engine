// Reusable packed sprite commands. Nine floats per instance:
// x, y, w, h (pixel top-left), u, v, uw, vh (normalized atlas), opacity 0..1.
const FLOATS = 9

export function createCommands(capacity = 256) {
  if (!Number.isSafeInteger(capacity) || capacity < 1)
    throw new RangeError('Expected a positive capacity')
  const data = new Float32Array(capacity * FLOATS)
  let count = 0
  return {
    data,
    get count() {
      return count
    },
    reset() {
      count = 0
    },
    sprite(x, y, w, h, u = 0, v = 0, uw = 1, vh = 1, opacity = 1) {
      if (count >= capacity) throw Error('Command buffer full')
      const o = count * FLOATS
      data[o] = x
      data[o + 1] = y
      data[o + 2] = w
      data[o + 3] = h
      data[o + 4] = u
      data[o + 5] = v
      data[o + 6] = uw
      data[o + 7] = vh
      data[o + 8] = opacity
      count++
    },
  }
}
