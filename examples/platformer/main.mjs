import {createLoop} from '../../web/2d/loop.mjs'
import {createViewport, createInput} from '../../web/2d/input.mjs'
import {
  createModel,
  WIDTH,
  HEIGHT,
  STEP_MS,
  LEVEL_BODIES,
} from './model.mjs'

const LAYER_SOLID = 1
const LAYER_ONEWAY = 2
const LAYER_HAZARD = 4
const LAYER_GOAL = 8

/** Bottom strip reserved for touch pads — below the whole 320×180 level. */
const UI_H = 40
const VIEW_W = WIDTH
const VIEW_H = HEIGHT + UI_H
const HELP_TICKS = 240

const PAL = {
  skyTop: '#1a2838',
  skyMid: '#3d5a6c',
  skyLow: '#7aa8b8',
  hillFar: '#2a3c48',
  hillNear: '#354e58',
  solid: '#3a4a38',
  solidHi: '#5a7050',
  solidLo: '#2a3528',
  thin: '#6a8a58',
  thinHi: '#8ab868',
  hazard: '#c03030',
  hazardHi: '#ff6060',
  goal: '#e8c040',
  goalHi: '#ffe890',
  goalPole: '#6a5840',
  player: '#5080d0',
  playerHi: '#90c0ff',
  playerLo: '#284878',
  skin: '#e8c8a0',
  ink: '#0a1018',
  ui: 'rgba(12, 18, 28, 0.88)',
  uiBar: '#121820',
  uiEdge: '#2a3848',
}

function drawScenery(ctx) {
  const g = ctx.createLinearGradient(0, 0, 0, HEIGHT)
  g.addColorStop(0, PAL.skyTop)
  g.addColorStop(0.45, PAL.skyMid)
  g.addColorStop(1, PAL.skyLow)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, WIDTH, HEIGHT)

  ctx.fillStyle = PAL.hillFar
  ctx.beginPath()
  ctx.moveTo(0, 110)
  ctx.lineTo(40, 78)
  ctx.lineTo(90, 102)
  ctx.lineTo(140, 70)
  ctx.lineTo(200, 96)
  ctx.lineTo(260, 64)
  ctx.lineTo(320, 88)
  ctx.lineTo(320, HEIGHT)
  ctx.lineTo(0, HEIGHT)
  ctx.fill()

  ctx.fillStyle = PAL.hillNear
  ctx.beginPath()
  ctx.moveTo(0, 140)
  ctx.lineTo(50, 118)
  ctx.lineTo(110, 136)
  ctx.lineTo(170, 112)
  ctx.lineTo(230, 130)
  ctx.lineTo(290, 108)
  ctx.lineTo(320, 122)
  ctx.lineTo(320, HEIGHT)
  ctx.lineTo(0, HEIGHT)
  ctx.fill()
}

function drawLevel(ctx) {
  for (const b of LEVEL_BODIES) {
    if (b.sensor && (b.layers & LAYER_HAZARD)) {
      ctx.fillStyle = 'rgba(0,0,0,0.28)'
      ctx.fillRect(b.x + 1, b.y + b.h - 1, b.w, 2)
      ctx.fillStyle = PAL.hazard
      const baseY = b.y + b.h
      for (let x = b.x; x < b.x + b.w; x += 6) {
        ctx.beginPath()
        ctx.moveTo(x, baseY)
        ctx.lineTo(x + 3, b.y)
        ctx.lineTo(x + 6, baseY)
        ctx.fill()
      }
      ctx.fillStyle = PAL.hazardHi
      for (let x = b.x + 2; x < b.x + b.w; x += 6) {
        ctx.fillRect(x, b.y + 2, 1, 2)
      }
      continue
    }
    if (b.sensor && (b.layers & LAYER_GOAL)) {
      const px = b.x + 14
      ctx.fillStyle = 'rgba(0,0,0,0.3)'
      ctx.fillRect(px + 2, b.y + b.h - 2, 6, 2)
      ctx.fillStyle = PAL.goalPole
      ctx.fillRect(px, b.y, 3, b.h)
      ctx.fillStyle = PAL.ink
      ctx.fillRect(px + 1, b.y, 1, b.h)
      ctx.fillStyle = PAL.goal
      ctx.fillRect(b.x, b.y + 3, 14, 9)
      ctx.fillStyle = PAL.goalHi
      ctx.fillRect(b.x + 1, b.y + 4, 5, 3)
      ctx.fillStyle = PAL.ink
      ctx.fillRect(b.x + 10, b.y + 6, 2, 2)
      continue
    }
    const thin = b.oneWay
    ctx.fillStyle = 'rgba(0,0,0,0.25)'
    ctx.fillRect(b.x + 1, b.y + b.h, b.w - 1, thin ? 2 : 3)
    ctx.fillStyle = thin ? PAL.thin : PAL.solid
    ctx.fillRect(b.x, b.y, b.w, b.h)
    ctx.fillStyle = thin ? PAL.thinHi : PAL.solidHi
    ctx.fillRect(b.x, b.y, b.w, thin ? 1 : 2)
    if (!thin) {
      ctx.fillStyle = PAL.solidLo
      ctx.fillRect(b.x, b.y + b.h - 1, b.w, 1)
    }
  }
}

function drawPlayer(ctx, x, y, w, h, grounded) {
  ctx.fillStyle = 'rgba(0,0,0,0.3)'
  ctx.fillRect(x + 1, y + h, w - 1, 2)
  ctx.fillStyle = PAL.ink
  ctx.fillRect(x - 1, y - 1, w + 2, h + 2)
  ctx.fillStyle = PAL.player
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = PAL.playerHi
  ctx.fillRect(x + 1, y + 1, w - 2, 3)
  ctx.fillStyle = PAL.playerLo
  ctx.fillRect(x + 1, y + h - 3, w - 2, 2)
  ctx.fillStyle = PAL.skin
  ctx.fillRect(x + 2, y + 4, 3, 3)
  ctx.fillStyle = PAL.ink
  ctx.fillRect(x + 4, y + 5, 1, 1)
  if (!grounded) {
    ctx.fillStyle = '#304060'
    ctx.fillRect(x + 2, y + h - 2, w - 4, 2)
  }
}

function drawTouchPad(ctx, pad, label, active) {
  ctx.fillStyle = active ? 'rgba(255,255,255,0.28)' : PAL.ui
  ctx.strokeStyle = 'rgba(255,255,255,0.4)'
  ctx.lineWidth = 1
  const {x, y, w, h} = pad
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, 6)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = '#e8f0ff'
  ctx.font = 'bold 11px monospace'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + w / 2, y + h / 2)
}

function start(canvas = globalThis.document?.getElementById('game')) {
  if (!canvas || typeof canvas.getContext !== 'function')
    throw Error('Expected #game canvas')

  const model = createModel({seed: 7})
  let disposed = false
  let userPaused = false
  let prev = model.state()
  let touchLeft = false
  let touchRight = false
  let touchJump = false
  let jumpEdge = false

  const viewport = createViewport({width: VIEW_W, height: VIEW_H, dpr: 1})
  canvas.width = viewport.bufferWidth
  canvas.height = viewport.bufferHeight
  canvas.style.display = 'block'
  canvas.style.width = `min(100%, calc(100dvh * ${VIEW_W} / ${VIEW_H}))`
  canvas.style.maxWidth = '960px'
  canvas.style.height = 'auto'
  canvas.style.aspectRatio = `${VIEW_W} / ${VIEW_H}`
  canvas.style.margin = '0 auto'
  canvas.style.imageRendering = 'pixelated'
  canvas.style.touchAction = 'none'
  canvas.style.background = PAL.uiBar

  // Pads live only in the strip under the level (never over playfield).
  const pads = {
    left: {x: 8, y: HEIGHT + 6, w: 44, h: 28},
    right: {x: 56, y: HEIGHT + 6, w: 44, h: 28},
    jump: {x: WIDTH - 52, y: HEIGHT + 6, w: 44, h: 28},
    pause: {x: WIDTH / 2 - 16, y: HEIGHT + 6, w: 32, h: 28},
  }

  function hitPad(x, y, pad) {
    return x >= pad.x && x < pad.x + pad.w && y >= pad.y && y < pad.y + pad.h
  }

  function syncTouchAxes() {
    touchLeft = false
    touchRight = false
    for (const p of input.pointers?.pointers ?? []) {
      if (hitPad(p.x, p.y, pads.left)) touchLeft = true
      if (hitPad(p.x, p.y, pads.right)) touchRight = true
    }
  }

  function syncCanvasBuffer() {
    const dpr = globalThis.devicePixelRatio > 1 ? 2 : 1
    viewport.setVirtual(VIEW_W, VIEW_H)
    const rect = canvas.getBoundingClientRect?.()
    const cssW = rect?.width || VIEW_W
    const cssH = rect?.height || (cssW * VIEW_H) / VIEW_W
    viewport.resize(cssW, cssH, dpr)
    const bw = viewport.bufferWidth
    const bh = viewport.bufferHeight
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw
      canvas.height = bh
    }
  }

  syncCanvasBuffer()
  const ro =
    globalThis.ResizeObserver &&
    new globalThis.ResizeObserver(() => {
      if (!disposed) syncCanvasBuffer()
    })
  ro?.observe(canvas)

  function paint(alpha) {
    if (disposed) return
    syncCanvasBuffer()
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const cur = model.state()
    const a = alpha < 0 ? 0 : alpha > 1 ? 1 : alpha
    const px = prev.player.x + (cur.player.x - prev.player.x) * a
    const py = prev.player.y + (cur.player.y - prev.player.y) * a

    ctx.setTransform(
      viewport.bufferWidth / VIEW_W,
      0,
      0,
      viewport.bufferHeight / VIEW_H,
      0,
      0,
    )
    ctx.imageSmoothingEnabled = false
    ctx.clearRect(0, 0, VIEW_W, VIEW_H)

    drawScenery(ctx)
    drawLevel(ctx)
    drawPlayer(ctx, px, py, cur.player.w, cur.player.h, cur.player.grounded)

    ctx.fillStyle = PAL.uiBar
    ctx.fillRect(0, HEIGHT, VIEW_W, UI_H)
    ctx.fillStyle = PAL.uiEdge
    ctx.fillRect(0, HEIGHT, VIEW_W, 1)

    drawTouchPad(ctx, pads.left, '◀', touchLeft)
    drawTouchPad(ctx, pads.right, '▶', touchRight)
    drawTouchPad(ctx, pads.jump, '▲', touchJump)
    drawTouchPad(ctx, pads.pause, userPaused ? '▶' : 'Ⅱ', userPaused)

    ctx.fillStyle = '#e8f0ff'
    ctx.font = '10px monospace'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.fillText(`T${cur.tick}`, 6, 6)

    if (cur.won) {
      ctx.font = 'bold 12px monospace'
      ctx.textAlign = 'center'
      ctx.fillStyle = PAL.goalHi
      ctx.fillText('GOAL! R / TAP JUMP TO RESTART', WIDTH / 2, 48)
    } else if (cur.lost) {
      ctx.font = 'bold 12px monospace'
      ctx.textAlign = 'center'
      ctx.fillStyle = PAL.hazardHi
      ctx.fillText('OUCH — R / TAP JUMP TO RESTART', WIDTH / 2, 48)
    } else if (userPaused) {
      ctx.fillStyle = 'rgba(10,16,24,0.45)'
      ctx.fillRect(0, 0, WIDTH, HEIGHT)
      ctx.font = 'bold 14px monospace'
      ctx.textAlign = 'center'
      ctx.fillStyle = '#e8f0ff'
      ctx.fillText('PAUSED', WIDTH / 2, HEIGHT / 2 - 8)
      ctx.font = '10px monospace'
      ctx.fillStyle = 'rgba(232,240,255,0.85)'
      ctx.fillText('P / PAD TO RESUME', WIDTH / 2, HEIGHT / 2 + 8)
    } else if (cur.tick < HELP_TICKS) {
      ctx.textAlign = 'center'
      ctx.fillStyle = 'rgba(12,18,28,0.55)'
      ctx.fillRect(WIDTH / 2 - 110, 18, 220, 16)
      ctx.fillStyle = 'rgba(232,240,255,0.95)'
      ctx.fillText('ARROWS / PAD · SPACE JUMP · P PAUSE', WIDTH / 2, 22)
    }
  }

  const loop = createLoop({
    mode: 'fixed',
    stepMs: STEP_MS,
    maxCatchup: 5,
    update() {
      // Gate sim only — do not loop.pause('user') or draw never runs (see loop.mjs).
      if (userPaused) return
      const s = model.state()
      if (s.won || s.lost) return
      const left = touchLeft || input.actions.down('left') > 0
      const right = touchRight || input.actions.down('right') > 0
      const jump = touchJump || jumpEdge
      prev = s
      model.step({left, right, jump})
      touchJump = false
      jumpEdge = false
    },
    draw: paint,
  })

  let input
  input = createInput(canvas, {
    viewport,
    bindings: {
      left: {keyboard: ['ArrowLeft', 'KeyA']},
      right: {keyboard: ['ArrowRight', 'KeyD']},
      jump: {keyboard: ['Space', 'ArrowUp', 'KeyW']},
      pause: {keyboard: ['KeyP', 'Escape']},
      restart: {keyboard: ['KeyR']},
    },
    onDown: info => {
      if (!info.inside) return
      if (hitPad(info.x, info.y, pads.left)) touchLeft = true
      if (hitPad(info.x, info.y, pads.right)) touchRight = true
      if (hitPad(info.x, info.y, pads.jump)) {
        touchJump = true
        const s = model.state()
        if (s.won || s.lost) doRestart()
      }
      if (hitPad(info.x, info.y, pads.pause)) togglePause()
    },
    onUp: syncTouchAxes,
    onCancel: syncTouchAxes,
    onMove: syncTouchAxes,
    active: () => !disposed,
  })

  function togglePause() {
    jumpEdge = touchJump = false
    userPaused = !userPaused
  }

  function doRestart() {
    model.restart({seed: 7})
    prev = model.state()
    touchLeft = touchRight = touchJump = false
    jumpEdge = false
    userPaused = false
  }

  const view = canvas.ownerDocument?.defaultView ?? globalThis
  let raf = 0
  function frame(now) {
    if (disposed) return
    const padsList = view.navigator?.getGamepads?.() ?? []
    input.actions.poll(padsList)
    // pressed() consumes edges — sample once for pause/restart and gameplay jump.
    const edges = input.actions.pressed()
    if (input.pointers.size === 0) touchLeft = touchRight = false
    if (!userPaused && edges.includes('jump')) jumpEdge = true
    for (const name of edges) {
      if (name === 'pause') togglePause()
      if (name === 'restart') doRestart()
      if (name === 'jump') {
        const s = model.state()
        if (s.won || s.lost) {
          doRestart()
          jumpEdge = false
        }
      }
    }
    raf = view.requestAnimationFrame?.(frame) ?? 0
    // loop.paused (hidden/blur) skips tick+draw; still paint so user pause stays visible
    // when only userPaused (we do not call loop.pause for that).
    if (loop.paused) paint(1)
    else loop.tick(now)
  }
  raf = view.requestAnimationFrame?.(frame) ?? 0
  prev = model.state()

  return {
    state() {
      return model.state()
    },
    restart() {
      if (disposed) return
      doRestart()
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (raf && view.cancelAnimationFrame) view.cancelAnimationFrame(raf)
      raf = 0
      ro?.disconnect()
      input.dispose()
      loop.dispose()
    },
  }
}

const game = start()
globalThis.game = game
export {start, createModel}
