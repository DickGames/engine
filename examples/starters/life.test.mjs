import test from 'node:test'
import assert from 'node:assert/strict'
import { rpg, tycoon, city, roguelike } from './life.mjs'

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
  assert.deepEqual(
    game.view().actions.map((a) => a.id),
    view.actions.map((a) => a.id),
  )
}

test('rpg: equip approach heal finish foe', () => {
  const g = rpg()
  assertView(g.view())
  assert.equal(g.view().won, false)
  play(g, ['equip', 'right', 'right', 'right', 'strike', 'drink', 'strike', 'strike'])
  const v = g.view()
  assertView(v)
  assert.equal(v.won, true)
  assert.equal(v.lost, false)
  assert.equal(v.actions.length, 0)
  assertRoundtrip(rpg, g)
  assertInvalid(g)
})

test('tycoon: buy craft sell for profit', () => {
  const g = tycoon()
  assertView(g.view())
  play(g, [
    'left',
    'left',
    'buy_ore',
    'buy_wood',
    'right',
    'right',
    'craft',
    'right',
    'right',
    'sell',
  ])
  const v = g.view()
  assert.equal(v.won, true)
  assert.equal(v.lost, false)
  assert.match(v.metric, /🪙 37|37/)
  assertRoundtrip(tycoon, g)
  assertInvalid(g)
})

test('city: scaffold hall demolish keeps bypass', () => {
  const g = city()
  assertView(g.view())
  play(g, ['right', 'scaffold', 'down', 'hall', 'demolish'])
  const v = g.view()
  assert.equal(v.won, true)
  assert.equal(v.lost, false)
  assert.ok(v.metric.includes('5'))
  assertRoundtrip(city, g)
  assertInvalid(g)
})

test('roguelike: look path loot cache', () => {
  const g = roguelike()
  assertView(g.view())
  play(g, ['look', 'down', 'down', 'right', 'right', 'right', 'right', 'loot'])
  const v = g.view()
  assert.equal(v.won, true)
  assert.equal(v.lost, false)
  assertRoundtrip(roguelike, g)
  assertInvalid(g)
})
