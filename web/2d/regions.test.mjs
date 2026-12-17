import test from 'node:test'
import assert from 'node:assert/strict'
import createRegions, {createRegions as named} from './regions.mjs'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return {promise, resolve, reject}
}

test('named and default exports match', () => {
  assert.equal(createRegions, named)
})

test('focus loads a square; get/keys support negative coords', async () => {
  const loads = []
  const regions = createRegions({
    load: async (x, y) => {
      loads.push([x, y])
      return `${x}:${y}`
    },
  })
  await regions.focus(-1, -1, 1)
  assert.equal(regions.get(-1, -1), '-1:-1')
  assert.equal(regions.get(0, -1), '0:-1')
  assert.equal(regions.get(-2, -1), '-2:-1')
  assert.equal(regions.get(-3, -1), undefined)
  const keys = regions.keys().slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  assert.deepEqual(keys, [
    [-2, -2], [-2, -1], [-2, 0],
    [-1, -2], [-1, -1], [-1, 0],
    [0, -2], [0, -1], [0, 0],
  ])
  assert.equal(loads.length, 9)
  regions.dispose()
})

test('concurrent supersede: stale completion cannot overwrite', async () => {
  const gates = new Map()
  const released = []
  const regions = createRegions({
    limit: 8,
    load: (x, y) => {
      const gate = deferred()
      gates.set(`${x},${y}`, gate)
      return gate.promise
    },
    release: value => released.push(value),
  })

  const first = regions.focus(0, 0, 0)
  // Under-limit load starts synchronously; both gates exist before second focus.
  assert.ok(gates.has('0,0'))
  const second = regions.focus(2, 0, 0)
  assert.ok(gates.has('2,0'))

  gates.get('2,0').resolve('B')
  await second
  assert.equal(regions.get(2, 0), 'B')
  assert.equal(regions.get(0, 0), undefined)

  // Stale job may still be awaiting load; resolve so it settles and releases.
  gates.get('0,0').resolve('stale-A')
  await first
  await Promise.resolve()
  assert.equal(regions.get(0, 0), undefined)
  assert.equal(regions.get(2, 0), 'B')
  assert.ok(released.includes('stale-A'))
  regions.dispose()
})

test('reject keeps previous visible chunks', async () => {
  const released = []
  let fail = false
  const regions = createRegions({
    load: async (x, y) => {
      if (fail) throw new Error('boom')
      return `${x}:${y}`
    },
    release: value => released.push(value),
  })
  await regions.focus(0, 0, 0)
  assert.equal(regions.get(0, 0), '0:0')
  fail = true
  await assert.rejects(regions.focus(1, 0, 0), /boom/)
  assert.equal(regions.get(0, 0), '0:0')
  assert.equal(regions.get(1, 0), undefined)
  assert.deepEqual(released, [])
  regions.dispose()
})

test('successful refocus unloads left-behind chunks via release', async () => {
  const released = []
  const regions = createRegions({
    load: async (x, y) => `${x}:${y}`,
    release: value => released.push(value),
  })
  await regions.focus(0, 0, 1)
  assert.equal(regions.keys().length, 9)
  await regions.focus(3, 0, 0)
  assert.equal(regions.get(3, 0), '3:0')
  assert.equal(regions.keys().length, 1)
  assert.equal(released.length, 9)
  assert.ok(released.includes('0:0'))
  assert.ok(!released.includes('3:0'))
  regions.dispose()
})

test('dedups overlapping inflight loads and respects concurrency limit', async () => {
  let active = 0
  let peak = 0
  const gates = []
  const regions = createRegions({
    limit: 2,
    load: (x, y) => {
      active++
      peak = Math.max(peak, active)
      const gate = deferred()
      gates.push({x, y, gate})
      return gate.promise.finally(() => {
        active--
      })
    },
  })

  const a = regions.focus(0, 0, 1)
  assert.equal(gates.length, 2)
  const b = regions.focus(0, 0, 1)
  assert.equal(gates.length, 2)

  while (gates.length) {
    const batch = gates.splice(0, gates.length)
    for (const g of batch) g.gate.resolve(`${g.x}:${g.y}`)
    await new Promise(resolve=>setImmediate(resolve))
  }
  await a
  await b
  assert.ok(peak <= 2)
  assert.equal(regions.keys().length, 9)
  regions.dispose()
})

test('dispose releases residents', async () => {
  const released = []
  const regions = createRegions({
    load: async (x, y) => `${x}:${y}`,
    release: value => released.push(value),
  })
  await regions.focus(0, 0, 0)
  regions.dispose()
  assert.deepEqual(released, ['0:0'])
  assert.equal(regions.get(0, 0), undefined)
  await assert.rejects(regions.focus(1, 0, 0), /disposed/)
})
