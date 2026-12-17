import {chooseBotMove} from './bot.mjs'
import {createLoop} from '../../web/2d/loop.mjs'
import {createScene} from '../../web/2d/scene.mjs'
import {createTap} from '../../web/2d/tap.mjs'
import {
  applyAction,
  cellFromPixel,
  createState,
  idx,
  legalActions,
  MAN_B,
  KING_B,
  KING_W,
  PLAYER_B,
  playable,
  rc,
  snapshot,
} from './rules.mjs'

const VW = 320
const VH = 180
const CELL = 18
const BX = (VW - CELL * 8) / 2
const BY = 22
const ANIM_MS = 140

const PAL = {
  frame: '#2a1f14',
  light: '#d4b896',
  dark: '#6b4f2c',
  darkHi: '#8a6840',
  sel: '#f5d76e',
  cursor: '#9ec9ff',
  hint: 'rgba(120, 200, 120, 0.45)',
  block: 'rgba(220, 80, 80, 0.5)',
  ink: '#f2e8d5',
  red: '#b33a3a',
  redHi: '#e85a5a',
  cream: '#efe2c8',
  creamHi: '#fff8ea',
  crown: '#ffd700',
}

function drawPiece(ctx, x, y, piece) {
  const r = CELL * 0.38
  const cx = x + CELL / 2
  const cy = y + CELL / 2
  const dark = piece === MAN_B || piece === KING_B
  const base = dark ? PAL.red : PAL.cream
  const hi = dark ? PAL.redHi : PAL.creamHi
  ctx.fillStyle = base
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.strokeStyle = dark ? '#5c2020' : '#9a8a70'
  ctx.lineWidth = 1
  ctx.stroke()
  ctx.fillStyle = hi
  ctx.beginPath()
  ctx.arc(cx - r * 0.25, cy - r * 0.28, r * 0.35, 0, Math.PI * 2)
  ctx.fill()
  if (piece === KING_B || piece === KING_W) {
    ctx.fillStyle = PAL.crown
    ctx.font = `bold ${Math.floor(CELL * 0.45)}px serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText('♛', cx, cy + 0.5)
  }
}

function drawBoard(ctx, board, selected, cursor, targets, blocked) {
  ctx.fillStyle = PAL.frame
  ctx.fillRect(0, 0, VW, VH)
  ctx.fillStyle = PAL.ink
  ctx.font = '11px sans-serif'
  ctx.textAlign = 'left'
  ctx.fillText('Draughts', 8, 14)

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const x = BX + c * CELL
      const y = BY + r * CELL
      if (!((r + c) & 1)) {
        ctx.fillStyle = PAL.light
        ctx.fillRect(x, y, CELL, CELL)
        continue
      }
      const i = idx(r, c)
      const isSel = selected === i
      const isCur = cursor === i && cursor !== selected
      const isHint = targets.has(i)
      const isBlock = blocked === i
      ctx.fillStyle = isSel ? PAL.sel : isBlock ? PAL.block : isHint ? PAL.hint : PAL.dark
      ctx.fillRect(x, y, CELL, CELL)
      if (isSel || isCur) {
        ctx.strokeStyle = isSel ? PAL.darkHi : PAL.cursor
        ctx.lineWidth = 1.5
        ctx.strokeRect(x + 1, y + 1, CELL - 2, CELL - 2)
      }
    }
  }
}

function pieceAt(board, i, anim, t) {
  if (anim && (anim.from === i || anim.to === i)) {
    const u = Math.min(1, t / ANIM_MS)
    const e = u * (2 - u)
    const [fr, fc] = rc(anim.from)
    const [tr, tc] = rc(anim.to)
    const fx = BX + fc * CELL
    const fy = BY + fr * CELL
    const tx = BX + tc * CELL
    const ty = BY + tr * CELL
    return {
      x: fx + (tx - fx) * e,
      y: fy + (ty - fy) * e,
      piece: anim.piece,
      draw: true,
    }
  }
  const p = board[i]
  if (!p) return {draw: false}
  const [r, c] = rc(i)
  return {x: BX + c * CELL, y: BY + r * CELL, piece: p, draw: true}
}

function targetSet(state, selected) {
  const s = new Set()
  for (const a of legalActions(state)) {
    if (a.type !== 'move') continue
    if (state.chain != null && a.from !== state.chain) continue
    if (selected != null && state.chain == null && a.from !== selected) continue
    s.add(a.to)
  }
  return s
}

function playablePieces(state) {
  const out = []
  for (const a of legalActions(state)) {
    if (a.type === 'select') out.push(a.at)
  }
  return out
}

function start(canvas = globalThis.document?.getElementById('game')) {
  if (!canvas || typeof canvas.getContext !== 'function')
    throw Error('Expected #game canvas')

  canvas.width = VW
  canvas.height = VH
  const ctx = canvas.getContext('2d')
  let scene = createScene()
  let gameState = createState()
  let bot = false, botMoves = 0, due = 0
  const levels=['easy','standard','hard'], styles=['balanced','aggressive','defensive']
  let level=1, style=0
  function configureBot(setting){
    if(paused || !bot) return
    if(setting==='level') level=(level+1)%levels.length
    else style=(style+1)%styles.length
    due=0
    requestDraw()
  }
  const botTurn = () => bot && gameState.turn !== PLAYER_B && gameState.winner == null
  function toggleBot() {
    if (paused) return
    bot = !bot
    due = 0
    if (botTurn()) selected = gameState.chain
    requestDraw()
  }
  let selected = null
  let cursor = null
  let frames = 0
  let paused = false
  let modal = null
  let blockedFlash = null
  let anim = null
  let animStart = 0
  let disposed = false

  function disposeScene() {
    scene.destroy()
    scene = createScene()
    modal = null
  }

  function hudTurnLabel() {
    if (gameState.winner != null) {
      if (gameState.winner === -1) return 'Draw'
      return gameState.winner === PLAYER_B ? 'Red wins' : 'Cream wins'
    }
    if (gameState.chain != null) return 'Continue capture'
    return gameState.turn === PLAYER_B ? 'Red to move' : 'Cream to move'
  }

  function buildHud() {
    const control = scene.group({layer:'hud', x:8, y:31, width:72, height:20})
    control.on('tap', toggleBot)
    const reset = scene.group({layer:'hud', x:8, y:56, width:72, height:18})
    reset.on('tap', () => { if (!paused) api.restart() })
    for(const [setting,y] of [['level',33],['style',58]]){
      const button=scene.group({layer:'hud',x:240,y,width:74,height:21})
      button.on('tap',()=>configureBot(setting))
    }
    const pauseBtn = scene.group({
      layer: 'hud',
      x: VW - 58,
      y: 4,
      width: 50,
      height: 14,
    })
    pauseBtn.data = {role: 'pause'}
    pauseBtn.on('tap', () => togglePause())
    return pauseBtn
  }

  function openModal(title, body, {blocked = false} = {}) {
    if (modal) {
      modal.destroy()
      modal = null
    }
    if (scene.focus !== 'modal') scene.push('modal')
    scene.pause('modal')
    paused = true
    // Panel is drawn only; hit target is the Resume control so board taps under
    // the dimmer are ignored without accidental resume (QA taps 97,121 while paused).
    const m = scene.group({layer: 'modal', x: 40, y: 48})
    m.data = {title, body, blocked}
    const resume = m.group({
      layer: 'modal',
      x: 12,
      y: 52,
      width: VW - 104,
      height: 18,
    })
    resume.data = {role: 'resume'}
    resume.on('tap', () => closeModal())
    modal = m
    requestDraw()
  }

  function closeModal() {
    if (!modal) return
    modal.destroy()
    modal = null
    if (scene.focus === 'modal') scene.pop()
    scene.resume('modal')
    scene.resume('menu')
    paused = scene.paused
    requestDraw()
  }

  function togglePause() {
    if (modal?.data?.blocked) return
    if (paused && (scene.has('menu') || modal)) {
      closeModal()
      return
    }
    if (!paused) {
      scene.pause('menu')
      openModal('Paused', 'Tap Resume or press Enter')
    }
  }

  function requestDraw() {
    loop.invalidate()
  }

  function paint(now) {
    if (disposed) return
    const targets = targetSet(gameState, selected)
    drawBoard(
      ctx,
      gameState.board,
      selected ?? gameState.chain,
      cursor,
      targets,
      blockedFlash,
    )
    const t = anim ? now - animStart : ANIM_MS
    const hidden = anim && t < ANIM_MS ? new Set([anim.from, anim.to]) : null
    for (let i = 0; i < 64; i++) {
      if (hidden?.has(i)) continue
      const info = pieceAt(gameState.board, i, null, t)
      if (!info.draw) continue
      drawPiece(ctx, info.x, info.y, info.piece)
    }
    if (anim && t < ANIM_MS) {
      const info = pieceAt(gameState.board, anim.from, anim, t)
      if (info.draw) drawPiece(ctx, info.x, info.y, anim.piece)
    }
    ctx.fillStyle = PAL.ink
    ctx.font = '10px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText(hudTurnLabel(), VW / 2, 14)
    ctx.fillStyle = PAL.cream
    ctx.fillRect(VW - 58, 4, 50, 14)
    ctx.fillStyle = PAL.frame
    ctx.font = '9px sans-serif'
    ctx.textAlign = 'center'
    ctx.fillText('Pause', VW - 33, 13)
    ctx.fillStyle = bot ? PAL.sel : PAL.cream
    ctx.fillRect(8,31,72,20)
    ctx.fillStyle = PAL.frame
    ctx.fillText(bot ? 'Bot on [B]' : 'Bot off [B]',44,44)
    ctx.fillStyle = PAL.ink
    ctx.fillText('Restart [R]',44,68)
    if (bot) {
      ctx.fillText(botTurn() ? 'Thinking…' : 'Bot · Cream',44,97)
      ctx.fillText('Moves  ' + botMoves,44,110)
      ctx.fillStyle=PAL.cream
      ctx.fillRect(240,33,74,21)
      ctx.fillRect(240,58,74,21)
      ctx.fillStyle=PAL.frame
      ctx.fillText(levels[level]+' [L]',277,46)
      ctx.fillText(styles[style]+' [S]',277,71)
    }
    if (modal) {
      ctx.fillStyle = 'rgba(0,0,0,0.55)'
      ctx.fillRect(0, 0, VW, VH)
      ctx.fillStyle = PAL.cream
      ctx.fillRect(40, 48, VW - 80, 84)
      ctx.strokeStyle = PAL.frame
      ctx.strokeRect(40.5, 48.5, VW - 81, 83)
      ctx.fillStyle = PAL.frame
      ctx.font = 'bold 12px sans-serif'
      ctx.textAlign = 'center'
      ctx.fillText(modal.data.title, VW / 2, 68)
      ctx.font = '10px sans-serif'
      ctx.fillText(modal.data.body, VW / 2, 86)
      ctx.fillStyle = PAL.red
      ctx.fillRect(52, 100, VW - 104, 18)
      ctx.fillStyle = PAL.ink
      ctx.fillText('Resume', VW / 2, 112)
    }
    frames++
  }

  function afterReject(kind, cell) {
    if (kind === 'blocked' || kind === 'illegal') {
      blockedFlash = cell ?? selected
      scene.delay(280, () => {
        blockedFlash = null
        requestDraw()
      })
      openModal('Blocked', 'That move is not allowed.', {blocked: true})
    }
  }

  function tryMove(from, to) {
    const piece = gameState.board[from]
    const res = applyAction(gameState, {type: 'move', from, to}, selected)
    if (res.rejected) {
      afterReject(res.rejected, to)
      return
    }
    anim = {from, to, piece}
    animStart = scene.now()
    gameState = res.state
    selected = res.selected
    cursor = selected ?? to
    scene.delay(ANIM_MS, () => {
      anim = null
      requestDraw()
    })
    requestDraw()
  }

  function onCell(cell) {
    if (disposed || botTurn() || gameState.winner != null) return
    if (!scene.allows('world')) return

    if (gameState.chain != null) {
      const moves = legalActions(gameState).filter(a => a.type === 'move')
      const hit = moves.find(m => m.to === cell)
      if (hit) tryMove(hit.from, hit.to)
      else afterReject('illegal', cell)
      return
    }

    const p = gameState.board[cell]
    const owner = p === MAN_B || p === KING_B ? 0 : p ? 1 : -1

    if (selected == null) {
      if (owner === gameState.turn) {
        const r = applyAction(gameState, {type: 'select', at: cell}, selected)
        if (r.rejected) afterReject(r.rejected, cell)
        else {
          selected = r.selected
          cursor = cell
        }
        requestDraw()
      }
      return
    }

    if (cell === selected) {
      const r = applyAction(gameState, {type: 'cancel'}, selected)
      selected = r.selected
      requestDraw()
      return
    }

    if (targetSet(gameState, selected).has(cell)) {
      tryMove(selected, cell)
      return
    }

    if (owner === gameState.turn) {
      const r = applyAction(gameState, {type: 'select', at: cell}, selected)
      if (!r.rejected) {
        selected = r.selected
        cursor = cell
        requestDraw()
        return
      }
    }
    afterReject('blocked', cell)
  }

  function handleTap(x, y) {
    const hit = scene.dispatch('tap', {x, y})
    if (hit) return
    if (paused || !scene.allows('world')) return
    const cell = cellFromPixel(x, y, BX, BY, CELL)
    if (cell != null) onCell(cell)
  }

  function moveCursor(dr, dc) {
    let [r, c] =
      cursor != null ? rc(cursor) : selected != null ? rc(selected) : [2, 1]
    for (let step = 1; step <= 8; step++) {
      const nr = r + dr * step
      const nc = c + dc * step
      if (nr < 0 || nr > 7 || nc < 0 || nc > 7) break
      if (playable(nr, nc)) {
        cursor = idx(nr, nc)
        requestDraw()
        return
      }
    }
  }

  const loop = createLoop({
    mode: 'event',
    update() {
      scene.tick(scene.now())
      if (anim) requestDraw()
    },
    draw() {
      paint(scene.now())
    },
  })

  buildHud()
  const tap = createTap(canvas, handleTap)
  let raf = 0
  const tick = ts => {
    if (disposed) return
    scene.tick(ts)
    if (botTurn() && !paused && !modal && !anim) {
      if (!due) due = ts + 480
      if (ts >= due) {
        due = 0
        const {move} = chooseBotMove(gameState,{difficulty:levels[level],style:styles[style]})
        if (move) {
          selected = move.from
          tryMove(move.from, move.to)
          botMoves++
        }
      }
    } else due = 0
    loop.tick(ts)
    raf = requestAnimationFrame(tick)
  }
  raf = requestAnimationFrame(tick)
  requestDraw()

  const doc = canvas.ownerDocument
  const ac = new AbortController()
  const onKey = e => {
    if (disposed) return
    if (e.code === 'KeyL' && !e.repeat) return configureBot('level')
    if (e.code === 'KeyS' && !e.repeat) return configureBot('style')
    if (e.code === 'KeyB' && !e.repeat) return toggleBot()
    if (e.code === 'KeyR' && !e.repeat && !paused) return api.restart()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (modal?.data?.blocked) {
        closeModal()
        return
      }
      if (selected != null && gameState.chain == null && !paused) {
        selected = null
        requestDraw()
        return
      }
      togglePause()
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (modal) {
        closeModal()
        return
      }
      if (!scene.allows('world')) return
      if (cursor == null) {
        const picks = playablePieces(gameState)
        cursor = picks[0] ?? idx(2, 1)
        requestDraw()
        return
      }
      onCell(cursor)
      return
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault()
      if (!scene.allows('world')) return
      const map = {
        ArrowUp: [-1, 0],
        ArrowDown: [1, 0],
        ArrowLeft: [0, -1],
        ArrowRight: [0, 1],
      }
      const [dr, dc] = map[e.key]
      if (cursor == null) {
        const picks = playablePieces(gameState)
        cursor = picks[0] ?? idx(2, 1)
        requestDraw()
      } else moveCursor(dr, dc)
    }
  }
  doc.addEventListener('keydown', onKey, {signal: ac.signal})

  const api = {
    state() {
      return {...snapshot(gameState, {selected,paused,frames}),bot,botMoves,difficulty:levels[level],style:styles[style]}
    },
    restart() {
      if (disposed) return
      disposeScene()
      buildHud()
      gameState = createState()
      due = botMoves = 0
      selected = null
      cursor = null
      frames = 0
      paused = false
      anim = null
      blockedFlash = null
      scene.resume('menu')
      scene.resume('modal')
      requestDraw()
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancelAnimationFrame(raf)
      ac.abort()
      tap.dispose()
      loop.dispose()
      scene.destroy()
    },
  }

  return api
}

const game = start()
globalThis.game = game
export {start}
