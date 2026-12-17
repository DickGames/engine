// English draughts on 8×8 dark squares: mandatory capture, full jump chains, kings.

export const EMPTY = 0
export const MAN_B = 1
export const MAN_W = 2
export const KING_B = 3
export const KING_W = 4

export const PLAYER_B = 0
export const PLAYER_W = 1

const OWNER = [0, PLAYER_B, PLAYER_W, PLAYER_B, PLAYER_W]
const FWD = [1, -1]

export function playable(r, c) {
  return r >= 0 && r < 8 && c >= 0 && c < 8 && (r + c) & 1
}

export function idx(r, c) {
  return r * 8 + c
}

export function rc(i) {
  return [Math.floor(i / 8), i % 8]
}

function ownerAt(board, i) {
  const p = board[i]
  return p ? OWNER[p] : -1
}

function isKing(p) {
  return p === KING_B || p === KING_W
}

function opp(player) {
  return player ^ 1
}

export function initialBoard() {
  const b = new Uint8Array(64)
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      if (!playable(r, c)) continue
      if (r < 3) b[idx(r, c)] = MAN_B
      else if (r > 4) b[idx(r, c)] = MAN_W
    }
  }
  return b
}

export function createState(board = initialBoard(), turn = PLAYER_B) {
  return {
    board: board instanceof Uint8Array ? board : Uint8Array.from(board),
    turn,
    chain: null,
    winner: null,
  }
}

function stepDirs(piece) {
  if (isKing(piece)) return [-1, -1, -1, 1, 1, -1, 1, 1]
  const dr = FWD[OWNER[piece]]
  return [dr, -1, dr, 1]
}

function slideSteps() {
  return 1
}

function promote(piece, r) {
  if (piece === MAN_B && r === 7) return KING_B
  if (piece === MAN_W && r === 0) return KING_W
  return piece
}

function jump(board, from, over, to) {
  const next = board.slice()
  const piece = next[from]
  next[to] = piece
  next[from] = EMPTY
  next[over] = EMPTY
  const [tr] = rc(to)
  next[to] = promote(next[to], tr)
  return next
}

// One landing per command. applyAction keeps the turn until the chain ends.
function jumpsFor(board, from) {
  const piece = board[from]
  if (!piece) return []
  const [row, col] = rc(from)
  const dirs = stepDirs(piece)
  const out = []
  for (let d = 0; d < dirs.length; d += 2) {
    const dr = dirs[d], dc = dirs[d + 1]
    if (!playable(row + dr * 2, col + dc * 2)) continue
    const over = idx(row + dr, col + dc)
    const to = idx(row + dr * 2, col + dc * 2)
    if (!board[to] && ownerAt(board, over) === opp(OWNER[piece]))
      out.push({from, to, path:[over], board:jump(board, from, over, to)})
  }
  return out
}

function quietFor(board, from) {
  const piece = board[from]
  if (!piece) return []
  const [fr, fc] = rc(from)
  const dirs = stepDirs(piece)
  const out = []
  for (let d = 0; d < dirs.length; d += 2) {
    const dr = dirs[d]
    const dc = dirs[d + 1]
    const steps = slideSteps(piece)
    for (let s = 1; s <= steps; s++) {
      const nr = fr + dr * s
      const nc = fc + dc * s
      if (!playable(nr, nc)) break
      const t = idx(nr, nc)
      if (board[t] !== EMPTY) break
      const nb = board.slice()
      nb[t] = piece
      nb[from] = EMPTY
      const [tr] = rc(t)
      nb[t] = promote(nb[t], tr)
      out.push({from, to: t, path: [], board: nb})
      if (!isKing(piece)) break
    }
  }
  return out
}

function allMoves(state) {
  const {board, turn, chain} = state
  if (state.winner != null) return []
  const out = []
  if (chain != null) {
    return jumpsFor(board, chain)
  }
  const squares = []
  for (let i = 0; i < 64; i++) {
    if (ownerAt(board, i) === turn) squares.push(i)
  }
  for (const from of squares) {
    const js = jumpsFor(board, from)
    for (const m of js) out.push(m)
  }
  if (out.length) return out
  for (const from of squares) {
    for (const m of quietFor(board, from)) out.push(m)
  }
  return out
}

export function legalActions(state) {
  const moves = allMoves(state)
  const actions = moves.map(m => ({
    type: 'move',
    from: m.from,
    to: m.to,
    path: m.path.slice(),
  }))
  if (state.chain == null && state.winner == null) {
    actions.push({type: 'cancel'})
    const seen = new Set()
    for (const m of moves) {
      if (!seen.has(m.from)) {
        seen.add(m.from)
        actions.push({type: 'select', at: m.from})
      }
    }
  }
  return actions
}

function sideHasMove(board, turn) {
  return allMoves({board, turn, chain: null, winner: null}).length > 0
}

function finishTurn(board, turn) {
  const o = opp(turn)
  if (!sideHasMove(board, o)) {
    if (!sideHasMove(board, turn)) return {winner: -1, turn: o}
    return {winner: turn, turn: o}
  }
  return {winner: null, turn: o}
}

export function applyAction(state, action, selected = null) {
  const base = {
    board: state.board.slice(),
    turn: state.turn,
    chain: state.chain,
    winner: state.winner,
  }
  if (base.winner != null) return {state: base, selected: null, rejected: 'ended'}

  if (action.type === 'cancel') {
    if (base.chain != null) return {state: base, selected, rejected: 'chain'}
    return {state: base, selected: null, rejected: null}
  }

  if (action.type === 'select') {
    if (base.chain != null) return {state: base, selected, rejected: 'chain'}
    const at = action.at
    if (ownerAt(base.board, at) !== base.turn)
      return {state: base, selected, rejected: 'owner'}
    const moves = allMoves(base)
    if (!moves.some(m => m.from === at)) return {state: base, selected, rejected: 'blocked'}
    return {state: base, selected: at, rejected: null}
  }

  if (action.type !== 'move') return {state: base, selected, rejected: 'type'}

  const moves = allMoves(base)
  const match = moves.find(m => m.from === action.from && m.to === action.to)
  if (!match) return {state: base, selected, rejected: 'illegal'}

  let nb = match.board
  let chain = null
  const jumped = match.path.length > 0
  if (jumped && base.board[action.from] === nb[action.to] && jumpsFor(nb, action.to).length) chain = action.to

  let turn = base.turn
  let winner = null
  if (chain == null) {
    const fin = finishTurn(nb, turn)
    winner = fin.winner
    turn = fin.turn
  }

  return {
    state: {board: nb, turn, chain, winner},
    selected: chain != null ? chain : null,
    rejected: null,
  }
}

export function replay(journal, board = initialBoard(), turn = PLAYER_B) {
  let state = createState(board, turn)
  let selected = null
  const log = []
  for (const action of journal) {
    const res = applyAction(state, action, selected)
    if (res.rejected) throw Error('replay rejected: ' + res.rejected)
    state = res.state
    selected = res.selected
    log.push(snapshot(state, {selected}))
  }
  return {state, log}
}

export function snapshot(state, ui = {}) {
  return {
    board: [...state.board],
    turn: state.turn,
    chain: state.chain,
    winner: state.winner,
    selected: ui.selected ?? null,
    paused: !!ui.paused,
    frames: ui.frames ?? 0,
  }
}

export function stateHash(state) {
  let h = 2166136261
  for (let i = 0; i < 64; i++) {
    h ^= state.board[i]
    h = Math.imul(h, 16777619)
  }
  h ^= state.turn
  h = Math.imul(h, 16777619)
  h ^= state.chain ?? -1
  h = Math.imul(h, 16777619)
  h ^= state.winner ?? -2
  h = Math.imul(h, 16777619)
  return h >>> 0
}

export function cellFromPixel(x, y, ox, oy, cell) {
  const c = Math.floor((x - ox) / cell)
  const r = Math.floor((y - oy) / cell)
  if (!playable(r, c)) return null
  return idx(r, c)
}