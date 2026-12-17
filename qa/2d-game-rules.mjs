/**
 * Shared Breakwater sea rules: pure JS vs island_demo WASM.
 * JS entry: examples/breakwater/rules.mjs (forecast / hash / journal).
 * WASM entry: target/.../island_demo.wasm Game ABI (init / input / hash).
 * Deterministic win trace: qa/breakwater-trace.mjs (shared with qa/rust2d.mjs).
 *
 * Gaps (actual):
 * - WASM exposes no pure forecast/initial/journal; only Game protocol
 *   (cell select → target → confirm 64). State hash is the parity signal.
 * - island_demo::sea::State is Rust-public inside the crate, not a JS module.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {
  forecast,
  hash,
  initial,
  journal,
  reachable,
} from '../examples/breakwater/rules.mjs'
import {
  CONFIRM,
  traverseWinTrace,
  WIN_TRACE,
} from './breakwater-trace.mjs'

const CANCEL = 65
const REEF = 9

const wasmBytes = await readFile(
  new URL('../target/wasm32-unknown-unknown/release/island_demo.wasm', import.meta.url),
)

async function loadSea() {
  const {
    instance: {exports: ex},
  } = await WebAssembly.instantiate(wasmBytes)
  assert.equal(typeof ex.init, 'function')
  assert.equal(typeof ex.input, 'function')
  assert.equal(typeof ex.hash, 'function')
  ex.init(0)
  return ex
}

test('JS journal wins on deterministic trace', () => {
  const end = journal(WIN_TRACE)
  assert.equal(end.status, 'won')
  assert.ok(end.people.every(p => p < 0))
  let state = initial()
  for (const to of WIN_TRACE) {
    const step = forecast(state, to)
    assert.ok(step)
    state = step.next
  }
  assert.equal(hash(state), hash(end))
})

test('WASM sea hashes match JS forecast after each confirm', async () => {
  const ex = await loadSea()
  assert.equal(ex.hash() >>> 0, hash(initial()))

  let probe = initial()
  for (const to of WIN_TRACE) {
    assert.ok(reachable(probe).includes(to), 'reachable ' + to)
    const step = forecast(probe, to)
    assert.ok(step, 'forecast ' + to)
    probe = step.next
  }
  assert.equal(probe.status, 'won')

  const won = traverseWinTrace((input, expected) => {
    assert.equal(ex.input(input), 1)
    assert.equal(ex.hash() >>> 0, expected)
  })

  assert.equal(won.status, 'won')
  assert.equal(ex.input(CONFIRM), 0)
  assert.equal(ex.hash() >>> 0, hash(journal(WIN_TRACE)))
})

test('JS forecast rejects illegal destinations', () => {
  const s = initial()
  assert.equal(forecast(s, -1), null)
  assert.equal(forecast(s, s.boat), null)
  assert.equal(forecast(s, 64), null)
  assert.equal(forecast(s, REEF), null)
  assert.equal(forecast({...s, status: 'won'}, WIN_TRACE[0]), null)
  assert.equal(forecast({...s, status: 'lost'}, WIN_TRACE[0]), null)
})

test('WASM rejects illegal input and leaves hash unchanged', async () => {
  const ex = await loadSea()
  const start = hash(initial())
  assert.equal(ex.hash() >>> 0, start)

  assert.equal(ex.input(CONFIRM), 0)
  assert.equal(ex.input(REEF), 0)
  assert.equal(ex.input(99), 0)
  assert.equal(ex.hash() >>> 0, start)

  assert.equal(ex.input(initial().boat), 1)
  assert.equal(ex.input(REEF), 0)
  assert.equal(ex.input(CONFIRM), 0)
  assert.equal(ex.hash() >>> 0, start)

  assert.equal(ex.input(CANCEL), 1)
  assert.equal(ex.input(CONFIRM), 0)
  assert.equal(ex.hash() >>> 0, start)
})

test('traverseWinTrace yields 3-step inputs and expected hashes', () => {
  const steps = []
  const end = traverseWinTrace((input, expected) => {
    steps.push([input, expected])
  })
  assert.equal(end.status, 'won')
  assert.equal(steps.length, WIN_TRACE.length * 3)

  let state = initial()
  for (let i = 0; i < WIN_TRACE.length; i++) {
    const before = hash(state)
    const to = WIN_TRACE[i]
    const next = forecast(state, to).next
    const after = hash(next)
    const base = i * 3
    assert.deepEqual(steps[base], [state.boat, before])
    assert.deepEqual(steps[base + 1], [to, before])
    assert.deepEqual(steps[base + 2], [CONFIRM, after])
    state = next
  }
  assert.equal(hash(end), hash(journal(WIN_TRACE)))
})

test('traverseWinTrace errors on bad callback, destinations, or path', () => {
  assert.throws(() => traverseWinTrace(null), TypeError)
  assert.throws(() => traverseWinTrace(undefined), TypeError)
  assert.throws(() => traverseWinTrace(() => {}, null), TypeError)
  assert.throws(() => traverseWinTrace(() => {}, 41), TypeError)
  assert.throws(() => traverseWinTrace(() => {}, [REEF]), /forecast rejected/)
  assert.throws(() => traverseWinTrace(() => {}, [-1]), /forecast rejected/)
  const empty = traverseWinTrace(() => {}, [])
  assert.equal(hash(empty), hash(initial()))
})
