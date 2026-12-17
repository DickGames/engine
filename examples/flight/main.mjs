import {createCommands} from '../../web/2d/commands.mjs'
import {createCanvas} from '../../web/2d/canvas.mjs'
import {createTap} from '../../web/2d/tap.mjs'
import {createLoop} from '../../web/2d/loop.mjs'
import {
  createModel,
  WIDTH,
  HEIGHT,
  STEP_MS,
  THEMES,
} from './model.mjs'

const ATLAS = 64
const TILE = {
  plane: {u: 0, v: 0, uw: 16 / ATLAS, vh: 12 / ATLAS, w: 16, h: 12},
  pillar: {u: 16 / ATLAS, v: 0, uw: 16 / ATLAS, vh: 16 / ATLAS, w: 18, h: 16},
  cloud: {u: 32 / ATLAS, v: 0, uw: 24 / ATLAS, vh: 12 / ATLAS, w: 32, h: 14},
  sun: {u: 56 / ATLAS, v: 0, uw: 8 / ATLAS, vh: 8 / ATLAS, w: 20, h: 20},
  hill: {u: 0, v: 16 / ATLAS, uw: 48 / ATLAS, vh: 24 / ATLAS, w: 72, h: 36},
  ground: {u: 0, v: 40 / ATLAS, uw: 16 / ATLAS, vh: 8 / ATLAS, w: 16, h: 12},
  bird: {u: 48 / ATLAS, v: 16 / ATLAS, uw: 12 / ATLAS, vh: 8 / ATLAS, w: 12, h: 8},
}

const PALETTES = {
  sunset: {
    sky: 'linear-gradient(#1b0b2e 0%, #c23b5a 42%, #ff8a3d 72%, #ffd27a 100%)',
    plane: ['#ffe7b0', '#ff9a3c', '#e05a00', '#5ce8ff', '#1a2840'],
    pillar: ['#4a2340', '#2a1428', '#7a4060'],
    cloud: ['#ffd6c8', '#ffb8a0'],
    sun: ['#fff1a8', '#ffb347'],
    hill: ['#3a1848', '#5a2860'],
    ground: ['#2a1230', '#4a2840'],
    bird: ['#2a2038', '#ff8a9a'],
  },
  night: {
    sky: 'linear-gradient(#050816 0%, #121a3a 55%, #1c2a4a 100%)',
    plane: ['#d8e6ff', '#7aa2ff', '#3a5a9a', '#9ef0ff', '#0a1220'],
    pillar: ['#1a2438', '#0e1420', '#3a4a68'],
    cloud: ['#3a4560', '#2a3348'],
    sun: ['#e8f0ff', '#a8c0ff'],
    hill: ['#0c1424', '#162038'],
    ground: ['#0a1018', '#141c28'],
    bird: ['#c8d8ff', '#8090b0'],
  },
}

function px(ctx, x, y, c) {
  if (!c) return
  ctx.fillStyle = c
  ctx.fillRect(x, y, 1, 1)
}

function paintAtlas(theme, doc = globalThis.document) {
  const pal = PALETTES[theme] || PALETTES.sunset
  const canvas = doc.createElement('canvas')
  canvas.width = ATLAS
  canvas.height = ATLAS
  const ctx = canvas.getContext('2d')
  if (!ctx) throw Error('Canvas 2D unavailable')
  ctx.imageSmoothingEnabled = false
  ctx.clearRect(0, 0, ATLAS, ATLAS)

  // Plane 16×12 — ink outline first, body on top
  const [hull, shade, rim, glass, ink] = pal.plane
  ctx.fillStyle = ink
  ctx.fillRect(0, 3, 5, 6)
  ctx.fillRect(3, 3, 12, 6)
  ctx.fillRect(12, 4, 4, 4)
  ctx.fillRect(7, 2, 6, 3)
  ctx.fillRect(4, 1, 4, 3)
  ctx.fillRect(5, 7, 7, 4)
  ctx.fillStyle = shade
  ctx.fillRect(1, 4, 3, 4)
  ctx.fillStyle = hull
  ctx.fillRect(4, 4, 9, 4)
  ctx.fillStyle = rim
  ctx.fillRect(13, 5, 2, 2)
  px(ctx, 0, 5, rim)
  px(ctx, 0, 6, rim)
  ctx.fillStyle = glass
  ctx.fillRect(9, 3, 3, 2)
  ctx.fillStyle = shade
  ctx.fillRect(6, 8, 5, 2)
  ctx.fillRect(5, 2, 2, 2)
  px(ctx, 8, 3, ink)
  px(ctx, 11, 3, ink)

  // Pillar tile 16×16 @ (16,0)
  const [p0, p1, p2] = pal.pillar
  ctx.fillStyle = p0
  ctx.fillRect(16, 0, 16, 16)
  ctx.fillStyle = p1
  ctx.fillRect(16, 0, 3, 16)
  ctx.fillRect(29, 0, 3, 16)
  ctx.fillStyle = p2
  for (let y = 2; y < 16; y += 4) ctx.fillRect(20, y, 8, 1)

  // Cloud 24×12 @ (32,0)
  const [c0, c1] = pal.cloud
  ctx.fillStyle = c0
  ctx.fillRect(36, 4, 14, 5)
  ctx.fillRect(34, 6, 18, 4)
  ctx.fillStyle = c1
  ctx.fillRect(38, 3, 6, 2)
  ctx.fillRect(44, 5, 5, 2)

  // Sun/moon 8×8 @ (56,0)
  const [s0, s1] = pal.sun
  ctx.fillStyle = s0
  ctx.fillRect(57, 1, 6, 6)
  ctx.fillStyle = s1
  ctx.fillRect(58, 2, 4, 4)
  px(ctx, 59, 3, s0)

  // Hills 48×24 @ (0,16) — strictly [0,48)×[16,40), tileable edges
  const [h0, h1] = pal.hill
  for (let x = 0; x < 48; x++) {
    const t = (x / 48) * Math.PI * 2
    const rise =
      5.2 * Math.sin(t) +
      3.1 * Math.sin(t * 2 + 0.7) +
      1.7 * Math.sin(t * 3 - 0.5) +
      1.1 * Math.sin(t * 5 + 1.2)
    let y = (30.5 - rise) | 0
    if (y < 16) y = 16
    if (y > 38) y = 38
    ctx.fillStyle = h0
    ctx.fillRect(x, y, 1, 40 - y)
    ctx.fillStyle = h1
    ctx.fillRect(x, y, 1, Math.min(2, 40 - y))
    const ledge = y + 6
    if (ledge < 39 && ((x * 3 + 5) % 11) < 4) {
      ctx.fillStyle = h1
      ctx.fillRect(x, ledge, 1, 1)
    }
  }

  // Ground 16×8 @ (0,40)
  const [g0, g1] = pal.ground
  ctx.fillStyle = g0
  ctx.fillRect(0, 40, 16, 8)
  ctx.fillStyle = g1
  ctx.fillRect(0, 40, 16, 2)
  for (let x = 1; x < 16; x += 3) ctx.fillRect(x, 43, 1, 3)

  // Distant bird 12×8 @ (48,16)
  const [b0, b1] = pal.bird
  ctx.fillStyle = b0
  ctx.fillRect(50, 19, 6, 2)
  ctx.fillStyle = b1
  ctx.fillRect(49, 18, 3, 1)
  ctx.fillRect(54, 18, 3, 1)

  return canvas
}

function wrap(n, m) {
  return ((n % m) + m) % m
}

function sprite(cmds, tile, x, y, opacity = 1, h = tile.h) {
  cmds.sprite(x, y, tile.w, h, tile.u, tile.v, tile.uw, tile.vh, opacity)
}

function caption(ctx, text, x, y, align = 'left', font = '10px monospace') {
  ctx.font = font
  ctx.textAlign = align
  ctx.textBaseline = 'top'
  const w = ctx.measureText(text).width
  const size = font.includes('14px') ? 14 : font.includes('12px') ? 12 : 10
  let left = x
  if (align === 'center') left = x - w / 2
  else if (align === 'right') left = x - w
  ctx.fillStyle = 'rgba(8,6,18,0.82)'
  ctx.fillRect(left - 4, y - 3, w + 8, size + 6)
  ctx.fillStyle = '#fff6e8'
  ctx.fillText(text, x, y)
}

function start(canvas = globalThis.document?.getElementById('game')) {
  if (!canvas || typeof canvas.getContext !== 'function')
    throw Error('Expected #game canvas')

  canvas.width = WIDTH
  canvas.height = HEIGHT
  const model = createModel({seed: 42, theme: 'sunset'})
  let theme = 'sunset'
  let atlas = paintAtlas(theme)
  let renderer = createCanvas(canvas, atlas)
  const commands = createCommands(256)
  let disposed = false
  let raf = 0
  let pendingFlap = false
  let prev = {plane: {y: 80}, obstacles: []}

  function applyTheme(name) {
    theme = THEMES.includes(name) ? name : 'sunset'
    model.setTheme(theme)
    atlas = paintAtlas(theme)
    renderer.dispose()
    renderer = createCanvas(canvas, atlas)
    canvas.style.background = (PALETTES[theme] || PALETTES.sunset).sky
  }

  applyTheme('sunset')

  function queueFlap() {
    if (disposed) return
    if (model.state().lost) {
      model.restart({seed: 42, theme})
      prev = model.state()
      return
    }
    pendingFlap = true
  }

  const loop = createLoop({
    mode: 'fixed',
    stepMs: STEP_MS,
    maxCatchup: 5,
    update() {
      if (model.state().lost) {
        pendingFlap = false
        return
      }
      prev = model.state()
      if (pendingFlap) {
        model.flap()
        pendingFlap = false
      }
      model.step()
    },
    draw(alpha) {
      if (disposed) return
      const cur = model.state()
      const moving = !cur.lost && cur.tick > 0
      const a = moving ? (alpha < 0 ? 0 : alpha > 1 ? 1 : alpha) : 0
      const py = prev.plane.y + (cur.plane.y - prev.plane.y) * a
      const scroll = (cur.tick + a) * 2
      commands.reset()

      // Parallax sun / moon
      sprite(commands, TILE.sun, 250, theme === 'night' ? 18 : 22, 0.95)

      // Layered hills — full-width seamless strip seated on ground
      const groundY = HEIGHT - 12
      const farX = -wrap(scroll * 0.18, 72)
      for (let i = 0; i < 6; i++)
        sprite(commands, TILE.hill, farX + i * 72, groundY - 44, 0.45)
      const midX = -wrap(scroll * 0.26, 72)
      for (let i = 0; i < 6; i++)
        sprite(commands, TILE.hill, midX + i * 72 + 36, groundY - 38, 0.65)
      const nearX = -wrap(scroll * 0.34, 72)
      for (let i = 0; i < 6; i++)
        sprite(commands, TILE.hill, nearX + i * 72, groundY - 36, 0.92)

      // Clouds
      for (let i = 0; i < 4; i++) {
        const span = WIDTH + 40
        const cx = wrap(i * 97 - scroll * (0.4 + i * 0.08), span) - 20
        sprite(commands, TILE.cloud, cx, 18 + i * 14, 0.55 + i * 0.08)
      }

      // Distant birds
      for (let i = 0; i < 3; i++) {
        const span = WIDTH + 30
        const bx = wrap(i * 110 - scroll * 0.55, span) - 10
        sprite(commands, TILE.bird, bx, 40 + i * 18, 0.7)
      }

      // Obstacles (interpolate x)
      const prevByKey = new Map(
        prev.obstacles.map(o => [`${o.gapY}:${o.gapH}`, o]),
      )
      for (const o of cur.obstacles) {
        const p = prevByKey.get(`${o.gapY}:${o.gapH}`)
        const ox = p ? p.x + (o.x - p.x) * a : o.x
        for (let y = 0; y < o.gapY; y += 16)
          sprite(commands, TILE.pillar, ox, y, 1, Math.min(16, o.gapY - y))
        const bot = o.gapY + o.gapH
        for (let y = bot; y < HEIGHT - 12; y += 16)
          sprite(
            commands,
            TILE.pillar,
            ox,
            y,
            1,
            Math.min(16, HEIGHT - 12 - y),
          )
      }

      // Ground strip
      const gx = -wrap(scroll, 16)
      for (let x = gx - 16; x < WIDTH + 16; x += 16)
        sprite(commands, TILE.ground, x, HEIGHT - 12)

      // Plane
      sprite(commands, TILE.plane, cur.plane.x, py - 1)

      renderer.draw(commands)

      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.imageSmoothingEnabled = false
      caption(ctx, `SCORE ${cur.score}`, 8, 6, 'left', 'bold 12px monospace')
      caption(ctx, theme.toUpperCase(), WIDTH - 8, 8, 'right', '10px monospace')
      if (cur.lost) {
        caption(
          ctx,
          'CRASHED · TAP TO RETRY',
          WIDTH / 2,
          HEIGHT / 2 - 8,
          'center',
          'bold 14px monospace',
        )
      } else if (cur.tick === 0) {
        caption(
          ctx,
          'TAP / SPACE TO FLAP',
          WIDTH / 2,
          HEIGHT - 28,
          'center',
          '10px monospace',
        )
      }
    },
  })

  const pointer = createTap(canvas, () => queueFlap())

  function onKey(e) {
    if (disposed) return
    if (e.code === 'Space') {
      e.preventDefault()
      queueFlap()
    } else if (e.code === 'KeyR') {
      model.restart({seed: 42, theme})
      prev = model.state()
    } else if (e.code === 'KeyT') {
      applyTheme(theme === 'sunset' ? 'night' : 'sunset')
    }
  }

  const view = canvas.ownerDocument?.defaultView ?? globalThis
  view.addEventListener?.('keydown', onKey)

  function frame(now) {
    if (disposed) return
    raf = view.requestAnimationFrame?.(frame) ?? 0
    loop.tick(now)
  }
  raf = view.requestAnimationFrame?.(frame) ?? 0
  prev = model.state()

  return {
    state() {
      return model.state()
    },
    restart() {
      if (disposed) return
      model.restart({seed: 42, theme})
      prev = model.state()
      pendingFlap = false
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (raf && view.cancelAnimationFrame) view.cancelAnimationFrame(raf)
      raf = 0
      view.removeEventListener?.('keydown', onKey)
      pointer.dispose()
      loop.dispose()
      renderer.dispose()
    },
  }
}

const game = start()
globalThis.game = game
export {start, createModel, paintAtlas, THEMES}
