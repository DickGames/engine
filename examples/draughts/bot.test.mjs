import test from 'node:test'
import assert from 'node:assert/strict'
import {chooseBotMove} from './bot.mjs'
import {
  applyAction,
  createState,
  idx,
  KING_W,
  legalActions,
  MAN_B,
  MAN_W,
  PLAYER_B,
  PLAYER_W,
  stateHash,
} from './rules.mjs'

function onlyMoves(state) {
  return legalActions(state).filter((a) => a.type === 'move')
}

test('chooseBotMove: legal opener, no mutation, deterministic', () => {
  const s = createState()
  const board = [...s.board]
  const h = stateHash(s)
  const a = chooseBotMove(s, {depth: 2, maxNodes: 400})
  const b = chooseBotMove(s, {depth: 2, maxNodes: 400})
  assert.equal(stateHash(s), h)
  assert.deepEqual([...s.board], board)
  assert.equal(a.move.type, 'move')
  assert.ok(onlyMoves(s).some((m) => m.from === a.move.from && m.to === a.move.to))
  assert.deepEqual(a, b)
  assert.equal(typeof a.score, 'number')
  assert.ok(Number.isInteger(a.nodes))
  assert.equal(typeof a.complete, 'boolean')
  const applied = applyAction(s, a.move)
  assert.equal(applied.rejected, null)
})

test('chooseBotMove: mandatory capture and prefers higher material', () => {
  const b = new Uint8Array(64)
  b[idx(2, 3)] = MAN_B
  b[idx(3, 2)] = MAN_W
  b[idx(3, 4)] = KING_W
  const s = createState(b, PLAYER_B)
  const legal = onlyMoves(s)
  assert.equal(legal.length, 2)
  assert.ok(legal.every((m) => m.path.length === 1))

  const pick = chooseBotMove(s, {depth: 2, maxNodes: 500})
  assert.equal(pick.move.from, idx(2, 3))
  assert.equal(pick.move.to, idx(4, 5))
  assert.deepEqual(pick.move.path, [idx(3, 4)])

  const midBoard = new Uint8Array(64)
  midBoard[idx(1, 6)] = MAN_B
  midBoard[idx(2, 5)] = MAN_W
  midBoard[idx(4, 3)] = MAN_W
  const start = createState(midBoard, PLAYER_B)
  const mid = applyAction(start, {type: 'move', from: idx(1, 6), to: idx(3, 4)})
  assert.equal(mid.state.chain, idx(3, 4))
  assert.equal(mid.state.turn, PLAYER_B)
  const cont = chooseBotMove(mid.state, {depth: 2, maxNodes: 300})
  assert.equal(cont.move.from, idx(3, 4))
  assert.equal(cont.move.to, idx(5, 2))
  assert.equal(mid.state.chain, idx(3, 4))
})

test('chooseBotMove: autonomous match stays legal', () => {
  let s = createState()
  let plies = 0
  let sawWhite = false
  while (s.winner == null && plies < 80) {
    if (s.turn === PLAYER_W && s.chain == null) sawWhite = true
    const {move, complete} = chooseBotMove(s, {depth: 2, maxNodes: 350})
    assert.equal(typeof complete, 'boolean')
    if (!move) break
    assert.ok(onlyMoves(s).some((m) => m.from === move.from && m.to === move.to))
    const res = applyAction(s, move)
    assert.equal(res.rejected, null)
    s = res.state
    plies++
  }
  assert.ok(plies > 4)
  assert.ok(sawWhite)
  assert.ok(s.winner != null || plies === 80)
})

test('chooseBotMove: styles score the same leaf differently', () => {
  const b = new Uint8Array(64)
  // Advanced unprotected black man vs rear protected white cluster.
  b[idx(5, 2)] = MAN_B
  b[idx(1, 2)] = MAN_W
  b[idx(0, 1)] = MAN_W
  b[idx(0, 3)] = MAN_W
  const s = createState(b, PLAYER_B)
  const leaf = {depth: 0, maxNodes: 1}
  const bal = chooseBotMove(s, {...leaf, style: 'balanced'})
  const agg = chooseBotMove(s, {...leaf, style: 'aggressive'})
  const def = chooseBotMove(s, {...leaf, style: 'defensive'})
  assert.notEqual(agg.score, def.score)
  assert.ok(agg.score !== bal.score || def.score !== bal.score)
  assert.deepEqual(
    chooseBotMove(s, {...leaf, style: 'aggressive'}),
    agg,
  )
})

test('chooseBotMove: difficulty defaults, overrides, legality, budget', () => {
  const s = createState()
  const easy = chooseBotMove(s, {difficulty: 'easy'})
  const hard = chooseBotMove(s, {difficulty: 'hard'})
  assert.ok(easy.nodes <= 400)
  assert.ok(hard.nodes <= 10000)
  assert.ok(onlyMoves(s).some((m) => m.from === easy.move.from && m.to === easy.move.to))
  assert.ok(onlyMoves(s).some((m) => m.from === hard.move.from && m.to === hard.move.to))

  const capped = chooseBotMove(s, {difficulty: 'hard', depth: 2, maxNodes: 50})
  assert.ok(capped.nodes <= 50)
  assert.ok(onlyMoves(s).some((m) => m.from === capped.move.from && m.to === capped.move.to))
  assert.deepEqual(
    chooseBotMove(s, {difficulty: 'hard', depth: 2, maxNodes: 50}),
    capped,
  )

  const base = chooseBotMove(s)
  const std = chooseBotMove(s, {difficulty: 'standard'})
  assert.deepEqual(base, std)
})
