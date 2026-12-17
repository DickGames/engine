// Handcrafted maritime pixel art for Breakwater (512×512 sea board).
import level from './islands.tilemap.json' with {type: 'json'}
import {createFrame} from '../../web/2d/frame.mjs'
import {createPaint} from '../../web/2d/paint.mjs'
import {currentRow, flooded} from './rules.mjs'

const W = 8
const BOARD = 512
const CELL = BOARD / W
const SEA = level.layers[0].data

const ATLAS_W = 384
const ATLAS_H = 64
const T = 64

function px(ctx, x, y, c) {
  if (!c) return
  ctx.fillStyle = c
  ctx.fillRect(x, y, 1, 1)
}

function paintWaterDeep(ctx, ox, oy, variant) {
  const base = variant ? '#0b3542' : '#0a2f3a'
  const mid = '#0d4554'
  const deep = '#08252e'
  const foam = '#5eb8c9'
  const cap = '#d8f4f8'
  ctx.fillStyle = base
  ctx.fillRect(ox, oy, T, T)
  for (let y = 0; y < T; y += 8) {
    ctx.fillStyle = y % 16 === 0 ? mid : deep
    ctx.fillRect(ox + 4, oy + y + 2, T - 8, 2)
  }
  for (let i = 0; i < 18; i++) {
    const sx = (i * 11 + variant * 7) % (T - 6)
    const sy = (i * 17 + variant * 3) % (T - 4)
    ctx.fillStyle = foam
    ctx.globalAlpha = 0.35
    ctx.fillRect(ox + sx, oy + sy, 3, 1)
    ctx.globalAlpha = 1
  }
  for (let i = 0; i < 6; i++) {
    const wx = (i * 19 + 5) % (T - 4)
    const wy = (i * 13 + variant) % (T - 2)
    px(ctx, ox + wx, oy + wy, cap)
    px(ctx, ox + wx + 1, oy + wy, foam)
  }
}

function paintReef(ctx, ox, oy) {
  paintWaterDeep(ctx, ox, oy, 0)
  const sand = '#c4a574'
  const sandHi = '#e8d4a8'
  const rock = '#5a5a62'
  const rockHi = '#8a8a96'
  const palm = '#2d6b3a'
  const palmHi = '#4a9e58'
  ctx.fillStyle = sand
  ctx.fillRect(ox + 18, oy + 28, 28, 22)
  ctx.fillRect(ox + 14, oy + 36, 36, 14)
  ctx.fillStyle = sandHi
  ctx.fillRect(ox + 22, oy + 30, 18, 6)
  ctx.fillStyle = rock
  ctx.fillRect(ox + 10, oy + 42, 12, 10)
  ctx.fillRect(ox + 38, oy + 40, 14, 12)
  ctx.fillStyle = rockHi
  ctx.fillRect(ox + 12, oy + 42, 4, 3)
  ctx.fillRect(ox + 40, oy + 40, 5, 4)
  ctx.fillStyle = '#3d2818'
  ctx.fillRect(ox + 30, oy + 22, 3, 14)
  ctx.fillStyle = palm
  for (let i = 0; i < 5; i++) {
    const ang = i * 0.9 - 1.2
    const lx = 31 + (Math.cos(ang) * 10) | 0
    const ly = 24 + (Math.sin(ang) * 8) | 0
    ctx.fillRect(ox + lx, oy + ly, 4, 3)
  }
  ctx.fillStyle = palmHi
  ctx.fillRect(ox + 29, oy + 18, 6, 4)
  ctx.fillRect(ox + 34, oy + 20, 5, 3)
}

function paintSwimmer(ctx, ox, oy) {
  const cx = ox + 32
  const cy = oy + 34
  const ringO = '#f07830'
  const ringW = '#f8f4ee'
  const vest = '#ff6b35'
  const skin = '#e8b896'
  const suit = '#1a4a6e'
  for (let a = 0; a < 360; a += 12) {
    const rad = a * (Math.PI / 180)
    const rx = cx + (Math.cos(rad) * 18) | 0
    const ry = cy + (Math.sin(rad) * 18) | 0
    px(ctx, rx, ry, a % 24 === 0 ? ringW : ringO)
  }
  ctx.fillStyle = ringO
  ctx.fillRect(cx - 16, cy - 4, 32, 8)
  ctx.fillStyle = ringW
  ctx.fillRect(cx - 16, cy - 2, 32, 4)
  ctx.fillStyle = vest
  ctx.fillRect(cx - 6, cy - 10, 12, 14)
  ctx.fillStyle = skin
  ctx.fillRect(cx - 5, cy - 16, 10, 8)
  ctx.fillStyle = suit
  ctx.fillRect(cx - 4, cy + 4, 8, 10)
  ctx.fillStyle = '#2a1810'
  px(ctx, cx - 2, cy - 14, '#2a1810')
  px(ctx, cx + 2, cy - 14, '#2a1810')
}

function paintCrate(ctx, ox, oy) {
  const wood = '#8b5a2b'
  const dark = '#5c3a18'
  const lite = '#c49458'
  const band = '#4a3020'
  ctx.fillStyle = wood
  ctx.fillRect(ox + 14, oy + 16, 36, 32)
  ctx.fillStyle = dark
  ctx.fillRect(ox + 14, oy + 16, 36, 4)
  ctx.fillRect(ox + 14, oy + 44, 36, 4)
  ctx.fillStyle = lite
  ctx.fillRect(ox + 18, oy + 22, 10, 8)
  ctx.fillRect(ox + 36, oy + 28, 10, 8)
  ctx.fillStyle = band
  for (let y = 20; y < 44; y += 8) {
    ctx.fillRect(ox + 12, oy + y, 40, 2)
  }
  ctx.fillStyle = dark
  ctx.fillRect(ox + 12, oy + 14, 2, 36)
  ctx.fillRect(ox + 50, oy + 14, 2, 36)
}

function paintBoat(ctx, ox, oy) {
  const cream = '#f5e6c8'
  const hull = '#e8c89a'
  const orange = '#e85a20'
  const deck = '#c9a06a'
  const cabin = '#fff8ee'
  const window = '#4ac8e8'
  const rail = '#d4e8f4'
  ctx.fillStyle = hull
  ctx.fillRect(ox + 8, oy + 28, 48, 18)
  ctx.fillRect(ox + 12, oy + 24, 40, 6)
  ctx.fillStyle = cream
  ctx.fillRect(ox + 10, oy + 26, 44, 8)
  ctx.fillStyle = orange
  ctx.fillRect(ox + 14, oy + 30, 36, 5)
  ctx.fillStyle = deck
  ctx.fillRect(ox + 18, oy + 22, 28, 6)
  ctx.fillStyle = cabin
  ctx.fillRect(ox + 32, oy + 12, 18, 14)
  ctx.fillStyle = window
  ctx.fillRect(ox + 36, oy + 15, 8, 6)
  ctx.fillStyle = rail
  ctx.fillRect(ox + 6, oy + 20, 4, 12)
  ctx.fillRect(ox + 54, oy + 20, 4, 12)
  ctx.fillStyle = '#1a3040'
  ctx.fillRect(ox + 4, oy + 32, 56, 3)
  ctx.fillStyle = orange
  ctx.fillRect(ox + 2, oy + 34, 6, 4)
  ctx.fillStyle = '#fff'
  px(ctx, ox + 3, oy + 35, '#fff')
}

function buildAtlas(doc) {
  const canvas =
    typeof OffscreenCanvas === 'function'
      ? new OffscreenCanvas(ATLAS_W, ATLAS_H)
      : (() => {
          const c = doc.createElement('canvas')
          c.width = ATLAS_W
          c.height = ATLAS_H
          return c
        })()
  const ctx = canvas.getContext('2d')
  ctx.imageSmoothingEnabled = false
  paintWaterDeep(ctx, 0, 0, 0)
  paintWaterDeep(ctx, T, 0, 1)
  paintReef(ctx, T * 2, 0)
  paintSwimmer(ctx, T * 3, 0)
  paintCrate(ctx, T * 4, 0)
  paintBoat(ctx, T * 5, 0)
  return canvas
}

function uvTile(col) {
  return {
    u: (col * T) / ATLAS_W,
    v: 0,
    uw: T / ATLAS_W,
    vh: T / ATLAS_H,
  }
}

const UV_WATER0 = uvTile(0)
const UV_WATER1 = uvTile(1)
const UV_REEF = uvTile(2)
const UV_SWIM = uvTile(3)
const UV_CRATE = uvTile(4)
const UV_BOAT = uvTile(5)

function cellXY(index) {
  const col = index % W
  const row = (index / W) | 0
  return [col * CELL, row * CELL]
}

function cellCenter(index) {
  const [x, y] = cellXY(index)
  return [x + CELL / 2, y + CELL / 2]
}

function nextFloodRows(turn) {
  const n = ((turn + 1) / 2) | 0
  return n > 0 ? n : 0
}

function ghostBoatIndex(preview) {
  if (!preview?.next) return -1
  return preview.next.boat
}

function boatDrawPos(state, {progress = 1, previous = null} = {}) {
  if (state.boat < 0) return null
  if (!previous || progress >= 1 || previous.boat < 0) return cellCenter(state.boat)
  const [x0, y0] = cellCenter(previous.boat)
  const [x1, y1] = cellCenter(state.boat)
  const t = progress < 0 ? 0 : progress > 1 ? 1 : progress
  return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]
}

let sharedAtlas = null

export function createSea(canvas) {
  if (!canvas || canvas.width !== BOARD || canvas.height !== BOARD)
    throw new RangeError('Expected a 512×512 canvas')
  const doc = canvas.ownerDocument ?? globalThis.document
  if (!sharedAtlas) sharedAtlas = buildAtlas(doc)
  const paint = createPaint(canvas, [sharedAtlas])
  const frame = createFrame(256)
  const ctx = canvas.getContext('2d')

  function emitTerrain(state) {
    for (let i = 0; i < 64; i++) {
      const [x, y] = cellXY(i)
      const reef = SEA[i] === 1
      const uv = reef ? UV_REEF : (i + ((i / W) | 0)) % 2 ? UV_WATER1 : UV_WATER0
      let r = 1
      let g = 1
      let b = 1
      if (flooded(state, i)) {
        r = 0.42
        g = 0.48
        b = 0.55
      }
      frame.sprite(x, y, CELL, CELL, { ...uv, filter: 'nearest', r, g, b })
    }
  }

  function emitEntities(state, boatPos) {
    for (let s = 0; s < state.crates.length; s++) {
      const c = state.crates[s]
      if (c < 0) continue
      const [x, y] = cellXY(c)
      frame.sprite(x + 8, y + 10, CELL - 16, CELL - 16, {...UV_CRATE, filter: 'nearest'})
    }
    for (const p of state.people) {
      if (p < 0) continue
      const [x, y] = cellXY(p)
      frame.sprite(x + 6, y + 8, CELL - 12, CELL - 12, {...UV_SWIM, filter: 'nearest'})
    }
    if (boatPos && state.boat >= 0) {
      const bx = boatPos[0] - CELL / 2 + 4
      const by = boatPos[1] - CELL / 2 + 6
      frame.sprite(bx, by, CELL - 8, CELL - 12, {...UV_BOAT, filter: 'nearest'})
    }
  }

  function drawOverlays(state, opts) {
    const {
      selected = false,
      targets = [],
      preview = null,
      cursor = -1,
      progress = 1,
      previous = null,
    } = opts

    ctx.save()
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.imageSmoothingEnabled = false

    const floodN = (state.turn / 2) | 0
    if (floodN > 0) {
      ctx.fillStyle = 'rgba(12, 48, 72, 0.42)'
      for (let i = 0; i < 64; i++) {
        if (!flooded(state, i)) continue
        const [x, y] = cellXY(i)
        ctx.fillRect(x, y, CELL, CELL)
      }
    }

    const nextN = nextFloodRows(state.turn)
    if (nextN > floodN && state.status === 'playing') {
      ctx.strokeStyle = 'rgba(100, 180, 220, 0.35)'
      ctx.lineWidth = 1
      for (let row = W - nextN; row < W; row++) {
        if (row < W - floodN) {
          const y0 = row * CELL
          for (let x = 0; x < BOARD; x += 6) {
            ctx.beginPath()
            ctx.moveTo(x, y0)
            ctx.lineTo(x + 4, y0 + CELL)
            ctx.stroke()
          }
        }
      }
    }

    const row = currentRow(state)
    ctx.fillStyle = 'rgba(255, 220, 120, 0.55)'
    for (let col = 0; col < W; col++) {
      const x = col * CELL + CELL - 14
      const y = row * CELL + CELL / 2 - 4
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + 10, y + 4)
      ctx.lineTo(x, y + 8)
      ctx.closePath()
      ctx.fill()
    }

    if (state.status === 'won') {
      ctx.fillStyle = 'rgba(255, 215, 100, 0.12)'
      ctx.fillRect(0, 0, BOARD, BOARD)
    } else if (state.status === 'lost') {
      ctx.fillStyle = 'rgba(80, 20, 30, 0.18)'
      ctx.fillRect(0, 0, BOARD, BOARD)
    }

    const targetSet = new Set(targets)
    for (const t of targetSet) {
      if (t < 0 || t >= 64) continue
      const [cx, cy] = cellCenter(t)
      ctx.fillStyle = 'rgba(120, 220, 160, 0.85)'
      ctx.beginPath()
      ctx.arc(cx, cy, 5, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = 'rgba(20, 60, 40, 0.6)'
      ctx.lineWidth = 1
      ctx.stroke()
    }

    if (preview?.path?.length > 1) {
      const path = preview.path
      for (let i = 1; i < path.length; i++) {
        const [x0, y0] = cellCenter(path[i - 1])
        const [x1, y1] = cellCenter(path[i])
        ctx.strokeStyle = 'rgba(255, 245, 180, 0.75)'
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.stroke()
        const r = 4 + i
        ctx.fillStyle = 'rgba(255, 230, 140, 0.9)'
        ctx.beginPath()
        ctx.arc(x1, y1, r, 0, Math.PI * 2)
        ctx.fill()
      }
      const ghost = ghostBoatIndex(preview)
      const land = path[path.length - 1]
      if (ghost >= 0 && ghost !== land) {
        const [gx, gy] = cellCenter(ghost)
        ctx.globalAlpha = 0.38
        ctx.drawImage(
          sharedAtlas,
          T * 5,
          0,
          T,
          T,
          gx - CELL / 2 + 4,
          gy - CELL / 2 + 6,
          CELL - 8,
          CELL - 12,
        )
        ctx.globalAlpha = 1
      }
    }

    if (cursor >= 0 && cursor < 64) {
      const [x, y] = cellXY(cursor)
      ctx.strokeStyle = 'rgba(160, 210, 255, 0.95)'
      ctx.lineWidth = 2
      ctx.strokeRect(x + 3, y + 3, CELL - 6, CELL - 6)
    }

    if (selected && state.boat >= 0) {
      const [x, y] = cellXY(state.boat)
      ctx.strokeStyle = 'rgba(255, 200, 80, 0.95)'
      ctx.lineWidth = 3
      ctx.strokeRect(x + 2, y + 2, CELL - 4, CELL - 4)
    }

    ctx.restore()
  }

  return {
    draw(state, options = {}) {
      frame.reset()
      emitTerrain(state)
      const boatPos = boatDrawPos(state, options)
      emitEntities(state, boatPos)
      paint.draw(frame)
      drawOverlays(state, options)
    },
    dispose() {
      paint.dispose()
    },
  }
}