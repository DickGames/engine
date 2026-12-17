// Optional stage-3 2D camera: CSS/DPR/virtual/buffer/world/cell transforms,
// orthographic & isometric projections, anchored zoom, bounds, follow, parallax,
// pixel snapping, independent HUD coordinates, and deterministic hit testing.
// Self-contained ESM — zero dependencies.

const FINITE = n => Number.isFinite(n)
const EDGE_EPS = 1e-12

function cleanZero(n) {
  return n === 0 ? 0 : n
}

function floorDeterministic(v) {
  const r = Math.round(v)
  return cleanZero(Math.abs(v - r) <= EDGE_EPS ? r : Math.floor(v))
}

function requireFinite(value, label) {
  if (!FINITE(value)) throw new RangeError(`Expected finite ${label}`)
  return value
}

function requirePositive(value, label) {
  if (!(FINITE(value) && value > 0)) throw new RangeError(`Expected positive ${label}`)
  return value
}

function margins(safe = {}) {
  const n = v => (FINITE(v) && v >= 0 ? v : 0)
  return {
    top: n(safe.top),
    right: n(safe.right),
    bottom: n(safe.bottom),
    left: n(safe.left),
  }
}

function parseBounds(bounds) {
  if (bounds == null) return null
  if (typeof bounds !== 'object') throw new RangeError('Expected bounds object or null')
  const minX = requireFinite(bounds.minX, 'bounds.minX')
  const minY = requireFinite(bounds.minY, 'bounds.minY')
  const maxX = requireFinite(bounds.maxX, 'bounds.maxX')
  const maxY = requireFinite(bounds.maxY, 'bounds.maxY')
  if (minX > maxX || minY > maxY) throw new RangeError('Expected bounds min <= max')
  return { minX, minY, maxX, maxY }
}

function parseParallax(parallax) {
  if (parallax === undefined) return { x: 1, y: 1 }
  if (typeof parallax === 'number') {
    requireFinite(parallax, 'parallax')
    return { x: parallax, y: parallax }
  }
  if (parallax && typeof parallax === 'object') {
    const x = parallax.x === undefined ? 1 : requireFinite(parallax.x, 'parallax.x')
    const y = parallax.y === undefined ? 1 : requireFinite(parallax.y, 'parallax.y')
    return { x, y }
  }
  throw new RangeError('Expected finite parallax number or { x, y }')
}

function parsePixelSnap(value) {
  if (value === false || value == null) return false
  if (value === true || value === 'virtual') return 'virtual'
  if (value === 'buffer' || value === 'device') return 'buffer'
  if (typeof value === 'number' && FINITE(value) && value > 0) return value
  throw new RangeError('Expected pixelSnap false, true, "virtual", "buffer", or positive number')
}

function resolveAnchor(anchor, iso) {
  if (anchor === undefined || anchor === 'center') return { x: 0.5, y: 0.5 }
  if (anchor === 'topLeft' || anchor === 'origin' || anchor === 'top') return { x: 0, y: 0 }
  if (iso) {
    if (anchor === 'right') return { x: 1, y: 0 }
    if (anchor === 'bottom') return { x: 1, y: 1 }
    if (anchor === 'left') return { x: 0, y: 1 }
  }
  if (anchor && typeof anchor === 'object') {
    return {
      x: requireFinite(anchor.x, 'anchor.x'),
      y: requireFinite(anchor.y, 'anchor.y'),
    }
  }
  throw new RangeError(`Unknown cell anchor: ${anchor}`)
}

function createInternalViewport({ width, height, dpr = 1, cssWidth, cssHeight, safe: initialSafe }) {
  let vw = requirePositive(width, 'virtual width')
  let vh = requirePositive(height, 'virtual height')
  let device = requirePositive(dpr, 'dpr')
  let cssW = cssWidth === undefined ? vw : requireFinite(cssWidth, 'cssWidth')
  let cssH = cssHeight === undefined ? vh : requireFinite(cssHeight, 'cssHeight')
  if (cssW < 0 || cssH < 0) throw new RangeError('Expected non-negative CSS size')
  let safe = margins(initialSafe)
  let scale = 1
  let ox = 0
  let oy = 0
  let cw = vw
  let ch = vh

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
      vw = requirePositive(nextW, 'virtual width')
      vh = requirePositive(nextH, 'virtual height')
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
      if (nextDpr !== undefined) device = requirePositive(nextDpr, 'dpr')
      layout()
    },
    clientToVirtual(clientX, clientY, originLeft = 0, originTop = 0) {
      requireFinite(clientX, 'clientX')
      requireFinite(clientY, 'clientY')
      requireFinite(originLeft, 'originLeft')
      requireFinite(originTop, 'originTop')
      if (scale <= 0) return { x: 0, y: 0, inside: false }
      const x = (clientX - originLeft - ox) / scale
      const y = (clientY - originTop - oy) / scale
      return { x: cleanZero(x), y: cleanZero(y), inside: x >= 0 && y >= 0 && x <= vw && y <= vh }
    },
    virtualToClient(x, y, originLeft = 0, originTop = 0) {
      requireFinite(x, 'x')
      requireFinite(y, 'y')
      requireFinite(originLeft, 'originLeft')
      requireFinite(originTop, 'originTop')
      return {
        x: cleanZero(originLeft + ox + x * scale),
        y: cleanZero(originTop + oy + y * scale),
      }
    },
  }
}

/**
 * Orthographic or diamond isometric grid projection with deterministic
 * half-open [col, col + 1) × [row, row + 1) cell ownership on shared edges.
 */
export function createProjection({
  type = 'ortho',
  tileWidth,
  tileHeight,
  originX = 0,
  originY = 0,
} = {}) {
  const kind =
    type === 'ortho' || type === 'orthographic'
      ? 'ortho'
      : type === 'iso' || type === 'isometric'
        ? 'iso'
        : null
  if (!kind) throw new RangeError(`Unknown projection type: ${type}`)
  const tw = requirePositive(tileWidth, 'tileWidth')
  const th =
    tileHeight === undefined
      ? kind === 'iso'
        ? tw * 0.5
        : tw
      : requirePositive(tileHeight, 'tileHeight')
  const ox = requireFinite(originX, 'originX')
  const oy = requireFinite(originY, 'originY')
  const hw = tw * 0.5
  const hh = th * 0.5

  function cellToWorld(col, row, anchor = 'center') {
    requireFinite(col, 'col')
    requireFinite(row, 'row')
    const a = resolveAnchor(anchor, kind === 'iso')
    const u = col + a.x
    const v = row + a.y
    if (kind === 'ortho') {
      return {
        x: cleanZero(ox + u * tw),
        y: cleanZero(oy + v * th),
      }
    }
    return {
      x: cleanZero(ox + (u - v) * hw),
      y: cleanZero(oy + (u + v) * hh),
    }
  }

  function worldToCell(wx, wy) {
    requireFinite(wx, 'wx')
    requireFinite(wy, 'wy')
    if (kind === 'ortho') {
      return {
        col: floorDeterministic((wx - ox) / tw),
        row: floorDeterministic((wy - oy) / th),
      }
    }
    const nx = (wx - ox) / hw
    const ny = (wy - oy) / hh
    return {
      col: floorDeterministic((nx + ny) * 0.5),
      row: floorDeterministic((ny - nx) * 0.5),
    }
  }

  function cellPolygon(col, row) {
    requireFinite(col, 'col')
    requireFinite(row, 'row')
    if (kind === 'ortho') {
      const x0 = cleanZero(ox + col * tw)
      const y0 = cleanZero(oy + row * th)
      return [
        { x: x0, y: y0 },
        { x: cleanZero(x0 + tw), y: y0 },
        { x: cleanZero(x0 + tw), y: cleanZero(y0 + th) },
        { x: x0, y: cleanZero(y0 + th) },
      ]
    }
    return [
      cellToWorld(col, row, 'top'),
      cellToWorld(col, row, 'right'),
      cellToWorld(col, row, 'bottom'),
      cellToWorld(col, row, 'left'),
    ]
  }

  function cellBounds(col, row) {
    requireFinite(col, 'col')
    requireFinite(row, 'row')
    if (kind === 'ortho') {
      const minX = cleanZero(ox + col * tw)
      const minY = cleanZero(oy + row * th)
      return { minX, minY, maxX: cleanZero(minX + tw), maxY: cleanZero(minY + th) }
    }
    const top = cellToWorld(col, row, 'top')
    return {
      minX: cleanZero(top.x - hw),
      minY: top.y,
      maxX: cleanZero(top.x + hw),
      maxY: cleanZero(top.y + th),
    }
  }

  return {
    type: kind,
    tileWidth: tw,
    tileHeight: th,
    originX: ox,
    originY: oy,
    cellToWorld,
    worldToCell,
    cellPolygon,
    cellBounds,
  }
}

function itemContains(item, wx, wy) {
  if (!item || item.visible === false || item.interactive === false) return false
  if (typeof item.contains === 'function') return Boolean(item.contains(wx, wy))
  if (FINITE(item.minX) && FINITE(item.minY) && FINITE(item.maxX) && FINITE(item.maxY)) {
    return wx >= item.minX && wx < item.maxX && wy >= item.minY && wy < item.maxY
  }
  if (FINITE(item.x) && FINITE(item.y) && FINITE(item.width) && FINITE(item.height)) {
    if (!(item.width > 0 && item.height > 0)) return false
    const ax = FINITE(item.anchorX) ? item.anchorX : 0
    const ay = FINITE(item.anchorY) ? item.anchorY : 0
    const minX = item.x - item.width * ax
    const minY = item.y - item.height * ay
    return wx >= minX && wx < minX + item.width && wy >= minY && wy < minY + item.height
  }
  return false
}

/**
 * Deterministic front-to-back hit test for overlapping world objects.
 * Ordering: higher z -> higher sortY (if present on both) -> later array index.
 * Half-open bounds [minX, maxX) × [minY, maxY) ensure deterministic shared edges.
 */
export function hitTestAll(wx, wy, items = []) {
  requireFinite(wx, 'wx')
  requireFinite(wy, 'wy')
  if (!items || typeof items[Symbol.iterator] !== 'function')
    throw new TypeError('Expected an iterable of hit targets')
  const hits = []
  let index = 0
  for (const item of items) {
    if (itemContains(item, wx, wy)) {
      hits.push({
        item,
        index,
        z: FINITE(item.z) ? item.z : 0,
        sortY: FINITE(item.sortY) ? item.sortY : -Infinity,
      })
    }
    index++
  }
  hits.sort((a, b) => {
    if (b.z !== a.z) return b.z - a.z
    if (b.sortY !== a.sortY) return b.sortY - a.sortY
    return b.index - a.index
  })
  return hits.map(h => h.item)
}

export function hitTest(wx, wy, items = []) {
  const hits = hitTestAll(wx, wy, items)
  return hits.length ? hits[0] : null
}

/**
 * 2D camera with CSS/DPR/virtual/buffer/world/cell transforms, anchored zoom,
 * pan, bounds clamping, target follow, parallax, pixel snapping, and HUD space.
 */
export function createCamera({
  viewport: externalViewport,
  width,
  height,
  dpr = 1,
  cssWidth,
  cssHeight,
  safe,
  x: initialX = 0,
  y: initialY = 0,
  zoom: initialZoom = 1,
  minZoom: initialMinZoom = 0.05,
  maxZoom: initialMaxZoom = 32,
  bounds: initialBounds = null,
  pixelSnap: initialPixelSnap = false,
  projection: initialProjection = null,
} = {}) {
  const vp = externalViewport
    ? externalViewport
    : createInternalViewport({ width, height, dpr, cssWidth, cssHeight, safe })

  if (
    !vp ||
    !(FINITE(vp.width) && vp.width > 0 && FINITE(vp.height) && vp.height > 0) ||
    typeof vp.clientToVirtual !== 'function' ||
    typeof vp.virtualToClient !== 'function'
  ) {
    throw new TypeError('Expected a valid viewport or positive width and height')
  }

  let minZoom = requirePositive(initialMinZoom, 'minZoom')
  let maxZoom = requirePositive(initialMaxZoom, 'maxZoom')
  if (minZoom > maxZoom) throw new RangeError('Expected minZoom <= maxZoom')

  let zoom = Math.min(maxZoom, Math.max(minZoom, requirePositive(initialZoom, 'zoom')))
  let x = requireFinite(initialX, 'x')
  let y = requireFinite(initialY, 'y')
  let bounds = parseBounds(initialBounds)
  let pixelSnap = parsePixelSnap(initialPixelSnap)
  let projection =
    initialProjection == null
      ? null
      : typeof initialProjection.worldToCell === 'function'
        ? initialProjection
        : createProjection(initialProjection)

  let followState = null

  function snapStep() {
    if (pixelSnap === false) return 0
    if (pixelSnap === 'virtual') return 1
    if (pixelSnap === 'buffer') return 1 / vp.dpr
    return pixelSnap
  }

  function snapValue(v) {
    const step = snapStep()
    if (!step) return cleanZero(v)
    return cleanZero(Math.round(v / step) * step)
  }

  function clampToBounds() {
    if (!bounds) return
    const halfW = (vp.width * 0.5) / zoom
    const halfH = (vp.height * 0.5) / zoom
    const spanX = bounds.maxX - bounds.minX
    const spanY = bounds.maxY - bounds.minY
    if (spanX <= halfW * 2) x = (bounds.minX + bounds.maxX) * 0.5
    else x = Math.min(bounds.maxX - halfW, Math.max(bounds.minX + halfW, x))
    if (spanY <= halfH * 2) y = (bounds.minY + bounds.maxY) * 0.5
    else y = Math.min(bounds.maxY - halfH, Math.max(bounds.minY + halfH, y))
    x = cleanZero(x)
    y = cleanZero(y)
  }

  clampToBounds()

  function translation(parallax) {
    const p = parseParallax(parallax)
    const tx = snapValue(vp.width * 0.5 - x * p.x * zoom)
    const ty = snapValue(vp.height * 0.5 - y * p.y * zoom)
    return { tx, ty }
  }

  function requireProjection() {
    if (!projection) throw new Error('Camera has no projection configured')
    return projection
  }

  function cssToVirtual(clientX, clientY, originLeft = 0, originTop = 0) {
    return vp.clientToVirtual(clientX, clientY, originLeft, originTop)
  }

  function virtualToCss(vx, vy, originLeft = 0, originTop = 0) {
    return vp.virtualToClient(vx, vy, originLeft, originTop)
  }

  function virtualToBuffer(vx, vy) {
    requireFinite(vx, 'vx')
    requireFinite(vy, 'vy')
    return { x: cleanZero(vx * vp.dpr), y: cleanZero(vy * vp.dpr) }
  }

  function bufferToVirtual(bx, by) {
    requireFinite(bx, 'bx')
    requireFinite(by, 'by')
    return { x: cleanZero(bx / vp.dpr), y: cleanZero(by / vp.dpr) }
  }

  function cssToBuffer(clientX, clientY, originLeft = 0, originTop = 0) {
    const v = cssToVirtual(clientX, clientY, originLeft, originTop)
    const b = virtualToBuffer(v.x, v.y)
    return { x: b.x, y: b.y, inside: v.inside }
  }

  function bufferToCss(bx, by, originLeft = 0, originTop = 0) {
    const v = bufferToVirtual(bx, by)
    return virtualToCss(v.x, v.y, originLeft, originTop)
  }

  function worldToVirtual(wx, wy, parallax = 1) {
    requireFinite(wx, 'wx')
    requireFinite(wy, 'wy')
    const { tx, ty } = translation(parallax)
    return {
      x: cleanZero(wx * zoom + tx),
      y: cleanZero(wy * zoom + ty),
    }
  }

  function virtualToWorld(vx, vy, parallax = 1) {
    requireFinite(vx, 'vx')
    requireFinite(vy, 'vy')
    const { tx, ty } = translation(parallax)
    return {
      x: cleanZero((vx - tx) / zoom),
      y: cleanZero((vy - ty) / zoom),
    }
  }

  function worldToBuffer(wx, wy, parallax = 1) {
    const v = worldToVirtual(wx, wy, parallax)
    return virtualToBuffer(v.x, v.y)
  }

  function bufferToWorld(bx, by, parallax = 1) {
    const v = bufferToVirtual(bx, by)
    return virtualToWorld(v.x, v.y, parallax)
  }

  function cssToWorld(clientX, clientY, originLeft = 0, originTop = 0, parallax = 1) {
    const v = cssToVirtual(clientX, clientY, originLeft, originTop)
    const w = virtualToWorld(v.x, v.y, parallax)
    return { x: w.x, y: w.y, inside: v.inside }
  }

  function worldToCss(wx, wy, originLeft = 0, originTop = 0, parallax = 1) {
    const v = worldToVirtual(wx, wy, parallax)
    return virtualToCss(v.x, v.y, originLeft, originTop)
  }

  function zoomAt(nextZoom, vx = vp.width * 0.5, vy = vp.height * 0.5) {
    const targetZoom = Math.min(maxZoom, Math.max(minZoom, requirePositive(nextZoom, 'zoom')))
    requireFinite(vx, 'vx')
    requireFinite(vy, 'vy')
    const worldX = x + (vx - vp.width * 0.5) / zoom
    const worldY = y + (vy - vp.height * 0.5) / zoom
    zoom = targetZoom
    x = cleanZero(worldX - (vx - vp.width * 0.5) / zoom)
    y = cleanZero(worldY - (vy - vp.height * 0.5) / zoom)
    clampToBounds()
    return zoom
  }

  const hud = {
    get width() {
      return vp.width
    },
    get height() {
      return vp.height
    },
    get dpr() {
      return vp.dpr
    },
    cssToHud: cssToVirtual,
    hudToCss: virtualToCss,
    hudToBuffer: virtualToBuffer,
    bufferToHud: bufferToVirtual,
    worldToHud: worldToVirtual,
    hudToWorld: virtualToWorld,
    viewMatrix() {
      return { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 }
    },
    bufferMatrix() {
      return { a: vp.dpr, b: 0, c: 0, d: vp.dpr, tx: 0, ty: 0 }
    },
    anchor(ax = 0, ay = 0, offsetX = 0, offsetY = 0) {
      requireFinite(ax, 'ax')
      requireFinite(ay, 'ay')
      requireFinite(offsetX, 'offsetX')
      requireFinite(offsetY, 'offsetY')
      return {
        x: snapValue(vp.width * ax + offsetX),
        y: snapValue(vp.height * ay + offsetY),
      }
    },
  }

  const camera = {
    viewport: vp,
    hud,
    get x() {
      return x
    },
    get y() {
      return y
    },
    get zoom() {
      return zoom
    },
    get minZoom() {
      return minZoom
    },
    get maxZoom() {
      return maxZoom
    },
    get bounds() {
      return bounds ? { ...bounds } : null
    },
    get pixelSnap() {
      return pixelSnap
    },
    get projection() {
      return projection
    },
    get width() {
      return vp.width
    },
    get height() {
      return vp.height
    },
    get dpr() {
      return vp.dpr
    },
    get bufferWidth() {
      return vp.bufferWidth
    },
    get bufferHeight() {
      return vp.bufferHeight
    },
    setPosition(nextX, nextY) {
      x = cleanZero(requireFinite(nextX, 'x'))
      y = cleanZero(requireFinite(nextY, 'y'))
      clampToBounds()
      return camera
    },
    pan(dx, dy) {
      return camera.setPosition(x + requireFinite(dx, 'dx'), y + requireFinite(dy, 'dy'))
    },
    panScreen(dvx, dvy) {
      requireFinite(dvx, 'dvx')
      requireFinite(dvy, 'dvy')
      return camera.setPosition(x - dvx / zoom, y - dvy / zoom)
    },
    setZoom(nextZoom) {
      return zoomAt(nextZoom, vp.width * 0.5, vp.height * 0.5)
    },
    setZoomLimits(nextMin, nextMax) {
      const lo = requirePositive(nextMin, 'minZoom')
      const hi = requirePositive(nextMax, 'maxZoom')
      if (lo > hi) throw new RangeError('Expected minZoom <= maxZoom')
      minZoom = lo
      maxZoom = hi
      zoom = Math.min(maxZoom, Math.max(minZoom, zoom))
      clampToBounds()
      return camera
    },
    zoomAt,
    zoomBy(factor, vx = vp.width * 0.5, vy = vp.height * 0.5) {
      return zoomAt(zoom * requirePositive(factor, 'factor'), vx, vy)
    },
    zoomAtCss(nextZoom, clientX, clientY, originLeft = 0, originTop = 0) {
      const v = cssToVirtual(clientX, clientY, originLeft, originTop)
      return zoomAt(nextZoom, v.x, v.y)
    },
    zoomAtBuffer(nextZoom, bx, by) {
      const v = bufferToVirtual(bx, by)
      return zoomAt(nextZoom, v.x, v.y)
    },
    setBounds(nextBounds) {
      bounds = parseBounds(nextBounds)
      clampToBounds()
      return camera
    },
    setPixelSnap(next) {
      pixelSnap = parsePixelSnap(next)
      return camera
    },
    setProjection(next) {
      projection =
        next == null
          ? null
          : typeof next.worldToCell === 'function'
            ? next
            : createProjection(next)
      return camera
    },
    resize(nextCssW, nextCssH, nextDpr) {
      vp.resize(nextCssW, nextCssH, nextDpr)
      clampToBounds()
      return camera
    },
    setVirtual(nextW, nextH) {
      vp.setVirtual(nextW, nextH)
      clampToBounds()
      return camera
    },
    setSafe(nextSafe) {
      vp.setSafe(nextSafe)
      return camera
    },
    follow(target, { smoothing = 0, offsetX = 0, offsetY = 0, deadzone = null } = {}) {
      if (target == null) {
        followState = null
        return camera
      }
      if (typeof target !== 'function' && typeof target !== 'object')
        throw new TypeError('Expected follow target object, function, or null')
      if (!(FINITE(smoothing) && smoothing >= 0))
        throw new RangeError('Expected non-negative smoothing')
      requireFinite(offsetX, 'offsetX')
      requireFinite(offsetY, 'offsetY')
      let dz = null
      if (deadzone != null) {
        const w = requireFinite(deadzone.width ?? 0, 'deadzone.width')
        const h = requireFinite(deadzone.height ?? 0, 'deadzone.height')
        if (w < 0 || h < 0) throw new RangeError('Expected non-negative deadzone')
        dz = { halfW: w * 0.5, halfH: h * 0.5 }
      }
      followState = { target, smoothing, offsetX, offsetY, deadzone: dz }
      return camera
    },
    unfollow() {
      followState = null
      return camera
    },
    update(dt = 0) {
      if (!(FINITE(dt) && dt >= 0)) throw new RangeError('Expected non-negative finite dt')
      if (!followState) return { x, y }
      const raw =
        typeof followState.target === 'function' ? followState.target() : followState.target
      if (!raw || !FINITE(raw.x) || !FINITE(raw.y)) return { x, y }
      const tx = raw.x + followState.offsetX
      const ty = raw.y + followState.offsetY
      let goalX = tx
      let goalY = ty
      if (followState.deadzone) {
        const { halfW, halfH } = followState.deadzone
        if (tx > x + halfW) goalX = tx - halfW
        else if (tx < x - halfW) goalX = tx + halfW
        else goalX = x
        if (ty > y + halfH) goalY = ty - halfH
        else if (ty < y - halfH) goalY = ty + halfH
        else goalY = y
      }
      const alpha = followState.smoothing === 0 ? 1 : 1 - Math.exp(-followState.smoothing * dt)
      x = cleanZero(x + (goalX - x) * alpha)
      y = cleanZero(y + (goalY - y) * alpha)
      clampToBounds()
      return { x, y }
    },
    snapPoint(vx, vy) {
      requireFinite(vx, 'vx')
      requireFinite(vy, 'vy')
      return { x: snapValue(vx), y: snapValue(vy) }
    },
    viewMatrix(parallax = 1) {
      const { tx, ty } = translation(parallax)
      return { a: zoom, b: 0, c: 0, d: zoom, tx, ty }
    },
    bufferMatrix(parallax = 1) {
      const { tx, ty } = translation(parallax)
      const s = zoom * vp.dpr
      return { a: s, b: 0, c: 0, d: s, tx: cleanZero(tx * vp.dpr), ty: cleanZero(ty * vp.dpr) }
    },
    visibleBounds(parallax = 1) {
      const tl = virtualToWorld(0, 0, parallax)
      const br = virtualToWorld(vp.width, vp.height, parallax)
      return {
        minX: tl.x,
        minY: tl.y,
        maxX: br.x,
        maxY: br.y,
        width: cleanZero(br.x - tl.x),
        height: cleanZero(br.y - tl.y),
      }
    },
    cssToVirtual,
    virtualToCss,
    virtualToBuffer,
    bufferToVirtual,
    cssToBuffer,
    bufferToCss,
    worldToVirtual,
    virtualToWorld,
    worldToBuffer,
    bufferToWorld,
    cssToWorld,
    worldToCss,
    worldToCell(wx, wy) {
      return requireProjection().worldToCell(wx, wy)
    },
    cellToWorld(col, row, anchor = 'center') {
      return requireProjection().cellToWorld(col, row, anchor)
    },
    virtualToCell(vx, vy, parallax = 1) {
      const w = virtualToWorld(vx, vy, parallax)
      return requireProjection().worldToCell(w.x, w.y)
    },
    cellToVirtual(col, row, anchor = 'center', parallax = 1) {
      const w = requireProjection().cellToWorld(col, row, anchor)
      return worldToVirtual(w.x, w.y, parallax)
    },
    bufferToCell(bx, by, parallax = 1) {
      const w = bufferToWorld(bx, by, parallax)
      return requireProjection().worldToCell(w.x, w.y)
    },
    cellToBuffer(col, row, anchor = 'center', parallax = 1) {
      const w = requireProjection().cellToWorld(col, row, anchor)
      return worldToBuffer(w.x, w.y, parallax)
    },
    cssToCell(clientX, clientY, originLeft = 0, originTop = 0, parallax = 1) {
      const w = cssToWorld(clientX, clientY, originLeft, originTop, parallax)
      const cell = requireProjection().worldToCell(w.x, w.y)
      return { col: cell.col, row: cell.row, inside: w.inside }
    },
    cellToCss(col, row, originLeft = 0, originTop = 0, anchor = 'center', parallax = 1) {
      const w = requireProjection().cellToWorld(col, row, anchor)
      return worldToCss(w.x, w.y, originLeft, originTop, parallax)
    },
    hitWorld(wx, wy, items) {
      return hitTest(wx, wy, items)
    },
    hitVirtual(vx, vy, items, parallax = 1) {
      const w = virtualToWorld(vx, vy, parallax)
      return hitTest(w.x, w.y, items)
    },
    hitCss(clientX, clientY, items, originLeft = 0, originTop = 0, parallax = 1) {
      const w = cssToWorld(clientX, clientY, originLeft, originTop, parallax)
      return w.inside ? hitTest(w.x, w.y, items) : null
    },
  }

  return camera
}
