// No-import plugin registry: validate graph, stable topo install, rollback, reverse dispose.

function insertReady(ready, entry) {
  let i = 0
  while (i < ready.length && ready[i].index <= entry.index) i++
  ready.splice(i, 0, entry)
}

function safeCall(fn) {
  try {
    if (typeof fn === 'function') fn()
  } catch {
    /* ignore */
  }
}

export function createExtensions(apiVersion = 1) {
  const installed = new Map()
  const order = []
  const dependents = new Map()
  let disposed = false

  function assertAlive() {
    if (disposed) throw new Error('Extensions disposed')
  }

  function trackDeps(id, requires) {
    for (const dep of requires) {
      let set = dependents.get(dep)
      if (!set) {
        set = new Set()
        dependents.set(dep, set)
      }
      set.add(id)
    }
  }

  function untrackDeps(id, requires) {
    for (const dep of requires) {
      const set = dependents.get(dep)
      if (!set) continue
      set.delete(id)
      if (set.size === 0) dependents.delete(dep)
    }
  }

  function dropEntry(id) {
    const entry = installed.get(id)
    if (!entry) return
    installed.delete(id)
    const i = order.indexOf(id)
    if (i !== -1) order.splice(i, 1)
    untrackDeps(id, entry.requires)
    safeCall(entry.dispose)
  }

  return {
    install(plugins, host) {
      assertAlive()
      if (!Array.isArray(plugins)) throw new TypeError('Expected plugins array')

      const batch = []
      const byId = new Map()
      for (let index = 0; index < plugins.length; index++) {
        const raw = plugins[index]
        if (!raw || typeof raw !== 'object') throw new TypeError('Expected plugin object')
        const {id, api, requires, setup} = raw
        if (typeof id !== 'string' || id === '') throw new TypeError('Expected non-empty string id')
        if (api !== apiVersion) throw new Error('Incompatible plugin api: ' + id)
        if (typeof setup !== 'function') throw new TypeError('Expected setup function for ' + id)
        if (byId.has(id)) throw new Error('Duplicate plugin id: ' + id)
        if (installed.has(id)) throw new Error('Duplicate plugin id: ' + id)

        let deps
        if (requires === undefined) deps = []
        else if (!Array.isArray(requires)) throw new TypeError('Expected requires array for ' + id)
        else {
          deps = []
          for (const d of requires) {
            if (typeof d !== 'string' || d === '') {
              throw new TypeError('Expected string require id for ' + id)
            }
            if (!deps.includes(d)) deps.push(d)
          }
        }

        const entry = {id, requires: deps, setup, index}
        byId.set(id, entry)
        batch.push(entry)
      }

      for (const e of batch) {
        for (const d of e.requires) {
          if (!byId.has(d) && !installed.has(d)) throw new Error('Missing plugin: ' + d)
        }
      }

      const indeg = new Map(batch.map(e => [e.id, 0]))
      const outs = new Map(batch.map(e => [e.id, []]))
      for (const e of batch) {
        for (const d of e.requires) {
          if (!byId.has(d)) continue
          outs.get(d).push(e.id)
          indeg.set(e.id, indeg.get(e.id) + 1)
        }
      }

      const ready = batch.filter(e => indeg.get(e.id) === 0).sort((a, b) => a.index - b.index)
      const topo = []
      while (ready.length) {
        const cur = ready.shift()
        topo.push(cur)
        for (const succId of outs.get(cur.id)) {
          const left = indeg.get(succId) - 1
          indeg.set(succId, left)
          if (left === 0) insertReady(ready, byId.get(succId))
        }
      }
      if (topo.length !== batch.length) throw new Error('Cycle in plugin dependencies')

      const started = []
      try {
        for (const e of topo) {
          const dispose = e.setup(host)
          if (typeof dispose !== 'function') {
            throw new TypeError('Expected disposer function for ' + e.id)
          }
          const record = {id: e.id, requires: e.requires, dispose}
          installed.set(e.id, record)
          order.push(e.id)
          trackDeps(e.id, e.requires)
          started.push(e.id)
        }
      } catch (error) {
        for (let i = started.length - 1; i >= 0; i--) dropEntry(started[i])
        throw error
      }
    },

    remove(id) {
      assertAlive()
      if (typeof id !== 'string' || id === '') throw new TypeError('Expected non-empty string id')
      if (!installed.has(id)) throw new Error('Missing plugin: ' + id)
      const deps = dependents.get(id)
      if (deps && deps.size > 0) throw new Error('Plugin in use: ' + id)
      dropEntry(id)
    },

    list() {
      assertAlive()
      return order.slice()
    },

    dispose() {
      if (disposed) return
      disposed = true
      for (let i = order.length - 1; i >= 0; i--) {
        const entry = installed.get(order[i])
        safeCall(entry?.dispose)
      }
      installed.clear()
      order.length = 0
      dependents.clear()
    },
  }
}
