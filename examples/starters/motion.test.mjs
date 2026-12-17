import test from 'node:test'
import assert from 'node:assert/strict'
import { platformer, racing, cards, puzzle } from './motion.mjs'

const GAMES = { platformer, racing, cards, puzzle }

function assertView(v) {
  assert.equal(typeof v.title, 'string')
  assert.equal(typeof v.goal, 'string')
  assert.equal(typeof v.status, 'string')
  assert.equal(typeof v.metric, 'string')
  assert.ok(Array.isArray(v.board) && v.board.length > 0 && v.board.length <= 7)
  const w = v.board[0].length
  assert.ok(w > 0 && w <= 9)
  for (const row of v.board) {
    assert.ok(Array.isArray(row) && row.length === w)
    for (const cell of row) assert.equal(typeof cell, 'string')
  }
  assert.ok(Array.isArray(v.actions) && v.actions.length <= 6)
  const ids = new Set()
  for (const a of v.actions) {
    assert.equal(typeof a.id, 'string')
    assert.equal(typeof a.label, 'string')
    assert.ok(a.id && a.label)
    assert.ok(!ids.has(a.id))
    ids.add(a.id)
  }
  assert.equal(typeof v.won, 'boolean')
  assert.equal(typeof v.lost, 'boolean')
}

function play(factory, ids) {
  const g = factory()
  assertView(g.view())
  assert.ok(ids.length >= 3)
  for (const id of ids) {
    g.act(id)
    assertView(g.view())
  }
  const end = g.view()
  assert.equal(end.won, true)
  assert.equal(end.lost, false)
  assert.equal(end.actions.length, 0)
  return g
}

function roundtrip(factory, ids) {
  const g = play(factory, ids)
  const snap = g.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  const mid = factory()
  for (const id of ids.slice(0, 2)) mid.act(id)
  const partial = mid.snapshot()
  const again = factory()
  again.restore(partial)
  assert.deepEqual(again.view(), mid.view())
  for (const id of ids.slice(2)) again.act(id)
  assert.equal(again.view().won, true)
  const fresh = factory()
  fresh.restore(snap)
  assert.deepEqual(fresh.view(), g.view())
  assert.equal(fresh.view().won, true)
}

function badCommand(factory) {
  const g = factory()
  assert.throws(() => g.act('nope'), /invalid command/)
  assert.throws(() => g.act(''), /invalid command/)
}

test('platformer: jump pit to flag', () => {
  const path = ['right', 'right', 'jump', 'right', 'right', 'right', 'right', 'right']
  roundtrip(platformer, path)
  badCommand(platformer)
  const fall = platformer()
  fall.act('right')
  fall.act('right')
  fall.act('right')
  assert.equal(fall.view().lost, true)
})

test('racing: outer brake checkpoints', () => {
  const path = ['outer', 'cruise', 'brake', 'cruise']
  roundtrip(racing, path)
  badCommand(racing)
  const crash = racing()
  crash.act('inner')
  assert.equal(crash.view().lost, true)
})

test('cards: deal ace nine two tricks', () => {
  const path = ['deal', 'play-A', 'play-9']
  roundtrip(cards, path)
  badCommand(cards)
  const weak = cards()
  weak.act('deal')
  weak.act('play-9')
  assert.equal(weak.view().lost, true)
})

test('puzzle: key open loot', () => {
  const path = ['getKey', 'open', 'loot']
  roundtrip(puzzle, path)
  badCommand(puzzle)
  const forced = puzzle()
  forced.act('force')
  assert.equal(forced.view().lost, true)
})

test('exports are the four factories', () => {
  assert.deepEqual(Object.keys(GAMES).sort(), ['cards', 'platformer', 'puzzle', 'racing'])
  for (const fn of Object.values(GAMES)) {
    const g = fn()
    assert.equal(typeof g.view, 'function')
    assert.equal(typeof g.act, 'function')
    assert.equal(typeof g.snapshot, 'function')
    assert.equal(typeof g.restore, 'function')
  }
})
