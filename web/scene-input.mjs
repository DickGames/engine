function lifetime(element, reset) {
  const controller = new AbortController()
  const doc = element.ownerDocument, view = doc.defaultView
  const options = {signal:controller.signal}
  for (const name of ['blur','pagehide','orientationchange']) view.addEventListener(name, reset, options)
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) reset() }, options)
  return {doc, view, options, dispose() { controller.abort(); reset() }}
}

function releaseCapture(element, id) {
  if (element.hasPointerCapture(id)) element.releasePointerCapture(id)
}

// A fixed stick tracks one captured pointer even when other fingers leave it.
export function bindStick(element, move, {radius = .36, onCapture} = {}) {
  let pointer = null
  const {options, dispose} = lifetime(element, reset)
  function reset() {
    if (pointer === null) return
    const id = pointer
    pointer = null
    releaseCapture(element,id)
    onCapture?.(null)
    move(0,0)
  }
  function position(event) {
    if (event.pointerId !== pointer) return
    const box = element.getBoundingClientRect()
    const x = (event.clientX-box.left-box.width/2) / Math.max(1,box.width*radius)
    const y = (event.clientY-box.top-box.height/2) / Math.max(1,box.height*radius)
    const scale = Math.max(1,Math.hypot(x,y))
    move(x/scale,y/scale)
  }
  element.addEventListener('pointerdown', event => {
    if (pointer !== null) return
    element.setPointerCapture(event.pointerId)
    pointer = event.pointerId
    onCapture?.(pointer)
    position(event)
  }, options)
  element.addEventListener('pointermove',position,options)
  for (const name of ['pointerup','pointercancel','lostpointercapture'])
    element.addEventListener(name, event => { if (pointer === event.pointerId) reset() }, options)
  return {reset, dispose, get active() { return pointer !== null }}
}

// Optional split touch assigns one contact to a floating movement stick and
// another to look. Roles persist across the centre line. Two fingers placed
// before either starts moving pinch instead, until both contacts lift.
export function bindSceneInput(canvas, {
  look, zoom, active = () => true, split = false, mirror = () => false,
  deadZone = 8, radius = 46, tap, move, hold, unlock, recenter, onReset,
  lockOnPress = () => false, focus = false, pinchScale, wheel = event => {
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1
    return -event.deltaY * units * (event.ctrlKey ? .009 : .0015)
  }
}) {
  const points = new Map()
  let pinching = false, lastTouch = false, keyboard = false
  let relative = false, requested = false, locked = false
  const cursor = canvas.style.cursor, touchAction = canvas.style.touchAction
  const {doc, options, dispose} = lifetime(canvas, reset)
  canvas.style.touchAction = 'none'
  function update() {
    hold?.(keyboard || points.size > 0)
    canvas.style.cursor = relative ? 'none' : focus ? (points.size ? 'grabbing' : 'grab') : cursor
  }
  update()
  function release() {
    requested = relative = locked = false
    if (doc.pointerLockElement === canvas) doc.exitPointerLock()
    update()
  }
  function request() {
    requested = true
    try { canvas.requestPointerLock?.()?.catch(() => {}) } catch {}
  }
  function clearPoints() {
    const ids = [...points.keys()]
    points.clear()
    pinching = false
    for (const id of ids) releaseCapture(canvas,id)
    move?.(0,0)
  }
  function reset() {
    clearPoints()
    keyboard = false
    release()
    onReset?.()
  }
  function relativeLook(enabled) {
    if (!enabled) return release()
    clearPoints()
    relative = true
    update()
    request()
  }
  doc.addEventListener('pointerlockchange', () => {
    const wasLocked = locked
    locked = doc.pointerLockElement === canvas
    if (locked && !requested) release()
    if (wasLocked && !locked) {
      release()
      unlock?.()
    }
  }, options)
  doc.addEventListener('mousemove', event => {
    if ((relative || locked) && requested && active() && !event.sourceCapabilities?.firesTouchEvents)
      look(event.movementX,event.movementY,false)
  }, options)
  canvas.addEventListener('pointerdown', event => {
    const touch = event.pointerType === 'touch'
    if (!active() || event.button !== 0 || points.size >= 2 || pinching ||
        (locked && !relative) || (!touch && relative)) return
    const first = points.values().next().value
    if (first && (!touch || !lastTouch)) return
    lastTouch = touch
    if (focus) canvas.focus({preventScroll:true})
    canvas.setPointerCapture(event.pointerId)
    const x = event.clientX, y = event.clientY
    const floating = split && touch
    const box = canvas.getBoundingClientRect()
    const walking = floating && (first ? !first.walking : (x < box.left + box.width/2) !== !!mirror())
    if (first) first.tap = false
    points.set(event.pointerId,{x,y,ox:x,oy:y,walking,floating,started:false,tap:!!tap && !first && !relative && !requested})
    if (first && (!floating || !first.started)) pinching = true
    if (!touch && lockOnPress()) request()
    update()
  }, options)
  canvas.addEventListener('pointermove', event => {
    const point = points.get(event.pointerId)
    if (!point || !active() || (locked && !relative)) return
    const x = event.clientX, y = event.clientY
    const dx = x-point.ox, dy = y-point.oy, distance = Math.hypot(dx,dy)
    if (distance > deadZone) point.tap = false
    if (pinching) {
      const other = [...points.values()].find(p => p !== point)
      if (other) {
        const before = Math.hypot(point.x-other.x,point.y-other.y)
        const after = Math.hypot(x-other.x,y-other.y)
        if (pinchScale !== undefined) zoom((after-before)*pinchScale)
        else if (before > 2 && after > 2) zoom(Math.log(after/before))
      }
    } else if (!point.floating || point.started || distance > deadZone) {
      point.started = true
      if (point.walking) {
        const amount = Math.min(1,Math.max(0,distance-deadZone)/radius) / Math.max(1,distance)
        move?.(dx*amount,dy*amount,point.ox,point.oy)
      } else look(x-point.x,y-point.y,lastTouch)
    }
    point.x = x
    point.y = y
  }, options)
  for (const name of ['pointerup','pointercancel','lostpointercapture']) {
    canvas.addEventListener(name, event => {
      const point = points.get(event.pointerId)
      if (!point) return
      points.delete(event.pointerId)
      if (point.walking) move?.(0,0)
      if (!points.size) pinching = false
      update()
      if (name === 'pointerup' && point.tap && !locked && !relative && active() &&
          Math.hypot(event.clientX-point.ox,event.clientY-point.oy) <= deadZone) {
        const box = canvas.getBoundingClientRect()
        const x = (event.clientX-box.left)/box.width, y = (event.clientY-box.top)/box.height
        if (x >= 0 && x <= 1 && y >= 0 && y <= 1) tap(x,y)
      }
    }, options)
  }
  canvas.addEventListener('wheel', event => {
    if (!active()) return
    event.preventDefault()
    zoom(wheel(event))
  }, {...options, passive:false})
  canvas.addEventListener('dblclick', () => {
    if (active() && !lastTouch) recenter?.()
  }, options)
  return {
    reset, relativeLook,
    keyboard(value) {
      if (keyboard !== value) { keyboard = value; update() }
    },
    dispose() {
      dispose()
      canvas.style.cursor = cursor
      canvas.style.touchAction = touchAction
    }
  }
}

// Hold state is independent of pointer lock. Bindings and discrete actions
// are supplied by each game. Editable controls retain their shortcuts.
export function bindSceneKeys(element, {bindings, press, lookKeys = [], relativeLook}) {
  const held = new Set()
  const mapped = new Set(Object.values(bindings).flat())
  const looking = () => lookKeys.some(key => held.has(key))
  const down = action => Number(bindings[action].some(key => held.has(key)))
  function reset() {
    held.clear()
    relativeLook?.(false)
  }
  const {view, options, dispose} = lifetime(element, reset)
  view.addEventListener('keydown', event => {
    const {code,target} = event
    if (code === 'Escape') { relativeLook?.(false); return }
    if (event.ctrlKey || event.metaKey || event.altKey || target?.isContentEditable ||
        target?.matches?.('input,textarea,select') || !mapped.has(code)) return
    event.preventDefault()
    if (event.repeat || held.has(code)) return
    if (lookKeys.includes(code) && !looking()) relativeLook?.(true)
    held.add(code)
    for (const [action, codes] of Object.entries(bindings)) if (codes.includes(code)) press?.(action)
  }, options)
  view.addEventListener('keyup', event => {
    if (held.delete(event.code) && lookKeys.includes(event.code) && !looking()) relativeLook?.(false)
  }, options)
  return {down,reset,dispose}
}

// Limit a steering camera to the turn the rendered body has actually made.
// All angles are radians. Do not queue excess input, snap an independent
// view back into range or block the player from turning back towards the body.
export function steeringOrbitDelta(view, body, delta, maxLead) {
  if (![view, body, delta, maxLead].every(Number.isFinite) ||
      maxLead <= 0 || maxLead >= Math.PI || !delta) return 0
  const gap = view - body
  const lead = Math.sign(delta) * Math.atan2(Math.sin(gap), Math.cos(gap))
  const room = maxLead - lead
  if (room <= 0) return 0
  // Ease through the last third of the arc, including between network updates.
  const rate = Math.min(1, 3 * room / maxLead)
  return Math.sign(delta) * Math.min(room, Math.abs(delta) * rate)
}

// Track the rendered hull, even while coasting through a gear change.
// Bearing and target share the camera's frame. Only propulsion changes sign.
export function vehicleSteering({view, bearing, orbit, thrust, turn, follow, maxLead}) {
  const free = Number.isFinite(orbit) ? orbit : 0
  if (!(follow && Number.isFinite(bearing) && Number.isFinite(view) &&
        Number.isFinite(thrust) && thrust !== 0 && turn === 0))
    return {delta: free, target: null}
  const delta = steeringOrbitDelta(view, bearing, free, maxLead)
  return {delta, target: Math.atan2(Math.sin(view + delta), Math.cos(view + delta))}
}

// Keep the last requested heading independent of the view. On release only
// measured body rotation can move the view, including late network samples.
export function createVehicleFollow({
  settleEpsilon = 1e-5, followTimeout = 4, discontinuity = Math.PI * .45, damping = 10
} = {}) {
  let coast
  const reset = () => { coast = undefined }
  function step(input) {
    const {view, bearing, orbit, thrust, turn, follow, dt} = input
    const assisted = follow && thrust !== 0 && Number.isFinite(thrust)
    if (!(dt > 0 && dt <= .25) || !Number.isFinite(view) || !Number.isFinite(bearing) ||
        !Number.isFinite(orbit) || !Number.isFinite(thrust) || turn !== 0 ||
        (thrust !== 0 && !assisted)) {
      reset()
      return {delta: Number.isFinite(orbit) ? orbit : 0, target: null}
    }
    if (orbit || !coast || (assisted && Math.sign(thrust) !== coast.sign)) {
      const result = vehicleSteering(input)
      reset()
      if (orbit && result.target != null) {
        coast = {heading: result.target, bearing, sign: Math.sign(thrust), elapsed: 0}
      }
      return result
    }
    const gap = bearing - coast.bearing
    if (Math.abs(Math.atan2(Math.sin(gap), Math.cos(gap))) > discontinuity) {
      reset()
      return {delta: 0, target: null}
    }
    coast.bearing = bearing
    // Freeze the actual offset at release. A stationary frame between two
    // snapshots must not end follow. Only stop tracking after the time limit.
    coast.offset ??= view - bearing
    if (!assisted) coast.sign = 0
    const target = assisted ? coast.heading : null
    if (coast.elapsed >= followTimeout) return {delta: 0, target}
    coast.elapsed += dt
    const error = bearing + coast.offset - view
    const raw = Math.atan2(Math.sin(error), Math.cos(error))
    const delta = Math.abs(raw) < settleEpsilon ? 0 : raw * (1 - Math.exp(-damping * dt))
    return {delta, target}
  }
  return {step, reset}
}

// Persist only declared settings and preserve defaults when storage is unavailable.
export function readInputSettings(key, defaults, min, max) {
  const values = {...defaults}
  try {
    const stored = JSON.parse(localStorage.getItem(key) || '{}')
    for (const [name,value] of Object.entries(defaults)) {
      if (typeof value === 'boolean' && typeof stored[name] === 'boolean') values[name] = stored[name]
    }
    if (Number.isFinite(stored.sensitivity))
      values.sensitivity = Math.max(min,Math.min(max,stored.sensitivity))
  } catch {}
  return values
}

export function writeInputSettings(key, values) {
  try { localStorage.setItem(key,JSON.stringify(values)) } catch {}
}
