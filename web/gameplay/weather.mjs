// Weather-driven grid terrain for Mauri 2D/3D. No imports.
// Usage: const next=advanceTerrain(cells,width,{rain,heat,windX,windY}); travelCost(cell); visibility(weather)

const MAX = Number.MAX_SAFE_INTEGER
const VEG_CAP = 8
const MOIST_CAP = 8

function plain(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError('Expected ' + label + ' object')
  }
  return value
}

function nonNegInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new RangeError('Expected non-negative integer ' + label)
  }
  return n === 0 ? 0 : n
}

function intAny(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n)) {
    throw new TypeError('Expected integer ' + label)
  }
  return n === 0 ? 0 : n
}

function posInt(n, label) {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
    throw new RangeError('Expected positive integer ' + label)
  }
  return n
}

function addSafe(a, b, label) {
  if (b > MAX - a) throw new RangeError('Integer overflow in ' + label)
  const s = a + b
  return s === 0 ? 0 : s
}

function clamp(n, hi) {
  return n > hi ? hi : n
}

function copyCell(raw, label) {
  const row = plain(raw, label)
  return {
    height: nonNegInt(row.height, label + '.height'),
    water: nonNegInt(row.water, label + '.water'),
    moisture: nonNegInt(row.moisture, label + '.moisture'),
    fire: nonNegInt(row.fire, label + '.fire'),
    vegetation: nonNegInt(row.vegetation, label + '.vegetation'),
  }
}

function parseWeather(raw) {
  const w = plain(raw, 'weather')
  return {
    rain: nonNegInt(w.rain, 'weather.rain'),
    heat: nonNegInt(w.heat, 'weather.heat'),
    windX: intAny(w.windX, 'weather.windX'),
    windY: intAny(w.windY, 'weather.windY'),
  }
}

function parseCells(cells, width) {
  if (!Array.isArray(cells)) throw new TypeError('Expected cells array')
  const w = posInt(width, 'width')
  if (cells.length === 0 || cells.length % w !== 0) {
    throw new RangeError('cells length must be a positive multiple of width')
  }
  const out = new Array(cells.length)
  for (let i = 0; i < cells.length; i++) out[i] = copyCell(cells[i], 'cells[' + i + ']')
  return {cells: out, width: w, height: cells.length / w}
}

function surface(c) {
  return addSafe(c.height, c.water, 'surface')
}

function neighborIndex(i, width, rows, dx, dy) {
  const x = i % width
  const y = (i - x) / width
  const nx = x + dx
  const ny = y + dy
  if (nx < 0 || ny < 0 || nx >= width || ny >= rows) return -1
  return ny * width + nx
}

/** Cardinal neighbors in index order for stable ties. */
function cardinals(i, width, rows) {
  const list = []
  const x = i % width
  const y = (i - x) / width
  if (y > 0) list.push(i - width)
  if (x + 1 < width) list.push(i + 1)
  if (y + 1 < rows) list.push(i + width)
  if (x > 0) list.push(i - 1)
  return list
}

/** Primary wind step; |windX|>=|windY| prefers X on ties; calm → null. */
function windStep(wx, wy) {
  if (wx === 0 && wy === 0) return null
  const ax = wx < 0 ? -wx : wx
  const ay = wy < 0 ? -wy : wy
  if (ax >= ay) return {dx: wx < 0 ? -1 : 1, dy: 0}
  return {dx: 0, dy: wy < 0 ? -1 : 1}
}

function publicCell(c) {
  return {
    height: c.height,
    water: c.water,
    moisture: c.moisture,
    fire: c.fire,
    vegetation: c.vegetation,
  }
}

/**
 * One synchronous terrain tick. Returns a new cell array; never mutates inputs.
 * Order: rain/heat → downhill water flow → burn/wind ignition → regrowth.
 */
export function advanceTerrain(cellsInput, widthInput, weatherInput) {
  const {cells, width, height: rows} = parseCells(cellsInput, widthInput)
  const weather = parseWeather(weatherInput)
  const n = cells.length

  // Rain adds water/moisture and quenches; heat evaporates and dries.
  for (let i = 0; i < n; i++) {
    const c = cells[i]
    if (weather.rain > 0) {
      c.water = addSafe(c.water, weather.rain, 'rain')
      c.moisture = clamp(addSafe(c.moisture, weather.rain, 'moisture'), MOIST_CAP)
      c.fire = c.fire > weather.rain ? c.fire - weather.rain : 0
    }
    if (weather.heat > 0) {
      const lost = c.water < weather.heat ? c.water : weather.heat
      c.water -= lost
      if (c.water === 0) c.water = 0
      c.moisture = c.moisture > weather.heat ? c.moisture - weather.heat : 0
    }
  }

  // Synchronous unit flow to the strictly lowest surface neighbor (stable index ties).
  const delta = new Array(n).fill(0)
  for (let i = 0; i < n; i++) {
    const c = cells[i]
    if (c.water <= 0) continue
    const own = surface(c)
    let best = -1
    let bestSurf = 0
    for (const j of cardinals(i, width, rows)) {
      const s = surface(cells[j])
      if (s >= own) continue
      if (best === -1 || s < bestSurf || (s === bestSurf && j < best)) {
        best = j
        bestSurf = s
      }
    }
    if (best === -1) continue
    delta[i] -= 1
    delta[best] += 1
  }
  for (let i = 0; i < n; i++) {
    if (delta[i] === 0) continue
    cells[i].water = addSafe(cells[i].water, delta[i], 'flow')
  }

  // Burn fuel; wind ignites the primary downwind cell when dry and vegetated.
  const ignite = new Array(n).fill(false)
  const step = windStep(weather.windX, weather.windY)
  for (let i = 0; i < n; i++) {
    const c = cells[i]
    if (c.fire <= 0) continue
    if (c.vegetation > 0) {
      c.vegetation -= 1
    } else {
      c.fire = c.fire > 1 ? c.fire - 1 : 0
    }
    if (!step || c.fire <= 0) continue
    const j = neighborIndex(i, width, rows, step.dx, step.dy)
    if (j < 0) continue
    const t = cells[j]
    if (t.fire === 0 && t.vegetation > 0 && t.moisture === 0 && t.water === 0) {
      ignite[j] = true
    }
  }
  for (let i = 0; i < n; i++) {
    if (ignite[i]) cells[i].fire = addSafe(cells[i].fire, 1, 'ignite')
  }

  // Regrowth consumes one moisture when unburned and below cap.
  for (let i = 0; i < n; i++) {
    const c = cells[i]
    if (c.fire > 0 || c.moisture <= 0 || c.vegetation >= VEG_CAP) continue
    c.vegetation += 1
    c.moisture -= 1
    if (c.moisture === 0) c.moisture = 0
  }

  return cells.map(publicCell)
}

/** Movement cost: 1 + water + vegetation, impassable fire → large finite cost. */
export function travelCost(cellInput) {
  const c = copyCell(cellInput, 'cell')
  if (c.fire > 0) return 1000
  return addSafe(addSafe(1, c.water, 'travel'), c.vegetation, 'travel')
}

/** Sight range shrinks with rain; calm clear weather returns 10. */
export function visibility(weatherInput) {
  const w = parseWeather(weatherInput)
  const v = 10 - w.rain
  return v < 0 ? 0 : v === 0 ? 0 : v
}

export default advanceTerrain
