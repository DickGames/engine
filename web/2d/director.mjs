// Scene stack director: async loads with abort, overlay pause, single dispose.

const OVERLAY = 'overlay'

export function createDirector({load}) {
  if (typeof load !== 'function') throw new TypeError('Expected load function')

  let disposed = false
  let generation = 0
  let stack = []
  let inflightAbort = null
  let inflightKind = null

  function assertAlive() {
    if (disposed) throw new Error('Director disposed')
  }

  function abortInflight() {
    inflightAbort?.abort()
    inflightAbort = null
    inflightKind = null
  }

  function disposeStack() {
    for (const inst of stack) inst.dispose()
    stack = []
  }

  function beginLoad(kind) {
    const opGen = ++generation
    abortInflight()
    const ac = new AbortController()
    inflightAbort = ac
    inflightKind = kind
    return {opGen, ac}
  }

  function clearInflight() {
    inflightAbort = null
    inflightKind = null
  }

  function stale(opGen, ac, inst) {
    if (opGen === generation && !ac.signal.aborted && !disposed) return false
    if (inst) {
      try {
        inst.dispose()
      } catch {
        /* ignore */
      }
    }
    return true
  }

  function replace(id) {
    assertAlive()
    const {opGen, ac} = beginLoad('replace')
    return (async () => {
      let inst
      try {
        inst = await load(id, ac.signal)
      } catch (error) {
        if (stale(opGen, ac, null)) return null
        clearInflight()
        throw error
      }
      if (disposed) {
        stale(opGen, ac, inst)
        return null
      }
      if (stale(opGen, ac, inst)) return null
      disposeStack()
      stack = [inst]
      clearInflight()
      return inst
    })()
  }

  function push(id) {
    assertAlive()
    const {opGen, ac} = beginLoad('push')
    return (async () => {
      let inst
      try {
        inst = await load(id, ac.signal)
      } catch (error) {
        if (stale(opGen, ac, null)) return null
        clearInflight()
        throw error
      }
      if (disposed) {
        stale(opGen, ac, inst)
        return null
      }
      if (stale(opGen, ac, inst)) return null
      stack[stack.length - 1]?.pause?.(OVERLAY)
      stack.push(inst)
      clearInflight()
      return inst
    })()
  }

  function pop() {
    assertAlive()
    const cancelOnly = inflightKind != null
    generation++
    abortInflight()
    if (cancelOnly) return null
    const top = stack.pop()
    if (top) top.dispose()
    stack[stack.length - 1]?.resume?.(OVERLAY)
    return top ?? null
  }

  return {
    replace,
    push,
    pop,
    get current() {
      return stack[stack.length - 1] ?? null
    },
    get stack() {
      return stack.slice()
    },
    dispose() {
      if (disposed) return
      disposed = true
      generation++
      abortInflight()
      disposeStack()
    },
  }
}

export default createDirector