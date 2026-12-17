import test from 'node:test'
import assert from 'node:assert/strict'
import {alphaBeta, monteCarlo} from './search.mjs'

function takeAwayHooks() {
  return {
    moves(s) {
      const out = []
      const n = Math.abs(s)
      if (n > 0) {
        if (n >= 1) out.push(1)
        if (n >= 2) out.push(2)
        if (n >= 3) out.push(3)
      }
      return out
    },
    play(s, m) {
      return (Math.abs(s)-m) * (s>0?-1:1)
    },
    evaluate(s) {
      if (s !== 0) return 0
      return Object.is(s,-0) ? 10 : -10
    },
  }
}

test('alphaBeta rejects invalid state, options, depth, and maxNodes', () => {
  const h = takeAwayHooks()
  assert.throws(() => alphaBeta(5, null), TypeError)
  assert.throws(() => alphaBeta(5, []), TypeError)
  assert.throws(() => alphaBeta(5, {...h, moves: 'x'}), /moves/)
  assert.throws(() => alphaBeta(5, {...h, depth: -1}), RangeError)
  assert.throws(() => alphaBeta(5, {...h, depth: 1.5}), RangeError)
  assert.throws(() => alphaBeta(5, {...h, depth: 2, maxNodes: 0}), RangeError)
  assert.throws(
    () => alphaBeta(5, {...h, depth: 1, moves: () => ({})}),
    /array/,
  )
})

test('monteCarlo rejects invalid iterations, seed, and depth', () => {
  const h = takeAwayHooks()
  assert.throws(() => monteCarlo(5, null), TypeError)
  assert.throws(() => monteCarlo(5, {...h, iterations: 0}), RangeError)
  assert.throws(() => monteCarlo(5, {...h, iterations: 2, depth: 1, seed: 1.2}), TypeError)
  assert.throws(() => monteCarlo(5, {...h, iterations: 2, seed: 1, depth: -1}), RangeError)
})

test('alphaBeta terminal, depth zero, tie-break first equal move', () => {
  const terminal = {
    moves: () => [],
    play: () => {
      throw new Error('play')
    },
    evaluate: (s) => s,
  }
  const t = alphaBeta(7, {...terminal, depth: 4})
  assert.equal(t.move, null)
  assert.equal(t.score, 7)
  assert.equal(t.nodes, 0)
  assert.equal(t.complete, true)

  let saw = 0
  const fork = {
    moves: () => ['L', 'R'],
    play: (s, m) => m,
    evaluate: (s) => {
      saw += 1
      return 1
    },
  }
  const d0 = alphaBeta('x', {...fork, depth: 0})
  assert.equal(d0.move, 'L')
  assert.equal(d0.score, 1)
  assert.equal(saw, 1)

  const scores = {L: 0, R: 0, M: 0}
  const flat = {
    moves: () => ['L', 'R', 'M'],
    play: (_s, m) => m,
    evaluate: (s) => scores[s],
  }
  const tie = alphaBeta('root', {...flat, depth: 1})
  assert.equal(tie.move, 'L')
  assert.equal(tie.score, 0)
})

test('alphaBeta prefers winning move and reports incomplete on maxNodes', () => {
  const h = takeAwayHooks()
  const win = alphaBeta(5, {...h, depth: 5})
  assert.equal(win.move, 1)
  assert.equal(win.score, 10)
  assert.equal(win.complete, true)

  const shallow = alphaBeta(5, {...h, depth: 5, maxNodes: 2})
  assert.equal(shallow.complete, false)
  assert.ok(shallow.nodes <= 2)

  // A reply of -10 after the greedy move makes the guaranteed draw preferable.
  const avoidLoss = alphaBeta('root', {
    moves:s=>s==='root'?['greedy','guard']:s==='greedy'?['win','lose']:[],
    play:(_,m)=>m,evaluate:s=>({win:10,lose:-10,guard:0})[s],depth:2
  })
  assert.equal(avoidLoss.move, 'guard')
  assert.equal(avoidLoss.score,0)
  assert.equal(avoidLoss.complete, true)
})

test('alphaBeta does not mutate caller moves array or options object fields', () => {
  const list = ['a', 'b']
  const state = {n: 0}
  const opts = {
    moves(s) {
      return list
    },
    play(s, m) {
      return {n: s.n + (m === 'a' ? 1 : 3)}
    },
    evaluate(s) {
      return s.n
    },
    depth: 2,
  }
  alphaBeta(state, opts)
  assert.deepEqual(list, ['a', 'b'])
  assert.equal(state.n, 0)
  list.push('z')
  assert.equal(alphaBeta(state,opts).move,'b')
  assert.deepEqual(list,['a','b','z'])
})

test('alphaBeta result is JSON-safe', () => {
  const h = takeAwayHooks()
  const r = alphaBeta(4, {...h, depth: 3})
  assert.doesNotThrow(() => JSON.stringify(r))
})

test('monteCarlo terminal and deterministic seed', () => {
  const terminal = {...takeAwayHooks(), moves: () => []}
  const t = monteCarlo(3, {...terminal, iterations: 10, seed: 1, depth: 4})
  assert.equal(t.move, null)
  assert.equal(t.score, 0)
  assert.equal(t.iterations, 0)

  const h = takeAwayHooks()
  const a = monteCarlo(5, {...h, iterations: 200, seed: 42, depth: 8})
  const b = monteCarlo(5, {...h, iterations: 200, seed: 42, depth: 8})
  assert.deepEqual(a, b)
})

test('monteCarlo rollout depth budget and adversarial scoring', () => {
  const path = {
    moves(s) {
      return s.p < 3 ? ['go'] : []
    },
    play(s) {
      return {p: s.p + 1}
    },
    evaluate(s) {
      return s.p % 2 === 0 ? 5 : -5
    },
  }
  const deep = monteCarlo({p: 0}, {...path, iterations: 80, seed: 7, depth: 10})
  const shallow = monteCarlo({p: 0}, {...path, iterations: 80, seed: 7, depth: 0})
  assert.notEqual(deep.score, shallow.score)
  assert.equal(shallow.score, 5)

  const h = takeAwayHooks()
  const pick = monteCarlo(6, {...h, iterations: 300, seed: 99, depth: 12})
  assert.ok([1, 2, 3].includes(pick.move))
  assert.ok(Number.isFinite(pick.score))
})

test('monteCarlo does not mutate untried move list in caller state', () => {
  const h = takeAwayHooks()
  monteCarlo(4, {...h, iterations: 50, seed: 0, depth: 5})
  assert.equal(takeAwayHooks().moves(4).length, 3)
})