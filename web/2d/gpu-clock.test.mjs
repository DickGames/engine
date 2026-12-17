import test from 'node:test'
import assert from 'node:assert/strict'
import createGpuClock, {createGpuClock as named} from './gpu-clock.mjs'

const BYTE_SIZE = 16
const MAP_READ = 0x0001
const COPY_SRC = 0x0004
const COPY_DST = 0x0008
const QUERY_RESOLVE = 0x0200

function fakeDevice({supported = true, startNs = 1_000n, endNs = 3_500_000n} = {}) {
  const state = {
    querySets: new Set(),
    buffers: new Set(),
    destroyed: false,
    resolved: null,
    copied: null,
  }

  function makeBuffer(desc) {
    const bytes = new ArrayBuffer(desc.size)
    let mapState = 'unmapped'
    const buffer = {
      usage: desc.usage,
      size: desc.size,
      get mapState() {
        return mapState
      },
      async mapAsync(mode) {
        assert.equal(mode, MAP_READ)
        if (mapState !== 'unmapped') throw new Error('busy')
        mapState = 'mapped'
        const view = new BigUint64Array(bytes)
        view[0] = startNs
        view[1] = endNs
      },
      getMappedRange() {
        if (mapState !== 'mapped') throw new Error('not mapped')
        return bytes
      },
      unmap() {
        mapState = 'unmapped'
      },
      destroy() {
        mapState = 'unmapped'
        state.buffers.delete(buffer)
      },
      _bytes: bytes,
    }
    state.buffers.add(buffer)
    return buffer
  }

  const device = {
    state,
    features: {
      has(name) {
        return supported && name === 'timestamp-query'
      },
    },
    createQuerySet(desc) {
      assert.equal(desc.type, 'timestamp')
      assert.equal(desc.count, 2)
      const qs = {
        destroy() {
          state.querySets.delete(qs)
        },
      }
      state.querySets.add(qs)
      return qs
    },
    createBuffer(desc) {
      return makeBuffer(desc)
    },
  }

  return device
}

function fakeEncoder(device) {
  const calls = []
  return {
    calls,
    resolveQuerySet(querySet, first, count, destination, offset) {
      calls.push(['resolveQuerySet', querySet, first, count, destination, offset])
      device.state.resolved = {querySet, destination, first, count, offset}
    },
    copyBufferToBuffer(source, sourceOffset, destination, destinationOffset, size) {
      calls.push([
        'copyBufferToBuffer',
        source,
        sourceOffset,
        destination,
        destinationOffset,
        size,
      ])
      device.state.copied = {source, destination, size}
    },
  }
}

test('named and default exports match', () => {
  assert.equal(createGpuClock, named)
})

test('unsupported device returns supported false and no-ops', async () => {
  const clock = createGpuClock(null)
  assert.equal(clock.supported, false)
  assert.equal(clock.begin(), undefined)
  clock.resolve({})
  assert.equal(await clock.read(), null)
  clock.dispose()

  const bare = createGpuClock({
    features: {has() { return false }},
    createQuerySet() { return {} },
    createBuffer() { return {} },
  })
  assert.equal(bare.supported, false)
  assert.equal(bare.begin(), undefined)
  assert.equal(await bare.read(), null)
})

test('begin/resolve/read returns nonnegative elapsed ms', async () => {
  const device = fakeDevice({startNs: 1_000n, endNs: 3_500_000n})
  const clock = createGpuClock(device)
  assert.equal(clock.supported, true)
  assert.equal(device.state.querySets.size, 1)
  assert.equal(device.state.buffers.size, 2)

  const writes = clock.begin()
  assert.ok(writes)
  assert.equal(writes.beginningOfPassWriteIndex, 0)
  assert.equal(writes.endOfPassWriteIndex, 1)
  assert.ok(device.state.querySets.has(writes.querySet))

  const resolveBuf = [...device.state.buffers].find(
    (b) => (b.usage & QUERY_RESOLVE) === QUERY_RESOLVE,
  )
  const resultBuf = [...device.state.buffers].find(
    (b) => (b.usage & MAP_READ) === MAP_READ,
  )
  assert.ok(resolveBuf)
  assert.ok(resultBuf)
  assert.equal(resolveBuf.usage & COPY_SRC, COPY_SRC)
  assert.equal(resultBuf.usage & COPY_DST, COPY_DST)

  const encoder = fakeEncoder(device)
  clock.resolve(encoder)
  assert.deepEqual(encoder.calls[0], [
    'resolveQuerySet',
    writes.querySet,
    0,
    2,
    resolveBuf,
    0,
  ])
  assert.deepEqual(encoder.calls[1], [
    'copyBufferToBuffer',
    resolveBuf,
    0,
    resultBuf,
    0,
    BYTE_SIZE,
  ])

  const ms = await clock.read()
  assert.equal(ms, (3_500_000 - 1_000) / 1e6)
  assert.ok(ms >= 0)
  clock.dispose()
  assert.equal(device.state.querySets.size, 0)
  assert.equal(device.state.buffers.size, 0)
})

test('one in-flight sample at a time', async () => {
  const device = fakeDevice()
  const clock = createGpuClock(device)
  const first = clock.begin()
  assert.ok(first)
  assert.equal(clock.begin(), undefined)

  clock.resolve(fakeEncoder(device))
  assert.equal(clock.begin(), undefined)

  const ms = await clock.read()
  assert.ok(typeof ms === 'number' && ms >= 0)

  const second = clock.begin()
  assert.ok(second)
  clock.dispose()
  assert.equal(clock.begin(), undefined)
  assert.equal(await clock.read(), null)
})

test('resolve without begin and read without resolve are safe', async () => {
  const device = fakeDevice()
  const clock = createGpuClock(device)
  const encoder = fakeEncoder(device)
  clock.resolve(encoder)
  assert.equal(encoder.calls.length, 0)
  assert.equal(await clock.read(), null)

  clock.begin()
  assert.equal(await clock.read(), null)
  clock.dispose()
})
