import test from 'node:test'
import assert from 'node:assert/strict'
import {
  createAssetCache,
  createExternalResource,
  AssetAbandonedError,
  AssetDisposedError,
} from './resources.mjs'

function mockApis() {
  const urls = []
  const revoked = []
  let seq = 0
  return {
    urls,
    revoked,
    createObjectURL: blob => {
      const url = 'blob:mock-' + ++seq + '-' + (blob?.size ?? 0)
      urls.push(url)
      return url
    },
    revokeObjectURL: url => {
      revoked.push(url)
    },
  }
}

function mockBitmap() {
  const closed = {count: 0}
  return {
    closed,
    bitmap: {
      close() { closed.count++ },
    },
  }
}

test('rejects invalid cache options', async () => {
  assert.throws(() => createAssetCache(), TypeError)
  assert.throws(() => createAssetCache({load: () => {}, byteLimit: -1}), RangeError)
  assert.throws(() => createAssetCache({load: () => {}, retryMs: -1}), RangeError)
  const cache = createAssetCache({
    load: () => {},
    bytes: () => NaN,
  })
  const scope = cache.scope()
  await assert.rejects(scope.load('a'), RangeError)
})

test('deduplicates concurrent loads for the same key', async () => {
  const loads = []
  const cache = createAssetCache({
    load: async key => {
      loads.push(key)
      return {key}
    },
  })
  const scope = cache.scope()
  const [a, b] = await Promise.all([scope.load('tex'), scope.load('tex')])
  assert.equal(loads.length, 1)
  assert.equal(a, b)
  scope.unload()
})

test('two scopes share one asset and one inflight load', async () => {
  let started = 0
  const jobs = []
  const cache = createAssetCache({
    bytes: key => key.length,
    byteLimit: 16,
    load: (key, signal) => new Promise((resolve, reject) => {
      started++
      jobs.push({key, signal, resolve, reject})
    }),
  })
  const a = cache.scope()
  const b = cache.scope()
  const pa = a.load('shared')
  const pb = b.load('shared')
  assert.equal(started, 1)
  assert.equal(cache.stats.inflight, 1)
  jobs[0].resolve('payload')
  assert.equal(await pa, 'payload')
  assert.equal(await pb, 'payload')
  assert.equal(cache.stats.bytes, 6)
  assert.equal(cache.stats.resident, 1)
  a.unload()
  assert.equal(cache.stats.bytes, 6)
  b.unload()
  assert.equal(cache.stats.bytes, 6)
  cache.dispose()
  assert.equal(cache.stats.bytes, 0)
})

test('abandon and stale completion race does not install for unloaded scope', async () => {
  const jobs = []
  const disposed = []
  const cache = createAssetCache({
    load: (key, signal) => new Promise(resolve => jobs.push({key, signal, resolve})),
    dispose: (key, value) => disposed.push([key, value]),
  })
  const loser = cache.scope()
  const winner = cache.scope()
  const pendingLoser = loser.load('race')
  const pendingWinner = winner.load('race')
  loser.unload()
  assert.equal(jobs[0].signal.aborted, false)
  jobs[0].resolve('late')
  await assert.rejects(pendingLoser, AssetAbandonedError)
  assert.equal(await pendingWinner, 'late')
  winner.unload()
  assert.equal(cache.stats.resident, 1)
  cache.dispose()
  assert.deepEqual(disposed, [['race', 'late']])

  const jobs2 = []
  const cache2 = createAssetCache({
    load: (key, signal) => new Promise(resolve => jobs2.push({key, signal, resolve})),
    dispose: (key, value) => disposed.push([key, value]),
  })
  const scope = cache2.scope()
  const late = scope.load('solo')
  scope.unload()
  jobs2[0].resolve('stale')
  await assert.rejects(late, AssetAbandonedError)
  await Promise.resolve()
  assert.deepEqual(disposed, [['race', 'late'], ['solo', 'stale']])
})

test('byte limit evicts idle residents before admitting new bytes', async () => {
  const dropped = []
  let now = 0
  const cache = createAssetCache({
    byteLimit: 3,
    bytes: key => key.length,
    clock: () => now,
    load: async key => key,
    dispose: key => dropped.push(key),
  })
  const keep = cache.scope()
  const drop = cache.scope()
  await drop.load('aaa')
  drop.unload()
  await keep.load('bb')
  assert.deepEqual(dropped, ['aaa'])
  assert.equal(cache.stats.bytes, 2)
  keep.unload()
})

test('failed loads respect cooldown then retry', async () => {
  let attempts = 0
  let now = 0
  const errors = []
  const cache = createAssetCache({
    retryMs: 10,
    clock: () => now,
    onError: (key, error) => errors.push([key, error.message]),
    load: async () => {
      attempts++
      if (attempts === 1) throw new Error('transient')
      return attempts
    },
  })
  const scope = cache.scope()
  await assert.rejects(scope.load('x'), /transient/)
  await assert.rejects(scope.load('x'), /cooling/)
  now = 10
  assert.equal(await scope.load('x'), 2)
  scope.unload()
  assert.equal(errors.length, 1)
})

test('dispose rejects pending loads and ignores late completion', async () => {
  const jobs = []
  const disposed = []
  const cache = createAssetCache({
    load: (key, signal) => new Promise(resolve => jobs.push({key, signal, resolve})),
    dispose: (key, value) => disposed.push(value),
  })
  const scope = cache.scope()
  const pending = scope.load('a')
  cache.dispose()
  await assert.rejects(pending, AssetDisposedError)
  assert.throws(() => cache.scope(), AssetDisposedError)
  jobs[0].resolve('ghost')
  await Promise.resolve()
  assert.deepEqual(disposed, ['ghost'])
  cache.dispose()
  assert.equal(cache.stats.bytes, 0)
})

test('unload aborts sole inflight waiter and allows a later scope to reload', async () => {
  const jobs = []
  const cache = createAssetCache({
    load: (key, signal) => new Promise(resolve => jobs.push({key, signal, resolve})),
  })
  const first = cache.scope()
  const pending = first.load('only')
  first.unload()
  await assert.rejects(pending, AssetAbandonedError)
  const second = cache.scope()
  const next = second.load('only')
  assert.equal(jobs.length, 2)
  assert.equal(jobs[0].signal.aborted, true)
  jobs[1].resolve(7)
  assert.equal(await next, 7)
  second.unload()
})

test('load after scope unload rejects without touching cache', async () => {
  const cache = createAssetCache({load: async () => 1})
  const scope = cache.scope()
  scope.unload()
  assert.throws(() => scope.load('a'), AssetAbandonedError)
  assert.equal(scope.abandoned, true)
})

test('createExternalResource rejects invalid options and sizes', () => {
  assert.throws(() => createExternalResource(), TypeError)
  assert.throws(() => createExternalResource({}), TypeError)
  assert.throws(
    () => createExternalResource({
      blob: {size: 1},
      createObjectURL: 1,
      revokeObjectURL: () => {},
    }),
    TypeError,
  )
  assert.throws(
    () => createExternalResource({
      url: 'blob:x',
      revokeObjectURL: 1,
    }),
    TypeError,
  )
  assert.throws(
    () => createExternalResource({
      url: 'blob:x',
      bytes: -1,
      revokeObjectURL: () => {},
    }),
    RangeError,
  )
  assert.throws(
    () => createExternalResource({
      url: 1,
      revokeObjectURL: () => {},
    }),
    TypeError,
  )
})

test('external release revokes URL and closes bitmap exactly once', () => {
  const apis = mockApis()
  const {bitmap, closed} = mockBitmap()
  const audio = {
    src: '',
    pauseCount: 0,
    pause() { this.pauseCount++ },
    removeAttribute(name) {
      if (name === 'src') this.src = ''
    },
  }
  const handle = createExternalResource({
    blob: {size: 4},
    bitmap,
    audio,
    createObjectURL: apis.createObjectURL,
    revokeObjectURL: apis.revokeObjectURL,
  })
  audio.src = handle.url
  assert.equal(handle.bytes, 4)
  assert.equal(handle.released, false)
  assert.equal(apis.urls.length, 1)
  handle.release()
  handle.release()
  assert.equal(handle.released, true)
  assert.deepEqual(apis.revoked, [apis.urls[0]])
  assert.equal(closed.count, 1)
  assert.equal(audio.pauseCount, 1)
  assert.equal(audio.src, '')
})

test('shared scopes keep external resource until final eviction dispose', async () => {
  const apis = mockApis()
  const firstBmp = mockBitmap()
  const secondBmp = mockBitmap()
  const bitmaps = [firstBmp, secondBmp]
  const disposed = []
  const cache = createAssetCache({
    byteLimit: 4,
    bytes: (_k, v) => v.bytes,
    load: async () => {
      const {bitmap} = bitmaps.shift()
      return createExternalResource({
        blob: {size: 4},
        bitmap,
        createObjectURL: apis.createObjectURL,
        revokeObjectURL: apis.revokeObjectURL,
      })
    },
    dispose: (key, value) => disposed.push([key, value.released]),
  })
  const a = cache.scope()
  const b = cache.scope()
  const first = await a.load('tex')
  const second = await b.load('tex')
  assert.equal(first, second)
  assert.equal(cache.stats.resident, 1)
  assert.equal(apis.revoked.length, 0)
  a.unload()
  assert.equal(firstBmp.closed.count, 0)
  b.unload()
  assert.equal(cache.stats.bytes, 4)
  assert.equal(firstBmp.closed.count, 0)
  const pressure = cache.scope()
  const next = await pressure.load('other')
  assert.equal(next.bytes, 4)
  assert.deepEqual(apis.revoked, [apis.urls[0]])
  assert.equal(firstBmp.closed.count, 1)
  assert.deepEqual(disposed, [['tex', false]])
  assert.equal(first.released, true)
  pressure.unload()
  cache.dispose()
  assert.equal(secondBmp.closed.count, 1)
  assert.deepEqual(apis.revoked, [apis.urls[0], apis.urls[1]])
})

test('late external arrival after abandon releases once', async () => {
  const apis = mockApis()
  const {bitmap, closed} = mockBitmap()
  const jobs = []
  const cache = createAssetCache({
    bytes: (_k, v) => v.bytes,
    load: () => new Promise(resolve => jobs.push(resolve)),
  })
  const scope = cache.scope()
  const pending = scope.load('late')
  scope.unload()
  const handle = createExternalResource({
    blob: {size: 2},
    bitmap,
    createObjectURL: apis.createObjectURL,
    revokeObjectURL: apis.revokeObjectURL,
  })
  jobs[0](handle)
  await assert.rejects(pending, AssetAbandonedError)
  await Promise.resolve()
  assert.equal(handle.released, true)
  assert.deepEqual(apis.revoked, [apis.urls[0]])
  assert.equal(closed.count, 1)
  handle.release()
  assert.equal(closed.count, 1)
  assert.equal(apis.revoked.length, 1)
  cache.dispose()
})

test('cache dispose releases resident external resources once', async () => {
  const apis = mockApis()
  const {bitmap, closed} = mockBitmap()
  const cache = createAssetCache({
    bytes: (_k, v) => v.bytes,
    load: async () => createExternalResource({
      url: 'blob:preset',
      bitmap,
      bytes: 3,
      revokeObjectURL: apis.revokeObjectURL,
    }),
  })
  const scope = cache.scope()
  const handle = await scope.load('a')
  assert.equal(handle.url, 'blob:preset')
  cache.dispose()
  assert.equal(handle.released, true)
  assert.deepEqual(apis.revoked, ['blob:preset'])
  assert.equal(closed.count, 1)
  cache.dispose()
  assert.equal(closed.count, 1)
})
