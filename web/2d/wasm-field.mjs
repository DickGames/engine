// Optional WASM cost-field bridge. Zero imports.
// Packet LE: u32 magic/width/height/from, costs (u8×cells), pad to 4, out (u32×cells).

const MAGIC = 0x32475244
const MAX_CELLS = 65536
const HEADER = 16

function packetLen(cells) {
  const pad = (4 - (cells & 3)) & 3
  return HEADER + cells + pad + (cells << 2)
}

function requireCells(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0)
    throw new RangeError('Expected positive integer size')
  if (width > MAX_CELLS || height > MAX_CELLS)
    throw new RangeError('Grid exceeds max cells')
  const cells = width * height
  if (!Number.isInteger(cells) || cells > MAX_CELLS)
    throw new RangeError('Grid exceeds max cells')
  return cells
}

function requireFrom(from, cells) {
  if (!Number.isInteger(from)) throw new TypeError('Expected integer from')
  if (from < 0 || from >= cells) throw new RangeError('from out of range')
  return from
}

function requireCosts(costs, cells) {
  if (!(costs instanceof Uint8Array)) throw new TypeError('Expected Uint8Array costs')
  if (costs.length !== cells) throw new RangeError('Expected costs length ' + cells)
  return costs
}

/** Bind C ABI exports `{memory, reserve(len)->ptr, compute(len)->status}`. */
export function bindField(exports) {
  if (!exports || typeof exports !== 'object') throw new TypeError('Expected wasm exports')
  const {memory, reserve, compute} = exports
  if (!(memory instanceof WebAssembly.Memory)) throw new TypeError('Expected memory export')
  if (typeof reserve !== 'function' || typeof compute !== 'function')
    throw new TypeError('Expected reserve and compute exports')

  let buffer = null
  const stats = {calls: 0, copyBytes: 0}

  function refresh() {
    if (memory.buffer !== buffer) buffer = memory.buffer
    return buffer
  }

  function field(width, height, from, costs) {
    const cells = requireCells(width, height)
    const origin = requireFrom(from, cells)
    const map = requireCosts(costs, cells)
    const pad = (4 - (cells & 3)) & 3
    const len = packetLen(cells)

    const ptr = reserve(len >>> 0) >>> 0
    if (ptr === 0) throw new Error('reserve failed')

    const buf = refresh()
    if (ptr + len > buf.byteLength) throw new RangeError('Packet exceeds memory')

    const head = new DataView(buf, ptr, HEADER)
    head.setUint32(0, MAGIC, true)
    head.setUint32(4, width, true)
    head.setUint32(8, height, true)
    head.setUint32(12, origin, true)
    new Uint8Array(buf, ptr + HEADER, cells).set(map)
    if (pad) new Uint8Array(buf, ptr + HEADER + cells, pad).fill(0)

    const status = compute(len >>> 0) | 0
    if (status !== 0) throw new Error('compute failed')

    const outBuf = refresh()
    const outOff = ptr + HEADER + cells + pad
    const owned = new Uint32Array(cells)
    owned.set(new Uint32Array(outBuf, outOff, cells))

    stats.calls++
    stats.copyBytes += cells + (cells << 2)
    return owned
  }

  return {field, stats}
}

/** Instantiate `bytes` and bind the field ABI. */
export async function createWasmField(bytes) {
  const {instance} = await WebAssembly.instantiate(bytes)
  return bindField(instance.exports)
}
