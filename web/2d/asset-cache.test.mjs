import test from 'node:test'
import assert from 'node:assert/strict'
import createAssetCache, {
  createAssetCache as named,
  AssetDisposedError,
  AssetStaleError,
} from './asset-cache.mjs'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return {promise, resolve, reject}
}

test('named and default exports match', () => {
  assert.equal(createAssetCache, named)
})

test('rejects invalid options', () => {
  assert.throws(() => createAssetCache(), TypeError)
  assert.throws(() => createAssetCache({load: () => {}, byteLimit: -1}), RangeError)
})

test('async retain/release handles share one load', async () => {
  let loads = 0
  const cache = createAssetCache({
    load: async key => {
      loads++
      return {key}
    },
  })
  const [a, b] = await Promise.all([cache.retain('tex'), cache.retain('tex')])
  assert.equal(loads, 1)
  assert.equal(a.value, b.value)
  assert.equal(a.revision, 1)
  assert.equal(cache.stats.resident, 1)
  a.release()
  b.release()
  assert.equal(cache.get('tex'), a.value)
  cache.dispose()
})

test('reload bumps revision; stale completion is disposed', async () => {
  const gates = []
  const dropped = []
  const cache = createAssetCache({
    load: () => {
      const gate = deferred()
      gates.push(gate)
      return gate.promise
    },
    dispose: (_key, value) => dropped.push(value),
  })
  const first = cache.reload('sprite')
  const second = cache.reload('sprite')
  assert.equal(gates.length, 2)
  gates[0].resolve('old')
  await assert.rejects(first, AssetStaleError)
  gates[1].resolve('new')
  assert.deepEqual(await second, {key: 'sprite', value: 'new', revision: 2})
  assert.deepEqual(dropped, ['old'])
  assert.equal(cache.revision('sprite'), 2)
  assert.equal(cache.get('sprite'), 'new')
  cache.dispose()
})

test('held revision survives reload until handle release', async () => {
  const dropped = []
  let n = 0
  const cache = createAssetCache({
    load: async () => 'v' + ++n,
    dispose: (_k, value) => dropped.push(value),
  })
  const handle = await cache.retain('a')
  assert.equal(handle.value, 'v1')
  await cache.reload('a')
  assert.equal(cache.get('a'), 'v2')
  assert.equal(handle.value, 'v1')
  assert.deepEqual(dropped, [])
  handle.release()
  assert.deepEqual(dropped, ['v1'])
  assert.equal(cache.stats.resident, 1)
  cache.dispose()
  assert.deepEqual(dropped, ['v1', 'v2'])
})

test('preload commit keeps idle assets; rollback disposes them', async () => {
  const dropped = []
  const cache = createAssetCache({
    load: async key => key + '-data',
    dispose: (_k, value) => dropped.push(value),
  })
  const keep = cache.preload(['a', 'b'])
  assert.deepEqual(await keep.commit(), ['a-data', 'b-data'])
  assert.equal(cache.stats.resident, 2)
  assert.deepEqual(dropped, [])

  const tx = cache.preload(['c', 'd'])
  assert.deepEqual(await tx.ready, ['c-data', 'd-data'])
  await tx.rollback()
  assert.equal(tx.rolledBack, true)
  assert.deepEqual(dropped.sort(), ['c-data', 'd-data'])
  assert.equal(cache.get('c'), undefined)
  assert.equal(cache.get('a'), 'a-data')
  cache.dispose()
})

test('preload rollback abandons in-flight loads', async () => {
  const gates = new Map()
  const dropped = []
  const cache = createAssetCache({
    load: key => {
      const gate = deferred()
      gates.set(key, gate)
      return gate.promise
    },
    dispose: (_k, value) => dropped.push(value),
  })
  const tx = cache.preload(['x', 'y'])
  assert.ok(gates.has('x'))
  const rolling = tx.rollback()
  gates.get('x').resolve('late-x')
  await rolling
  assert.ok(dropped.includes('late-x') || cache.get('x') === undefined)
  assert.equal(cache.get('x'), undefined)
  cache.dispose()
})

test('byte limit evicts idle residents', async () => {
  const dropped = []
  let now = 0
  const cache = createAssetCache({
    byteLimit: 3,
    bytes: key => key.length,
    clock: () => now++,
    load: async key => key,
    dispose: key => dropped.push(key),
  })
  const a = await cache.retain('aaa')
  a.release()
  const b = await cache.retain('bb')
  assert.deepEqual(dropped, ['aaa'])
  assert.equal(cache.stats.bytes, 2)
  b.release()
  cache.dispose()
})

test('dispose rejects retain and ignores late completion', async () => {
  const gate = deferred()
  const dropped = []
  const cache = createAssetCache({
    load: () => gate.promise,
    dispose: (_k, value) => dropped.push(value),
  })
  const pending = cache.retain('z')
  cache.dispose()
  gate.resolve('ghost')
  await assert.rejects(pending, AssetDisposedError)
  await Promise.resolve()
  assert.deepEqual(dropped, ['ghost'])
  await assert.rejects(cache.retain('z'), AssetDisposedError)
  assert.throws(() => cache.preload(['z']), AssetDisposedError)
  cache.dispose()
})
