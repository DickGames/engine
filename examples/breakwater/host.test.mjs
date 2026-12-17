import test from 'node:test'
import assert from 'node:assert/strict'
import {createHost} from './host.mjs'

const KEY = 'breakwater:actions'

function mockStorage() {
  const map = new Map()
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null
    },
    setItem(k, v) {
      map.set(k, String(v))
    },
    removeItem(k) {
      map.delete(k)
    },
    clear() {
      map.clear()
    },
  }
}

function mockSdk(overrides = {}) {
  let pauseFn = null
  let muteFn = null
  const store = new Map()
  const log = []
  const sdk = {
    initialized: Promise.resolve(),
    store,
    log,
    async loadData(key) {
      log.push(['loadData', key])
      return store.has(key) ? store.get(key) : null
    },
    async saveData(key, value) {
      log.push(['saveData', key, value])
      store.set(key, value)
    },
    onPlatformPause(fn) {
      pauseFn = fn
      log.push(['onPlatformPause'])
      return () => {
        pauseFn = null
        log.push(['unsubPause'])
      }
    },
    onMute(fn) {
      muteFn = fn
      log.push(['onMute'])
      return () => {
        muteFn = null
        log.push(['unsubMute'])
      }
    },
    emitPause(yes) {
      pauseFn?.(yes)
    },
    emitMute(yes) {
      muteFn?.(yes)
    },
    ready() {
      log.push(['ready'])
    },
    startRun() {
      log.push(['startRun'])
    },
    abandon(reason) {
      log.push(['abandon', reason])
    },
    finish(score, reason, metrics) {
      log.push(['finish', score, reason, metrics])
    },
    interstitial() {
      log.push(['interstitial'])
      return Promise.resolve()
    },
    ...overrides,
  }
  return sdk
}

function installStorage() {
  const storage = mockStorage()
  Object.defineProperty(globalThis, 'localStorage', {
    value: storage,
    configurable: true,
    writable: true,
  })
  return storage
}

test('load returns [] without sdk or storage', async () => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: undefined,
    configurable: true,
    writable: true,
  })
  const host = createHost({sdk: null})
  assert.deepEqual(await host.load(), [])
  await host.save([1, 2])
  host.ready()
  host.restart()
  host.finish(true, 3)
  assert.equal(host.canUseKey('ArrowLeft'), true)
  host.dispose()
})

test('save writes localStorage immediately and backs up to sdk', async () => {
  const storage = installStorage()
  const sdk = mockSdk()
  const host = createHost({sdk})
  await host.save([12, 20])
  const local = JSON.parse(storage.getItem(KEY))
  assert.deepEqual(local.actions, [12, 20])
  assert.ok(local.t > 0)
  assert.deepEqual(sdk.store.get(KEY).actions, [12, 20])
})

test('offline local wins over older sdk on reload', async () => {
  const storage = installStorage()
  const sdk = mockSdk()
  sdk.store.set(KEY, {t: 100, actions: [1]})
  storage.setItem(KEY, JSON.stringify({t: 200, actions: [2, 3]}))
  const host = createHost({sdk})
  assert.deepEqual(await host.load(), [2, 3])
})

test('newer sdk backup wins over older local', async () => {
  const storage = installStorage()
  const sdk = mockSdk()
  storage.setItem(KEY, JSON.stringify({t: 50, actions: [9]}))
  sdk.store.set(KEY, {t: 90, actions: [4, 5]})
  const host = createHost({sdk})
  assert.deepEqual(await host.load(), [4, 5])
})

test('ready calls sdk.ready then startRun', async () => {
  installStorage()
  const sdk = mockSdk()
  const host = createHost({sdk})
  await host.ready()
  const kinds = sdk.log.map(e => e[0]).filter(k => k === 'ready' || k === 'startRun')
  assert.deepEqual(kinds, ['ready', 'startRun'])
})

test('restart abandons then startRun and clears finish latch', async () => {
  installStorage()
  const sdk = mockSdk()
  const host = createHost({sdk})
  await host.finish(false, 4)
  await host.restart()
  await host.finish(true, 2)
  const finishes = sdk.log.filter(e => e[0] === 'finish')
  assert.equal(finishes.length, 2)
  assert.deepEqual(finishes[0], [
    'finish',
    {points: 0},
    'lost',
    {rescued: 0, turns: 4},
  ])
  assert.deepEqual(finishes[1], [
    'finish',
    {points: 98},
    'won',
    {rescued: 3, turns: 2},
  ])
  assert.ok(sdk.log.some(e => e[0] === 'abandon' && e[1] === 'restart'))
})

test('finish once; interstitial only after loss with guard', async () => {
  installStorage()
  const sdk = mockSdk({
    interstitial() {
      sdk.log.push(['interstitial'])
      throw new Error('ad fail')
    },
  })
  const host = createHost({sdk})
  await host.finish(false, 7)
  await host.finish(false, 8)
  const finishes = sdk.log.filter(e => e[0] === 'finish')
  assert.equal(finishes.length, 1)
  assert.deepEqual(finishes[0], [
    'finish',
    {points: 0},
    'lost',
    {rescued: 0, turns: 7},
  ])
  assert.ok(sdk.log.some(e => e[0] === 'interstitial'))
})

test('win finish does not call interstitial', async () => {
  installStorage()
  const sdk = mockSdk()
  const host = createHost({sdk})
  await host.finish(true, 5)
  assert.ok(!sdk.log.some(e => e[0] === 'interstitial'))
  assert.deepEqual(sdk.log.find(e => e[0] === 'finish'), [
    'finish',
    {points: 95},
    'won',
    {rescued: 3, turns: 5},
  ])
})

test('finish uses actual rescued count for points and metrics', async () => {
  installStorage()
  const sdk = mockSdk()
  const host = createHost({sdk})
  await host.finish(false, 9, 2)
  assert.deepEqual(sdk.log.find(e => e[0] === 'finish'), [
    'finish',
    {points: 2},
    'lost',
    {rescued: 2, turns: 9},
  ])
})

test('pause and mute subscriptions forward and dispose unsubscribes', () => {
  installStorage()
  const sdk = mockSdk()
  const pauses = []
  const mutes = []
  const host = createHost({
    sdk,
    onPause: yes => pauses.push(yes),
    onMute: yes => mutes.push(yes),
  })
  sdk.emitPause(true)
  sdk.emitMute(true)
  sdk.emitPause(false)
  assert.deepEqual(pauses, [true, false])
  assert.deepEqual(mutes, [true])
  host.dispose()
  sdk.emitPause(true)
  sdk.emitMute(false)
  assert.deepEqual(pauses, [true, false])
  assert.deepEqual(mutes, [true])
  assert.ok(sdk.log.some(e => e[0] === 'unsubPause'))
  assert.ok(sdk.log.some(e => e[0] === 'unsubMute'))
})

test('serialized save races keep latest actions', async () => {
  installStorage()
  let gate
  const pending = new Promise(resolve => {
    gate = resolve
  })
  let saves = 0
  const sdk = mockSdk({
    async saveData(key, value) {
      saves++
      sdk.log.push(['saveData', key, value])
      if (saves === 1) await pending
      sdk.store.set(key, value)
    },
  })
  const host = createHost({sdk})
  const first = host.save([1])
  const second = host.save([1, 2, 3])
  gate()
  await Promise.all([first, second])
  assert.deepEqual(sdk.store.get(KEY).actions, [1, 2, 3])
  const local = JSON.parse(globalThis.localStorage.getItem(KEY))
  assert.deepEqual(local.actions, [1, 2, 3])
})

test('load returns local when sdk init never resolves', async () => {
  const storage = installStorage()
  storage.setItem(KEY, JSON.stringify({t: 40, actions: [11, 12]}))
  const sdk = mockSdk({
    initialized: new Promise(() => {}),
  })
  const host = createHost({sdk, timeoutMs: 20})
  assert.deepEqual(await host.load(), [11, 12])
})

test('load ignores late sdk data after timeout', async () => {
  const storage = installStorage()
  storage.setItem(KEY, JSON.stringify({t: 10, actions: [3]}))
  let release
  const pending = new Promise(resolve => {
    release = resolve
  })
  const sdk = mockSdk({
    async loadData(key) {
      sdk.log.push(['loadData', key])
      await pending
      return {t: 99, actions: [99]}
    },
  })
  const host = createHost({sdk, timeoutMs: 15})
  assert.deepEqual(await host.load(), [3])
  release({t: 99, actions: [99]})
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).actions, [3])
})

test('canUseKey defers to sdk reserved keys else allows', () => {
  installStorage()
  const sdk = mockSdk({
    canUseKey(key) {
      sdk.log.push(['canUseKey', key])
      return key !== 'Escape'
    },
  })
  const host = createHost({sdk})
  assert.equal(host.canUseKey('ArrowUp'), true)
  assert.equal(host.canUseKey('Escape'), false)
  assert.ok(sdk.log.some(e => e[0] === 'canUseKey' && e[1] === 'Escape'))
  const plain = createHost({sdk: null})
  assert.equal(plain.canUseKey('Escape'), true)
})

test('broken storage and sdk never throw', async () => {
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem() {
        throw new Error('denied')
      },
      setItem() {
        throw new Error('denied')
      },
    },
    configurable: true,
    writable: true,
  })
  const sdk = mockSdk({
    initialized: Promise.reject(new Error('init')),
    async loadData() {
      throw new Error('net')
    },
    async saveData() {
      throw new Error('net')
    },
  })
  sdk.initialized.catch(() => {})
  const host = createHost({
    sdk,
    onPause() {},
    onMute() {},
    timeoutMs: 20,
  })
  assert.deepEqual(await host.load(), [])
  await host.save([0])
  host.ready()
  host.restart()
  host.finish(false, 1)
  host.canUseKey('a')
  host.dispose()
})
