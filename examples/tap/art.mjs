// Procedural 48×48 orange spacecraft atlas (nearest, opaque pixels).
export const SHIP = 48
export const NAVY = '#0b1428'

const PAL = [
  null,
  '#ff8a1f', // hull
  '#e05a00', // shade
  '#ffd08a', // rim
  '#5ce8ff', // glass
  '#1a2840', // canopy edge
  '#ffef66', // thruster
]

function px(ctx, x, y, c) {
  if (!c) return
  ctx.fillStyle = c
  ctx.fillRect(x, y, 1, 1)
}

/** Paint a side-view craft centered in a 48×48 buffer. */
export function paintShip(ctx) {
  ctx.clearRect(0, 0, SHIP, SHIP)
  const hull = [
    [10, 22, 28, 6, 1],
    [12, 20, 24, 2, 1],
    [14, 18, 18, 2, 1],
    [16, 16, 12, 2, 3],
    [18, 28, 16, 2, 2],
    [20, 30, 10, 2, 2],
  ]
  for (const [x, y, w, h, i] of hull) {
    ctx.fillStyle = PAL[i]
    ctx.fillRect(x, y, w, h)
  }
  // Nose
  ctx.fillStyle = PAL[3]
  ctx.fillRect(36, 22, 4, 4)
  ctx.fillStyle = PAL[1]
  ctx.fillRect(40, 23, 3, 2)
  ctx.fillStyle = PAL[2]
  ctx.fillRect(43, 23, 2, 2)
  // Cockpit
  ctx.fillStyle = PAL[5]
  ctx.fillRect(26, 19, 8, 4)
  ctx.fillStyle = PAL[4]
  ctx.fillRect(27, 20, 6, 2)
  ctx.fillStyle = '#b8f7ff'
  ctx.fillRect(28, 20, 2, 1)
  // Dorsal fin
  ctx.fillStyle = PAL[2]
  ctx.fillRect(22, 12, 3, 6)
  ctx.fillStyle = PAL[1]
  ctx.fillRect(23, 10, 2, 3)
  // Ventral fin
  ctx.fillStyle = PAL[2]
  ctx.fillRect(22, 32, 3, 5)
  ctx.fillStyle = PAL[1]
  ctx.fillRect(23, 36, 2, 2)
  // Wing
  ctx.fillStyle = PAL[1]
  ctx.fillRect(14, 24, 10, 3)
  ctx.fillStyle = PAL[2]
  ctx.fillRect(12, 25, 4, 2)
  ctx.fillStyle = PAL[3]
  ctx.fillRect(18, 24, 4, 1)
  // Engine bell
  ctx.fillStyle = PAL[5]
  ctx.fillRect(6, 21, 4, 6)
  ctx.fillStyle = PAL[2]
  ctx.fillRect(4, 22, 2, 4)
  // Exhaust glow
  ctx.fillStyle = PAL[6]
  ctx.fillRect(2, 23, 2, 2)
  ctx.fillStyle = '#fff6c0'
  ctx.fillRect(1, 23, 1, 2)
  ctx.fillStyle = '#ff9a3c'
  ctx.fillRect(0, 24, 1, 1)
  // Panel lines
  ctx.fillStyle = PAL[2]
  ctx.fillRect(16, 23, 1, 3)
  ctx.fillRect(30, 23, 1, 3)
  // Antenna
  ctx.fillStyle = PAL[3]
  ctx.fillRect(31, 14, 1, 5)
  px(ctx, 31, 13, PAL[6])
}

export function createShipAtlas(doc = globalThis.document) {
  const canvas = doc.createElement('canvas')
  canvas.width = SHIP
  canvas.height = SHIP
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Canvas 2D unavailable')
  ctx.imageSmoothingEnabled = false
  paintShip(ctx)
  return canvas
}
