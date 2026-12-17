// Standalone Stage-3 2D tilemap model: typed layers, revision & dirty chunk
// tracking, objects, collision/cost queries, orthogonal/isometric projections
// with animated visible rendering, and Tiled JSON subset importer. No imports.

const ORIENTATIONS = new Set(['orthogonal', 'isometric'])
const LAYER_TYPES = new Set(['tile', 'collision', 'cost', 'data'])
const FLIP_MASK = 0xf0000000
const GID_MASK = 0x0fffffff

const TYPED_ARRAYS = Object.freeze({
  uint8: Uint8Array,
  uint16: Uint16Array,
  uint32: Uint32Array,
  int8: Int8Array,
  int16: Int16Array,
  int32: Int32Array,
  float32: Float32Array,
  float64: Float64Array,
})

const INT_BOUNDS = new Map([
  [Uint8Array, [0, 0xff]],
  [Uint16Array, [0, 0xffff]],
  [Uint32Array, [0, 0xffffffff]],
  [Int8Array, [-0x80, 0x7f]],
  [Int16Array, [-0x8000, 0x7fff]],
  [Int32Array, [-0x80000000, 0x7fffffff]],
])

const nz = n => (n === 0 ? 0 : n)

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function isTypedArray(value) {
  return ArrayBuffer.isView(value) && !(value instanceof DataView)
}

function requireFinite(name, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`Expected finite ${name}`)
  }
  return nz(value)
}

function requirePositiveFinite(name, value) {
  requireFinite(name, value)
  if (value <= 0) throw new RangeError(`Expected positive ${name}`)
  return nz(value)
}

function requireNonNegativeFinite(name, value) {
  requireFinite(name, value)
  if (value < 0) throw new RangeError(`Expected non-negative ${name}`)
  return nz(value)
}

function requirePositiveInt(name, value) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`Expected positive integer ${name}`)
  }
  return value
}

function requireInt(name, value) {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new TypeError(`Expected integer ${name}`)
  }
  return nz(value)
}

function requireNonNegativeInt(name, value) {
  requireInt(name, value)
  if (value < 0) throw new RangeError(`Expected non-negative integer ${name}`)
  return value
}

function copyProperties(props, label = 'properties') {
  if (props == null) return {}
  if (!isPlainObject(props)) throw new TypeError(`Expected plain object ${label}`)
  return { ...props }
}

function resolveArrayCtor(type, dtype, data) {
  if (dtype !== undefined) {
    if (typeof dtype !== 'string' || !Object.hasOwn(TYPED_ARRAYS, dtype)) {
      throw new RangeError(`Unknown layer dtype "${dtype}"`)
    }
    const Ctor = TYPED_ARRAYS[dtype]
    if ((type === 'tile' || type === 'collision') && !INT_BOUNDS.has(Ctor)) {
      throw new TypeError(`Layer type "${type}" requires an integer dtype`)
    }
    return Ctor
  }
  if (isTypedArray(data)) {
    const Ctor = data.constructor
    if ((type === 'tile' || type === 'collision') && !INT_BOUNDS.has(Ctor)) {
      throw new TypeError(`Layer type "${type}" requires an integer typed array`)
    }
    return Ctor
  }
  if (type === 'tile') return Uint32Array
  if (type === 'collision') return Uint8Array
  return Float32Array
}

function validateLayerValue(type, Ctor, value) {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new TypeError(`Expected numeric value for "${type}" layer`)
  }
  const bounds = INT_BOUNDS.get(Ctor)
  if (bounds) {
    if (!Number.isInteger(value)) {
      throw new TypeError(`Expected integer value for "${type}" layer`)
    }
    if (value < bounds[0] || value > bounds[1]) {
      throw new RangeError(`Value ${value} out of range [${bounds[0]}, ${bounds[1]}] for ${Ctor.name}`)
    }
    return nz(value)
  }
  if (type === 'cost') {
    if (value < 0) throw new RangeError('Expected non-negative cost value')
    return nz(value)
  }
  if (!Number.isFinite(value)) throw new TypeError(`Expected finite value for "${type}" layer`)
  return nz(value)
}

function normalizeAnimation(animation, tileId) {
  if (animation == null) return null
  let rawFrames
  let loop = true
  if (Array.isArray(animation)) {
    rawFrames = animation
  } else if (isPlainObject(animation) && Array.isArray(animation.frames)) {
    rawFrames = animation.frames
    if (animation.loop !== undefined) {
      if (typeof animation.loop !== 'boolean') throw new TypeError(`Expected boolean animation.loop on tile ${tileId}`)
      loop = animation.loop
    }
  } else {
    throw new TypeError(`Expected animation array or {frames} on tile ${tileId}`)
  }
  if (rawFrames.length === 0) {
    throw new RangeError(`Expected non-empty animation frames on tile ${tileId}`)
  }
  const frames = new Array(rawFrames.length)
  let totalDuration = 0
  for (let i = 0; i < rawFrames.length; i++) {
    const f = rawFrames[i]
    if (!isPlainObject(f)) throw new TypeError(`Expected frame object at animation[${i}] on tile ${tileId}`)
    const frameTileId = f.tileId ?? f.tileid ?? f.id
    requireNonNegativeInt(`tile ${tileId} animation[${i}].tileId`, frameTileId)
    const duration = requirePositiveFinite(`tile ${tileId} animation[${i}].duration`, f.duration)
    totalDuration += duration
    frames[i] = Object.freeze({ tileId: frameTileId, duration, end: totalDuration })
  }
  return Object.freeze({
    frames: Object.freeze(frames),
    totalDuration,
    loop,
  })
}

function normalizeTiles(rawTiles) {
  const map = new Map()
  if (rawTiles == null) return map
  const entries = rawTiles instanceof Map
    ? [...rawTiles.entries()]
    : isPlainObject(rawTiles)
      ? Object.entries(rawTiles)
      : null
  if (!entries) throw new TypeError('Expected tiles object or Map')

  for (const [rawKey, def] of entries) {
    const id = typeof rawKey === 'number' ? rawKey : Number(rawKey)
    if (!Number.isSafeInteger(id) || id < 0 || (typeof rawKey === 'string' && String(id) !== rawKey)) {
      throw new RangeError(`Invalid tile id "${rawKey}"`)
    }
    if (!isPlainObject(def)) throw new TypeError(`Expected tile definition object for tile ${id}`)
    const solid = def.solid === undefined ? false : def.solid
    if (typeof solid !== 'boolean') throw new TypeError(`Expected boolean solid on tile ${id}`)
    let cost = def.cost
    if (cost === undefined) {
      cost = solid ? Infinity : 1
    } else {
      if (typeof cost !== 'number' || Number.isNaN(cost) || cost < 0) {
        throw new RangeError(`Expected non-negative cost on tile ${id}`)
      }
      cost = nz(cost)
    }
    const animation = normalizeAnimation(def.animation, id)
    const properties = copyProperties(def.properties, `tiles[${id}].properties`)
    const record = { ...def, id, solid, cost, properties: Object.freeze(properties) }
    if (animation) record.animation = animation
    else delete record.animation
    map.set(id, Object.freeze(record))
  }
  return map
}

function normalizeObject(raw, assignId, existingIds) {
  if (!isPlainObject(raw)) throw new TypeError('Expected object entry to be a plain object')
  let id = raw.id
  if (id === undefined || id === null) {
    id = assignId()
  } else {
    if (typeof id !== 'number' && typeof id !== 'string') {
      throw new TypeError('Expected object id to be a number or string')
    }
    if (typeof id === 'number' && !Number.isSafeInteger(id)) {
      throw new TypeError('Expected safe integer object id')
    }
    if (existingIds.has(id)) throw new Error(`Duplicate object id "${id}"`)
  }
  const name = raw.name === undefined ? '' : raw.name
  if (typeof name !== 'string') throw new TypeError('Expected string object.name')
  const rawType = raw.type !== undefined ? raw.type : raw.class
  const type = rawType === undefined ? '' : rawType
  if (typeof type !== 'string') throw new TypeError('Expected string object.type')
  const layer = raw.layer === undefined ? 'objects' : raw.layer
  if (typeof layer !== 'string' || !layer) throw new TypeError('Expected non-empty object.layer')
  const x = raw.x === undefined ? 0 : requireFinite('object.x', raw.x)
  const y = raw.y === undefined ? 0 : requireFinite('object.y', raw.y)
  const width = raw.width === undefined ? 0 : requireNonNegativeFinite('object.width', raw.width)
  const height = raw.height === undefined ? 0 : requireNonNegativeFinite('object.height', raw.height)
  const rotation = raw.rotation === undefined ? 0 : requireFinite('object.rotation', raw.rotation)
  const visible = raw.visible === undefined ? true : raw.visible
  if (typeof visible !== 'boolean') throw new TypeError('Expected boolean object.visible')

  let gid = null
  if (raw.gid !== undefined && raw.gid !== null) {
    gid = requireNonNegativeInt('object.gid', raw.gid)
  }

  let shape = 'rect'
  let points = null
  if (raw.point === true || raw.shape === 'point') {
    shape = 'point'
  } else if (raw.ellipse === true || raw.shape === 'ellipse') {
    shape = 'ellipse'
  } else if (raw.polygon !== undefined || raw.shape === 'polygon') {
    shape = 'polygon'
    const src = raw.polygon ?? raw.points
    if (!Array.isArray(src)) throw new TypeError('Expected polygon points array')
    points = src.map((p, i) => {
      if (!isPlainObject(p)) throw new TypeError(`Expected point object at polygon[${i}]`)
      return { x: requireFinite(`polygon[${i}].x`, p.x), y: requireFinite(`polygon[${i}].y`, p.y) }
    })
  } else if (raw.polyline !== undefined || raw.shape === 'polyline') {
    shape = 'polyline'
    const src = raw.polyline ?? raw.points
    if (!Array.isArray(src)) throw new TypeError('Expected polyline points array')
    points = src.map((p, i) => {
      if (!isPlainObject(p)) throw new TypeError(`Expected point object at polyline[${i}]`)
      return { x: requireFinite(`polyline[${i}].x`, p.x), y: requireFinite(`polyline[${i}].y`, p.y) }
    })
  } else if (raw.shape !== undefined && raw.shape !== 'rect') {
    throw new RangeError(`Unknown object shape "${raw.shape}"`)
  }

  const properties = copyProperties(raw.properties, 'object.properties')
  const obj = { id, name, type, layer, shape, x, y, width, height, rotation, visible, gid, properties }
  if (points) obj.points = points
  return obj
}

/**
 * Create a standalone Stage-3 2D tilemap model.
 * @param {object} options
 */
export function createTilemap(options) {
  if (!isPlainObject(options)) throw new TypeError('Expected tilemap options object')

  const width = requirePositiveInt('width', options.width)
  const height = requirePositiveInt('height', options.height)
  const size = width * height
  if (!Number.isSafeInteger(size)) throw new RangeError('Tilemap dimensions overflow safe integer size')

  const tileWidth = requirePositiveFinite('tileWidth', options.tileWidth)
  const tileHeight = requirePositiveFinite('tileHeight', options.tileHeight)
  const orientation = options.orientation ?? 'orthogonal'
  if (typeof orientation !== 'string' || !ORIENTATIONS.has(orientation)) {
    throw new RangeError(`Unsupported orientation "${orientation}" (expected "orthogonal" or "isometric")`)
  }

  const defaultChunk = options.chunkSize === undefined ? 16 : requirePositiveInt('chunkSize', options.chunkSize)
  const chunkWidth = options.chunkWidth === undefined ? defaultChunk : requirePositiveInt('chunkWidth', options.chunkWidth)
  const chunkHeight = options.chunkHeight === undefined ? defaultChunk : requirePositiveInt('chunkHeight', options.chunkHeight)
  const chunksX = Math.ceil(width / chunkWidth)
  const chunksY = Math.ceil(height / chunkHeight)
  const chunkCount = chunksX * chunksY

  const tileMap = normalizeTiles(options.tiles)

  const rawLayers = options.layers ?? []
  if (!Array.isArray(rawLayers)) throw new TypeError('Expected layers array')
  const layerList = []
  const layerByName = new Map()
  const tileLayers = []
  const collisionLayers = []
  const costLayers = []

  for (let i = 0; i < rawLayers.length; i++) {
    const spec = rawLayers[i]
    if (!isPlainObject(spec)) throw new TypeError(`Expected layer descriptor object at layers[${i}]`)
    const name = spec.name
    if (typeof name !== 'string' || !name) throw new TypeError(`Expected non-empty layer name at layers[${i}]`)
    if (layerByName.has(name)) throw new Error(`Duplicate layer name "${name}"`)
    const type = spec.type ?? 'tile'
    if (typeof type !== 'string' || !LAYER_TYPES.has(type)) {
      throw new RangeError(`Unsupported layer type "${type}" on layer "${name}"`)
    }
    const visible = spec.visible === undefined ? true : spec.visible
    if (typeof visible !== 'boolean') throw new TypeError(`Expected boolean visible on layer "${name}"`)
    const opacity = spec.opacity === undefined ? 1 : requireNonNegativeFinite(`layers[${i}].opacity`, spec.opacity)
    if (opacity > 1) throw new RangeError(`Expected opacity <= 1 on layer "${name}"`)
    const offsetX = spec.offsetX === undefined ? 0 : requireFinite(`layers[${i}].offsetX`, spec.offsetX)
    const offsetY = spec.offsetY === undefined ? 0 : requireFinite(`layers[${i}].offsetY`, spec.offsetY)
    const properties = copyProperties(spec.properties, `layers[${i}].properties`)

    const Ctor = resolveArrayCtor(type, spec.dtype, spec.data)
    const data = new Ctor(size)
    if (spec.data !== undefined && spec.data !== null) {
      if (!Array.isArray(spec.data) && !isTypedArray(spec.data)) {
        throw new TypeError(`Expected array or typed array data on layer "${name}"`)
      }
      if (spec.data.length !== size) {
        throw new RangeError(`Expected layer "${name}" data length ${size}, got ${spec.data.length}`)
      }
      for (let j = 0; j < size; j++) {
        data[j] = validateLayerValue(type, Ctor, spec.data[j])
      }
    }

    const record = {
      name,
      type,
      dtype: Ctor.name,
      Ctor,
      data,
      visible,
      opacity,
      offsetX,
      offsetY,
      properties,
    }
    layerList.push(record)
    layerByName.set(name, record)
    if (type === 'tile') tileLayers.push(record)
    else if (type === 'collision') collisionLayers.push(record)
    else if (type === 'cost') costLayers.push(record)
  }

  let revision = 0
  let currentTime = 0
  const dirtyChunks = new Uint8Array(chunkCount)
  const chunkRevisions = new Uint32Array(chunkCount)

  const objectList = []
  const objectById = new Map()
  let nextObjectId = 1
  const assignObjectId = () => {
    while (objectById.has(nextObjectId)) nextObjectId++
    return nextObjectId++
  }

  const rawObjects = options.objects ?? []
  if (!Array.isArray(rawObjects)) throw new TypeError('Expected objects array')
  for (let i = 0; i < rawObjects.length; i++) {
    const obj = normalizeObject(rawObjects[i], assignObjectId, objectById)
    objectList.push(obj)
    objectById.set(obj.id, obj)
  }

  function makeChunkDescriptor(cx, cy) {
    const chunkIndex = cy * chunksX + cx
    const x = cx * chunkWidth
    const y = cy * chunkHeight
    return {
      index: chunkIndex,
      cx,
      cy,
      x,
      y,
      width: Math.min(chunkWidth, width - x),
      height: Math.min(chunkHeight, height - y),
      revision: chunkRevisions[chunkIndex],
    }
  }

  function requireLayer(layerName) {
    if (typeof layerName !== 'string') throw new TypeError('Expected layer name string')
    const layer = layerByName.get(layerName)
    if (!layer) throw new RangeError(`Unknown layer "${layerName}"`)
    return layer
  }

  function requireIndex(index) {
    requireInt('cell index', index)
    if (index < 0 || index >= size) throw new RangeError(`Cell index ${index} out of range [0, ${size})`)
    return index
  }

  function inBounds(col, row) {
    return (
      typeof col === 'number' &&
      typeof row === 'number' &&
      Number.isInteger(col) &&
      Number.isInteger(row) &&
      col >= 0 &&
      col < width &&
      row >= 0 &&
      row < height
    )
  }

  function resolveCellArgs(args, fnName) {
    if (args.length === 1) {
      const index = requireInt(`${fnName} index`, args[0])
      if (index < 0 || index >= size) return { inBounds: false, index: -1, col: -1, row: -1 }
      const col = index % width
      const row = (index - col) / width
      return { inBounds: true, index, col, row }
    }
    if (args.length === 2) {
      const col = requireInt(`${fnName} col`, args[0])
      const row = requireInt(`${fnName} row`, args[1])
      if (!inBounds(col, row)) return { inBounds: false, index: -1, col, row }
      return { inBounds: true, index: row * width + col, col, row }
    }
    throw new TypeError(`${fnName} expects (index) or (col, row)`)
  }

  function isSolidIndex(index) {
    for (let i = 0; i < collisionLayers.length; i++) {
      if (collisionLayers[i].data[index] !== 0) return true
    }
    for (let i = 0; i < tileLayers.length; i++) {
      const tid = tileLayers[i].data[index]
      const def = tileMap.get(tid)
      if (def?.solid) return true
    }
    return false
  }

  function costIndex(index) {
    if (isSolidIndex(index)) return Infinity
    for (let i = costLayers.length - 1; i >= 0; i--) {
      const c = costLayers[i].data[index]
      if (c > 0) return c
    }
    for (let i = tileLayers.length - 1; i >= 0; i--) {
      const tid = tileLayers[i].data[index]
      const def = tileMap.get(tid)
      if (tid !== 0) return def ? def.cost : 1
    }
    const zeroDef = tileMap.get(0)
    return zeroDef ? zeroDef.cost : 1
  }

  function resolveTile(tileId, timeMs = currentTime) {
    requireNonNegativeInt('tileId', tileId)
    requireFinite('time', timeMs)
    const base = tileMap.get(tileId) ?? null
    const anim = base?.animation
    if (!anim) {
      return { tileId, resolvedId: tileId, frameIndex: 0, tile: base, animated: false }
    }
    let t
    if (anim.loop) {
      t = ((timeMs % anim.totalDuration) + anim.totalDuration) % anim.totalDuration
    } else {
      t = Math.max(0, Math.min(timeMs, anim.totalDuration))
    }
    const frames = anim.frames
    let frameIndex = frames.length - 1
    for (let i = 0; i < frames.length; i++) {
      if (t < frames[i].end) {
        frameIndex = i
        break
      }
    }
    const resolvedId = frames[frameIndex].tileId
    const resolvedDef = tileMap.get(resolvedId) ?? base
    return { tileId, resolvedId, frameIndex, tile: resolvedDef, animated: true }
  }

  function cellToWorld(col, row) {
    requireInt('col', col)
    requireInt('row', row)
    if (orientation === 'orthogonal') {
      const x = nz(col * tileWidth)
      const y = nz(row * tileHeight)
      return {
        x,
        y,
        centerX: nz(x + tileWidth * 0.5),
        centerY: nz(y + tileHeight * 0.5),
        width: tileWidth,
        height: tileHeight,
      }
    }
    const halfW = tileWidth * 0.5
    const halfH = tileHeight * 0.5
    const x = nz((col - row) * halfW)
    const y = nz((col + row) * halfH)
    return {
      x,
      y,
      centerX: nz(x + halfW),
      centerY: nz(y + halfH),
      width: tileWidth,
      height: tileHeight,
    }
  }

  function worldToCell(worldX, worldY) {
    requireFinite('worldX', worldX)
    requireFinite('worldY', worldY)
    if (orientation === 'orthogonal') {
      return {
        col: nz(Math.floor(worldX / tileWidth)),
        row: nz(Math.floor(worldY / tileHeight)),
      }
    }
    const halfW = tileWidth * 0.5
    const halfH = tileHeight * 0.5
    const u = (worldX - halfW) / halfW
    const v = worldY / halfH
    return {
      col: nz(Math.floor((v + u) * 0.5)),
      row: nz(Math.floor((v - u) * 0.5)),
    }
  }

  function markIndexDirty(index) {
    const col = index % width
    const row = (index - col) / width
    const cx = (col / chunkWidth) | 0
    const cy = (row / chunkHeight) | 0
    const chunkIndex = cy * chunksX + cx
    dirtyChunks[chunkIndex] = 1
    chunkRevisions[chunkIndex] = revision
  }

  function getChangedChunks(clear = false) {
    const out = []
    for (let cy = 0; cy < chunksY; cy++) {
      for (let cx = 0; cx < chunksX; cx++) {
        const chunkIndex = cy * chunksX + cx
        if (!dirtyChunks[chunkIndex]) continue
        out.push(makeChunkDescriptor(cx, cy))
        if (clear) dirtyChunks[chunkIndex] = 0
      }
    }
    return out
  }

  function rectCells(x, y, w, h) {
    requireFinite('x', x)
    requireFinite('y', y)
    requireNonNegativeFinite('width', w)
    requireNonNegativeFinite('height', h)
    const cells = []
    if (w === 0 || h === 0) return { cells, hitOutOfBounds: false }

    if (orientation === 'orthogonal') {
      const c0 = Math.floor(x / tileWidth)
      const c1 = Math.ceil((x + w) / tileWidth) - 1
      const r0 = Math.floor(y / tileHeight)
      const r1 = Math.ceil((y + h) / tileHeight) - 1
      const hitOutOfBounds = c0 < 0 || r0 < 0 || c1 >= width || r1 >= height
      const minC = Math.max(0, c0)
      const maxC = Math.min(width - 1, c1)
      const minR = Math.max(0, r0)
      const maxR = Math.min(height - 1, r1)
      for (let row = minR; row <= maxR; row++) {
        for (let col = minC; col <= maxC; col++) {
          const index = row * width + col
          cells.push({ index, col, row, solid: isSolidIndex(index), cost: costIndex(index) })
        }
      }
      return { cells, hitOutOfBounds }
    }

    const halfW = tileWidth * 0.5
    const halfH = tileHeight * 0.5
    const dMin = Math.floor((x - tileWidth) / halfW)
    const dMax = Math.ceil((x + w) / halfW)
    const sMin = Math.floor((y - tileHeight) / halfH)
    const sMax = Math.ceil((y + h) / halfH)
    let hitOutOfBounds = false
    const x1 = x + w
    const y1 = y + h
    for (let s = sMin; s <= sMax; s++) {
      const cStart = Math.floor((s + dMin) * 0.5)
      const cEnd = Math.ceil((s + dMax) * 0.5)
      for (let col = cStart; col <= cEnd; col++) {
        const row = s - col
        const cx = nz((col - row + 1) * halfW)
        const cy = nz((col + row + 1) * halfH)
        const qx = Math.max(x, Math.min(cx, x1))
        const qy = Math.max(y, Math.min(cy, y1))
        if (Math.abs(qx - cx) / halfW + Math.abs(qy - cy) / halfH >= 1 - 1e-12) continue
        if (!inBounds(col, row)) {
          hitOutOfBounds = true
          continue
        }
        const index = row * width + col
        cells.push({ index, col, row, solid: isSolidIndex(index), cost: costIndex(index) })
      }
    }
    return { cells, hitOutOfBounds }
  }

  function cloneObject(o) {
    return {
      ...o,
      properties: { ...o.properties },
      ...(o.points ? { points: o.points.map(p => ({ ...p })) } : {}),
    }
  }

  function formatLayer(l) {
    return {
      name: l.name,
      type: l.type,
      dtype: l.dtype,
      data: l.data,
      visible: l.visible,
      opacity: l.opacity,
      offsetX: l.offsetX,
      offsetY: l.offsetY,
      properties: { ...l.properties },
    }
  }

  const map = {
    get width() {
      return width
    },
    get height() {
      return height
    },
    get size() {
      return size
    },
    get tileWidth() {
      return tileWidth
    },
    get tileHeight() {
      return tileHeight
    },
    get orientation() {
      return orientation
    },
    get chunkWidth() {
      return chunkWidth
    },
    get chunkHeight() {
      return chunkHeight
    },
    get chunksX() {
      return chunksX
    },
    get chunksY() {
      return chunksY
    },
    get chunkCount() {
      return chunkCount
    },
    get revision() {
      return revision
    },
    get time() {
      return currentTime
    },
    get layers() {
      return layerList.map(formatLayer)
    },
    get objects() {
      return objectList.map(cloneObject)
    },
    hasLayer(name) {
      return typeof name === 'string' && layerByName.has(name)
    },
    layer(name) {
      return formatLayer(requireLayer(name))
    },
    get(layerName, index) {
      const layer = requireLayer(layerName)
      return layer.data[requireIndex(index)]
    },
    set(layerName, index, value) {
      const layer = requireLayer(layerName)
      const i = requireIndex(index)
      const next = validateLayerValue(layer.type, layer.Ctor, value)
      if (layer.data[i] === next) return false
      layer.data[i] = next
      revision++
      markIndexDirty(i)
      return true
    },
    getAt(layerName, col, row) {
      const layer = requireLayer(layerName)
      requireInt('col', col)
      requireInt('row', row)
      if (!inBounds(col, row)) throw new RangeError(`Cell (${col}, ${row}) out of bounds`)
      return layer.data[row * width + col]
    },
    setAt(layerName, col, row, value) {
      requireInt('col', col)
      requireInt('row', row)
      if (!inBounds(col, row)) throw new RangeError(`Cell (${col}, ${row}) out of bounds`)
      return map.set(layerName, row * width + col, value)
    },
    fill(layerName, value) {
      const layer = requireLayer(layerName)
      const next = validateLayerValue(layer.type, layer.Ctor, value)
      let changed = 0
      const dirtySeen = new Uint8Array(chunkCount)
      for (let i = 0; i < size; i++) {
        if (layer.data[i] === next) continue
        layer.data[i] = next
        changed++
        const col = i % width
        const row = (i - col) / width
        const chunkIndex = ((row / chunkHeight) | 0) * chunksX + ((col / chunkWidth) | 0)
        dirtySeen[chunkIndex] = 1
      }
      if (changed > 0) {
        revision++
        for (let c = 0; c < chunkCount; c++) {
          if (dirtySeen[c]) {
            dirtyChunks[c] = 1
            chunkRevisions[c] = revision
          }
        }
      }
      return changed
    },
    inBounds,
    index(col, row) {
      requireInt('col', col)
      requireInt('row', row)
      if (!inBounds(col, row)) throw new RangeError(`Cell (${col}, ${row}) out of bounds`)
      return row * width + col
    },
    coords(index) {
      const i = requireIndex(index)
      const col = i % width
      return { col, row: (i - col) / width }
    },
    chunkForIndex(index) {
      const i = requireIndex(index)
      const col = i % width
      const row = (i - col) / width
      return makeChunkDescriptor((col / chunkWidth) | 0, (row / chunkHeight) | 0)
    },
    chunkAt(col, row) {
      requireInt('col', col)
      requireInt('row', row)
      if (!inBounds(col, row)) throw new RangeError(`Cell (${col}, ${row}) out of bounds`)
      return makeChunkDescriptor((col / chunkWidth) | 0, (row / chunkHeight) | 0)
    },
    isChunkDirty(cx, cy) {
      requireInt('cx', cx)
      requireInt('cy', cy)
      if (cx < 0 || cx >= chunksX || cy < 0 || cy >= chunksY) {
        throw new RangeError(`Chunk (${cx}, ${cy}) out of bounds`)
      }
      return dirtyChunks[cy * chunksX + cx] === 1
    },
    changedChunks() {
      return getChangedChunks(false)
    },
    consumeChangedChunks() {
      return getChangedChunks(true)
    },
    clearChangedChunks() {
      let cleared = 0
      for (let i = 0; i < chunkCount; i++) {
        if (dirtyChunks[i]) {
          dirtyChunks[i] = 0
          cleared++
        }
      }
      return cleared
    },
    markAllChunksDirty() {
      for (let i = 0; i < chunkCount; i++) {
        dirtyChunks[i] = 1
        chunkRevisions[i] = revision
      }
    },
    tile(id) {
      requireNonNegativeInt('tile id', id)
      const def = tileMap.get(id)
      return def ? { ...def, properties: { ...def.properties } } : null
    },
    resolveTile,
    isSolid(...args) {
      const target = resolveCellArgs(args, 'isSolid')
      return target.inBounds ? isSolidIndex(target.index) : true
    },
    isSolidAt(col, row) {
      return map.isSolid(col, row)
    },
    cost(...args) {
      const target = resolveCellArgs(args, 'cost')
      return target.inBounds ? costIndex(target.index) : Infinity
    },
    costAt(col, row) {
      return map.cost(col, row)
    },
    cell(...args) {
      const target = resolveCellArgs(args, 'cell')
      if (!target.inBounds) {
        return {
          index: -1,
          col: target.col,
          row: target.row,
          inBounds: false,
          solid: true,
          cost: Infinity,
          properties: {},
          layers: {},
        }
      }
      const layersData = {}
      const props = {}
      for (let i = 0; i < layerList.length; i++) {
        const l = layerList[i]
        const v = l.data[target.index]
        layersData[l.name] = v
        if (l.type === 'tile') {
          const def = tileMap.get(v)
          if (def?.properties) Object.assign(props, def.properties)
        }
      }
      return {
        index: target.index,
        col: target.col,
        row: target.row,
        inBounds: true,
        solid: isSolidIndex(target.index),
        cost: costIndex(target.index),
        properties: props,
        layers: layersData,
      }
    },
    neighbors(col, row, { diagonal = false, passableOnly = true } = {}) {
      requireInt('col', col)
      requireInt('row', row)
      const dirs = diagonal
        ? [[1, 0], [0, 1], [-1, 0], [0, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]]
        : [[1, 0], [0, 1], [-1, 0], [0, -1]]
      const out = []
      for (let i = 0; i < dirs.length; i++) {
        const nc = col + dirs[i][0]
        const nr = row + dirs[i][1]
        if (!inBounds(nc, nr)) continue
        const idx = nr * width + nc
        const solid = isSolidIndex(idx)
        if (passableOnly && solid) continue
        out.push({ index: idx, col: nc, row: nr, solid, cost: costIndex(idx) })
      }
      return out
    },
    cellToWorld,
    worldToCell,
    queryPoint(worldX, worldY) {
      const { col, row } = worldToCell(worldX, worldY)
      if (!inBounds(col, row)) {
        return { col, row, index: -1, inBounds: false, solid: true, cost: Infinity }
      }
      const index = row * width + col
      return { col, row, index, inBounds: true, solid: isSolidIndex(index), cost: costIndex(index) }
    },
    queryRect(x, y, w, h) {
      return rectCells(x, y, w, h).cells
    },
    collidesRect(x, y, w, h, { outOfBoundsSolid = true } = {}) {
      const { cells, hitOutOfBounds } = rectCells(x, y, w, h)
      if (outOfBoundsSolid && hitOutOfBounds) return true
      for (let i = 0; i < cells.length; i++) {
        if (cells[i].solid) return true
      }
      return false
    },
    addObject(raw) {
      const obj = normalizeObject(raw, assignObjectId, objectById)
      objectList.push(obj)
      objectById.set(obj.id, obj)
      revision++
      return cloneObject(obj)
    },
    getObject(id) {
      const obj = objectById.get(id)
      return obj ? cloneObject(obj) : null
    },
    removeObject(id) {
      const obj = objectById.get(id)
      if (!obj) return false
      objectById.delete(id)
      const idx = objectList.indexOf(obj)
      if (idx >= 0) objectList.splice(idx, 1)
      revision++
      return true
    },
    findObjects(filter = {}) {
      if (!isPlainObject(filter)) throw new TypeError('Expected object filter')
      const { name, type, layer, visible, bounds } = filter
      if (bounds !== undefined && bounds !== null) {
        if (!isPlainObject(bounds)) throw new TypeError('Expected bounds object')
        requireFinite('bounds.x', bounds.x)
        requireFinite('bounds.y', bounds.y)
        requireNonNegativeFinite('bounds.width', bounds.width)
        requireNonNegativeFinite('bounds.height', bounds.height)
      }
      const out = []
      for (let i = 0; i < objectList.length; i++) {
        const o = objectList[i]
        if (name !== undefined && o.name !== name) continue
        if (type !== undefined && o.type !== type) continue
        if (layer !== undefined && o.layer !== layer) continue
        if (visible !== undefined && o.visible !== visible) continue
        if (bounds) {
          if (
            o.x + o.width <= bounds.x ||
            o.x >= bounds.x + bounds.width ||
            o.y + o.height <= bounds.y ||
            o.y >= bounds.y + bounds.height
          ) {
            continue
          }
        }
        out.push(cloneObject(o))
      }
      return out
    },
    setTime(ms) {
      currentTime = requireNonNegativeFinite('time', ms)
      return currentTime
    },
    step(dtMs) {
      currentTime += requireNonNegativeFinite('dtMs', dtMs)
      return currentTime
    },
    renderVisible(viewport, callback, opts = {}) {
      if (!isPlainObject(viewport)) throw new TypeError('Expected viewport object {x, y, width, height}')
      if (typeof callback !== 'function') throw new TypeError('Expected render callback function')
      if (!isPlainObject(opts)) throw new TypeError('Expected render options object')

      const vx0 = requireFinite('viewport.x', viewport.x)
      const vy0 = requireFinite('viewport.y', viewport.y)
      const vw = requireNonNegativeFinite('viewport.width', viewport.width)
      const vh = requireNonNegativeFinite('viewport.height', viewport.height)
      const timeMs = opts.time === undefined ? currentTime : requireFinite('time', opts.time)
      const skipEmpty = opts.skipEmpty === undefined ? true : opts.skipEmpty
      if (typeof skipEmpty !== 'boolean') throw new TypeError('Expected boolean skipEmpty')
      const margin = opts.margin === undefined ? 0 : requireNonNegativeFinite('margin', opts.margin)

      let targetLayers
      if (opts.layers !== undefined) {
        if (!Array.isArray(opts.layers)) throw new TypeError('Expected layers name array')
        targetLayers = opts.layers.map(name => requireLayer(name))
      } else {
        targetLayers = tileLayers.filter(l => l.visible)
      }
      if (vw === 0 || vh === 0) return 0

      let drawn = 0
      const hasZeroTile = tileMap.has(0)
      const halfW = tileWidth * 0.5
      const halfH = tileHeight * 0.5

      for (let li = 0; li < targetLayers.length; li++) {
        const layer = targetLayers[li]
        const layerIndex = layerList.indexOf(layer)
        const lx = vx0 - layer.offsetX
        const ly = vy0 - layer.offsetY

        const emitCell = (col, row) => {
          const index = row * width + col
          const tileId = layer.data[index]
          if (skipEmpty && tileId === 0 && !hasZeroTile) return
          const resolved = resolveTile(tileId, timeMs)
          const pos = cellToWorld(col, row)
          callback({
            layer: layer.name,
            layerIndex,
            index,
            col,
            row,
            x: nz(pos.x + layer.offsetX),
            y: nz(pos.y + layer.offsetY),
            width: tileWidth,
            height: tileHeight,
            centerX: nz(pos.centerX + layer.offsetX),
            centerY: nz(pos.centerY + layer.offsetY),
            tileId,
            resolvedId: resolved.resolvedId,
            frameIndex: resolved.frameIndex,
            tile: resolved.tile,
            baseTile: tileMap.get(tileId) ?? null,
            opacity: layer.opacity,
          })
          drawn++
        }

        if (orientation === 'orthogonal') {
          const minCol = Math.max(0, Math.floor((lx - margin) / tileWidth))
          const maxCol = Math.min(width - 1, Math.ceil((lx + vw + margin) / tileWidth) - 1)
          const minRow = Math.max(0, Math.floor((ly - margin) / tileHeight))
          const maxRow = Math.min(height - 1, Math.ceil((ly + vh + margin) / tileHeight) - 1)
          for (let row = minRow; row <= maxRow; row++) {
            for (let col = minCol; col <= maxCol; col++) {
              emitCell(col, row)
            }
          }
        } else {
          const dMin = Math.floor((lx - margin - tileWidth) / halfW)
          const dMax = Math.ceil((lx + vw + margin) / halfW)
          const sMin = Math.max(0, Math.floor((ly - margin - tileHeight) / halfH))
          const sMax = Math.min(width + height - 2, Math.ceil((ly + vh + margin) / halfH))
          for (let s = sMin; s <= sMax; s++) {
            const cStart = Math.max(0, s - height + 1, Math.floor((s + dMin) * 0.5))
            const cEnd = Math.min(width - 1, s, Math.ceil((s + dMax) * 0.5))
            for (let col = cStart; col <= cEnd; col++) {
              const row = s - col
              const wx = (col - row) * halfW
              const wy = (col + row) * halfH
              if (
                wx + tileWidth <= lx - margin ||
                wx >= lx + vw + margin ||
                wy + tileHeight <= ly - margin ||
                wy >= ly + vh + margin
              ) {
                continue
              }
              emitCell(col, row)
            }
          }
        }
      }
      return drawn
    },
  }

  return map
}

// --- Tiled JSON Importer (supported subset with explicit diagnostics) ---

const TILED_ROOT_SUPPORTED = new Set([
  'type', 'version', 'tiledversion', 'orientation', 'renderorder', 'width', 'height',
  'tilewidth', 'tileheight', 'infinite', 'layers', 'tilesets', 'properties', 'class',
  'nextlayerid', 'nextobjectid', 'compressionlevel', 'backgroundcolor', 'editorsettings',
])

const TILED_ROOT_UNSUPPORTED = new Set([
  'staggeraxis', 'staggerindex', 'hexsidelength', 'parallaxoriginx', 'parallaxoriginy',
])

const TILED_LAYER_SUPPORTED = new Set([
  'id', 'name', 'type', 'class', 'data', 'width', 'height', 'x', 'y', 'offsetx', 'offsety',
  'opacity', 'visible', 'properties', 'encoding', 'compression', 'chunks', 'objects', 'draworder', 'color',
])

const TILED_LAYER_UNSUPPORTED = new Set([
  'tintcolor', 'parallaxx', 'parallaxy', 'repeatx', 'repeaty', 'startx', 'starty',
])

const TILED_TILESET_SUPPORTED = new Set([
  'firstgid', 'name', 'class', 'tilewidth', 'tileheight', 'tilecount', 'columns',
  'margin', 'spacing', 'image', 'imagewidth', 'imageheight', 'transparentcolor',
  'tiles', 'properties', 'objectalignment', 'fillmode', 'tilerendersize',
])

const TILED_TILESET_UNSUPPORTED = new Set([
  'tileoffset', 'grid', 'wangsets', 'transformations',
])

const TILED_PROP_TYPES = new Set(['string', 'int', 'float', 'bool', 'color'])

function parseTiledProperties(rawProps, path, diag) {
  if (rawProps == null) return {}
  if (isPlainObject(rawProps)) return { ...rawProps }
  if (!Array.isArray(rawProps)) {
    diag('error', 'invalid-properties', path, undefined, 'Expected properties array or object')
    return {}
  }
  const out = {}
  for (let i = 0; i < rawProps.length; i++) {
    const p = rawProps[i]
    if (!isPlainObject(p) || typeof p.name !== 'string' || !p.name) {
      diag('error', 'invalid-property', `${path}[${i}]`, undefined, 'Expected property {name, value}')
      continue
    }
    if (p.type !== undefined && !TILED_PROP_TYPES.has(p.type)) {
      diag('warning', 'unsupported-property-type', `${path}[${i}].type`, p.type, `Unsupported Tiled property type "${p.type}" on "${p.name}"`)
    }
    out[p.name] = p.value
  }
  return out
}

function checkUnknownKeys(obj, supported, unsupportedKnown, basePath, kind, diag) {
  for (const key of Object.keys(obj)) {
    if (supported.has(key)) continue
    if (kind === 'map' && (key === 'parallaxoriginx' || key === 'parallaxoriginy') && obj[key] === 0) continue
    if (kind === 'layer' && (key === 'parallaxx' || key === 'parallaxy') && obj[key] === 1) continue
    const path = `${basePath}.${key}`
    if (unsupportedKnown.has(key)) {
      diag('warning', `unsupported-${kind}-field`, path, key, `Unsupported Tiled ${kind} field "${key}"`)
    } else {
      diag('warning', `unknown-${kind}-field`, path, key, `Unrecognized Tiled ${kind} field "${key}"`)
    }
  }
}

function parseCsvData(rawCsv, path, diag) {
  if (typeof rawCsv !== 'string') {
    diag('error', 'invalid-csv-data', path, undefined, 'Expected CSV string data for encoding="csv"')
    return null
  }
  const trimmed = rawCsv.trim()
  if (!trimmed) return []
  const parts = trimmed.split(',')
  const out = new Array(parts.length)
  for (let i = 0; i < parts.length; i++) {
    const n = Number(parts[i].trim())
    if (!Number.isInteger(n) || n < 0) {
      diag('error', 'invalid-csv-cell', `${path}[${i}]`, parts[i], `Invalid CSV tile GID "${parts[i].trim()}"`)
      return null
    }
    out[i] = n
  }
  return out
}

/**
 * Import a Tiled JSON map (supported subset) with explicit diagnostics.
 * @param {string|object} source
 * @param {object} [options]
 */
export function importTiled(source, options = {}) {
  const diagnostics = []
  let errorCount = 0
  const diag = (severity, code, path, field, message) => {
    if (severity === 'error') errorCount++
    const entry = { severity, code, path, message }
    if (field !== undefined) entry.field = field
    diagnostics.push(entry)
  }

  const strict = Boolean(options?.strict)
  const throwOnError = Boolean(options?.throwOnError)
  const finish = (map) => {
    const ok = errorCount === 0 && (!strict || diagnostics.length === 0)
    const result = { ok, map: ok ? map : null, diagnostics }
    if (!ok && throwOnError) {
      const err = new Error(diagnostics.map(d => `${d.path}: ${d.message}`).join('; ') || 'Tiled import failed')
      err.diagnostics = diagnostics
      throw err
    }
    return result
  }

  let doc = source
  if (typeof source === 'string') {
    try {
      doc = JSON.parse(source)
    } catch (e) {
      diag('error', 'invalid-json', '$', undefined, `Invalid Tiled JSON: ${e.message}`)
      return finish(null)
    }
  }
  if (!isPlainObject(doc)) {
    diag('error', 'invalid-document', '$', undefined, 'Expected Tiled JSON root object')
    return finish(null)
  }

  if (doc.type !== undefined && doc.type !== 'map') {
    diag('error', 'unsupported-document-type', '$.type', 'type', `Expected Tiled type "map", got "${doc.type}"`)
  }
  if (doc.infinite === true) {
    diag('error', 'unsupported-infinite-map', '$.infinite', 'infinite', 'Infinite Tiled maps are unsupported')
  } else if (doc.infinite !== undefined && typeof doc.infinite !== 'boolean') {
    diag('error', 'invalid-infinite', '$.infinite', 'infinite', 'Expected boolean infinite flag')
  }

  const orientation = doc.orientation ?? 'orthogonal'
  if (!ORIENTATIONS.has(orientation)) {
    diag('error', 'unsupported-orientation', '$.orientation', 'orientation', `Unsupported Tiled orientation "${orientation}"`)
  }
  if (doc.renderorder !== undefined && doc.renderorder !== 'right-down') {
    diag('warning', 'unsupported-renderorder', '$.renderorder', 'renderorder', `Unsupported renderorder "${doc.renderorder}" (using "right-down")`)
  }

  checkUnknownKeys(doc, TILED_ROOT_SUPPORTED, TILED_ROOT_UNSUPPORTED, '$', 'map', diag)

  const width = doc.width
  const height = doc.height
  const tileWidth = doc.tilewidth
  const tileHeight = doc.tileheight
  if (!Number.isSafeInteger(width) || width < 1) diag('error', 'invalid-width', '$.width', 'width', 'Expected positive integer width')
  if (!Number.isSafeInteger(height) || height < 1) diag('error', 'invalid-height', '$.height', 'height', 'Expected positive integer height')
  if (typeof tileWidth !== 'number' || !Number.isFinite(tileWidth) || tileWidth <= 0) {
    diag('error', 'invalid-tilewidth', '$.tilewidth', 'tilewidth', 'Expected positive finite tilewidth')
  }
  if (typeof tileHeight !== 'number' || !Number.isFinite(tileHeight) || tileHeight <= 0) {
    diag('error', 'invalid-tileheight', '$.tileheight', 'tileheight', 'Expected positive finite tileheight')
  }

  if (doc.properties !== undefined) {
    parseTiledProperties(doc.properties, '$.properties', diag)
  }

  // Tilesets
  const tiles = {}
  const rawTilesets = doc.tilesets ?? []
  if (!Array.isArray(rawTilesets)) {
    diag('error', 'invalid-tilesets', '$.tilesets', 'tilesets', 'Expected tilesets array')
  } else {
    const sorted = [...rawTilesets].sort((a, b) => (a?.firstgid ?? 0) - (b?.firstgid ?? 0))
    for (let ti = 0; ti < sorted.length; ti++) {
      const ts = sorted[ti]
      const tsPath = `$.tilesets[${ti}]`
      if (!isPlainObject(ts)) {
        diag('error', 'invalid-tileset', tsPath, undefined, 'Expected tileset object')
        continue
      }
      if (ts.source !== undefined) {
        diag('error', 'unsupported-external-tileset', `${tsPath}.source`, 'source', `External tileset "${ts.source}" is unsupported; embed tileset data`)
        continue
      }
      checkUnknownKeys(ts, TILED_TILESET_SUPPORTED, TILED_TILESET_UNSUPPORTED, tsPath, 'tileset', diag)
      const firstgid = ts.firstgid
      if (!Number.isSafeInteger(firstgid) || firstgid < 1) {
        diag('error', 'invalid-firstgid', `${tsPath}.firstgid`, 'firstgid', 'Expected positive integer firstgid')
        continue
      }
      if (ti > 0) {
        const prev = sorted[ti - 1]
        const prevCount = Number.isSafeInteger(prev?.tilecount) && prev.tilecount > 0 ? prev.tilecount : 1
        if (Number.isSafeInteger(prev?.firstgid) && firstgid < prev.firstgid + prevCount) {
          diag('error', 'overlapping-firstgid', `${tsPath}.firstgid`, 'firstgid', `Overlapping tileset firstgid ${firstgid}`)
        }
      }
      if (ts.properties !== undefined) {
        parseTiledProperties(ts.properties, `${tsPath}.properties`, diag)
      }

      const tsTw = ts.tilewidth ?? tileWidth
      const tsTh = ts.tileheight ?? tileHeight
      const margin = ts.margin ?? 0
      const spacing = ts.spacing ?? 0
      const iw = ts.imagewidth ?? 0
      const ih = ts.imageheight ?? 0
      let columns = ts.columns ?? 0
      if (!columns && iw > 0 && tsTw > 0) {
        columns = Math.floor((iw - 2 * margin + spacing) / (tsTw + spacing))
      }

      const computeUv = (localId) => {
        if (!(columns > 0 && iw > 0 && ih > 0 && tsTw > 0 && tsTh > 0)) return null
        const col = localId % columns
        const row = (localId - col) / columns
        const px = margin + col * (tsTw + spacing)
        const py = margin + row * (tsTh + spacing)
        return { u: px / iw, v: py / ih, uw: tsTw / iw, vh: tsTh / ih }
      }

      const tileCount = Number.isSafeInteger(ts.tilecount) && ts.tilecount > 0 ? ts.tilecount : 0
      if (columns > 0 && iw > 0 && ih > 0 && tileCount > 0 && tileCount <= 4096) {
        for (let localId = 0; localId < tileCount; localId++) {
          const gid = firstgid + localId
          tiles[gid] = { solid: false, cost: 1, ...computeUv(localId) }
        }
      }

      let tsTiles = []
      if (Array.isArray(ts.tiles)) tsTiles = ts.tiles
      else if (isPlainObject(ts.tiles)) {
        tsTiles = Object.entries(ts.tiles).map(([id, v]) => ({ id: Number(id), ...v }))
      } else if (ts.tiles !== undefined) {
        diag('error', 'invalid-tileset-tiles', `${tsPath}.tiles`, 'tiles', 'Expected tileset.tiles array or map')
      }

      for (let j = 0; j < tsTiles.length; j++) {
        const entry = tsTiles[j]
        const ePath = `${tsPath}.tiles[${j}]`
        if (!isPlainObject(entry) || !Number.isSafeInteger(entry.id) || entry.id < 0) {
          diag('error', 'invalid-tile-entry', ePath, 'id', 'Expected tile entry with non-negative integer id')
          continue
        }
        if (entry.objectgroup !== undefined) {
          diag('warning', 'unsupported-tile-objectgroup', `${ePath}.objectgroup`, 'objectgroup', 'Per-tile collision shapes (objectgroup) are not converted; use tile solid property or collision layer')
        }
        if (entry.probability !== undefined) {
          diag('warning', 'unsupported-tile-probability', `${ePath}.probability`, 'probability', 'Tile probability is unsupported')
        }
        const gid = firstgid + entry.id
        const props = parseTiledProperties(entry.properties, `${ePath}.properties`, diag)
        const base = tiles[gid] ?? { ...(computeUv(entry.id) ?? {}) }
        const solid = props.solid !== undefined ? props.solid : (base.solid ?? false)
        if (typeof solid !== 'boolean') {
          diag('error', 'invalid-tile-solid', `${ePath}.properties.solid`, 'solid', 'Expected boolean solid property')
        }
        const cost = props.cost !== undefined ? props.cost : base.cost
        if (cost !== undefined && (typeof cost !== 'number' || Number.isNaN(cost) || cost < 0)) {
          diag('error', 'invalid-tile-cost', `${ePath}.properties.cost`, 'cost', 'Expected non-negative numeric cost property')
        }

        let animation
        if (entry.animation !== undefined) {
          if (!Array.isArray(entry.animation) || entry.animation.length === 0) {
            diag('error', 'invalid-tile-animation', `${ePath}.animation`, 'animation', 'Expected non-empty tile animation array')
          } else {
            animation = []
            for (let k = 0; k < entry.animation.length; k++) {
              const f = entry.animation[k]
              if (!isPlainObject(f) || !Number.isSafeInteger(f.tileid) || f.tileid < 0 || typeof f.duration !== 'number' || !Number.isFinite(f.duration) || f.duration <= 0) {
                diag('error', 'invalid-animation-frame', `${ePath}.animation[${k}]`, undefined, 'Expected frame {tileid >= 0, duration > 0}')
              } else {
                animation.push({ tileId: firstgid + f.tileid, duration: f.duration })
              }
            }
          }
        }

        const tileType = entry.type ?? entry.class
        tiles[gid] = {
          ...base,
          ...(tileType !== undefined ? { type: tileType } : {}),
          ...(typeof solid === 'boolean' ? { solid } : {}),
          ...(typeof cost === 'number' && !Number.isNaN(cost) && cost >= 0 ? { cost } : {}),
          ...(animation && animation.length ? { animation } : {}),
          properties: props,
        }
      }
    }
  }

  // Layers & Objects
  const layers = []
  const objects = []
  const seenLayers = new Set()
  const rawLayers = doc.layers ?? []
  const expectedSize = Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 ? width * height : 0

  if (!Array.isArray(rawLayers)) {
    diag('error', 'invalid-layers', '$.layers', 'layers', 'Expected layers array')
  } else {
    for (let li = 0; li < rawLayers.length; li++) {
      const l = rawLayers[li]
      const lPath = `$.layers[${li}]`
      if (!isPlainObject(l)) {
        diag('error', 'invalid-layer', lPath, undefined, 'Expected layer object')
        continue
      }
      if (l.type === 'imagelayer' || l.type === 'group') {
        diag('warning', 'unsupported-layer-type', `${lPath}.type`, l.type, `Unsupported Tiled layer type "${l.type}" skipped`)
        continue
      }
      if (l.type !== 'tilelayer' && l.type !== 'objectgroup') {
        diag('warning', 'unsupported-layer-type', `${lPath}.type`, l.type, `Unsupported Tiled layer type "${l.type}" skipped`)
        continue
      }

      checkUnknownKeys(l, TILED_LAYER_SUPPORTED, TILED_LAYER_UNSUPPORTED, lPath, 'layer', diag)
      if ((l.x !== undefined && l.x !== 0) || (l.y !== undefined && l.y !== 0)) {
        diag('warning', 'unsupported-layer-position', lPath, 'x/y', 'Non-zero layer x/y grid offset is unsupported; use offsetx/offsety')
      }
      if (l.compression !== undefined && l.compression !== '') {
        diag('error', 'unsupported-compression', `${lPath}.compression`, 'compression', `Compressed layer data ("${l.compression}") is unsupported`)
      }
      if (l.chunks !== undefined) {
        diag('error', 'unsupported-layer-chunks', `${lPath}.chunks`, 'chunks', 'Tiled layer chunks (infinite maps) are unsupported')
      }

      const props = parseTiledProperties(l.properties, `${lPath}.properties`, diag)
      const layerName = typeof l.name === 'string' && l.name ? l.name : `layer_${li}`
      const opacity = l.opacity === undefined ? 1 : l.opacity
      const visible = l.visible === undefined ? true : l.visible
      const offsetX = l.offsetx ?? 0
      const offsetY = l.offsety ?? 0

      if (l.type === 'tilelayer') {
        if (seenLayers.has(layerName)) {
          diag('error', 'duplicate-layer-name', `${lPath}.name`, 'name', `Duplicate layer name "${layerName}"`)
          continue
        }
        seenLayers.add(layerName)

        if (l.width !== undefined && l.width !== width) {
          diag('error', 'layer-size-mismatch', `${lPath}.width`, 'width', `Layer width ${l.width} does not match map width ${width}`)
        }
        if (l.height !== undefined && l.height !== height) {
          diag('error', 'layer-size-mismatch', `${lPath}.height`, 'height', `Layer height ${l.height} does not match map height ${height}`)
        }

        let rawData = null
        if (l.encoding === 'base64') {
          diag('error', 'unsupported-encoding', `${lPath}.encoding`, 'encoding', 'Base64 layer encoding is unsupported; export uncompressed JSON or CSV')
          continue
        } else if (l.encoding === 'csv') {
          rawData = parseCsvData(l.data, `${lPath}.data`, diag)
          if (!rawData) continue
        } else if (l.encoding !== undefined) {
          diag('error', 'unsupported-encoding', `${lPath}.encoding`, 'encoding', `Unsupported layer encoding "${l.encoding}"`)
          continue
        } else if (!Array.isArray(l.data)) {
          diag('error', 'invalid-layer-data', `${lPath}.data`, 'data', 'Expected tilelayer data array')
          continue
        } else {
          rawData = l.data
        }

        if (expectedSize > 0 && rawData.length !== expectedSize) {
          diag('error', 'layer-data-length', `${lPath}.data`, 'data', `Expected ${expectedSize} cells, got ${rawData.length}`)
          continue
        }

        const data = new Uint32Array(rawData.length)
        let flippedCount = 0
        let invalidCell = false
        for (let ci = 0; ci < rawData.length; ci++) {
          const gid = rawData[ci]
          if (!Number.isInteger(gid) || gid < 0 || gid > 0xffffffff) {
            diag('error', 'invalid-cell-gid', `${lPath}.data[${ci}]`, undefined, `Invalid tile GID ${gid}`)
            invalidCell = true
            break
          }
          if ((gid & FLIP_MASK) !== 0) flippedCount++
          data[ci] = gid & GID_MASK
        }
        if (invalidCell) continue
        if (flippedCount > 0) {
          diag('warning', 'unsupported-gid-flip-flags', `${lPath}.data`, 'data', `Cleared Tiled flip/rotate flags on ${flippedCount} cell(s)`)
        }

        const hintedType = props.layerType ?? l.class
        const layerType = hintedType === 'collision' || hintedType === 'cost' ? hintedType : 'tile'
        layers.push({
          name: layerName,
          type: layerType,
          data,
          visible,
          opacity,
          offsetX,
          offsetY,
          properties: props,
        })
      } else if (l.type === 'objectgroup') {
        if (l.draworder !== undefined && l.draworder !== 'topdown') {
          diag('warning', 'unsupported-draworder', `${lPath}.draworder`, 'draworder', `Unsupported objectgroup draworder "${l.draworder}"`)
        }
        const objs = l.objects ?? []
        if (!Array.isArray(objs)) {
          diag('error', 'invalid-objects', `${lPath}.objects`, 'objects', 'Expected objectgroup objects array')
          continue
        }
        for (let oi = 0; oi < objs.length; oi++) {
          const o = objs[oi]
          const oPath = `${lPath}.objects[${oi}]`
          if (!isPlainObject(o)) {
            diag('error', 'invalid-object', oPath, undefined, 'Expected object entry')
            continue
          }
          if (o.text !== undefined) {
            diag('warning', 'unsupported-object-text', `${oPath}.text`, 'text', 'Tiled text objects are unsupported beyond bounds/properties')
          }
          if (o.template !== undefined) {
            diag('warning', 'unsupported-object-template', `${oPath}.template`, 'template', 'Tiled object templates are unsupported')
          }
          let objGid = null
          if (o.gid !== undefined && o.gid !== null) {
            if (!Number.isInteger(o.gid) || o.gid < 0 || o.gid > 0xffffffff) {
              diag('error', 'invalid-object-gid', `${oPath}.gid`, 'gid', `Invalid object GID ${o.gid}`)
              continue
            }
            if ((o.gid & FLIP_MASK) !== 0) {
              diag('warning', 'unsupported-gid-flip-flags', `${oPath}.gid`, 'gid', 'Cleared Tiled flip/rotate flags on object gid')
            }
            objGid = o.gid & GID_MASK
          }
          const objProps = parseTiledProperties(o.properties, `${oPath}.properties`, diag)
          objects.push({
            id: o.id,
            name: o.name ?? '',
            type: o.type ?? o.class ?? '',
            layer: layerName,
            x: (o.x ?? 0) + offsetX,
            y: (o.y ?? 0) + offsetY,
            width: o.width ?? 0,
            height: o.height ?? 0,
            rotation: o.rotation ?? 0,
            visible: o.visible ?? true,
            gid: objGid,
            point: o.point === true,
            ellipse: o.ellipse === true,
            ...(o.polygon !== undefined ? { polygon: o.polygon } : {}),
            ...(o.polyline !== undefined ? { polyline: o.polyline } : {}),
            properties: objProps,
          })
        }
      }
    }
  }

  if (errorCount > 0 || (strict && diagnostics.length > 0)) {
    return finish(null)
  }

  try {
    const map = createTilemap({
      width,
      height,
      tileWidth,
      tileHeight,
      orientation,
      chunkSize: options?.chunkSize,
      chunkWidth: options?.chunkWidth,
      chunkHeight: options?.chunkHeight,
      layers,
      tiles,
      objects,
    })
    return finish(map)
  } catch (e) {
    diag('error', 'tilemap-construction', '$', undefined, e.message)
    return finish(null)
  }
}
