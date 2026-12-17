// Optional WebGPU pass timestamps via timestamp-query.
// One in-flight sample; unsupported devices are silent no-ops.

const QUERY_COUNT = 2
const BYTE_SIZE = QUERY_COUNT * 8
const BUFFER_USAGE_MAP_READ = 0x0001
const BUFFER_USAGE_COPY_SRC = 0x0004
const BUFFER_USAGE_COPY_DST = 0x0008
const BUFFER_USAGE_QUERY_RESOLVE = 0x0200
const MAP_MODE_READ = 0x0001

function noopClock() {
  return {
    supported: false,
    begin() {},
    resolve() {},
    async read() {
      return null
    },
    dispose() {},
  }
}

function destroy(resource) {
  try {
    resource?.destroy?.()
  } catch {
    /* ignore */
  }
}

function unmap(buffer) {
  try {
    if (buffer?.mapState === 'mapped') buffer.unmap()
  } catch {
    /* ignore */
  }
}

export function createGpuClock(device) {
  if (
    device == null ||
    typeof device.createQuerySet !== 'function' ||
    typeof device.createBuffer !== 'function' ||
    typeof device.features?.has !== 'function' ||
    !device.features.has('timestamp-query')
  ) {
    return noopClock()
  }

  let querySet
  let resolveBuffer
  let resultBuffer
  try {
    querySet = device.createQuerySet({type: 'timestamp', count: QUERY_COUNT})
    resolveBuffer = device.createBuffer({
      size: BYTE_SIZE,
      usage: BUFFER_USAGE_QUERY_RESOLVE | BUFFER_USAGE_COPY_SRC,
    })
    resultBuffer = device.createBuffer({
      size: BYTE_SIZE,
      usage: BUFFER_USAGE_COPY_DST | BUFFER_USAGE_MAP_READ,
    })
  } catch {
    destroy(querySet)
    destroy(resolveBuffer)
    destroy(resultBuffer)
    return noopClock()
  }

  if (!querySet || !resolveBuffer || !resultBuffer) {
    destroy(querySet)
    destroy(resolveBuffer)
    destroy(resultBuffer)
    return noopClock()
  }

  let phase = 'idle' // idle | begun | resolved | reading
  let disposed = false

  function cleanup() {
    unmap(resultBuffer)
    destroy(querySet)
    destroy(resolveBuffer)
    destroy(resultBuffer)
    querySet = null
    resolveBuffer = null
    resultBuffer = null
  }

  return {
    supported: true,

    begin() {
      if (disposed || phase !== 'idle') return undefined
      phase = 'begun'
      return {
        querySet,
        beginningOfPassWriteIndex: 0,
        endOfPassWriteIndex: 1,
      }
    },

    resolve(encoder) {
      if (disposed || phase !== 'begun') return
      if (
        encoder == null ||
        typeof encoder.resolveQuerySet !== 'function' ||
        typeof encoder.copyBufferToBuffer !== 'function'
      ) {
        return
      }
      try {
        encoder.resolveQuerySet(querySet, 0, QUERY_COUNT, resolveBuffer, 0)
        encoder.copyBufferToBuffer(resolveBuffer, 0, resultBuffer, 0, BYTE_SIZE)
        phase = 'resolved'
      } catch {
        phase = 'idle'
      }
    },

    async read() {
      if (disposed || phase !== 'resolved') return null
      phase = 'reading'
      const buffer = resultBuffer
      try {
        await buffer.mapAsync(MAP_MODE_READ)
        if (disposed || buffer !== resultBuffer) return null
        const view = new BigUint64Array(buffer.getMappedRange())
        const delta = view[1] - view[0]
        unmap(buffer)
        if (delta < 0n) return null
        const ms = Number(delta) / 1e6
        return Number.isFinite(ms) && ms >= 0 ? ms : null
      } catch {
        unmap(buffer)
        return null
      } finally {
        if (phase === 'reading') phase = 'idle'
      }
    },

    dispose() {
      if (disposed) return
      disposed = true
      phase = 'idle'
      cleanup()
    },
  }
}

export default createGpuClock
