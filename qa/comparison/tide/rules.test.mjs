import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { jsRules } from './rules.mjs'

/** Deterministic mixed costs with a vertical wall gap. */
function fixture() {
  const t = new Uint8Array(64)
  for (let i = 0; i < 64; i++) {
    const x = i % 8
    const y = (i / 8) | 0
    if (x === 3 && y !== 4) t[i] = 0
    else t[i] = ((x + y) & 1) === 0 ? 1 : 2
  }
  return t
}

function ones() {
  return new Uint8Array(64).fill(1)
}

function copyOut(buf) {
  return Uint8Array.from(buf)
}

async function loadWasm() {
  const bytes = await readFile(new URL('./dist/rust/rules.wasm', import.meta.url))
  const { instance } = await WebAssembly.instantiate(bytes)
  const { memory, terrain, solve } = instance.exports
  assert.ok(memory instanceof WebAssembly.Memory)
  assert.equal(typeof terrain, 'function')
  assert.equal(typeof solve, 'function')
  return instance.exports
}

function wasmWriteTerrain(ex, terrain) {
  new Uint8Array(ex.memory.buffer, ex.terrain(), 64).set(terrain)
}

function wasmSolve(ex, start, goal) {
  const ptr = ex.solve(start, goal)
  return new Uint8Array(ex.memory.buffer, ptr, 129).slice()
}

test('hand-checked: same cell, open start', () => {
  const solve = jsRules(ones())
  const out = copyOut(solve(10, 10))
  assert.equal(out[10], 0)
  assert.equal(out[64], 1)
  assert.equal(out[65], 10)
  assert.deepEqual(out.subarray(66), new Uint8Array(63))
})

test('hand-checked: blocked start clears distances and path', () => {
  const t = ones()
  t[5] = 0
  const out = copyOut(jsRules(t)(5, 7))
  assert.deepEqual(out.subarray(0, 64), new Uint8Array(64).fill(255))
  assert.equal(out[64], 0)
  assert.deepEqual(out.subarray(65), new Uint8Array(64))
})

test('hand-checked: east along row of ones', () => {
  const out = copyOut(jsRules(ones())(0, 3))
  assert.equal(out[0], 0)
  assert.equal(out[1], 1)
  assert.equal(out[2], 2)
  assert.equal(out[3], 3)
  assert.equal(out[64], 4)
  assert.deepEqual(out.subarray(65, 69), Uint8Array.of(0, 1, 2, 3))
})

test('hand-checked: tie break prefers lower-index predecessor path', () => {
  // 0→9 on uniform cost: settle order yields 0,1,9 not 0,8,9
  const out = copyOut(jsRules(ones())(0, 9))
  assert.equal(out[9], 2)
  assert.equal(out[64], 3)
  assert.deepEqual(out.subarray(65, 68), Uint8Array.of(0, 1, 9))
})

test('hand-checked: enter-cost prefers cheap detour', () => {
  const t = ones()
  t[1] = 2
  t[2] = 2
  t[3] = 2
  t[4] = 2
  // east 0-1-2-3-4 costs 8; row-below 0-8-9-10-11-12-4 costs 7
  const out = copyOut(jsRules(t)(0, 4))
  assert.equal(out[4], 7)
  assert.equal(out[64], 7)
  assert.deepEqual(out.subarray(65, 72), Uint8Array.of(0, 8, 9, 10, 11, 12, 4))
})

test('hand-checked: wall makes far side unreachable', () => {
  const t = ones()
  for (let y = 0; y < 8; y++) t[3 + y * 8] = 0
  const out = copyOut(jsRules(t)(0, 7))
  assert.equal(out[7], 255)
  assert.equal(out[64], 0)
  assert.equal(out[1], 1)
  assert.equal(out[2], 2)
  assert.equal(out[4], 255)
})

test('hand-checked: gap in wall and weighted fixture path', () => {
  const t = fixture()
  // gap at (3,4)=index 35; start (0,0)=0 to (7,4)=39
  const out = copyOut(jsRules(t)(0, 39))
  assert.notEqual(out[39], 255)
  assert.ok(out[64] > 1)
  assert.equal(out[65], 0)
  assert.equal(out[65 + out[64] - 1], 39)
  // path must step through the only gap column x=3 at y=4
  const path = [...out.subarray(65, 65 + out[64])]
  assert.ok(path.includes(35))
})

test('reuse: solve returns same buffer without per-call allocation', () => {
  const solve = jsRules(ones())
  const a = solve(0, 1)
  const b = solve(0, 2)
  assert.equal(a, b)
  assert.equal(a.length, 129)
  assert.equal(a[64], 3)
  assert.deepEqual(a.subarray(65, 68), Uint8Array.of(0, 1, 2))
})

test('js matches wasm on all pairs of fixture plus corners', async () => {
  const ex = await loadWasm()
  const t = fixture()
  wasmWriteTerrain(ex, t)
  const solve = jsRules(t)

  const corners = [0, 7, 56, 63, 27, 35, 5]
  for (const start of corners) {
    for (const goal of corners) {
      const js = copyOut(solve(start, goal))
      const wa = wasmSolve(ex, start, goal)
      assert.deepEqual(js, wa, `corner ${start}->${goal}`)
    }
  }

  for (let start = 0; start < 64; start++) {
    for (let goal = 0; goal < 64; goal++) {
      const js = copyOut(solve(start, goal))
      const wa = wasmSolve(ex, start, goal)
      assert.deepEqual(js, wa, `${start}->${goal}`)
    }
  }
})

test('js matches wasm on ones, blocked-start, and unreachable', async () => {
  const ex = await loadWasm()

  const open = ones()
  wasmWriteTerrain(ex, open)
  let solve = jsRules(open)
  for (const [s, g] of [[0, 0], [0, 63], [9, 18], [63, 0]]) {
    assert.deepEqual(copyOut(solve(s, g)), wasmSolve(ex, s, g), `ones ${s}->${g}`)
  }

  const blocked = ones()
  blocked[12] = 0
  wasmWriteTerrain(ex, blocked)
  solve = jsRules(blocked)
  assert.deepEqual(copyOut(solve(12, 0)), wasmSolve(ex, 12, 0))

  const wall = ones()
  for (let y = 0; y < 8; y++) wall[3 + y * 8] = 0
  wasmWriteTerrain(ex, wall)
  solve = jsRules(wall)
  assert.deepEqual(copyOut(solve(0, 7)), wasmSolve(ex, 0, 7))
  assert.deepEqual(copyOut(solve(0, 2)), wasmSolve(ex, 0, 2))
})

test('packed frame commands agree in WASM and JS across all workloads', async()=>{
  const {jsLayout}=await import('./layout.mjs')
  const ex=await loadWasm()
  const board=new Uint8Array(ex.memory.buffer,ex.board(),64)
  const path=new Uint8Array(ex.memory.buffer,ex.path(),129)
  const list=new Int32Array(ex.memory.buffer,ex.commands(),6200*3)
  const expected=new Int32Array(list.length)
  const compose=jsLayout(board,path,expected)
  for(let i=0;i<64;i++)board[i]=(i%4)|((i%6===0?4+(i%3):0)<<2)
  const solve=jsRules(fixture())
  for(const [a,b] of [[0,63],[0,0],[3,17],[63,0]]){
    path.set(solve(a,b))
    for(let m=0;m<4;m++)for(const t of [0,1,239,512,1023,59999]){
      const progress=t*17
      const n=ex.compose(t,m,progress)
      assert.equal(compose(t,m,progress),n)
      assert(n<=6200)
      assert.deepEqual(list.subarray(0,n*3),expected.subarray(0,n*3))
    }
  }
})
