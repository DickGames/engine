// Modular 2D scene: groups, local transforms/events, HUD/modal input stack,
// pause reasons, timers, subscriptions, and AbortSignal-backed async work.
const LAYERS = Object.freeze(['modal', 'hud', 'world'])
const LAYER_RANK = Object.freeze({modal: 2, hud: 1, world: 0})

function requireLayer(layer) {
  if (!Object.hasOwn(LAYER_RANK, layer)) throw RangeError('Unknown layer ' + layer)
  return layer
}

function worldMatrix(node) {
  let a = 1
  let b = 0
  let c = 0
  let d = 1
  let tx = 0
  let ty = 0
  const stack = []
  for (let n = node; n; n = n.parent) stack.push(n)
  for (let i = stack.length - 1; i >= 0; i--) {
    const n = stack[i]
    const cos = Math.cos(n.rotation)
    const sin = Math.sin(n.rotation)
    const na = cos * n.scaleX
    const nb = sin * n.scaleX
    const nc = -sin * n.scaleY
    const nd = cos * n.scaleY
    const nextA = a * na + c * nb
    const nextB = b * na + d * nb
    const nextC = a * nc + c * nd
    const nextD = b * nc + d * nd
    const nextTx = a * n.x + c * n.y + tx
    const nextTy = b * n.x + d * n.y + ty
    a = nextA
    b = nextB
    c = nextC
    d = nextD
    tx = nextTx
    ty = nextTy
  }
  return {a, b, c, d, tx, ty}
}

function worldTransform(node) {
  const {a, b, c, d, tx, ty} = worldMatrix(node)
  const scaleX = Math.hypot(a, b)
  const det = a * d - b * c
  const scaleY = (det < 0 ? -1 : 1) * Math.hypot(c, d)
  const rotation = scaleX > 0 ? Math.atan2(b, a) : c !== 0 || d !== 0 ? Math.atan2(-c, d) : 0
  return {x: tx, y: ty, rotation, scaleX, scaleY}
}

function attachNode(api, opts = {}) {
  const layer = requireLayer(opts.layer ?? 'world')
  const node = {
    parent: null,
    children: [],
    layer,
    x: opts.x ?? 0,
    y: opts.y ?? 0,
    rotation: opts.rotation ?? 0,
    scaleX: opts.scaleX ?? 1,
    scaleY: opts.scaleY ?? 1,
    width: opts.width ?? 0,
    height: opts.height ?? 0,
    data: opts.data ?? null,
    alive: true,
  }
  const listeners = new Map()
  const timers = new Set()
  const subs = new Set()
  let abort = new AbortController()

  function assertAlive() {
    if (!node.alive || api.disposed) throw Error('Scene node disposed')
  }

  function localPoint(wx, wy) {
    const {a, b, c, d, tx, ty} = worldMatrix(node)
    const det = a * d - b * c
    if (!det) return {x: NaN, y: NaN}
    const dx = wx - tx
    const dy = wy - ty
    return {
      x: (d * dx - c * dy) / det,
      y: (-b * dx + a * dy) / det,
    }
  }

  function clearTimers() {
    for (const t of timers) {
      t.cancelled = true
      api.untrackTimer(t)
    }
    timers.clear()
  }

  function clearSubs() {
    for (const release of subs) {
      try {
        release()
      } catch {}
    }
    subs.clear()
  }

  Object.assign(node, {
    get signal() {
      return abort.signal
    },
    group(options) {
      assertAlive()
      const child = attachNode(api, options)
      node.add(child)
      return child
    },
    add(child) {
      assertAlive()
      if (!child?.alive) throw Error('Expected a live node')
      if (!api.owns(child)) throw Error('Cannot adopt node from another scene')
      if (api.isRoot(child)) throw Error('Cannot reparent scene root')
      for (let cur = node; cur; cur = cur.parent) {
        if (cur === child) throw Error('Cannot create scene cycle')
      }
      if (child.parent) child.parent.remove(child)
      child.parent = node
      node.children.push(child)
      return child
    },
    remove(child) {
      if (!child || child.parent !== node) return false
      const i = node.children.indexOf(child)
      if (i >= 0) node.children.splice(i, 1)
      child.parent = null
      return true
    },
    set(props = {}) {
      assertAlive()
      for (const key of ['x', 'y', 'rotation', 'scaleX', 'scaleY', 'width', 'height', 'data']) {
        if (key in props) node[key] = props[key]
      }
      if ('layer' in props) node.layer = requireLayer(props.layer)
      return node
    },
    world() {
      return worldTransform(node)
    },
    local(wx, wy) {
      return localPoint(wx, wy)
    },
    contains(wx, wy) {
      if (!(node.width > 0 && node.height > 0)) return false
      const p = localPoint(wx, wy)
      return p.x >= 0 && p.y >= 0 && p.x < node.width && p.y < node.height
    },
    on(type, fn) {
      assertAlive()
      if (typeof fn !== 'function') throw TypeError('Expected a listener')
      let set = listeners.get(type)
      if (!set) listeners.set(type, (set = new Set()))
      set.add(fn)
      return () => set.delete(fn)
    },
    off(type, fn) {
      listeners.get(type)?.delete(fn)
    },
    emit(type, payload) {
      if (!node.alive) return false
      const set = listeners.get(type)
      if (!set?.size) return false
      for (const fn of [...set]) fn(payload, node)
      return true
    },
    delay(ms, fn) {
      assertAlive()
      if (!(Number.isFinite(ms) && ms >= 0) || typeof fn !== 'function')
        throw RangeError('Expected delay ms and function')
      const t = {cancelled: false, due: api.now() + ms, fn, every: 0, timers}
      timers.add(t)
      api.trackTimer(t, node)
      return () => {
        t.cancelled = true
        timers.delete(t)
        api.untrackTimer(t)
      }
    },
    every(ms, fn) {
      assertAlive()
      if (!(Number.isFinite(ms) && ms > 0) || typeof fn !== 'function')
        throw RangeError('Expected interval ms and function')
      const t = {cancelled: false, due: api.now() + ms, fn, every: ms, timers}
      timers.add(t)
      api.trackTimer(t, node)
      return () => {
        t.cancelled = true
        timers.delete(t)
        api.untrackTimer(t)
      }
    },
    subscribe(release) {
      assertAlive()
      if (typeof release !== 'function') throw TypeError('Expected a disposer')
      subs.add(release)
      return () => {
        if (subs.delete(release)) release()
      }
    },
    async run(work) {
      assertAlive()
      if (typeof work !== 'function') throw TypeError('Expected an async function')
      const signal = abort.signal
      try {
        const value = await work(signal)
        return signal.aborted ? undefined : value
      } catch (error) {
        if (signal.aborted) return undefined
        throw error
      }
    },
    destroy() {
      if (!node.alive) return
      for (const child of [...node.children]) child.destroy()
      clearTimers()
      clearSubs()
      listeners.clear()
      if (!abort.signal.aborted) abort.abort()
      if (node.parent) node.parent.remove(node)
      api.forget(node)
      node.alive = false
    },
  })

  api.remember(node)
  return node
}

export function createScene({clock} = {}) {
  let disposed = false
  let time = 0
  const reasons = new Set()
  const focus = []
  const nodes = new Set()
  const timed = new Map()

  let root
  const api = {
    get disposed() {
      return disposed
    },
    now() {
      return clock ? clock() : time
    },
    remember(node) {
      nodes.add(node)
    },
    forget(node) {
      nodes.delete(node)
    },
    owns(node) {
      return nodes.has(node)
    },
    isRoot(node) {
      return node === root
    },
    trackTimer(t, node) {
      timed.set(t, node)
    },
    untrackTimer(t) {
      timed.delete(t)
    },
  }

  root = attachNode(api, {layer: 'world'})

  const scene = {
    root,
    get disposed() {
      return disposed
    },
    get paused() {
      return reasons.size > 0
    },
    get reasons() {
      return [...reasons]
    },
    get focus() {
      return focus.length ? focus[focus.length - 1] : null
    },
    now() {
      return api.now()
    },
    pause(reason) {
      if (disposed) throw Error('Scene disposed')
      if (reason == null || reason === '') throw TypeError('Expected a pause reason')
      reasons.add(reason)
      return scene
    },
    resume(reason) {
      if (reason == null || reason === '') throw TypeError('Expected a pause reason')
      reasons.delete(reason)
      return scene
    },
    has(reason) {
      return reasons.has(reason)
    },
    allows(layer) {
      requireLayer(layer)
      if (disposed) return false
      if (layer === 'world' && reasons.size) return false
      const top = scene.focus
      if (top == null) return true
      return LAYER_RANK[layer] >= LAYER_RANK[top]
    },
    push(layer) {
      if (disposed) throw Error('Scene disposed')
      focus.push(requireLayer(layer))
      return scene
    },
    pop() {
      return focus.length ? focus.pop() : null
    },
    group(options) {
      if (disposed) throw Error('Scene disposed')
      return root.group(options)
    },
    get signal() {
      return root.signal
    },
    delay(ms, fn) {
      return root.delay(ms, fn)
    },
    every(ms, fn) {
      return root.every(ms, fn)
    },
    subscribe(release) {
      return root.subscribe(release)
    },
    run(work) {
      return root.run(work)
    },
    tick(now = api.now()) {
      if (disposed) return 0
      if (!clock) time = now
      let fired = 0
      for (const [t, node] of [...timed]) {
        if (t.cancelled || !node.alive) {
          timed.delete(t)
          t.timers.delete(t)
          continue
        }
        if (now < t.due) continue
        fired++
        if (t.every > 0) {
          t.due += t.every
          if (t.due <= now) t.due = now + t.every
          t.fn()
        } else {
          timed.delete(t)
          t.timers.delete(t)
          t.cancelled = true
          t.fn()
        }
      }
      return fired
    },
    hit(x, y, {layer} = {}) {
      if (disposed) return null
      const order = layer ? [requireLayer(layer)] : LAYERS
      for (const name of order) {
        if (!scene.allows(name)) continue
        const list = []
        for (const node of nodes) {
          if (node.alive && node.layer === name && node !== root) list.push(node)
        }
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i].contains(x, y)) return list[i]
        }
      }
      return null
    },
    dispatch(type, event = {}) {
      if (disposed) return null
      const {x, y} = event
      const target = Number.isFinite(x) && Number.isFinite(y) ? scene.hit(x, y) : null
      if (!target) return null
      const payload = {...event, type, target, x, y, stop: false}
      let node = target
      while (node) {
        node.emit(type, payload)
        if (payload.stop) break
        node = node.parent
      }
      return target
    },
    destroy() {
      if (disposed) return
      disposed = true
      reasons.clear()
      focus.length = 0
      root.destroy()
      for (const node of [...nodes]) node.destroy()
      nodes.clear()
      timed.clear()
    },
  }

  return scene
}
