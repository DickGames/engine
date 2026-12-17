// Stage 6 hybrid field worker. Init {wasmUrl}; work {id,revision,buffer} → same buffer.

const MAX_CELLS = 65536
const HEADER = 12

let ready = null
let run = null

async function boot(wasmUrl) {
  if (typeof WASM_ONLY !== 'undefined' ? WASM_ONLY : wasmUrl) {
    const bytes = await (await fetch(wasmUrl)).arrayBuffer()
    const {createWasmField} = await import('../../web/2d/wasm-field.mjs')
    const wasm = await createWasmField(bytes)
    run = (width, height, from, costs) => wasm.field(width, height, from, costs)
  } else {
    const {createGrid} = await import('../../web/2d/path.mjs')
    let grid = null
    run = (width, height, from, costs) => {
      if (!grid || grid.width !== width || grid.height !== height)
        grid = createGrid(width, height)
      return grid.field(from, costs)
    }
  }
}

function reply(id, revision, buffer, error) {
  const msg = error ? {id, revision, buffer, error} : {id, revision, buffer}
  self.postMessage(msg, buffer ? [buffer] : [])
}

self.onmessage = async ({data}) => {
  if (data && data.id == null && 'wasmUrl' in data) {
    ready = boot(data.wasmUrl)
    ready.catch(() => {}) // the queued work receives the failure
    return
  }
  const {id, revision, buffer} = data
  try {
    await ready
    if (!run) throw Error('Worker not initialized')
    if (!(buffer instanceof ArrayBuffer)) throw TypeError('Expected ArrayBuffer')
    const view = new DataView(buffer)
    const width = view.getUint32(0, true)
    const height = view.getUint32(4, true)
    const from = view.getUint32(8, true)
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0)
      throw RangeError('Invalid grid size')
    const cells = width * height
    if (cells > MAX_CELLS) throw RangeError('Grid exceeds 65536 cells')
    const costsEnd = HEADER + cells
    const outOff = (costsEnd + 3) & ~3
    if (from >= cells || buffer.byteLength !== outOff + cells * 4) throw RangeError('Invalid field packet')
    const costs = new Uint8Array(buffer, HEADER, cells)
    const dist = run(width, height, from, costs)
    new Uint32Array(buffer, outOff, cells).set(dist)
    reply(id, revision, buffer)
  } catch (err) {
    reply(id, revision, buffer, String(err?.message || err))
  }
}
