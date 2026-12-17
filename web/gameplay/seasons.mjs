// Seasonal streaming terrain for Mauri 2D/3D. No imports.
// Usage:
//   const w = createSeasons({seed:1, chunkSize:8})
//   const c = w.load(0, 0); w.edit(2, 3, {height:4}); w.harvest(2, 3)
//   w.unload(0, 0); w.advanceDay(40); w.load(0, 0); w.snapshot()

const MAX = Number.MAX_SAFE_INTEGER
const VEG_CAP = 8
const SEASONS = Object.freeze(['spring', 'summer', 'autumn', 'winter'])
const TERRAINS = Object.freeze(['water', 'bank', 'field', 'wood', 'rock'])
const VERSION = 1

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function intAny(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < -MAX || n > MAX) {
    throw new RangeError('Expected integer ' + label)
  }
  return n === 0 ? 0 : n
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0 || n > MAX) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function addSafe(a, b, label) {
  if (b > MAX - a) throw new RangeError('Integer overflow in ' + label)
  const s = a + b
  return s === 0 ? 0 : s
}

function cellKey(x, y) {
  return x + ',' + y
}

function parseKey(key, label) {
  if (typeof key !== 'string' || key === '') {
    throw new TypeError('Expected non-empty ' + label)
  }
  const parts = key.split(',')
  if (parts.length !== 2) throw new RangeError('Invalid ' + label)
  const x = Number(parts[0])
  const y = Number(parts[1])
  if (!Number.isInteger(x) || !Number.isInteger(y)) throw new RangeError('Invalid ' + label)
  return {x: x === 0 ? 0 : x, y: y === 0 ? 0 : y}
}

/** Integer lattice hash → [0, 1). */
function hash2(ix, iy, seed) {
  let n = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263)
  n = (n + Math.imul(seed | 0, 1442695041)) | 0
  n = Math.imul(n ^ (n >>> 13), 1274126177)
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

function valueNoise(x, y, seed) {
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const fx = fade(x - x0)
  const fy = fade(y - y0)
  const v00 = hash2(x0, y0, seed)
  const v10 = hash2(x0 + 1, y0, seed)
  const v01 = hash2(x0, y0 + 1, seed)
  const v11 = hash2(x0 + 1, y0 + 1, seed)
  const a = v00 + (v10 - v00) * fx
  const b = v01 + (v11 - v01) * fx
  return a + (b - a) * fy
}

/** Pure season name for absolute day index. */
export function seasonOf(dayInput, seasonLengthInput = 30) {
  const day = nonNegInt(dayInput, 'day')
  const len = posInt(seasonLengthInput, 'seasonLength')
  return SEASONS[Math.floor(day / len) % 4]
}

function heightAt(wx, wy, seed) {
  const n = valueNoise(wx * 0.12, wy * 0.12, seed)
  return Math.min(7, (n * 8) | 0)
}

function terrainFromHeight(h) {
  if (h <= 0) return 'water'
  if (h === 1) return 'bank'
  if (h <= 3) return 'field'
  if (h <= 5) return 'wood'
  return 'rock'
}

/** Coherent meandering river in world space (single-cell band). */
function riverCenterY(wx, seed) {
  const a = Math.sin(wx * 0.18 + seed * 0.002) * 5
  const b = Math.sin(wx * 0.07 + 1.7) * 2
  return Math.round(a + b)
}

function isRiverCell(wx, wy, seed) {
  return wy === riverCenterY(wx, seed)
}

function naturalVegetation(terrain, season) {
  let base = 0
  if (terrain === 'bank') base = 2
  else if (terrain === 'field') base = 4
  else if (terrain === 'wood') base = 7
  else if (terrain === 'rock') base = 1
  if (season === 'spring') return Math.min(VEG_CAP, Math.max(0, base - 1))
  if (season === 'summer') return Math.min(VEG_CAP, base)
  if (season === 'autumn') return Math.min(VEG_CAP, Math.max(0, base - 2))
  return Math.min(VEG_CAP, Math.max(0, base - 4))
}

function seasonalBiome(terrain, season) {
  if (terrain === 'water') return season === 'winter' ? 'ice' : 'water'
  if (terrain === 'bank') {
    if (season === 'spring') return 'wetland'
    if (season === 'winter') return 'frost_bank'
    return 'bank'
  }
  if (terrain === 'field') {
    if (season === 'spring') return 'meadow'
    if (season === 'summer') return 'grassland'
    if (season === 'autumn') return 'stubble'
    return 'snowfield'
  }
  if (terrain === 'wood') {
    if (season === 'spring') return 'grove'
    if (season === 'summer') return 'forest'
    if (season === 'autumn') return 'fall_woods'
    return 'bare_woods'
  }
  if (season === 'winter') return 'snowpeak'
  return 'alpine'
}

function settlementForChunk(cx, cy, seed, size) {
  const roll = hash2(cx, cy, (seed ^ 0x5e77) | 0)
  if (roll < 0.42) return null
  const ox = (hash2(cx, cy, (seed ^ 0xa11) | 0) * size) | 0
  const oy = (hash2(cx, cy, (seed ^ 0xb22) | 0) * size) | 0
  const lx = Math.min(size - 1, Math.max(0, ox))
  const ly = Math.min(size - 1, Math.max(0, oy))
  const wx = cx * size + lx
  const wy = cy * size + ly
  if (isRiverCell(wx, wy, seed)) {
    const altY = ly + 1 < size ? ly + 1 : ly > 0 ? ly - 1 : ly
    const ay = cy * size + altY
    if (isRiverCell(wx, ay, seed)) return null
    return {x: wx, y: ay}
  }
  return {x: wx, y: wy}
}

function bresenham(x0, y0, x1, y1, visit) {
  let x = x0
  let y = y0
  const dx = Math.abs(x1 - x0)
  const dy = Math.abs(y1 - y0)
  const sx = x0 < x1 ? 1 : -1
  const sy = y0 < y1 ? 1 : -1
  let err = dx - dy
  for (;;) {
    visit(x, y)
    if (x === x1 && y === y1) break
    const e2 = err * 2
    if (e2 > -dy) {
      err -= dy
      x += sx
    }
    if (e2 < dx) {
      err += dx
      y += sy
    }
  }
}

function neighborSettlements(cx, cy, seed, size) {
  const list = []
  const deltas = [
    [0, 0],
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ]
  for (const [dx, dy] of deltas) {
    const s = settlementForChunk(cx + dx, cy + dy, seed, size)
    if (s) list.push(s)
  }
  list.sort((a, b) => a.x - b.x || a.y - b.y)
  return list
}

function copyEdit(raw, label) {
  plain(raw, label)
  const out = {}
  if (raw.height !== undefined) {
    out.height = nonNegInt(raw.height, label + '.height')
    if (out.height > 7) throw new RangeError(label + '.height must be <= 7')
  }
  if (raw.terrain !== undefined) {
    if (typeof raw.terrain !== 'string' || !TERRAINS.includes(raw.terrain)) {
      throw new TypeError(label + '.terrain must be a known terrain')
    }
    out.terrain = raw.terrain
  }
  if (out.height === undefined && out.terrain === undefined) {
    throw new TypeError(label + ' needs height and/or terrain')
  }
  return out
}

function publicCell(c) {
  return {
    x: c.x,
    y: c.y,
    height: c.height,
    terrain: c.terrain,
    biome: c.biome,
    vegetation: c.vegetation,
    mark: c.mark,
  }
}

function buildChunk(cx, cy, seed, size, day, seasonLength, edits, deplete) {
  const season = seasonOf(day, seasonLength)
  const x0 = cx * size
  const y0 = cy * size
  const marks = new Map()
  const settlements = neighborSettlements(cx, cy, seed, size).filter(
    (s) => s.x >= x0 && s.x < x0 + size && s.y >= y0 && s.y < y0 + size,
  )

  for (let ly = 0; ly < size; ly++) {
    for (let lx = 0; lx < size; lx++) {
      const wx = x0 + lx
      const wy = y0 + ly
      if (isRiverCell(wx, wy, seed)) marks.set(cellKey(wx, wy), 'river')
    }
  }

  const local = settlements.slice()
  const targets = neighborSettlements(cx, cy, seed, size)
  if (local.length > 0 && targets.length > 1) {
    for (const from of local) {
      for (const to of targets) {
        if (from.x === to.x && from.y === to.y) continue
        bresenham(from.x, from.y, to.x, to.y, (wx, wy) => {
          if (wx < x0 || wy < y0 || wx >= x0 + size || wy >= y0 + size) return
          const key = cellKey(wx, wy)
          const prev = marks.get(key)
          if (prev === 'settlement') return
          if (prev === 'river' || isRiverCell(wx, wy, seed)) marks.set(key, 'bridge')
          else if (prev !== 'bridge') marks.set(key, 'road')
        })
      }
    }
  }

  for (const s of local) marks.set(cellKey(s.x, s.y), 'settlement')

  const cells = new Array(size * size)
  let i = 0
  for (let ly = 0; ly < size; ly++) {
    for (let lx = 0; lx < size; lx++) {
      const wx = x0 + lx
      const wy = y0 + ly
      const key = cellKey(wx, wy)
      let height = heightAt(wx, wy, seed)
      let terrain = terrainFromHeight(height)
      const edit = edits.get(key)
      if (edit) {
        if (edit.height !== undefined) height = edit.height
        if (edit.terrain !== undefined) terrain = edit.terrain
        else terrain = terrainFromHeight(height)
      }
      let mark = marks.get(key) || null
      if (mark === 'river' || mark === 'bridge') {
        height = 0
        terrain = 'water'
      }
      const natural = naturalVegetation(terrain, season)
      const cut = deplete.get(key) || 0
      const vegetation = natural > cut ? natural - cut : 0
      cells[i++] = {
        x: wx,
        y: wy,
        height,
        terrain,
        biome: seasonalBiome(terrain, season),
        vegetation: vegetation === 0 ? 0 : vegetation,
        mark,
      }
    }
  }

  return {
    cx,
    cy,
    size,
    day,
    season,
    settlements: local.map((s) => ({x: s.x, y: s.y})),
    cells: cells.map(publicCell),
  }
}

function chunkView(row) {
  return {
    cx: row.cx,
    cy: row.cy,
    size: row.size,
    day: row.day,
    season: row.season,
    settlements: row.settlements.map((s) => ({x: s.x, y: s.y})),
    cells: row.cells.map(publicCell),
  }
}

function parseDepleteEntry(raw, label) {
  plain(raw, label)
  return {
    x: intAny(raw.x, label + '.x'),
    y: intAny(raw.y, label + '.y'),
    amount: nonNegInt(raw.amount, label + '.amount'),
  }
}

function parseEditEntry(raw, label) {
  plain(raw, label)
  const x = intAny(raw.x, label + '.x')
  const y = intAny(raw.y, label + '.y')
  const patch = copyEdit(raw, label)
  return {x, y, ...patch}
}

/**
 * @param {{
 *   seed?: number,
 *   chunkSize?: number,
 *   day?: number,
 *   seasonLength?: number,
 * }} [optionsInput]
 */
export function createSeasons(optionsInput = {}) {
  const options = plain(optionsInput === undefined ? {} : optionsInput, 'options')
  const seed = options.seed === undefined ? 0 : intAny(options.seed, 'seed')
  const chunkSize = options.chunkSize === undefined ? 8 : posInt(options.chunkSize, 'chunkSize')
  if (chunkSize > 64) throw new RangeError('chunkSize must be <= 64')
  let day = options.day === undefined ? 0 : nonNegInt(options.day, 'day')
  const seasonLength =
    options.seasonLength === undefined ? 30 : posInt(options.seasonLength, 'seasonLength')

  /** @type {Map<string, {height?: number, terrain?: string}>} */
  let edits = new Map()
  /** @type {Map<string, number>} */
  let deplete = new Map()
  /** @type {Map<string, ReturnType<typeof buildChunk>>} */
  let loaded = new Map()

  function chunkKey(cx, cy) {
    return cx + ':' + cy
  }

  function requireLoaded(cx, cy) {
    const key = chunkKey(cx, cy)
    const row = loaded.get(key)
    if (!row) throw new RangeError('Chunk ' + cx + ',' + cy + ' is not loaded')
    return row
  }

  function worldToChunk(wx, wy) {
    const cx = Math.floor(wx / chunkSize)
    const cy = Math.floor(wy / chunkSize)
    return {cx: cx === 0 ? 0 : cx, cy: cy === 0 ? 0 : cy}
  }

  function rebuild(cx, cy) {
    return buildChunk(cx, cy, seed, chunkSize, day, seasonLength, edits, deplete)
  }

  function refreshLoaded() {
    for (const key of [...loaded.keys()].sort()) {
      const [cxs, cys] = key.split(':')
      const cx = Number(cxs)
      const cy = Number(cys)
      loaded.set(key, rebuild(cx, cy))
    }
  }

  function findCell(wx, wy) {
    const {cx, cy} = worldToChunk(wx, wy)
    const row = requireLoaded(cx, cy)
    const lx = wx - cx * chunkSize
    const ly = wy - cy * chunkSize
    return row.cells[ly * chunkSize + lx]
  }

  function load(cxInput, cyInput) {
    const cx = intAny(cxInput, 'cx')
    const cy = intAny(cyInput, 'cy')
    const key = chunkKey(cx, cy)
    if (loaded.has(key)) return chunkView(loaded.get(key))
    const row = rebuild(cx, cy)
    loaded.set(key, row)
    return chunkView(row)
  }

  function unload(cxInput, cyInput) {
    const cx = intAny(cxInput, 'cx')
    const cy = intAny(cyInput, 'cy')
    const key = chunkKey(cx, cy)
    if (!loaded.has(key)) throw new RangeError('Chunk ' + cx + ',' + cy + ' is not loaded')
    loaded.delete(key)
  }

  function get(cxInput, cyInput) {
    const cx = intAny(cxInput, 'cx')
    const cy = intAny(cyInput, 'cy')
    const row = loaded.get(chunkKey(cx, cy))
    return row ? chunkView(row) : null
  }

  function cell(wxInput, wyInput) {
    const wx = intAny(wxInput, 'wx')
    const wy = intAny(wyInput, 'wy')
    return publicCell(findCell(wx, wy))
  }

  function edit(wxInput, wyInput, patchInput) {
    const wx = intAny(wxInput, 'wx')
    const wy = intAny(wyInput, 'wy')
    const patch = copyEdit(patchInput, 'edit')
    const {cx, cy} = worldToChunk(wx, wy)
    requireLoaded(cx, cy)
    const key = cellKey(wx, wy)
    const prev = edits.get(key) || {}
    const next = {...prev, ...patch}
    edits.set(key, next)
    loaded.set(chunkKey(cx, cy), rebuild(cx, cy))
    return publicCell(findCell(wx, wy))
  }

  function harvest(wxInput, wyInput, amountInput) {
    const wx = intAny(wxInput, 'wx')
    const wy = intAny(wyInput, 'wy')
    const amount = amountInput === undefined ? 1 : posInt(amountInput, 'amount')
    const {cx, cy} = worldToChunk(wx, wy)
    requireLoaded(cx, cy)
    const before = findCell(wx, wy)
    if (before.mark === 'river' || before.mark === 'bridge' || before.mark === 'settlement') {
      throw new RangeError('Cannot harvest marked cell')
    }
    if (before.vegetation <= 0) throw new RangeError('Nothing to harvest')
    const take = amount < before.vegetation ? amount : before.vegetation
    const key = cellKey(wx, wy)
    const cut = addSafe(deplete.get(key) || 0, take, 'depletion')
    deplete.set(key, cut)
    loaded.set(chunkKey(cx, cy), rebuild(cx, cy))
    return {yield: take, cell: publicCell(findCell(wx, wy))}
  }

  function advanceDay(daysInput) {
    const steps = daysInput === undefined ? 1 : posInt(daysInput, 'days')
    day = addSafe(day, steps, 'day')
    if (deplete.size > 0) {
      const next = new Map()
      for (const key of [...deplete.keys()].sort()) {
        const left = deplete.get(key) - steps
        if (left > 0) next.set(key, left)
      }
      deplete = next
    }
    refreshLoaded()
    return {day, season: seasonOf(day, seasonLength)}
  }

  function snapshot() {
    const editRows = []
    for (const key of [...edits.keys()].sort()) {
      const {x, y} = parseKey(key, 'edit key')
      const e = edits.get(key)
      const row = {x, y}
      if (e.height !== undefined) row.height = e.height
      if (e.terrain !== undefined) row.terrain = e.terrain
      editRows.push(row)
    }
    const harvestRows = []
    for (const key of [...deplete.keys()].sort()) {
      const {x, y} = parseKey(key, 'harvest key')
      harvestRows.push({x, y, amount: deplete.get(key)})
    }
    const chunks = []
    for (const key of [...loaded.keys()].sort()) {
      const [cxs, cys] = key.split(':')
      chunks.push({cx: Number(cxs) || 0, cy: Number(cys) || 0})
    }
    return {
      version: VERSION,
      seed,
      chunkSize,
      seasonLength,
      day,
      edits: editRows,
      harvests: harvestRows,
      loaded: chunks,
    }
  }

  function restore(snapInput) {
    const snap = plain(snapInput, 'snapshot')
    if (snap.version !== VERSION) throw new RangeError('Unsupported snapshot version')
    if (intAny(snap.seed, 'snapshot.seed') !== seed) {
      throw new RangeError('snapshot.seed mismatch')
    }
    if (posInt(snap.chunkSize, 'snapshot.chunkSize') !== chunkSize) {
      throw new RangeError('snapshot.chunkSize mismatch')
    }
    if (posInt(snap.seasonLength, 'snapshot.seasonLength') !== seasonLength) {
      throw new RangeError('snapshot.seasonLength mismatch')
    }
    const nextDay = nonNegInt(snap.day, 'snapshot.day')
    if (!Array.isArray(snap.edits)) throw new TypeError('snapshot.edits must be an array')
    if (!Array.isArray(snap.harvests)) throw new TypeError('snapshot.harvests must be an array')
    if (!Array.isArray(snap.loaded)) throw new TypeError('snapshot.loaded must be an array')

    const nextEdits = new Map()
    for (let i = 0; i < snap.edits.length; i++) {
      const row = parseEditEntry(snap.edits[i], 'snapshot.edits[' + i + ']')
      const key = cellKey(row.x, row.y)
      if (nextEdits.has(key)) throw new Error('duplicate edit for ' + key)
      const patch = {}
      if (row.height !== undefined) patch.height = row.height
      if (row.terrain !== undefined) patch.terrain = row.terrain
      nextEdits.set(key, patch)
    }

    const nextDeplete = new Map()
    for (let i = 0; i < snap.harvests.length; i++) {
      const row = parseDepleteEntry(snap.harvests[i], 'snapshot.harvests[' + i + ']')
      const key = cellKey(row.x, row.y)
      if (nextDeplete.has(key)) throw new Error('duplicate harvest for ' + key)
      if (row.amount > 0) nextDeplete.set(key, row.amount)
    }

    const nextLoaded = new Map()
    const seenChunk = new Set()
    for (let i = 0; i < snap.loaded.length; i++) {
      const row = plain(snap.loaded[i], 'snapshot.loaded[' + i + ']')
      const cx = intAny(row.cx, 'snapshot.loaded[' + i + '].cx')
      const cy = intAny(row.cy, 'snapshot.loaded[' + i + '].cy')
      const key = chunkKey(cx, cy)
      if (seenChunk.has(key)) throw new Error('duplicate loaded chunk ' + key)
      seenChunk.add(key)
      nextLoaded.set(
        key,
        buildChunk(cx, cy, seed, chunkSize, nextDay, seasonLength, nextEdits, nextDeplete),
      )
    }

    day = nextDay
    edits = nextEdits
    deplete = nextDeplete
    loaded = nextLoaded
    return snapshot()
  }

  return {
    seed,
    chunkSize,
    seasonLength,
    day: () => day,
    season: () => seasonOf(day, seasonLength),
    load,
    unload,
    get,
    cell,
    edit,
    harvest,
    advanceDay,
    loaded() {
      const out = []
      for (const key of [...loaded.keys()].sort()) {
        const [cxs, cys] = key.split(':')
        out.push({cx: Number(cxs) || 0, cy: Number(cys) || 0})
      }
      return out
    },
    snapshot,
    restore,
  }
}

export default createSeasons
