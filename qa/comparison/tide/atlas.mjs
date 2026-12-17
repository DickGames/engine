/** Procedural isometric nautical sprite atlas for the tide benchmark. */

const W = 896
const H = 512
const CW = 112
const CH = 128
const AX = 56
const AY = 84

const SEA = ['#0a4a58', '#0c5564', '#0b505e']
const SEA_HI = ['#10596a', '#126475', '#0e5e70']
const SEA_LO = ['#094654', '#0b505e', '#094b56']
const GRID = 'rgba(120, 220, 230, 0.28)'
const BASE_L = '#042830'
const BASE_R = '#031c24'
// Consumer backdrop: deep navy #061824

function poly(ctx, pts) {
  ctx.beginPath()
  ctx.moveTo(pts[0], pts[1])
  for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1])
  ctx.closePath()
}

function fillPoly(ctx, pts, fill) {
  poly(ctx, pts)
  ctx.fillStyle = fill
  ctx.fill()
}

function strokePoly(ctx, pts, stroke, width = 1) {
  poly(ctx, pts)
  ctx.strokeStyle = stroke
  ctx.lineWidth = width
  ctx.stroke()
}

function ellipse(ctx, x, y, rx, ry, fill) {
  ctx.beginPath()
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
  ctx.fillStyle = fill
  ctx.fill()
}

function line(ctx, x0, y0, x1, y1, stroke, width = 1) {
  ctx.beginPath()
  ctx.moveTo(x0, y0)
  ctx.lineTo(x1, y1)
  ctx.strokeStyle = stroke
  ctx.lineWidth = width
  ctx.lineCap = 'round'
  ctx.stroke()
}

/** Diamond tile top: exact vertices (0,-28),(54,0),(0,28),(-54,0). */
function diamondTop(ctx, fill) {
  fillPoly(ctx, [0, -28, 54, 0, 0, 28, -54, 0], fill)
}

function diamondExtrude(ctx) {
  fillPoly(ctx, [0, 28, 54, 0, 54, 12, 0, 40], BASE_R)
  fillPoly(ctx, [0, 28, -54, 0, -54, 12, 0, 40], BASE_L)
  line(ctx, -54, 12, 0, 40, '#02141a', 1)
  line(ctx, 54, 12, 0, 40, '#021018', 1)
}

function wavelet(ctx, cx, cy, amp, len, stroke, seed) {
  ctx.beginPath()
  ctx.moveTo(cx - len, cy)
  const steps = 5
  for (let i = 1; i <= steps; i++) {
    const t = i / steps
    const x = cx - len + t * len * 2
    const y = cy + Math.sin(t * Math.PI * 2 + seed) * amp * (i % 2 === 0 ? 1 : -0.6)
    ctx.lineTo(x, y)
  }
  ctx.strokeStyle = stroke
  ctx.lineWidth = 1
  ctx.lineCap = 'round'
  ctx.stroke()
}

function seaTile(ctx, variant) {
  diamondExtrude(ctx)
  const fill = SEA[variant]
  diamondTop(ctx, fill)

  // Faceted shading
  fillPoly(ctx, [0, -28, 54, 0, 0, 0], SEA_HI[variant])
  fillPoly(ctx, [0, -28, -54, 0, 0, 0], 'rgba(8, 40, 48, 0.12)')
  fillPoly(ctx, [0, 0, 54, 0, 0, 28], 'rgba(4, 28, 36, 0.16)')
  fillPoly(ctx, [0, 0, -54, 0, 0, 28], SEA_LO[variant])

  // Fine cyan grid edge
  strokePoly(ctx, [0, -28, 54, 0, 0, 28, -54, 0], GRID, 1.1)
  line(ctx, 0, -28, 0, 28, 'rgba(140, 230, 240, 0.12)', 0.8)
  line(ctx, -54, 0, 54, 0, 'rgba(140, 230, 240, 0.12)', 0.8)

  // Hand-drawn wavelets — subtly different per variant
  const waves = [
    [-18, -6, 1.4, 10, 0.2],
    [12, -10, 1.2, 9, 1.1],
    [-8, 4, 1.6, 11, 2.0],
    [20, 6, 1.1, 8, 0.7],
    [-22, 10, 1.3, 9, 1.6],
    [6, 14, 1.0, 7, 2.4],
  ]
  const off = variant * 0.85
  for (let i = 0; i < waves.length; i++) {
    const [wx, wy, amp, len, seed] = waves[i]
    const a = amp * (0.85 + variant * 0.08)
    wavelet(ctx, wx + variant * 2 - 2, wy + (i % 3) - 1, a, len, `rgba(160, 230, 235, ${0.22 + variant * 0.04})`, seed + off)
  }
  // Specular glints
  ellipse(ctx, -10 + variant * 3, -12, 3, 1.4, 'rgba(200, 245, 250, 0.35)')
  ellipse(ctx, 16 - variant * 2, 2, 2.5, 1.1, 'rgba(180, 235, 240, 0.28)')
}

function roughSea(ctx) {
  diamondExtrude(ctx)
  diamondTop(ctx, '#063848')
  fillPoly(ctx, [0, -28, 54, 0, 0, 0], '#0a5560')
  fillPoly(ctx, [0, 0, 54, 0, 0, 28], '#042830')
  fillPoly(ctx, [0, 0, -54, 0, 0, 28], '#032028')
  fillPoly(ctx, [0, -28, -54, 0, 0, 0], 'rgba(6, 30, 38, 0.5)')
  strokePoly(ctx, [0, -28, 54, 0, 0, 28, -54, 0], 'rgba(100, 180, 190, 0.35)', 1.2)

  // Whitecaps
  const caps = [
    [-16, -8, 8],
    [10, -12, 7],
    [-6, 2, 9],
    [18, 4, 6],
    [-20, 8, 7],
    [4, 12, 8],
    [22, -2, 5],
    [-28, 0, 5],
  ]
  for (const [cx, cy, len] of caps) {
    ctx.beginPath()
    ctx.moveTo(cx - len * 0.5, cy)
    ctx.quadraticCurveTo(cx, cy - 2.5, cx + len * 0.5, cy + 0.5)
    ctx.strokeStyle = 'rgba(230, 245, 250, 0.75)'
    ctx.lineWidth = 1.6
    ctx.lineCap = 'round'
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(cx - len * 0.3, cy + 2)
    ctx.quadraticCurveTo(cx + 1, cy + 0.5, cx + len * 0.35, cy + 2.2)
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)'
    ctx.lineWidth = 1
    ctx.stroke()
  }
}

function rockFacet(ctx, pts, fill) {
  fillPoly(ctx, pts, fill)
  strokePoly(ctx, pts, 'rgba(20, 24, 30, 0.35)', 0.6)
}

function rockyIslet(ctx) {
  // Shadow
  ellipse(ctx, 2, 18, 22, 8, 'rgba(0, 0, 0, 0.28)')
  // Base mass
  rockFacet(ctx, [-18, 8, 0, 16, 20, 6, 8, -2, -12, 0], '#4a4e56')
  rockFacet(ctx, [-18, 8, -12, 0, 0, -6, 0, 16], '#3a3e46')
  rockFacet(ctx, [0, 16, 20, 6, 12, -4, 0, -6], '#5a5e68')
  // Upper facets
  rockFacet(ctx, [-8, -2, 0, -14, 10, -4, 2, 4], '#6a6e78')
  rockFacet(ctx, [0, -14, 14, -6, 10, -4], '#7a7e88')
  rockFacet(ctx, [-8, -2, -14, 2, 0, -14], '#50545c')
  // Highlight ridge
  line(ctx, -2, -12, 8, -5, 'rgba(200, 205, 215, 0.55)', 1.2)
  ellipse(ctx, 4, -8, 2, 1, 'rgba(220, 225, 235, 0.4)')
}

function buoy(ctx) {
  ellipse(ctx, 1, 16, 10, 4, 'rgba(0, 0, 0, 0.25)')
  // Float body (isometric capsule)
  fillPoly(ctx, [-10, 2, 0, 8, 10, 2, 10, -6, 0, -12, -10, -6], '#c4282a')
  fillPoly(ctx, [0, -12, 10, -6, 10, 2, 0, 8], '#e83838')
  fillPoly(ctx, [0, -12, -10, -6, -10, 2, 0, 8], '#9a1e22')
  // White band
  fillPoly(ctx, [-9, -2, 0, 2, 9, -2, 9, -5, 0, -8, -9, -5], '#f0ece4')
  fillPoly(ctx, [0, -8, 9, -5, 9, -2, 0, 2], '#ffffff')
  // Mast + lamp
  fillPoly(ctx, [-1.5, -12, 1.5, -12, 1.5, -28, -1.5, -28], '#2a3038')
  ellipse(ctx, 0, -30, 4, 4, '#f0c020')
  ellipse(ctx, -1, -31, 1.5, 1.5, 'rgba(255, 250, 200, 0.85)')
  ellipse(ctx, 0, -30, 7, 7, 'rgba(255, 200, 60, 0.2)')
  // Ring highlight
  line(ctx, -8, -4, 0, -9, 'rgba(255, 255, 255, 0.35)', 1)
}

function lighthouse(ctx) {
  ellipse(ctx, 2, 20, 18, 7, 'rgba(0, 0, 0, 0.3)')
  // Rocky base
  rockFacet(ctx, [-16, 10, 0, 16, 18, 8, 6, 2, -10, 4], '#4a4e58')
  rockFacet(ctx, [-16, 10, -10, 4, 0, 0, 0, 16], '#3a3e48')
  rockFacet(ctx, [0, 16, 18, 8, 10, 0, 0, 0], '#5c606c')

  // Tower shaft — coral/white stripes, tall isometric
  const stripes = [
    ['#e8e4dc', '#f4f0e8', '#c8c4bc'],
    ['#d4503a', '#e86848', '#a83828'],
    ['#e8e4dc', '#f4f0e8', '#c8c4bc'],
    ['#d4503a', '#e86848', '#a83828'],
    ['#e8e4dc', '#f4f0e8', '#c8c4bc'],
    ['#d4503a', '#e86848', '#a83828'],
  ]
  const topY = -62
  const botY = 4
  const n = stripes.length
  for (let i = 0; i < n; i++) {
    const t0 = i / n
    const t1 = (i + 1) / n
    const y0 = botY + (topY - botY) * t0
    const y1 = botY + (topY - botY) * t1
    const w0 = 9 - t0 * 2.5
    const w1 = 9 - t1 * 2.5
    const [L, R, S] = stripes[i]
    fillPoly(ctx, [-w0, y0, 0, y0 + 4, 0, y1 + 4, -w1, y1], S)
    fillPoly(ctx, [0, y0 + 4, w0, y0, w1, y1, 0, y1 + 4], R)
    fillPoly(ctx, [-w0, y0, w0, y0, w1, y1, -w1, y1], L)
  }

  // Lantern room
  fillPoly(ctx, [-7, topY, 0, topY - 4, 7, topY, 7, topY + 8, 0, topY + 12, -7, topY + 8], '#2a3038')
  fillPoly(ctx, [0, topY - 4, 7, topY, 7, topY + 8, 0, topY + 12], '#3a4048')
  // Warm glow panes
  fillPoly(ctx, [-5, topY + 1, 0, topY - 1, 0, topY + 7, -5, topY + 5], '#ffb848')
  fillPoly(ctx, [0, topY - 1, 5, topY + 1, 5, topY + 5, 0, topY + 7], '#ffd078')
  ellipse(ctx, 0, topY + 3, 14, 10, 'rgba(255, 180, 60, 0.22)')
  ellipse(ctx, 0, topY + 3, 22, 16, 'rgba(255, 160, 40, 0.1)')
  // Cap
  fillPoly(ctx, [-8, topY, 0, topY - 10, 8, topY, 0, topY + 3], '#1a2028')
  fillPoly(ctx, [0, topY - 10, 8, topY, 0, topY + 3], '#2a3038')
  ellipse(ctx, 0, topY - 10, 1.5, 1.5, '#c04030')
}

function pineIsland(ctx) {
  ellipse(ctx, 1, 18, 16, 6, 'rgba(0, 0, 0, 0.28)')
  rockFacet(ctx, [-14, 8, 0, 14, 16, 6, 4, 0, -8, 2], '#4a5048')
  rockFacet(ctx, [-14, 8, -8, 2, 0, -2, 0, 14], '#3a4038')
  rockFacet(ctx, [0, 14, 16, 6, 8, -2, 0, -2], '#5a6058')

  // Tiny pines
  const pines = [
    [-6, -2, 14],
    [4, -4, 18],
    [10, 0, 12],
    [-2, 2, 10],
  ]
  for (const [px, py, h] of pines) {
    fillPoly(ctx, [px - 1, py, px + 1, py, px + 1, py - 3, px - 1, py - 3], '#3a2820')
    const layers = [
      [h * 0.55, '#1a5030'],
      [h * 0.75, '#226838'],
      [h, '#2a8040'],
    ]
    for (const [hh, col] of layers) {
      fillPoly(ctx, [px, py - hh, px - hh * 0.35, py - hh * 0.35, px + hh * 0.35, py - hh * 0.35], col)
      fillPoly(ctx, [px, py - hh, px + hh * 0.35, py - hh * 0.35, px + 1, py - hh * 0.5], '#3a9850')
    }
  }
}

function tugboat(ctx) {
  // Wake
  ctx.beginPath()
  ctx.moveTo(-28, 14)
  ctx.quadraticCurveTo(-10, 20, 8, 16)
  ctx.quadraticCurveTo(18, 14, 22, 10)
  ctx.strokeStyle = 'rgba(200, 230, 240, 0.55)'
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(-24, 18)
  ctx.quadraticCurveTo(-6, 24, 12, 18)
  ctx.strokeStyle = 'rgba(180, 220, 230, 0.35)'
  ctx.lineWidth = 1.5
  ctx.stroke()
  ellipse(ctx, -20, 16, 3, 1.5, 'rgba(230, 245, 250, 0.5)')
  ellipse(ctx, -12, 20, 2.5, 1.2, 'rgba(230, 245, 250, 0.4)')

  ellipse(ctx, 2, 18, 24, 7, 'rgba(0, 0, 0, 0.22)')

  // Hull — bright golden-orange, isometric angle
  const hull = [-26, 4, -8, 14, 22, 4, 26, -2, 8, -10, -22, -2]
  fillPoly(ctx, hull, '#e87820')
  fillPoly(ctx, [-8, 14, 22, 4, 26, -2, 8, 6], '#c05810')
  fillPoly(ctx, [-26, 4, -22, -2, 8, -10, -8, 14], '#f09038')
  // Gunwale highlight
  line(ctx, -22, -2, 8, -10, 'rgba(255, 220, 160, 0.7)', 1.4)
  line(ctx, 8, -10, 26, -2, 'rgba(255, 200, 120, 0.45)', 1)

  // White cabin
  fillPoly(ctx, [-6, -10, 6, -16, 14, -10, 14, -2, 2, 4, -6, -2], '#e8e4dc')
  fillPoly(ctx, [6, -16, 14, -10, 14, -2, 2, 4], '#f8f4ec')
  fillPoly(ctx, [-6, -10, -6, -2, 2, 4, 6, -16], '#c8c4bc')
  // Cabin roof
  fillPoly(ctx, [-7, -10, 6, -17, 15, -10, 6, -8], '#d8d4cc')
  fillPoly(ctx, [6, -17, 15, -10, 6, -8], '#f0ece4')

  // Dark windows
  fillPoly(ctx, [-2, -8, 2, -10, 2, -5, -2, -3], '#1a2830')
  fillPoly(ctx, [4, -11, 8, -9, 8, -5, 4, -6], '#1a2830')
  fillPoly(ctx, [9, -9, 12, -7, 12, -4, 9, -5], '#152028')
  ellipse(ctx, 0, -6.5, 0.8, 0.8, 'rgba(140, 200, 220, 0.35)')
  ellipse(ctx, 6, -8, 0.7, 0.7, 'rgba(140, 200, 220, 0.3)')

  // Chimney
  fillPoly(ctx, [0, -16, 4, -18, 6, -16, 6, -24, 2, -26, 0, -24], '#3a4048')
  fillPoly(ctx, [4, -18, 6, -16, 6, -24, 2, -26], '#5a6068')
  fillPoly(ctx, [0, -24, 2, -26, 6, -24, 4, -22], '#2a3038')
  // Smoke puff
  ellipse(ctx, 5, -30, 4, 3, 'rgba(180, 190, 200, 0.35)')
  ellipse(ctx, 9, -34, 3, 2.5, 'rgba(180, 190, 200, 0.22)')

  // Bow accent
  fillPoly(ctx, [18, -6, 26, -2, 22, 2, 14, -2], '#f0a040')
  line(ctx, 20, -5, 24, -1, 'rgba(255, 240, 200, 0.5)', 1)
}

function pathPip(ctx) {
  ellipse(ctx, 0, 4, 7, 3, 'rgba(0, 0, 0, 0.25)')
  fillPoly(ctx, [0, -8, 8, -2, 0, 4, -8, -2], '#e8d4a8')
  fillPoly(ctx, [0, -8, 8, -2, 0, -2], '#f5e8c8')
  fillPoly(ctx, [0, -2, 8, -2, 0, 4], '#c8b078')
  fillPoly(ctx, [0, -8, -8, -2, 0, -2], '#dcc898')
  strokePoly(ctx, [0, -8, 8, -2, 0, 4, -8, -2], '#2a2418', 1.4)
  ellipse(ctx, -1, -4, 1.5, 0.8, 'rgba(255, 255, 240, 0.45)')
}

function destRing(ctx) {
  const segs = 8
  for (let i = 0; i < segs; i++) {
    if (i % 2 === 1) continue
    const a0 = (i / segs) * Math.PI * 2 - Math.PI / 2
    const a1 = ((i + 1) / segs) * Math.PI * 2 - Math.PI / 2
    const outer = 16
    const inner = 11
    const sq = (a, r) => {
      // Isometric diamond squash
      const x = Math.cos(a) * r
      const y = Math.sin(a) * r * 0.55
      return [x, y - 4]
    }
    const [x0, y0] = sq(a0, outer)
    const [x1, y1] = sq(a1, outer)
    const [x2, y2] = sq(a1, inner)
    const [x3, y3] = sq(a0, inner)
    const bright = i % 4 === 0
    fillPoly(ctx, [x0, y0, x1, y1, x2, y2, x3, y3], bright ? '#f0c020' : '#d4a010')
    strokePoly(ctx, [x0, y0, x1, y1, x2, y2, x3, y3], '#8a6808', 0.7)
  }
  // Crosshair
  line(ctx, 0, -10, 0, 2, '#f0d040', 1.2)
  line(ctx, -6, -4, 6, -4, '#f0d040', 1.2)
  ellipse(ctx, 0, -4, 2, 2, 'rgba(255, 220, 80, 0.5)')
  strokePoly(ctx, [0, -18, 14, -4, 0, 10, -14, -4], 'rgba(240, 200, 40, 0.35)', 1)
}

function foamParticle(ctx, kind) {
  const specs = [
    { r: 5, c: 'rgba(230, 245, 250, 0.9)', s: 3 },
    { r: 7, c: 'rgba(200, 230, 240, 0.85)', s: 4 },
    { r: 4, c: 'rgba(255, 255, 255, 0.8)', s: 2 },
  ]
  const { r, c, s } = specs[kind]
  ellipse(ctx, 0, 0, r, r * 0.7, c)
  ellipse(ctx, -s * 0.6, -s * 0.4, s, s * 0.7, 'rgba(255, 255, 255, 0.7)')
  if (kind === 1) {
    ellipse(ctx, 4, 2, 3, 2, 'rgba(210, 235, 245, 0.6)')
    ellipse(ctx, -5, 3, 2.5, 1.8, 'rgba(220, 240, 250, 0.5)')
  }
  if (kind === 0) {
    ellipse(ctx, 3, 1, 2, 1.5, 'rgba(255, 255, 255, 0.45)')
  }
}

function withFrame(ctx, i, draw) {
  const col = i % 8
  const row = (i / 8) | 0
  const ox = col * CW
  const oy = row * CH
  ctx.save()
  ctx.beginPath()
  ctx.rect(ox, oy, CW, CH)
  ctx.clip()
  ctx.translate(ox + AX, oy + AY)
  draw(ctx)
  ctx.restore()
}

export function atlas() {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  ctx.clearRect(0, 0, W, H)

  const drawers = {
    0: (c) => seaTile(c, 0),
    1: (c) => seaTile(c, 1),
    2: (c) => seaTile(c, 2),
    3: roughSea,
    4: rockyIslet,
    5: buoy,
    6: lighthouse,
    7: pineIsland,
    8: tugboat,
    9: pathPip,
    10: destRing,
    16: (c) => foamParticle(c, 0),
    17: (c) => foamParticle(c, 1),
    18: (c) => foamParticle(c, 2),
  }

  for (const [id, draw] of Object.entries(drawers)) {
    withFrame(ctx, Number(id), draw)
  }

  return canvas
}
