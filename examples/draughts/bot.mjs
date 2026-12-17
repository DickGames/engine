// Draughts bot: alpha-beta over complete turns (chains stay one side).

import {alphaBeta} from '../../web/gameplay/search.mjs'
import {
  applyAction,
  KING_B,
  KING_W,
  legalActions,
  MAN_B,
  MAN_W,
  PLAYER_B,
  PLAYER_W,
  rc,
} from './rules.mjs'

const WIN = 1_000_000
const VAL = [0, 100, 100, 250, 250]

const DIFFICULTY = {
  easy: {depth: 2, maxNodes: 400},
  standard: {depth: 3, maxNodes: 2000},
  hard: {depth: 5, maxNodes: 10000},
}

const STYLE = {
  balanced: {center: 3, advance: 5, protect: 4},
  aggressive: {center: 2, advance: 12, protect: 1},
  defensive: {center: 4, advance: 1, protect: 11},
}

function ownerOf(p) {
  return p === MAN_B || p === KING_B ? PLAYER_B : PLAYER_W
}

function moveActions(state) {
  return legalActions(state).filter((a) => a.type === 'move')
}

/** Every legal full-turn line from state (multi-jumps expanded). */
function turnLines(state) {
  const lines = []
  for (const a of moveActions(state)) {
    const {state: next, rejected} = applyAction(state, a)
    if (rejected) continue
    if (next.chain != null) {
      for (const rest of turnLines(next)) lines.push([a, ...rest])
    } else {
      lines.push([a])
    }
  }
  return lines
}

function cmpLine(a, b) {
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) {
    if (a[i].from !== b[i].from) return a[i].from - b[i].from
    if (a[i].to !== b[i].to) return a[i].to - b[i].to
  }
  return a.length - b.length
}

function playLine(state, line) {
  let cur = state
  for (const a of line) {
    const {state: next, rejected} = applyAction(cur, a)
    if (rejected) throw new Error('bot play rejected: ' + rejected)
    cur = next
  }
  return cur
}

function protectedAt(board, r, c, owner) {
  const br = owner === PLAYER_B ? r - 1 : r + 1
  for (const dc of [-1, 1]) {
    const nr = br
    const nc = c + dc
    if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue
    const p = board[nr * 8 + nc]
    if (p && ownerOf(p) === owner) return true
  }
  return false
}

function positional(board, i, p, weights) {
  const [r, c] = rc(i)
  const owner = ownerOf(p)
  const center = Math.max(0, 3 - Math.abs(r - 3)) + Math.max(0, 3 - Math.abs(c - 3))
  const man = p === MAN_B || p === MAN_W
  const advance = man ? (owner === PLAYER_B ? r : 7 - r) : 3
  const protect = protectedAt(board, r, c, owner) ? 1 : 0
  return (
    weights.center * center +
    weights.advance * advance +
    weights.protect * protect
  )
}

function evaluateFor(me, weights) {
  return function evaluate(state) {
    if (state.winner != null) {
      if (state.winner === -1) return 0
      return state.winner === me ? WIN : -WIN
    }
    let sc = 0
    const board = state.board
    for (let i = 0; i < 64; i++) {
      const p = board[i]
      if (!p) continue
      const sign = ownerOf(p) === me ? 1 : -1
      sc += sign * (VAL[p] + positional(board, i, p, weights))
    }
    return sc
  }
}

/**
 * Choose a single legal landing for `state` (UI applies one jump at a time).
 * Search expands full capture chains so alpha-beta alternates by player turn.
 * `difficulty` sets depth/maxNodes defaults; explicit depth/maxNodes win.
 * `style` biases positional eval: balanced | aggressive | defensive.
 */
export function chooseBotMove(state, options = {}) {
  const difficulty = options.difficulty ?? 'standard'
  const style = options.style ?? 'balanced'
  const preset = DIFFICULTY[difficulty] ?? DIFFICULTY.standard
  const depth = options.depth ?? preset.depth
  const maxNodes = options.maxNodes ?? preset.maxNodes
  const weights = STYLE[style] ?? STYLE.balanced
  const me = state.turn
  const evaluate = evaluateFor(me, weights)
  const result = alphaBeta(state, {
    depth,
    maxNodes,
    moves(s) {
      return turnLines(s).sort(cmpLine)
    },
    play: playLine,
    evaluate,
  })
  const line = result.move
  return {
    move: line ? line[0] : null,
    score: result.score,
    nodes: result.nodes,
    complete: result.complete,
  }
}

export default {chooseBotMove}
