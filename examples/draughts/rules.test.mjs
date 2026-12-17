import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyAction,
  createState,
  legalActions,
  MAN_B,
  MAN_W,
  PLAYER_B,
  PLAYER_W,
  playable,
  replay,
  snapshot,
  stateHash,
  idx,
  rc,
} from './rules.mjs'

test('initial position: twelve pieces per side, black to move', () => {
  const s = createState()
  let black = 0
  let white = 0
  for (let i = 0; i < 64; i++) {
    const v = s.board[i]
    if (!v) continue
    const [r, c] = rc(i)
    assert.ok(playable(r, c), `piece must sit on dark square ${r},${c}`)
    if (v === MAN_B) black++
    if (v === MAN_W) white++
  }
  assert.equal(black, 12)
  assert.equal(white, 12)
  assert.equal(s.turn, PLAYER_B)
  const quiet = legalActions(s).filter(a => a.type === 'move')
  assert.ok(quiet.length >= 7)
  for (const m of quiet) {
    const [fr, fc] = rc(m.from)
    const [tr, tc] = rc(m.to)
    assert.ok(playable(fr, fc) && playable(tr, tc))
  }
})

test('quiet move, hash stable, replay journal', () => {
  const s0 = createState()
  const h0 = stateHash(s0)
  const journal = [
    {type: 'select', at: idx(2, 1)},
    {type: 'move', from: idx(2, 1), to: idx(3, 2)},
  ]
  const {state: s1} = replay(journal)
  assert.notEqual(stateHash(s1), h0)
  assert.equal(s1.turn, PLAYER_W)
  const again = replay(journal)
  assert.equal(stateHash(again.state), stateHash(s1))
})

test('mandatory capture: quiet moves omitted when jump exists', () => {
  const b = new Uint8Array(64)
  b[idx(2, 1)] = MAN_B
  b[idx(3, 2)] = MAN_W
  const s = createState(b, PLAYER_B)
  const moves = legalActions(s).filter(a => a.type === 'move')
  assert.equal(moves.length, 1)
  assert.equal(moves[0].from, idx(2, 1))
  assert.deepEqual(moves[0].path, [idx(3, 2)])
})

test('multi-jump chain keeps turn on piece until finished', () => {
  const b = new Uint8Array(64)
  b[idx(1, 6)] = MAN_B
  b[idx(2, 5)] = MAN_W
  b[idx(4, 3)] = MAN_W
  const s = createState(b, PLAYER_B)
  const res = applyAction(s, {type: 'move', from: idx(1, 6), to: idx(3, 4)})
  assert.equal(res.rejected, null)
  assert.equal(res.state.chain, idx(3, 4))
  assert.equal(res.state.turn, PLAYER_B)
  const cont = legalActions(res.state).filter(a => a.type === 'move')
  assert.equal(cont.length, 1)
  assert.equal(cont[0].to, idx(5, 2))
})

test('cancel clears selection, not allowed during chain', () => {
  let s = createState()
  let sel = idx(2, 1)
  let r = applyAction(s, {type: 'cancel'}, sel)
  assert.equal(r.selected, null)
  r = applyAction(s, {type: 'cancel'}, null)
  assert.equal(r.rejected, null)
  const cb = new Uint8Array(64)
  cb[idx(1, 6)] = MAN_B
  cb[idx(2, 5)] = MAN_W
  cb[idx(4, 3)] = MAN_W
  const cap = createState(cb, PLAYER_B)
  const mid = applyAction(cap, {type: 'move', from: idx(1, 6), to: idx(3, 4)})
  assert.equal(mid.state.chain, idx(3, 4))
  r = applyAction(mid.state, {type: 'cancel'}, mid.selected)
  assert.equal(r.rejected, 'chain')
})

test('illegal move rejected without board change', () => {
  const s = createState()
  const before = stateHash(s)
  const r = applyAction(s, {type: 'move', from: idx(2, 1), to: idx(4, 3)}, idx(2, 1))
  assert.equal(r.rejected, 'illegal')
  assert.equal(stateHash(r.state), before)
})

test('man promotes on back rank after jump', () => {
  const b = new Uint8Array(64)
  b[idx(6, 5)] = MAN_W
  b[idx(5, 4)] = MAN_B
  const s = createState(b, PLAYER_B)
  const r = applyAction(s, {type: 'move', from: idx(5, 4), to: idx(7, 6)})
  assert.equal(r.state.board[idx(7, 6)], 3)
})

test('snapshot is JSON-serializable fields', () => {
  const s = snapshot(createState(), {selected: 9, paused: false, frames: 12})
  const j = JSON.stringify(s)
  const o = JSON.parse(j)
  assert.equal(o.frames, 12)
  assert.equal(o.selected, 9)
  assert.equal(o.turn, PLAYER_B)
})
