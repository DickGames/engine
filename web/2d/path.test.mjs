import test from 'node:test'
import assert from 'node:assert/strict'
import {createGrid, UNREACHABLE} from './path.mjs'

function ones(n) {
  return new Uint8Array(n).fill(1)
}

test('rejects non-positive sizes and bad inputs', () => {
  assert.throws(() => createGrid(0, 4), RangeError)
  assert.throws(() => createGrid(4, -1), RangeError)
  assert.throws(() => createGrid(1.5, 2), RangeError)
  const g = createGrid(3, 2)
  assert.throws(() => g.path(0, 1, new Uint8Array(5)), RangeError)
  assert.throws(() => g.path(0, 1, [1, 1, 1, 1, 1, 1]), TypeError)
  assert.throws(() => g.path(-1, 0, ones(6)), RangeError)
  assert.throws(() => g.path(0, 6, ones(6)), RangeError)
  assert.throws(() => g.path(1.2, 0, ones(6)), TypeError)
  assert.throws(() => g.field(0, ones(5)), RangeError)
  assert.throws(() => g.range(0, -1, ones(6)), RangeError)
  assert.throws(() => g.los(0, 99, ones(6)), RangeError)
})

test('same cell returns trivial path; blocked start is empty', () => {
  const g = createGrid(4, 4)
  const map = ones(16)
  assert.deepEqual(g.path(5, 5, map), [5])
  map[5] = 0
  assert.deepEqual(g.path(5, 5, map), [])
  assert.deepEqual(g.path(5, 7, map), [])
})

test('unit costs: east path and Dijkstra tie prefers lower index', () => {
  const g = createGrid(8, 8)
  const map = ones(64)
  assert.deepEqual(g.path(0, 3, map), [0, 1, 2, 3])
  // 0→9: settle order yields 0,1,9 not 0,8,9
  assert.deepEqual(g.path(0, 9, map), [0, 1, 9])
})

test('enter-cost prefers cheap detour over expensive corridor', () => {
  const g = createGrid(8, 8)
  const map = ones(64)
  map[1] = 2
  map[2] = 2
  map[3] = 2
  map[4] = 2
  // east 0-1-2-3-4 costs 8; via row below 0-8-9-10-11-12-4 costs 7
  assert.deepEqual(g.path(0, 4, map), [0, 8, 9, 10, 11, 12, 4])
})

test('blockers: solid wall makes far side unreachable; gap restores path', () => {
  const g = createGrid(8, 8)
  const wall = ones(64)
  for (let y = 0; y < 8; y++) wall[3 + y * 8] = 0
  assert.deepEqual(g.path(0, 7, wall), [])
  const field = Uint32Array.from(g.field(0, wall))
  assert.equal(field[7], UNREACHABLE)
  assert.equal(field[2], 2)
  assert.equal(field[4], UNREACHABLE)

  wall[3 + 4 * 8] = 1 // gap at (3,4)=35
  const path = g.path(0, 39, wall)
  assert.ok(path.length > 1)
  assert.equal(path[0], 0)
  assert.equal(path.at(-1), 39)
  assert.ok(path.includes(35))
})

test('field distances, reuse buffer, and blocked origin', () => {
  const g = createGrid(3, 3)
  const map = ones(9)
  const a = g.field(0, map)
  assert.ok(a instanceof Uint32Array)
  assert.equal(a[0], 0)
  assert.equal(a[1], 1)
  assert.equal(a[3], 1)
  assert.equal(a[4], 2)
  const again = g.field(4, map)
  assert.equal(again, a)
  assert.equal(a[4], 0)
  assert.equal(a[0], 2)

  map[0] = 0
  g.field(0, map)
  for (let i = 0; i < 9; i++) assert.equal(a[i], UNREACHABLE)
})

test('range lists cells within budget in ascending index order', () => {
  const g = createGrid(4, 4)
  const map = ones(16)
  assert.deepEqual(g.range(0, 0, map), [0])
  assert.deepEqual(g.range(0, 1, map), [0, 1, 4])
  assert.deepEqual(g.range(0, 2, map), [0, 1, 2, 4, 5, 8])
  map[1] = 0
  assert.deepEqual(g.range(0, 2, map), [0, 4, 5, 8])
})

test('los: clear diagonal, blocked by wall cell, same cell', () => {
  const g = createGrid(5, 5)
  const map = ones(25)
  assert.equal(g.los(0, 0, map), true)
  assert.equal(g.los(0, 12, map), true) // (0,0)→(2,2)
  map[6] = 0 // (1,1) on the diagonal
  assert.equal(g.los(0, 12, map), false)
  assert.equal(g.los(0, 4, map), true) // top row clear
  map[2] = 0
  assert.equal(g.los(0, 4, map), false)
})

test('weighted field matches path cost at goal', () => {
  const g = createGrid(5, 3)
  const map = ones(15)
  map[1] = 5
  map[6] = 1
  const path = g.path(0, 2, map)
  const field = g.field(0, map)
  assert.ok(path.length > 0)
  assert.equal(field[2], path.slice(1).reduce((s, i) => s + map[i], 0))
  assert.equal(field[2] < 5 + 1, true) // detour cheaper than entering cell 1
})
