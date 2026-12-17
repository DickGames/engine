// Optional stage-1 input: named actions, multi-pointer capture/cancel,
// focus scopes, and a letterboxed virtual viewport (DPR + safe margins).
// Self-contained ESM — no local imports. Separate from minimal tap.

const AXIS = /^Axis(\d+)([+-])$/
const BTN = /^Button(\d+)$/
const FINITE = n => Number.isFinite(n)

function margins(safe = {}) {
  const n = v => (FINITE(v) && v >= 0 ? v : 0)
  return {
    top: n(safe.top),
    right: n(safe.right),
    bottom: n(safe.bottom),
    left: n(safe.left),
  }
}

function releaseCapture(element, id) {
  try {
    if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id)
  } catch {}
}

/** Letterboxed virtual resolution → CSS client mapping with DPR and safe insets. */
export function createViewport({
  width,
  height,
  dpr = 1,
  safe: initialSafe,
} = {}) {
  if (!(FINITE(width) && width > 0 && FINITE(height) && height > 0))
    throw new RangeError('Expected positive virtual width and height')
  let vw = width
  let vh = height
  let device = FINITE(dpr) && dpr > 0 ? dpr : 1
  let cssW = width
  let cssH = height
  let safe = margins(initialSafe)
  let scale = 1
  let ox = 0
  let oy = 0
  let cw = width
  let ch = height

  function layout() {
    const usableW = Math.max(0, cssW - safe.left - safe.right)
    const usableH = Math.max(0, cssH - safe.top - safe.bottom)
    scale = Math.min(usableW / vw, usableH / vh)
    if (!FINITE(scale) || scale <= 0) scale = 0
    cw = vw * scale
    ch = vh * scale
    ox = safe.left + (usableW - cw) * 0.5
    oy = safe.top + (usableH - ch) * 0.5
  }
  layout()

  return {
    get width() {
      return vw
    },
    get height() {
      return vh
    },
    get dpr() {
      return device
    },
    get cssWidth() {
      return cssW
    },
    get cssHeight() {
      return cssH
    },
    get scale() {
      return scale
    },
    get offsetX() {
      return ox
    },
    get offsetY() {
      return oy
    },
    get contentWidth() {
      return cw
    },
    get contentHeight() {
      return ch
    },
    get bufferWidth() {
      return Math.max(1, Math.round(vw * device))
    },
    get bufferHeight() {
      return Math.max(1, Math.round(vh * device))
    },
    get safe() {
      return { ...safe }
    },
    setVirtual(nextW, nextH) {
      if (!(FINITE(nextW) && nextW > 0 && FINITE(nextH) && nextH > 0))
        throw new RangeError('Expected positive virtual width and height')
      vw = nextW
      vh = nextH
      layout()
    },
    setSafe(next) {
      safe = margins(next)
      layout()
    },
    resize(nextCssW, nextCssH, nextDpr) {
      if (!(FINITE(nextCssW) && nextCssW >= 0 && FINITE(nextCssH) && nextCssH >= 0))
        throw new RangeError('Expected non-negative CSS size')
      cssW = nextCssW
      cssH = nextCssH
      if (nextDpr !== undefined) {
        if (!(FINITE(nextDpr) && nextDpr > 0)) throw new RangeError('Expected positive dpr')
        device = nextDpr
      }
      layout()
    },
    /** Map client (page) coordinates into virtual space. */
    clientToVirtual(clientX, clientY, originLeft = 0, originTop = 0) {
      if (scale <= 0) return { x: 0, y: 0, inside: false }
      const lx = clientX - originLeft - ox
      const ly = clientY - originTop - oy
      const x = lx / scale
      const y = ly / scale
      const inside = x >= 0 && y >= 0 && x <= vw && y <= vh
      return { x, y, inside }
    },
    /** Inverse of clientToVirtual for the same origin. */
    virtualToClient(x, y, originLeft = 0, originTop = 0) {
      return {
        x: originLeft + ox + x * scale,
        y: originTop + oy + y * scale,
      }
    },
  }
}

/** LIFO focus stack: only the top scope accepts gameplay actions. */
export function createFocusScopes() {
  const stack = []
  return {
    get size() {
      return stack.length
    },
    get top() {
      return stack.length ? stack[stack.length - 1] : null
    },
    push(id) {
      if (id == null || id === '') throw new TypeError('Expected a focus scope id')
      stack.push(id)
      return id
    },
    pop(id) {
      if (!stack.length) return null
      if (id !== undefined && stack[stack.length - 1] !== id) return null
      return stack.pop()
    },
    /** Drop a scope even when covered so dispose cannot leave a stale entry. */
    remove(id) {
      const i = stack.lastIndexOf(id)
      if (i < 0) return null
      stack.splice(i, 1)
      return id
    },
    allows(id) {
      if (!stack.length) return true
      return stack[stack.length - 1] === id
    },
    clear() {
      stack.length = 0
    },
  }
}

function padAnalog(control, pad, dead) {
  const axis = AXIS.exec(control)
  if (axis) {
    const raw = (pad?.axes?.[Number(axis[1])] ?? 0) * (axis[2] === '-' ? -1 : 1)
    return raw > dead ? Math.min(1, (raw - dead) / (1 - dead)) : 0
  }
  const btn = BTN.exec(control)
  if (btn) return pad?.buttons?.[Number(btn[1])]?.pressed ? 1 : 0
  if (typeof control === 'number') return pad?.buttons?.[control]?.pressed ? 1 : 0
  return 0
}

/**
 * Named digital/analog actions from keyboard codes and standard gamepad controls.
 * bindings: { jump: { keyboard: ['Space'], gamepad: [0] | ['Button0','Axis0+'] } }
 */
export function createActions(bindings = {}, { deadzone = 0.18 } = {}) {
  if (!bindings || typeof bindings !== 'object') throw new TypeError('Expected bindings object')
  const names = Object.keys(bindings)
  const map = {}
  for (const name of names) {
    const b = bindings[name] ?? {}
    map[name] = {
      keyboard: [...(b.keyboard ?? b.keys ?? [])],
      gamepad: [...(b.gamepad ?? b.buttons ?? [])],
    }
  }
  const keys = new Set()
  const held = new Set()
  const edges = new Set()
  const padHeld = new Set()
  const dead = FINITE(deadzone) && deadzone >= 0 && deadzone < 1 ? deadzone : 0.18

  function setHeld(name, on) {
    if (on) {
      if (!held.has(name)) edges.add(name)
      held.add(name)
    } else held.delete(name)
  }

  return {
    get names() {
      return names.slice()
    },
    key(code, down) {
      if (down) keys.add(code)
      else keys.delete(code)
      let matched = false
      for (const name of names) {
        if (!map[name].keyboard.includes(code)) continue
        matched = true
        if (down) setHeld(name, true)
        else if (!map[name].keyboard.some(c => keys.has(c)) && !padHeld.has(name))
          held.delete(name)
      }
      return matched
    },
    /** Poll GamepadList / array; edges fire once per press. */
    poll(pads = []) {
      const list = pads?.length != null ? pads : []
      const pad = [...list].find(p => p && p.connected !== false) ?? null
      for (const name of names) {
        let analog = 0
        for (const control of map[name].gamepad) analog = Math.max(analog, padAnalog(control, pad, dead))
        const on = analog > 0.5
        if (on) {
          if (!padHeld.has(name)) setHeld(name, true)
          padHeld.add(name)
        } else {
          padHeld.delete(name)
          if (!map[name].keyboard.some(c => keys.has(c))) held.delete(name)
        }
      }
      return this.sample()
    },
    down(name) {
      return held.has(name) ? 1 : 0
    },
    /** Consume edge-triggered presses since the previous call. */
    pressed() {
      const list = [...edges]
      edges.clear()
      return list
    },
    sample() {
      const state = Object.create(null)
      for (const name of names) state[name] = held.has(name) ? 1 : 0
      return state
    },
    clear() {
      keys.clear()
      held.clear()
      edges.clear()
      padHeld.clear()
    },
  }
}

/**
 * Multi-touch pointer binder with capture, cancel, focus gating, and viewport mapping.
 * Emits virtual coordinates when a viewport is provided.
 */
export function bindPointers(
  element,
  {
    viewport,
    focus,
    scope = null,
    capture = true,
    onDown,
    onMove,
    onUp,
    onCancel,
    onReset,
    active = () => true,
  } = {},
) {
  if (!element?.addEventListener) throw new TypeError('Expected an event target element')
  const points = new Map()
  const controller = new AbortController()
  const doc = element.ownerDocument
  const view = doc?.defaultView
  const options = { signal: controller.signal }
  const prevTouch = element.style?.touchAction
  if (element.style) element.style.touchAction = 'none'

  function allowed() {
    return active() && (!focus || focus.allows(scope))
  }

  function origin() {
    const box = element.getBoundingClientRect?.()
    return box ? { left: box.left, top: box.top } : { left: 0, top: 0 }
  }

  function locate(event) {
    const { left, top } = origin()
    if (viewport) {
      const v = viewport.clientToVirtual(event.clientX, event.clientY, left, top)
      return { clientX: event.clientX, clientY: event.clientY, x: v.x, y: v.y, inside: v.inside }
    }
    return {
      clientX: event.clientX,
      clientY: event.clientY,
      x: event.clientX - left,
      y: event.clientY - top,
      inside: true,
    }
  }

  function snapshot(id, loc, event) {
    return {
      id,
      pointerType: event.pointerType || 'mouse',
      button: event.button ?? 0,
      ...loc,
      count: points.size,
    }
  }

  function drop(id, reason, event) {
    const prev = points.get(id)
    if (!prev) return
    points.delete(id)
    releaseCapture(element, id)
    const loc = event ? locate(event) : prev
    const info = { ...snapshot(id, loc, event || prev), reason, count: points.size }
    if (reason === 'cancel' || reason === 'lost') onCancel?.(info)
    else onUp?.(info)
  }

  function reset() {
    const ids = [...points.keys()]
    points.clear()
    for (const id of ids) releaseCapture(element, id)
    onReset?.()
  }

  element.addEventListener(
    'pointerdown',
    event => {
      if (!allowed() || (event.button != null && event.button !== 0)) return
      const id = event.pointerId
      if (points.has(id)) return
      if (capture) {
        try {
          element.setPointerCapture?.(id)
        } catch {}
      }
      const loc = locate(event)
      points.set(id, loc)
      onDown?.(snapshot(id, loc, event))
    },
    options,
  )

  element.addEventListener(
    'pointermove',
    event => {
      const id = event.pointerId
      if (!points.has(id) || !allowed()) return
      const loc = locate(event)
      points.set(id, loc)
      onMove?.(snapshot(id, loc, event))
    },
    options,
  )

  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    element.addEventListener(
      type,
      event => {
        const reason =
          type === 'pointercancel' ? 'cancel' : type === 'lostpointercapture' ? 'lost' : 'up'
        drop(event.pointerId, reason, event)
      },
      options,
    )
  }

  if (view) {
    for (const name of ['blur', 'pagehide', 'orientationchange'])
      view.addEventListener(name, reset, options)
  }
  doc?.addEventListener(
    'visibilitychange',
    () => {
      if (doc.hidden) reset()
    },
    options,
  )

  return {
    get size() {
      return points.size
    },
    get pointers() {
      return [...points.entries()].map(([id, loc]) => ({ id, ...loc }))
    },
    reset,
    dispose() {
      reset()
      controller.abort()
      if (element.style && prevTouch !== undefined) element.style.touchAction = prevTouch
    },
  }
}

/**
 * Convenience wiring: actions + optional pointer stream under one focus scope.
 * Host still owns the frame loop and calls actions.poll(navigator.getGamepads?.()).
 */
export function createInput(element, options = {}) {
  const {
    bindings = {},
    viewport,
    focus = createFocusScopes(),
    scope = 'game',
    deadzone,
    capture = true,
    onDown,
    onMove,
    onUp,
    onCancel,
    active,
  } = options
  const actions = createActions(bindings, { deadzone })
  const doc = element?.ownerDocument
  const view = doc?.defaultView
  const controller = new AbortController()
  const opts = { signal: controller.signal }

  function onKey(down) {
    return event => {
      // Releases always apply so a scope change cannot strand a held key.
      if (down && !focus.allows(scope)) return
      if (actions.key(event.code, down) && event.preventDefault) event.preventDefault()
    }
  }
  view?.addEventListener('keydown', onKey(true), opts)
  view?.addEventListener('keyup', onKey(false), opts)
  const clear = () => actions.clear()
  view?.addEventListener('blur', clear, opts)
  doc?.addEventListener(
    'visibilitychange',
    () => {
      if (doc.hidden) clear()
    },
    opts,
  )

  const pointers = element
    ? bindPointers(element, {
        viewport,
        focus,
        scope,
        capture,
        onDown,
        onMove,
        onUp,
        onCancel,
        onReset: clear,
        active,
      })
    : null

  if (scope != null) focus.push(scope)

  return {
    actions,
    focus,
    viewport: viewport ?? null,
    pointers,
    dispose() {
      controller.abort()
      pointers?.dispose()
      actions.clear()
      if (scope != null) focus.remove(scope)
    },
  }
}
