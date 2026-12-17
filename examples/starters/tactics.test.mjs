import test from 'node:test'
import assert from 'node:assert/strict'
import { tactical, rts, defense, board } from './tactics.mjs'

function assertView(v) {
  assert.equal(typeof v.title, 'string')
  assert.equal(typeof v.goal, 'string')
  assert.equal(typeof v.status, 'string')
  assert.equal(typeof v.metric, 'string')
  assert.ok(Array.isArray(v.board) && v.board.length > 0 && v.board.length <= 7)
  assert.ok(v.board[0].length > 0 && v.board[0].length <= 9)
  for (const row of v.board) {
    assert.equal(row.length, v.board[0].length)
    for (const cell of row) assert.equal(typeof cell, 'string')
  }
  assert.ok(Array.isArray(v.actions) && v.actions.length <= 6)
  const ids = new Set()
  for (const a of v.actions) {
    assert.equal(typeof a.id, 'string')
    assert.equal(typeof a.label, 'string')
    assert.ok(!ids.has(a.id))
    ids.add(a.id)
  }
  assert.equal(typeof v.won, 'boolean')
  assert.equal(typeof v.lost, 'boolean')
}

function play(game, ids) {
  for (const id of ids) game.act(id)
}

function assertRoundtrip(factory, game) {
  const snap = game.snapshot()
  assert.equal(JSON.stringify(snap), JSON.stringify(JSON.parse(JSON.stringify(snap))))
  const other = factory()
  other.restore(snap)
  assert.deepEqual(other.snapshot(), snap)
  assert.deepEqual(other.view(), game.view())
}

function assertInvalid(game) {
  const before = game.snapshot()
  const view = game.view()
  game.act('__no_such_command__')
  game.act('')
  assert.deepEqual(game.snapshot(), before)
  assert.deepEqual(game.view().actions.map((a) => a.id), view.actions.map((a) => a.id))
}

test('tactical: cover path wins, save roundtrip, invalid act', () => {
  const g = tactical()
  assertView(g.view())
  assert.equal(g.view().won, false)
  play(g, ['right', 'right', 'hide', 'fire', 'fire', 'fire'])
  const v = g.view()
  assertView(v)
  assert.equal(v.won, true)
  assert.equal(v.lost, false)
  assert.equal(v.actions.length, 0)
  assertRoundtrip(tactical, g)
  assertInvalid(g)
})

test('rts: roles gather haul deliver to goal', () => {
  const g = rts()
  assertView(g.view())
  play(g, [
    'role_gather',
    'role_haul',
    'right',
    'right',
    'right',
    'right',
    'mine',
    'left',
    'left',
    'left',
    'left',
    'left',
    'deliver',
  ])
  const v = g.view()
  assert.equal(v.won, true)
  assert.equal(v.lost, false)
  assert.match(v.metric, /6\/6|Склад 6/)
  assertRoundtrip(rts, g)
  assertInvalid(g)
})

test('defense: focus fire clears both waves', () => {
  const g = defense()
  assertView(g.view())
  play(g, ['shot_e1', 'shot_e2', 'shot_e2', 'shot_e3'])
  const v = g.view()
  assert.equal(v.won, true)
  assert.equal(v.lost, false)
  assert.ok(v.metric.includes('ОЗ'))
  assertRoundtrip(defense, g)
  assertInvalid(g)
})

test('board: approach jump crown in three moves', () => {
  const g = board()
  assertView(g.view())
  play(g, ['right', 'jump', 'right'])
  const v = g.view()
  assert.equal(v.won, true)
  assert.equal(v.lost, false)
  assert.equal(v.board.length, 1)
  assert.equal(v.board[0][4], '●')
  assertRoundtrip(board, g)
  assertInvalid(g)
})
