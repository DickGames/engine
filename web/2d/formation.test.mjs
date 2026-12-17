import test from 'node:test'
import assert from 'node:assert/strict'
import {createFormation} from './formation.mjs'

function ones(n) {
  return new Uint8Array(n).fill(1)
}

function assertConflictFree(paths) {
  const live = paths.filter(p => p)
  const horizon = Math.max(0, ...live.map(p => p.length - 1))
  for (let t = 0; t <= horizon; t++) {
    const at = new Map()
    const moves = []
    for (const path of live) {
      const cell = path[Math.min(t, path.length - 1)]
      assert.equal(at.has(cell), false, 'shared cell at tick ' + t)
      at.set(cell, true)
      if (t < path.length - 1) moves.push([path[t], path[t + 1]])
    }
    for (let i = 0; i < moves.length; i++) {
      for (let j = i + 1; j < moves.length; j++) {
        const [a0, a1] = moves[i]
        const [b0, b1] = moves[j]
        assert.equal(a0 === b1 && a1 === b0, false, 'head-on swap at tick ' + t)
      }
    }
  }
}

test('corridor: agents follow a 1-wide lane without sharing a cell or swapping', () => {
  // 5×3 with only the middle row walkable.
  const f = createFormation(5, 3)
  const map = new Uint8Array(15)
  for (let x = 0; x < 5; x++) map[5 + x] = 1
  const result = f.plan(
    [
      {from: 5, to: 8},
      {from: 6, to: 9},
    ],
    map,
  )
  assert.equal(result.cancelled, false)
  assert.deepEqual(result.unreachable, [])
  assert.equal(result.paths[0][0], 5)
  assert.equal(result.paths[0].at(-1), 8)
  assert.equal(result.paths[1][0], 6)
  assert.equal(result.paths[1].at(-1), 9)
  assertConflictFree(result.paths)
  assert.equal(result.revision, f.revision)
})

test('dynamic obstacle: cancel bumps revision; sealed corridor becomes unreachable', () => {
  const f = createFormation(4, 1)
  const map = ones(4)
  const first = f.plan([{from: 0, to: 3}], map)
  assert.equal(first.cancelled, false)
  assert.deepEqual(first.unreachable, [])
  assert.deepEqual(first.paths[0], [0, 1, 2, 3])

  const staleRev = f.revision
  f.cancel()
  assert.equal(f.revision, staleRev + 1)

  const stale = f.plan([{from: 0, to: 3}], map, {expectedRevision: staleRev})
  assert.equal(stale.cancelled, true)

  map[1] = 0
  map[2] = 0
  const blocked = f.plan([{from: 0, to: 3}], map)
  assert.equal(blocked.cancelled, false)
  assert.deepEqual(blocked.unreachable, [0])
  assert.equal(blocked.paths[0], null)
})

test('blocked swap: facing agents in a tunnel cannot exchange by head-on move', () => {
  const f = createFormation(4, 1)
  const map = ones(4)
  const result = f.plan(
    [
      {from: 1, to: 2},
      {from: 2, to: 1},
    ],
    map,
  )
  assert.equal(result.cancelled, false)
  assert.ok(result.unreachable.includes(1))
  assert.equal(result.paths[1], null)
  assert.ok(result.paths[0] == null || result.paths[0].at(-1) === 2)
  if (result.paths[0]) assertConflictFree([result.paths[0]])
})

test('An early arrival cannot hold a tile needed by a higher priority path',()=>{
  const f=createFormation(5,1)
  const blocked=f.plan([{from:0,to:4},{from:1,to:3}],ones(5))
  assert.deepEqual(blocked.unreachable,[0,1])
  assert.deepEqual(blocked.paths,[null,null])
})
