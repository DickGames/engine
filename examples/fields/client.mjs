// Stage 6 hybrid field client: worker + work-queue + reusable LE packets.

import createWorkQueue from '../../web/2d/work-queue.mjs'

const MAX_CELLS = 65536
const HEADER = 12

function packetBytes(cells) {
  const outOff = (HEADER + cells + 3) & ~3
  return outOff + cells * 4
}

function outputOffset(cells) {
  return (HEADER + cells + 3) & ~3
}

export function createFields(wasmUrl = null) {
  const url = typeof FIELD_WORKER === 'undefined' ? new URL('./worker.mjs', import.meta.url) : FIELD_WORKER
  const worker = new Worker(url, {type: 'module'})
  worker.postMessage({wasmUrl})
  const queue = createWorkQueue(worker)
  const pool = []

  function acquire(size) {
    for (let i = 0; i < pool.length; i++) {
      if (pool[i].byteLength === size) return pool.splice(i, 1)[0]
    }
    return new ArrayBuffer(size)
  }

  function release(buf) {
    if (buf instanceof ArrayBuffer && pool.length < 4) pool.push(buf)
  }

  async function field(revision, width, height, from, costs) {
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0)
      throw RangeError('Expected positive integer width/height')
    const cells = width * height
    if (cells > MAX_CELLS) throw RangeError('Grid exceeds 65536 cells')
    if (!(costs instanceof Uint8Array) || costs.length !== cells)
      throw TypeError('Expected Uint8Array costs of length ' + cells)
    if (!Number.isInteger(from) || from < 0 || from >= cells)
      throw RangeError('from out of range')

    const size = packetBytes(cells)
    const buffer = acquire(size)
    const view = new DataView(buffer)
    view.setUint32(0, width, true)
    view.setUint32(4, height, true)
    view.setUint32(8, from, true)
    new Uint8Array(buffer, HEADER, cells).set(costs)

    const result = await queue.submit(revision, buffer)
    try {
      return new Uint32Array(result, outputOffset(cells), cells).slice()
    } finally {
      release(result)
    }
  }

  return {
    field,
    invalidate(minRevision) {
      queue.invalidate(minRevision)
    },
    dispose() {
      queue.dispose()
      pool.length = 0
    },
  }
}
