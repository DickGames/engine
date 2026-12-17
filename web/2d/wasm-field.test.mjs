import test from 'node:test'
import assert from 'node:assert/strict'
import {bindField, createWasmField} from './wasm-field.mjs'

const MAGIC = 0x32475244
const HEADER = 16

function packetLen(cells) {
  const pad = (4 - (cells & 3)) & 3
  return HEADER + cells + pad + (cells << 2)
}

/** Simulated grid2 ABI; optional grow on first reserve past `growAfter`. */
function mockExports({growAfter = Infinity, computeStatus = 0, failReserve = false} = {}) {
  const memory = new WebAssembly.Memory({initial: 1})
  let cap = 0
  let base = 16
  let grew = false
  const last = {ptr: 0, len: 0, header: null, costs: null}

  function reserve(len) {
    len >>>= 0
    if (failReserve || len === 0) return 0
    if (len > cap) {
      if (cap > 0 && len > growAfter) {
        memory.grow(1)
        grew = true
        base = 32
      }
      const need = base + len
      while (memory.buffer.byteLength < need) memory.grow(1)
      cap = len
    }
    last.ptr = base
    last.len = len
    return base
  }

  function compute(len) {
    len >>>= 0
    const buf = memory.buffer
    const ptr = last.ptr
    if (len !== last.len || ptr + len > buf.byteLength) return -1
    const dv = new DataView(buf, ptr, HEADER)
    const magic = dv.getUint32(0, true)
    const width = dv.getUint32(4, true)
    const height = dv.getUint32(8, true)
    const from = dv.getUint32(12, true)
    if (magic !== MAGIC) return -2
    const cells = width * height
    const pad = (4 - (cells & 3)) & 3
    if (packetLen(cells) !== len) return -3
    const costs = new Uint8Array(buf, ptr + HEADER, cells)
    last.header = {magic, width, height, from}
    last.costs = Uint8Array.from(costs)
    if (computeStatus !== 0) return computeStatus
    const out = new Uint32Array(buf, ptr + HEADER + cells + pad, cells)
    out.fill(0xffffffff)
    if (costs[from] !== 0) {
      out[from] = 0
      // one-step orthogonal neighbours for a cheap known pattern
      const w = width
      const tryN = i => {
        if (i >= 0 && i < cells && costs[i] !== 0) out[i] = costs[i]
      }
      const x = from % w
      const y = (from / w) | 0
      if (y > 0) tryN(from - w)
      if (x > 0) tryN(from - 1)
      if (x + 1 < w) tryN(from + 1)
      if (y + 1 < height) tryN(from + w)
    }
    return 0
  }

  return {memory, reserve, compute, last, grew: () => grew}
}

test('rejects invalid sizes, from, costs, and NaN', () => {
  const api = bindField(mockExports())
  const costs = new Uint8Array(6).fill(1)
  assert.throws(() => api.field(0, 2, 0, costs), RangeError)
  assert.throws(() => api.field(2, -1, 0, costs), RangeError)
  assert.throws(() => api.field(1.5, 2, 0, costs), RangeError)
  assert.throws(() => api.field(NaN, 2, 0, costs), RangeError)
  assert.throws(() => api.field(3, 2, NaN, costs), TypeError)
  assert.throws(() => api.field(3, 2, -1, costs), RangeError)
  assert.throws(() => api.field(3, 2, 6, costs), RangeError)
  assert.throws(() => api.field(3, 2, 0, new Uint8Array(5)), RangeError)
  assert.throws(() => api.field(3, 2, 0, [1, 1, 1, 1, 1, 1]), TypeError)
  assert.throws(() => api.field(257, 256, 0, new Uint8Array(257 * 256)), RangeError)
})

test('writes packet, returns owned copy, updates stats', () => {
  const ex = mockExports()
  const {field, stats} = bindField(ex)
  const costs = Uint8Array.of(1, 2, 3, 4, 5, 6)
  assert.equal(stats.calls, 0)
  assert.equal(stats.copyBytes, 0)

  const out = field(3, 2, 1, costs)
  assert.ok(out instanceof Uint32Array)
  assert.equal(out.length, 6)
  assert.equal(out[1], 0)
  assert.equal(out[0], 1)
  assert.equal(out[2], 3)
  assert.equal(out[4], 5)
  assert.deepEqual(ex.last.header, {magic: MAGIC, width: 3, height: 2, from: 1})
  assert.deepEqual(ex.last.costs, costs)
  assert.equal(ex.last.len, packetLen(6))
  assert.equal(stats.calls, 1)
  assert.equal(stats.copyBytes, 6 + 6 * 4)

  out[1] = 99
  const again = field(3, 2, 1, costs)
  assert.equal(again[1], 0)
  assert.notEqual(again.buffer, out.buffer)
  assert.equal(stats.calls, 2)
  assert.equal(stats.copyBytes, 2 * (6 + 24))
})

test('recreates views after memory.grow inside reserve', () => {
  const ex = mockExports({growAfter: 0})
  const {field, stats} = bindField(ex)
  const small = new Uint8Array(4).fill(1)
  const a = field(2, 2, 0, small)
  assert.equal(a[0], 0)
  assert.equal(ex.grew(), false)

  const big = new Uint8Array(9).fill(1)
  const b = field(3, 3, 4, big)
  assert.equal(ex.grew(), true)
  assert.equal(b[4], 0)
  assert.equal(b[1], 1)
  assert.equal(b[3], 1)
  assert.equal(b[5], 1)
  assert.equal(b[7], 1)
  assert.equal(stats.calls, 2)
  assert.equal(ex.last.ptr, 32)
})

test('reserve 0 and compute failure throw; pad aligns output', () => {
  assert.throws(() => bindField(mockExports({failReserve: true})).field(1, 1, 0, Uint8Array.of(1)), Error)
  assert.throws(() => bindField(mockExports({computeStatus: 7})).field(1, 1, 0, Uint8Array.of(1)), Error)

  const ex = mockExports()
  bindField(ex).field(1, 1, 0, Uint8Array.of(1))
  assert.equal(ex.last.len, 24) // 16 + 1 + 3 pad + 4
  const padBytes = new Uint8Array(ex.memory.buffer, ex.last.ptr + 17, 3)
  assert.deepEqual([...padBytes], [0, 0, 0])
})

test('createWasmField instantiates ABI bytes', async () => {
  // (memory) + reserve→16 + compute→0
  const bytes = Uint8Array.of(
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
    0x01, 0x06, 0x01, 0x60, 0x01, 0x7f, 0x01, 0x7f,
    0x03, 0x03, 0x02, 0x00, 0x00,
    0x05, 0x03, 0x01, 0x00, 0x01,
    0x07, 0x1e, 0x03,
    0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00,
    0x07, 0x72, 0x65, 0x73, 0x65, 0x72, 0x76, 0x65, 0x00, 0x00,
    0x07, 0x63, 0x6f, 0x6d, 0x70, 0x75, 0x74, 0x65, 0x00, 0x01,
    0x0a, 0x0b, 0x02,
    0x04, 0x00, 0x41, 0x10, 0x0b,
    0x04, 0x00, 0x41, 0x00, 0x0b,
  )
  const {field, stats} = await createWasmField(bytes)
  const out = field(2, 2, 0, new Uint8Array(4).fill(1))
  assert.equal(out.length, 4)
  assert.equal(stats.calls, 1)
  assert.equal(stats.copyBytes, 4 + 16)
})
