import {createFields} from './client.mjs'

const VW = 640
const VH = 360
const COLS = 16
const ROWS = 10
const CELLS = COLS * ROWS
const TW = 40
const TH = 32
const GRID_Y = 40
const UNREACHABLE = 0xffffffff
const SEA = 1
const SHOAL = 3
const LAND = 0

// 16×10: # land, . sea (1), s shoals (3)
const BLUEPRINT = [
  '####............',
  '##..sss...####..',
  '#...sss...####..',
  '....sss.........',
  '..........####..',
  '..####..........',
  '..####....sss...',
  '..........sss...',
  '####......sss...',
  '####............',
]

const BG = '#07181c'
const PETROL = '#0c2c32'
const LAND_FILL = '#1a2420'
const LAND_EDGE = '#2e3c34'
const SEA_BASE = '#0a3a44'
const SHOAL_BASE = '#1a5a58'
const GOLD = '#f0c84a'
const GOLD_DIM = '#b8922a'
const INK = '#f2f6f4'
const MUTED = '#9eb0a8'
const SELECT = '#e8fff6'

function parseMap(rows) {
  const costs = new Uint8Array(CELLS)
  for (let y = 0; y < ROWS; y++) {
    const line = rows[y]
    for (let x = 0; x < COLS; x++) {
      const ch = line[x]
      costs[y * COLS + x] = ch === '#' ? LAND : ch === 's' ? SHOAL : SEA
    }
  }
  return costs
}

function firstPassable(costs) {
  for (let i = 0; i < CELLS; i++) if (costs[i] !== LAND) return i
  return 0
}

function heat(t) {
  // Deep petrol → cyan → pale gold
  const r = (8 + t * 210) | 0
  const g = (48 + t * 160) | 0
  const b = (58 + (1 - t) * 40) | 0
  return `rgb(${r},${g},${b})`
}

function start(canvas = globalThis.document?.getElementById('game')) {
  if (!canvas || typeof canvas.getContext !== 'function')
    throw Error('Expected #game canvas')

  canvas.width = VW
  canvas.height = VH
  canvas.style.background = BG
  canvas.style.touchAction = 'none'
  canvas.style.imageRendering = 'pixelated'
  canvas.tabIndex = 0

  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Canvas 2D unavailable')

  const worker = createFields(WASM_URL)
  const base = parseMap(BLUEPRINT)
  const costs = base.slice()
  let origin = firstPassable(costs)
  let cursor = origin
  let revision = 0
  let ready = false
  let field = null
  let disposed = false, failed = false
  let raf = 0

  function paint() {
    if (disposed) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.fillStyle = BG
    ctx.fillRect(0, 0, VW, VH)

    // Header
    ctx.fillStyle = PETROL
    ctx.fillRect(0, 0, VW, GRID_Y)
    ctx.fillStyle = INK
    ctx.font = '600 13px "Segoe UI",system-ui,sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText('Стоимость пути от маяка', 12, 14)
    ctx.fillStyle = MUTED
    ctx.font = '12px "Segoe UI",system-ui,sans-serif'
    ctx.fillText('Тап — маяк · стрелки+Enter · Space — суша/вода · R — сброс', 12, 30)

    let maxD = 0
    if (field) {
      for (let i = 0; i < CELLS; i++) {
        const d = field[i]
        if (d !== UNREACHABLE && d > maxD) maxD = d
      }
    }

    ctx.font = '600 11px "Segoe UI",system-ui,sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    for (let i = 0; i < CELLS; i++) {
      const x = (i % COLS) * TW
      const y = GRID_Y + ((i / COLS) | 0) * TH
      const cost = costs[i]
      const dist = field ? field[i] : UNREACHABLE

      if (cost === LAND) {
        ctx.fillStyle = LAND_FILL
        ctx.fillRect(x, y, TW, TH)
        ctx.strokeStyle = LAND_EDGE
        ctx.strokeRect(x + 0.5, y + 0.5, TW - 1, TH - 1)
      } else {
        if (field && dist !== UNREACHABLE) {
          const t = maxD > 0 ? dist / maxD : 0
          ctx.fillStyle = heat(t)
        } else {
          ctx.fillStyle = cost === SHOAL ? SHOAL_BASE : SEA_BASE
        }
        ctx.fillRect(x, y, TW, TH)
        if (cost === SHOAL) {
          ctx.fillStyle = 'rgba(240,200,74,0.18)'
          ctx.fillRect(x + 2, y + 2, TW - 4, TH - 4)
        }
        if (field && dist !== UNREACHABLE) {
          ctx.fillStyle = dist === 0 ? GOLD : INK
          ctx.fillText(String(dist), x + TW / 2, y + TH / 2)
        } else if (field && ready) {
          ctx.fillStyle = 'rgba(242,246,244,0.35)'
          ctx.fillText('·', x + TW / 2, y + TH / 2)
        }
      }

      if (i === origin) {
        ctx.strokeStyle = GOLD
        ctx.lineWidth = 2
        ctx.strokeRect(x + 2, y + 2, TW - 4, TH - 4)
        ctx.beginPath()
        ctx.fillStyle = GOLD
        ctx.arc(x + TW / 2, y + 7, 3.2, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = GOLD_DIM
        ctx.fillRect(x + TW / 2 - 1, y + 9, 2, TH - 14)
        ctx.lineWidth = 1
      }

      if (i === cursor) {
        ctx.strokeStyle = SELECT
        ctx.lineWidth = 1.5
        ctx.setLineDash([3, 2])
        ctx.strokeRect(x + 1, y + 1, TW - 2, TH - 2)
        ctx.setLineDash([])
        ctx.lineWidth = 1
      }
    }

    if (failed || (!ready && !field)) {
      ctx.fillStyle = MUTED
      ctx.font = '12px "Segoe UI",system-ui,sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(failed ? 'Не удалось рассчитать путь' : 'Считаем…', VW / 2, GRID_Y + (VH - GRID_Y) / 2)
    }
  }

  function requestPaint() {
    if (raf || disposed) return
    raf = requestAnimationFrame(() => {
      raf = 0
      paint()
    })
  }

  function recompute() {
    if (disposed) return
    revision += 1
    const rev = revision
    ready = false
    failed = false
    worker.invalidate(rev)
    const snap = costs.slice()
    const from = origin
    worker.field(rev, COLS, ROWS, from, snap).then(
      dist => {
        if (disposed || rev !== revision) return
        field = dist
        ready = true
        requestPaint()
      },
      () => {
        if (disposed || rev !== revision) return
        failed = true
        requestPaint()
      },
    )
    requestPaint()
  }

  function setOrigin(i) {
    if (costs[i] === LAND) return
    if (i === origin) return
    origin = i
    cursor = i
    recompute()
  }

  function reset() {
    costs.set(base)
    origin = firstPassable(costs)
    cursor = origin
    recompute()
  }

  function toggleWall(i) {
    if (costs[i] === LAND) costs[i] = base[i] === LAND ? SEA : base[i]
    else costs[i] = LAND
    if (costs[origin] === LAND) {
      const next = firstPassable(costs)
      origin = next
      cursor = i
    }
    recompute()
  }

  function cellAt(px, py) {
    if (py < GRID_Y) return -1
    const x = (px / TW) | 0
    const y = ((py - GRID_Y) / TH) | 0
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return -1
    return y * COLS + x
  }

  function bufferPoint(event) {
    const box = canvas.getBoundingClientRect()
    const sx = VW / Math.max(box.width, 1e-6)
    const sy = VH / Math.max(box.height, 1e-6)
    return {
      x: (event.clientX - box.left) * sx,
      y: (event.clientY - box.top) * sy,
    }
  }

  let drag = null
  const onDown = event => {
    if (disposed || event.button !== 0) return
    canvas.focus?.()
    const p = bufferPoint(event)
    drag = {id: event.pointerId, x: p.x, y: p.y}
    canvas.setPointerCapture?.(event.pointerId)
  }
  const onUp = event => {
    if (!drag || drag.id !== event.pointerId) return
    const p = bufferPoint(event)
    const dx = p.x - drag.x
    const dy = p.y - drag.y
    drag = null
    if (dx * dx + dy * dy > 100) return
    const i = cellAt(p.x, p.y)
    if (i >= 0) setOrigin(i)
  }
  const onKey = event => {
    if (disposed) return
    const {key} = event
    if (key === 'r' || key === 'R') {
      event.preventDefault()
      reset()
      return
    }
    if (key === ' ' || key === 'Spacebar') {
      event.preventDefault()
      toggleWall(cursor)
      return
    }
    if (key === 'Enter') {
      event.preventDefault()
      setOrigin(cursor)
      return
    }
    let next = cursor
    if (key === 'ArrowLeft' && cursor % COLS > 0) next = cursor - 1
    else if (key === 'ArrowRight' && cursor % COLS < COLS - 1) next = cursor + 1
    else if (key === 'ArrowUp' && cursor >= COLS) next = cursor - COLS
    else if (key === 'ArrowDown' && cursor < CELLS - COLS) next = cursor + COLS
    else return
    event.preventDefault()
    cursor = next
    requestPaint()
  }

  canvas.addEventListener('pointerdown', onDown)
  canvas.addEventListener('pointerup', onUp)
  const cancelDrag = () => {drag = null}
  canvas.addEventListener('pointercancel', cancelDrag)
  const view = canvas.ownerDocument?.defaultView ?? globalThis
  view.addEventListener('keydown', onKey)

  recompute()

  return {
    state() {
      return {origin, revision, ready}
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (raf) cancelAnimationFrame(raf)
      raf = 0
      canvas.removeEventListener('pointerdown', onDown)
      canvas.removeEventListener('pointerup', onUp)
      view.removeEventListener('keydown', onKey)
      canvas.removeEventListener('pointercancel', cancelDrag)
      worker.dispose()
    },
  }
}

const game = start()
globalThis.game = game
export {start}
