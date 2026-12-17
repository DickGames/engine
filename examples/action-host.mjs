// Optional MauriGames adapter for playable examples. Demo session storage, not the platform SDK.



function empty() {
  return {t: 0, actions: []}
}

function parseRecord(raw) {
  if (raw == null || raw === '') return null
  try {
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (Array.isArray(data)) return {t: 0, actions: data.slice()}
    if (data && Array.isArray(data.actions)) {
      return {t: Number(data.t) || 0, actions: data.actions.slice()}
    }
  } catch {}
  return null
}

function readLocal(KEY) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return null
    return parseRecord(localStorage.getItem(KEY))
  } catch {
    return null
  }
}

function writeLocal(KEY,record) {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return
    localStorage.setItem(KEY, JSON.stringify(record))
  } catch {}
}

function latest(a, b) {
  if (!a) return b || empty()
  if (!b) return a
  return a.t >= b.t ? a : b
}

function soft(value) {
  try {
    return Promise.resolve(value).catch(() => {})
  } catch {
    return Promise.resolve()
  }
}

function call(fn, ...args) {
  try {
    return fn?.(...args)
  } catch {
    return
  }
}

export function createHost({
  key: KEY,
  onPause,
  onMute,
  sdk = globalThis.MauriGames,
  timeoutMs = 3000,
} = {}) {
  const bridge = sdk && typeof sdk === 'object' ? sdk : null
  let finished = false
  let disposed = false
  let writeTail = Promise.resolve()
  let writeGen = 0
  let loadGen = 0
  const unsubs = []

  async function whenReady() {
    if (!bridge?.initialized) return
    await soft(bridge.initialized)
  }

  if (bridge) {
    if (typeof onPause === 'function' && typeof bridge.onPlatformPause === 'function') {
      const off = call(bridge.onPlatformPause.bind(bridge), yes => {
        if (!disposed) call(onPause, yes)
      })
      if (typeof off === 'function') unsubs.push(off)
    }
    if (typeof onMute === 'function' && typeof bridge.onMute === 'function') {
      const off = call(bridge.onMute.bind(bridge), yes => {
        if (!disposed) call(onMute, yes)
      })
      if (typeof off === 'function') unsubs.push(off)
    }
  }

  async function readSdk() {
    if (!bridge || typeof bridge.loadData !== 'function') return null
    await whenReady()
    try {
      return parseRecord(await bridge.loadData(KEY))
    } catch {
      return null
    }
  }

  function queueSdk(record) {
    if (!bridge || typeof bridge.saveData !== 'function') return Promise.resolve()
    const gen = ++writeGen
    writeTail = writeTail
      .then(async () => {
        if (disposed || gen !== writeGen) return
        await whenReady()
        if (disposed || gen !== writeGen) return
        await soft(bridge.saveData(KEY, record))
      })
      .catch(() => {})
    return writeTail
  }

  return {
    async load() {
      try {
        const local = readLocal(KEY)
        if (!bridge || typeof bridge.loadData !== 'function') {
          return (local || empty()).actions.slice()
        }

        const gen = ++loadGen
        let timer
        const timedOut = new Promise(resolve => {
          timer = setTimeout(() => resolve({timeout: true}), timeoutMs)
        })
        const fetched = readSdk()
          .then(remote => ({remote}))
          .catch(() => ({remote: null}))

        const result = await Promise.race([fetched, timedOut])
        clearTimeout(timer)

        if (gen !== loadGen || disposed) {
          return (local || empty()).actions.slice()
        }
        if (result.timeout) {
          return (local || empty()).actions.slice()
        }
        return latest(local, result.remote).actions.slice()
      } catch {
        return []
      }
    },

    save(actions) {
      const record = {
        t: Date.now(),
        actions: Array.isArray(actions) ? actions.slice() : [],
      }
      writeLocal(KEY,record)
      return queueSdk(record)
    },

    ready() {
      if (!bridge || disposed) return Promise.resolve()
      return soft(
        whenReady().then(() => {
          if (disposed) return
          call(bridge.ready?.bind(bridge))
          call(bridge.startRun?.bind(bridge))
        }),
      )
    },

    restart() {
      finished = false
      if (!bridge || disposed) return Promise.resolve()
      return soft(
        whenReady().then(() => {
          if (disposed) return
          call(bridge.abandon?.bind(bridge), 'restart')
          call(bridge.startRun?.bind(bridge))
        }),
      )
    },

    finish(won, turn, rescued) {
      if (finished || disposed || !bridge) return Promise.resolve()
      finished = true
      const saved = rescued == null ? (won ? 3 : 0) : rescued
      const points = won ? 100 - turn : saved
      const reason = won ? 'won' : 'lost'
      return soft(
        whenReady().then(async () => {
          if (disposed) return
          call(bridge.finish?.bind(bridge), {points}, reason, {
            rescued: saved,
            turns: turn,
          })
          if (!won && typeof bridge.interstitial === 'function') {
            await soft(call(bridge.interstitial.bind(bridge)))
          }
        }),
      )
    },

    canUseKey(key) {
      if (typeof bridge?.canUseKey === 'function') {
        const allowed = call(bridge.canUseKey.bind(bridge), key)
        return allowed === undefined ? true : allowed
      }
      return true
    },

    dispose() {
      disposed = true
      writeGen++
      loadGen++
      while (unsubs.length) {
        call(unsubs.pop())
      }
    },
  }
}
